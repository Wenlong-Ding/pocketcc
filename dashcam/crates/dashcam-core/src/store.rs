use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, VecDeque};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::UNIX_EPOCH;

use crate::naming::{
    day_key, decode_note, derive_slug, fmt_local, parse_local, sanitize, sanitize_note, seg_key,
    valid_ts_field, valid_ts_number,
};
use crate::redact::redact_json_text;
use crate::util::{js_number, js_prop_string, js_truthy, js_value_to_string, now_ms};

pub const IDLE_FINALIZE_MS: i64 = 3 * 60 * 1000;
pub const SWEEP_INTERVAL_MS: u64 = 30 * 1000;
pub const RESUME_WINDOW_MS: i64 = 10 * 60 * 1000;
pub const MAX_BODY: usize = 32 * 1024 * 1024;
pub const PART_SCAN_MAX: u64 = 16 * 1024 * 1024;
const REC_SUB: &str = "rec";
const LOG_SUB: &str = "log";
const REC_PREFIX: &str = "dashcam-rec-";
const LOG_PREFIX: &str = "dashcam-log-";
const INDEX_NAME: &str = "dashcam-rec-index.ndjson";
const MAX_EVENTS: usize = 50;

#[derive(Clone)]
pub struct Clock {
    f: Arc<dyn Fn() -> i64 + Send + Sync>,
}

impl Clock {
    pub fn system() -> Self {
        Self {
            f: Arc::new(now_ms),
        }
    }

    pub fn from_fn<F: Fn() -> i64 + Send + Sync + 'static>(f: F) -> Self {
        Self { f: Arc::new(f) }
    }

    pub fn now(&self) -> i64 {
        (self.f)()
    }
}

#[derive(Clone)]
pub struct StoreConfig {
    pub out_dir: PathBuf,
    pub log_max_seg: u64,
    pub idle_finalize_ms: i64,
    pub resume_window_ms: i64,
    pub clock: Clock,
}

impl StoreConfig {
    pub fn new(out_dir: PathBuf, log_max_seg: u64) -> Self {
        Self {
            out_dir,
            log_max_seg: if log_max_seg == 0 {
                32 * 1024 * 1024
            } else {
                log_max_seg
            },
            idle_finalize_ms: IDLE_FINALIZE_MS,
            resume_window_ms: RESUME_WINDOW_MS,
            clock: Clock::system(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeStats {
    pub ingest_batches: u64,
    pub ingest_bytes: u64,
    pub log_batches: u64,
    pub log_bytes: u64,
    pub last_ingest: i64,
    pub last_log: i64,
}

#[derive(Clone, Debug, Serialize)]
pub struct RuntimeEvent {
    pub ts: i64,
    pub level: String,
    pub text: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub session_id: String,
    pub uid: String,
    pub note: String,
    pub seg: i64,
    pub lines: u64,
    pub start: i64,
    pub last_seen: i64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreSnapshot {
    pub out_dir: String,
    pub run_start: i64,
    pub stats: RuntimeStats,
    pub sessions: Vec<SessionInfo>,
    pub events: Vec<RuntimeEvent>,
}

#[derive(Clone, Default)]
pub struct IngestHeaders {
    pub session: Option<String>,
    pub uid: Option<String>,
    pub start: Option<String>,
    pub note: Option<String>,
    pub done: Option<String>,
}

#[derive(Clone)]
struct Session {
    session_id: String,
    uid: String,
    uid_seg: String,
    dir: PathBuf,
    note: String,
    last_seen: i64,
    seg: i64,
    entry_key: String,
    seg_start: i64,
    seg_start_local: String,
    seg_day: String,
    seg_name: Option<String>,
    part_file: PathBuf,
    seg_lines: u64,
    seg_counts: Vec<(String, u64)>,
    seg_slug: String,
    seg_last_seen: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct IndexEntry {
    file: String,
    uid: String,
    session_id: String,
    session: String,
    seg: i64,
    start: i64,
    end: i64,
    dur_ms: i64,
    lines: u64,
    slug: String,
    note: String,
    finalized: bool,
    top: Vec<(String, u64)>,
    log_ref: Option<LogRef>,
}

#[derive(Serialize)]
struct LogRef {
    dir: String,
    from: i64,
    to: i64,
}

struct Inner {
    out_dir: PathBuf,
    log_max_seg: u64,
    idle_finalize_ms: i64,
    resume_window_ms: i64,
    clock: Clock,
    active: Vec<Session>,
    indexes: HashMap<String, Map<String, Value>>,
    stats: RuntimeStats,
    run_start: i64,
    events: VecDeque<RuntimeEvent>,
}

pub struct Store {
    inner: Mutex<Inner>,
}

impl Store {
    pub fn new(config: StoreConfig) -> Result<Arc<Self>, String> {
        fs::create_dir_all(&config.out_dir)
            .map_err(|e| format!("创建数据目录失败 {}: {e}", config.out_dir.display()))?;
        let run_start = config.clock.now();
        Ok(Arc::new(Self {
            inner: Mutex::new(Inner {
                out_dir: config.out_dir,
                log_max_seg: config.log_max_seg,
                idle_finalize_ms: config.idle_finalize_ms,
                resume_window_ms: config.resume_window_ms,
                clock: config.clock,
                active: Vec::new(),
                indexes: HashMap::new(),
                stats: RuntimeStats::default(),
                run_start,
                events: VecDeque::new(),
            }),
        }))
    }

    pub fn out_dir(&self) -> PathBuf {
        self.lock().out_dir.clone()
    }

    pub fn reset_stats(&self) {
        let mut inner = self.lock();
        inner.stats = RuntimeStats::default();
        inner.run_start = inner.clock.now();
    }

    pub fn push_event(&self, level: &str, text: impl Into<String>) {
        let mut inner = self.lock();
        inner.push_event(level, text);
    }

    pub fn snapshot(&self) -> StoreSnapshot {
        let inner = self.lock();
        let mut sessions: Vec<SessionInfo> = inner
            .active
            .iter()
            .map(|s| SessionInfo {
                session_id: s.session_id.clone(),
                uid: s.uid.clone(),
                note: s.note.clone(),
                seg: s.seg,
                lines: s.seg_lines,
                start: s.seg_start,
                last_seen: s.last_seen,
            })
            .collect();
        sessions.sort_by_key(|s| s.start);
        StoreSnapshot {
            out_dir: inner.out_dir.to_string_lossy().to_string(),
            run_start: inner.run_start,
            stats: inner.stats.clone(),
            sessions,
            events: inner.events.iter().cloned().collect(),
        }
    }

    pub fn ingest(&self, headers: &IngestHeaders, ndjson: &str) -> Result<(), String> {
        let mut inner = self.lock();
        ingest_inner(&mut inner, headers, ndjson)
    }

    pub fn ingest_log(&self, uid_header: Option<&str>, ndjson: &str) -> Result<(), String> {
        let mut inner = self.lock();
        ingest_log_inner(&mut inner, uid_header, ndjson)
    }

    pub fn sweep_expired(&self) -> usize {
        let mut inner = self.lock();
        let now = inner.clock.now();
        let idle = inner.idle_finalize_ms;
        let ids: Vec<String> = inner
            .active
            .iter()
            .filter(|s| now - s.last_seen > idle)
            .map(|s| s.session_id.clone())
            .collect();
        let mut closed = 0;
        for id in ids {
            if let Some(pos) = inner.active.iter().position(|s| s.session_id == id) {
                let mut s = inner.active.remove(pos);
                if finalize_segment(&mut inner, &mut s, now) {
                    closed += 1;
                } else {
                    inner.active.push(s);
                }
            }
        }
        closed
    }

    pub fn close_all(&self) -> usize {
        let mut inner = self.lock();
        let now = inner.clock.now();
        let sessions: Vec<Session> = inner.active.drain(..).collect();
        let mut closed = 0;
        for mut s in sessions {
            if finalize_segment(&mut inner, &mut s, now) {
                closed += 1;
            }
        }
        closed
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }
}

impl Inner {
    fn push_event(&mut self, level: &str, text: impl Into<String>) {
        if self.events.len() >= MAX_EVENTS {
            self.events.pop_front();
        }
        self.events.push_back(RuntimeEvent {
            ts: self.clock.now(),
            level: level.to_string(),
            text: text.into(),
        });
    }

    fn load_index(&mut self, uid: &str, dir: &Path) {
        if self.indexes.contains_key(uid) {
            return;
        }
        let mut map = Map::new();
        let path = dir.join(INDEX_NAME);
        match fs::read_to_string(&path) {
            Ok(text) => {
                for line in text.lines() {
                    if line.trim().is_empty() {
                        continue;
                    }
                    if let Ok(value) = serde_json::from_str::<Value>(line) {
                        if let Some(sid) = value.get("sessionId").and_then(Value::as_str) {
                            if !sid.is_empty() {
                                map.insert(sid.to_string(), value);
                            }
                        }
                    }
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => eprintln!("[dashcam] load index fail {uid}: {e}"),
        }
        self.indexes.insert(uid.to_string(), map);
    }

    fn write_index(&mut self, uid: &str, dir: &Path) {
        let Some(map) = self.indexes.get(uid) else {
            return;
        };
        let mut rows: Vec<&Value> = map.values().collect();
        rows.sort_by(|a, b| {
            let sa = js_number(a.get("start").unwrap_or(&Value::Null)).unwrap_or(0.0);
            let sb = js_number(b.get("start").unwrap_or(&Value::Null)).unwrap_or(0.0);
            sa.partial_cmp(&sb).unwrap_or(std::cmp::Ordering::Equal)
        });
        let mut text = String::new();
        for row in &rows {
            if let Ok(line) = serde_json::to_string(row) {
                text.push_str(&line);
                text.push('\n');
            }
        }
        let tmp = dir.join(format!("{INDEX_NAME}.tmp"));
        let out = dir.join(INDEX_NAME);
        let result = fs::write(&tmp, text.as_bytes()).and_then(|_| fs::rename(&tmp, &out));
        if let Err(e) = result {
            let _ = fs::remove_file(&tmp);
            eprintln!("[dashcam] write index fail {uid}: {e}");
            self.push_event("error", format!("写入索引失败：{e}"));
        }
    }
}

fn new_session(
    session_id: String,
    uid: String,
    uid_seg: String,
    dir: PathBuf,
    start: i64,
    now: i64,
) -> Session {
    Session {
        session_id,
        uid,
        uid_seg,
        dir,
        note: String::new(),
        last_seen: now,
        seg: 0,
        entry_key: String::new(),
        seg_start: start,
        seg_start_local: fmt_local(start),
        seg_day: day_key(start),
        seg_name: None,
        part_file: PathBuf::new(),
        seg_lines: 0,
        seg_counts: Vec::new(),
        seg_slug: String::new(),
        seg_last_seen: now,
    }
}

fn reset_segment(s: &mut Session, seg: i64, ts: i64, final_name: Option<String>, now: i64) {
    s.seg = seg;
    s.entry_key = seg_key(&s.session_id, seg);
    s.seg_start = ts;
    s.seg_start_local = fmt_local(ts);
    s.seg_day = day_key(ts);
    s.seg_name = final_name.clone();
    s.seg_lines = 0;
    s.seg_counts.clear();
    s.seg_slug = String::new();
    s.seg_last_seen = now;
    s.part_file = match final_name {
        Some(name) => s.dir.join(name),
        None => s
            .dir
            .join(format!("{REC_PREFIX}{}-{}.part.ndjson", s.seg_start_local, s.session_id)),
    };
}

fn bump_count(counts: &mut Vec<(String, u64)>, name: &str) {
    if let Some(item) = counts.iter_mut().find(|(n, _)| n == name) {
        item.1 += 1;
    } else {
        counts.push((name.to_string(), 1));
    }
}

fn set_count(counts: &mut Vec<(String, u64)>, name: &str, count: u64) {
    if let Some(item) = counts.iter_mut().find(|(n, _)| n == name) {
        item.1 = count;
    } else {
        counts.push((name.to_string(), count));
    }
}

fn extract_nm(v: &Value) -> String {
    if !js_truthy(v) {
        return String::new();
    }
    match v {
        Value::Object(map) => {
            if let Some(name) = map.get("name") {
                if js_truthy(name) {
                    return js_value_to_string(name);
                }
            }
            format!(
                "{}:{}",
                js_prop_string(Some(v), "dir"),
                js_prop_string(Some(v), "cmd")
            )
        }
        _ => "undefined:undefined".to_string(),
    }
}

fn num_or_zero(value: Option<&Value>) -> i64 {
    let Some(v) = value else { return 0 };
    if !js_truthy(v) {
        return 0;
    }
    js_number(v).map(|n| n as i64).unwrap_or(0)
}

fn resolve_name(dir: &Path, start_local: &str, note: &str, slug: &str, now: i64) -> (String, PathBuf) {
    let parts: Vec<&str> = [start_local, note, slug]
        .into_iter()
        .filter(|p| !p.is_empty())
        .collect();
    let base = format!("{REC_PREFIX}{}", parts.join("-"));
    let mut name = format!("{base}.ndjson");
    let mut file = dir.join(&name);
    if !file.exists() {
        return (name, file);
    }
    for i in 1..1000 {
        name = format!("{base}-{i:02}.ndjson");
        file = dir.join(&name);
        if !file.exists() {
            return (name, file);
        }
    }
    name = format!("{base}-{now}.ndjson");
    file = dir.join(&name);
    (name, file)
}

fn recover_part_stats(part_file: &Path) -> Option<(u64, Vec<(String, u64)>)> {
    let meta = fs::metadata(part_file).ok()?;
    let size = meta.len();
    if size == 0 || size > PART_SCAN_MAX {
        return None;
    }
    let bytes = fs::read(part_file).ok()?;
    let text = String::from_utf8_lossy(&bytes);
    let mut counts: Vec<(String, u64)> = Vec::new();
    let mut lines = 0u64;
    for line in text.split('\n') {
        if line.trim().is_empty() {
            continue;
        }
        lines += 1;
        if let Ok(v) = serde_json::from_str::<Value>(line) {
            let nm = extract_nm(&v);
            if !nm.is_empty() {
                bump_count(&mut counts, &nm);
            }
        }
    }
    Some((lines, counts))
}

fn entry_sid(entry: &Value) -> String {
    if let Some(session) = entry.get("session") {
        if js_truthy(session) {
            return js_value_to_string(session);
        }
    }
    let sid = entry
        .get("sessionId")
        .map(js_value_to_string)
        .unwrap_or_default();
    sid.split('#').next().unwrap_or("").to_string()
}

fn resume_session(
    inner: &mut Inner,
    session_id: &str,
    uid: &str,
    uid_seg: &str,
    dir: &Path,
    seg_ts: i64,
    now: i64,
) -> Option<Session> {
    let mut part_file = dir.join(format!(
        "{REC_PREFIX}{}-{}.part.ndjson",
        fmt_local(seg_ts),
        session_id
    ));
    if !part_file.exists() {
        let suffix = format!("-{session_id}.part.ndjson");
        let mut best: Option<(u128, PathBuf)> = None;
        if let Ok(rd) = fs::read_dir(dir) {
            for ent in rd.flatten() {
                let name = ent.file_name().to_string_lossy().to_string();
                if !name.starts_with(REC_PREFIX) || !name.ends_with(&suffix) {
                    continue;
                }
                let at = ent
                    .metadata()
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_micros())
                    .unwrap_or(0);
                if best.as_ref().map(|(b, _)| at > *b).unwrap_or(true) {
                    best = Some((at, ent.path()));
                }
            }
        }
        if let Some((_, p)) = best {
            part_file = p;
        }
    }
    if part_file.exists() {
        let basename = part_file
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        let capture = basename.strip_prefix(REC_PREFIX).and_then(|rest| {
            let bytes = rest.as_bytes();
            if bytes.len() < 15 || bytes[8] != b'T' {
                return None;
            }
            let ok = bytes[..15]
                .iter()
                .enumerate()
                .all(|(i, b)| if i == 8 { true } else { b.is_ascii_digit() });
            if ok {
                Some(rest[..15].to_string())
            } else {
                None
            }
        });
        let parsed = capture.as_deref().map(parse_local).unwrap_or(0);
        let seg_start = if parsed != 0 { parsed } else { seg_ts };
        let local = capture
            .clone()
            .unwrap_or_else(|| fmt_local(seg_start));
        inner.load_index(uid, dir);
        let (mut seg, mut max_seg) = (-1i64, -1i64);
        if let Some(idx) = inner.indexes.get(uid) {
            for e in idx.values() {
                if e.get("sessionId").and_then(Value::as_str).unwrap_or("").is_empty() {
                    continue;
                }
                if entry_sid(e) != session_id {
                    continue;
                }
                let es = num_or_zero(e.get("seg"));
                max_seg = max_seg.max(es);
                let start_raw = e.get("start");
                if start_raw.map(js_truthy).unwrap_or(false) {
                    if let Some(n) = start_raw.and_then(js_number) {
                        if fmt_local(n as i64) == local {
                            seg = es;
                        }
                    }
                }
            }
        }
        if seg < 0 {
            seg = max_seg + 1;
        }
        let mut s = new_session(
            session_id.to_string(),
            uid.to_string(),
            uid_seg.to_string(),
            dir.to_path_buf(),
            seg_start,
            now,
        );
        reset_segment(&mut s, seg, seg_start, None, now);
        s.part_file = part_file.clone();
        if let Some((lines, counts)) = recover_part_stats(&part_file) {
            s.seg_lines = lines;
            s.seg_counts = counts;
        }
        return Some(s);
    }

    inner.load_index(uid, dir);
    let mut last: Option<Value> = None;
    if let Some(idx) = inner.indexes.get(uid) {
        for e in idx.values() {
            if e.get("sessionId").and_then(Value::as_str).unwrap_or("").is_empty() {
                continue;
            }
            if entry_sid(e) != session_id {
                continue;
            }
            let es = num_or_zero(e.get("seg"));
            let replace = match &last {
                None => true,
                Some(prev) => es >= num_or_zero(prev.get("seg")),
            };
            if replace {
                last = Some(e.clone());
            }
        }
    }
    let last = last?;
    let end = num_or_zero(last.get("end"));
    if end == 0 || now - end > inner.resume_window_ms {
        return None;
    }
    let rel = last
        .get("file")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if rel.is_empty() {
        return None;
    }
    let rel_path = rel.replace('/', std::path::MAIN_SEPARATOR_STR);
    let abs = if Path::new(&rel_path).is_absolute() {
        PathBuf::from(&rel_path)
    } else {
        inner.out_dir.join(&rel_path)
    };
    if !abs.exists() {
        return None;
    }
    let dir_actual = abs.parent()?.to_path_buf();
    let uid_seg_actual = dir_actual
        .file_name()
        .map(|s| s.to_string_lossy().to_string())?;
    let seg_name = abs.file_name()?.to_string_lossy().to_string();
    let seg = num_or_zero(last.get("seg"));
    let start = num_or_zero(last.get("start"));
    let start = if start != 0 { start } else { seg_ts };
    let mut s = new_session(
        session_id.to_string(),
        uid.to_string(),
        uid_seg_actual,
        dir_actual,
        seg_ts,
        now,
    );
    reset_segment(&mut s, seg, start, Some(seg_name), now);
    s.seg_lines = num_or_zero(last.get("lines")).max(0) as u64;
    if let Some(Value::Array(top)) = last.get("top") {
        for pair in top {
            if let Value::Array(items) = pair {
                if items.len() >= 2 {
                    let name = js_value_to_string(&items[0]);
                    let count = js_number(&items[1]).map(|n| n.max(0.0) as u64).unwrap_or(0);
                    if !name.is_empty() && count > 0 {
                        set_count(&mut s.seg_counts, &name, count);
                    }
                }
            }
        }
    }
    s.seg_slug = last
        .get("slug")
        .map(js_value_to_string)
        .filter(|_| last.get("slug").map(js_truthy).unwrap_or(false))
        .unwrap_or_default();
    s.note = last
        .get("note")
        .map(js_value_to_string)
        .filter(|_| last.get("note").map(js_truthy).unwrap_or(false))
        .unwrap_or_default();
    Some(s)
}

fn finalize_segment(inner: &mut Inner, s: &mut Session, now: i64) -> bool {
    if s.seg_name.is_none() {
        s.seg_slug = if s.note.is_empty() {
            derive_slug(&s.seg_counts)
        } else {
            String::new()
        };
        let (name, file) = resolve_name(&s.dir, &s.seg_start_local, &s.note, &s.seg_slug, now);
        if s.part_file.exists() {
            if let Err(e) = fs::rename(&s.part_file, &file) {
                eprintln!("[dashcam] finalize rename fail {}: {e}", s.session_id);
                inner.push_event("error", format!("定稿改名失败：{e}"));
                return false;
            }
        } else {
            eprintln!("[dashcam] finalize: part missing {}", s.part_file.display());
        }
        s.seg_name = Some(name);
    }
    let end = if s.seg_last_seen != 0 {
        s.seg_last_seen
    } else {
        s.last_seen
    };
    let mut top: Vec<(String, u64)> = s.seg_counts.clone();
    top.sort_by(|a, b| b.1.cmp(&a.1));
    top.truncate(12);
    let seg_name = s.seg_name.clone().unwrap_or_default();
    let entry = IndexEntry {
        file: format!("{REC_SUB}/{}/{}", s.uid_seg, seg_name),
        uid: s.uid.clone(),
        session_id: s.entry_key.clone(),
        session: s.session_id.clone(),
        seg: s.seg,
        start: s.seg_start,
        end,
        dur_ms: (end - s.seg_start).max(0),
        lines: s.seg_lines,
        slug: s.seg_slug.clone(),
        note: s.note.clone(),
        finalized: true,
        top,
        log_ref: if !s.uid_seg.is_empty() {
            Some(LogRef {
                dir: format!("{LOG_SUB}/{}", s.uid_seg),
                from: s.seg_start,
                to: end,
            })
        } else {
            None
        },
    };
    let value = serde_json::to_value(&entry).unwrap_or_else(|_| json!({}));
    inner.load_index(&s.uid, &s.dir);
    if let Some(idx) = inner.indexes.get_mut(&s.uid) {
        idx.insert(s.entry_key.clone(), value);
    }
    inner.write_index(&s.uid, &s.dir);
    let label = if !s.note.is_empty() {
        s.note.clone()
    } else {
        seg_name
    };
    inner.push_event(
        "info",
        format!("录制已定稿：{}（{} 条）", label, s.seg_lines),
    );
    true
}

fn roll_segment(inner: &mut Inner, s: &mut Session, ts: i64, now: i64) -> bool {
    if !finalize_segment(inner, s, now) {
        return false;
    }
    let seg = s.seg + 1;
    reset_segment(s, seg, ts, None, now);
    if let Err(e) = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&s.part_file)
    {
        eprintln!("[dashcam] roll touch fail {}: {e}", s.part_file.display());
    }
    true
}

fn flush_buf(s: &Session, buf: &mut Vec<String>) {
    if buf.is_empty() {
        return;
    }
    let mut body = buf.join("\n");
    body.push('\n');
    if let Err(e) = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&s.part_file)
        .and_then(|mut f| f.write_all(body.as_bytes()))
    {
        eprintln!("[dashcam] ingest append fail {}: {e}", s.part_file.display());
    }
    buf.clear();
}

struct LineInfo {
    line: String,
    ts: i64,
    nm: String,
}

fn ingest_inner(inner: &mut Inner, headers: &IngestHeaders, ndjson: &str) -> Result<(), String> {
    let now = inner.clock.now();
    inner.stats.ingest_batches += 1;
    inner.stats.ingest_bytes += ndjson.len() as u64;
    inner.stats.last_ingest = now;

    let session_raw = sanitize(headers.session.as_deref().unwrap_or(""), 120);
    let session_id = if session_raw.is_empty() {
        format!("anon-{now}")
    } else {
        session_raw
    };
    let uid = headers.uid.clone().unwrap_or_default();
    let note_raw = decode_note(headers.note.as_deref());
    let start_hdr = headers
        .start
        .as_deref()
        .and_then(|s| crate::util::parse_js_number_str(s))
        .unwrap_or(f64::NAN);
    let start = if start_hdr.is_finite() && start_hdr > 0.0 {
        start_hdr as i64
    } else {
        now
    };

    let redacted = redact_json_text(ndjson);
    let text = redacted.trim().to_string();
    let mut parsed: Vec<LineInfo> = Vec::new();
    let mut first_ts = 0i64;
    if !text.is_empty() {
        for line in text.split('\n') {
            if line.trim().is_empty() {
                continue;
            }
            let value = serde_json::from_str::<Value>(line).ok();
            let ts = value.as_ref().map(|v| valid_ts_field(v.get("ts"))).unwrap_or(0);
            let nm = value.as_ref().map(extract_nm).unwrap_or_default();
            if first_ts == 0 && ts != 0 {
                first_ts = ts;
            }
            parsed.push(LineInfo {
                line: line.to_string(),
                ts,
                nm,
            });
        }
    }

    let existing_pos = inner.active.iter().position(|s| s.session_id == session_id);
    let mut s = if let Some(pos) = existing_pos {
        inner.active.remove(pos)
    } else {
        let uid_seg_raw = sanitize(&uid, 60);
        let uid_seg = if uid_seg_raw.is_empty() {
            "anon".to_string()
        } else {
            uid_seg_raw
        };
        let dir = inner.out_dir.join(REC_SUB).join(&uid_seg);
        fs::create_dir_all(&dir).map_err(|e| format!("创建录制目录失败: {e}"))?;
        let seg_ts = if first_ts != 0 && day_key(first_ts) != day_key(start) {
            first_ts
        } else {
            start
        };
        match resume_session(inner, &session_id, &uid, &uid_seg, &dir, seg_ts, now) {
            Some(s) => s,
            None => {
                let mut s = new_session(session_id.clone(), uid.clone(), uid_seg, dir, start, now);
                reset_segment(&mut s, 0, seg_ts, None, now);
                OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(&s.part_file)
                    .map_err(|e| format!("创建分段文件失败: {e}"))?;
                s
            }
        }
    };
    if !note_raw.is_empty() {
        s.note = sanitize_note(&note_raw);
    }

    let mut buf: Vec<String> = Vec::new();
    for p in parsed {
        if p.ts != 0 && day_key(p.ts) != s.seg_day {
            flush_buf(&s, &mut buf);
            roll_segment(inner, &mut s, p.ts, now);
        }
        buf.push(p.line);
        s.seg_lines += 1;
        if !p.nm.is_empty() {
            bump_count(&mut s.seg_counts, &p.nm);
        }
    }
    flush_buf(&s, &mut buf);
    s.last_seen = now;
    s.seg_last_seen = now;

    if headers.done.as_deref() == Some("1") {
        if !finalize_segment(inner, &mut s, now) {
            inner.active.push(s);
        }
    } else {
        inner.active.push(s);
    }
    Ok(())
}

fn parse_log_seq(name: &str, day: &str) -> Option<u32> {
    let prefix = format!("{LOG_PREFIX}{day}-");
    let rest = name.strip_prefix(&prefix)?;
    let digits = rest.strip_suffix(".ndjson")?;
    if digits.len() != 2 || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    digits.parse::<u32>().ok()
}

fn ingest_log_inner(inner: &mut Inner, uid_header: Option<&str>, ndjson: &str) -> Result<(), String> {
    let now = inner.clock.now();
    inner.stats.log_batches += 1;
    inner.stats.log_bytes += ndjson.len() as u64;
    inner.stats.last_log = now;

    let uid_raw = sanitize(uid_header.unwrap_or(""), 60);
    let uid = if uid_raw.is_empty() {
        "anon".to_string()
    } else {
        uid_raw
    };
    let dir = inner.out_dir.join(LOG_SUB).join(&uid);
    let redacted = redact_json_text(ndjson);
    let text = redacted.trim().to_string();
    if text.is_empty() {
        return Ok(());
    }
    fs::create_dir_all(&dir).map_err(|e| format!("创建日志目录失败: {e}"))?;

    let mut groups: Vec<(String, Vec<String>)> = Vec::new();
    for line in text.split('\n') {
        if line.trim().is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let ts = value
            .get("ts")
            .and_then(js_number)
            .map(valid_ts_number)
            .filter(|t| *t != 0)
            .unwrap_or(now);
        let day = day_key(ts);
        if let Some((_, lines)) = groups.iter_mut().find(|(d, _)| *d == day) {
            lines.push(line.to_string());
        } else {
            groups.push((day, vec![line.to_string()]));
        }
    }
    for (day, lines) in groups {
        let mut file = dir.join(format!("{LOG_PREFIX}{day}.ndjson"));
        let mut max_seg: Option<u32> = None;
        if let Ok(rd) = fs::read_dir(&dir) {
            for ent in rd.flatten() {
                let name = ent.file_name().to_string_lossy().to_string();
                if let Some(seq) = parse_log_seq(&name, &day) {
                    max_seg = Some(max_seg.map(|m| m.max(seq)).unwrap_or(seq));
                }
            }
        }
        match max_seg {
            None => {
                let base = dir.join(format!("{LOG_PREFIX}{day}.ndjson"));
                let over = fs::metadata(&base)
                    .map(|m| m.len() > inner.log_max_seg)
                    .unwrap_or(false);
                if base.exists() && over {
                    file = dir.join(format!("{LOG_PREFIX}{day}-01.ndjson"));
                }
            }
            Some(max_seg) => {
                let top = dir.join(format!("{LOG_PREFIX}{day}-{max_seg:02}.ndjson"));
                let over = fs::metadata(&top)
                    .map(|m| m.len() > inner.log_max_seg)
                    .unwrap_or(false);
                if top.exists() && over && max_seg < 99 {
                    file = dir.join(format!("{LOG_PREFIX}{day}-{:02}.ndjson", max_seg + 1));
                } else {
                    file = top;
                }
            }
        }
        let mut body = lines.join("\n");
        body.push('\n');
        if let Err(e) = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&file)
            .and_then(|mut f| f.write_all(body.as_bytes()))
        {
            eprintln!("[dashcam] log append fail {}: {e}", file.display());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{Local, TimeZone};
    use std::sync::atomic::{AtomicI64, Ordering};

    fn local_ms(y: i32, mo: u32, d: u32, h: u32, mi: u32, s: u32) -> i64 {
        Local
            .with_ymd_and_hms(y, mo, d, h, mi, s)
            .single()
            .expect("valid local time")
            .timestamp_millis()
    }

    fn store_with_clock(out: &Path, log_max_seg: u64, clock_ms: Arc<AtomicI64>) -> Arc<Store> {
        let mut config = StoreConfig::new(out.to_path_buf(), log_max_seg);
        config.clock = Clock::from_fn(move || clock_ms.load(Ordering::SeqCst));
        Store::new(config).expect("store")
    }

    fn headers(
        session: &str,
        uid: &str,
        start: &str,
        note: Option<&str>,
        done: Option<&str>,
    ) -> IngestHeaders {
        IngestHeaders {
            session: Some(session.to_string()),
            uid: Some(uid.to_string()),
            start: Some(start.to_string()),
            note: note.map(str::to_string),
            done: done.map(str::to_string),
        }
    }

    fn read_index(out: &Path, uid: &str) -> Vec<Value> {
        let path = out.join(REC_SUB).join(uid).join(INDEX_NAME);
        let text = fs::read_to_string(&path).unwrap_or_default();
        text.lines()
            .filter(|l| !l.trim().is_empty())
            .map(|l| serde_json::from_str::<Value>(l).unwrap())
            .collect()
    }

    fn part_files(dir: &Path) -> Vec<String> {
        fs::read_dir(dir)
            .map(|rd| {
                rd.flatten()
                    .map(|e| e.file_name().to_string_lossy().to_string())
                    .filter(|n| n.ends_with(".part.ndjson"))
                    .collect()
            })
            .unwrap_or_default()
    }

    #[test]
    fn ingest_finalizes_with_note_redaction_and_index_fields() {
        let dir = tempfile::tempdir().unwrap();
        let out = dir.path().join("data");
        let t0 = local_ms(2026, 6, 15, 10, 0, 0);
        let clock = Arc::new(AtomicI64::new(t0 + 3000));
        let store = store_with_clock(&out, 1024 * 1024, clock);
        let lines = format!(
            "{}\n{}\n{}\n",
            json!({"ts": t0, "name": "GET_BETA", "payload": {"serverInfoToken": "SECRET-A"}}),
            json!({"ts": t0 + 1000, "name": "GET_ALPHA", "raw": "token=abcdefghijklmnopqrstuvwxyz"}),
            json!({"ts": t0 + 2000, "name": "GET_BETA"}),
        );
        let h = headers("sess-1", "u42", &t0.to_string(), Some("run%20one"), Some("1"));
        store.ingest(&h, &lines).unwrap();

        let snap = store.snapshot();
        assert!(snap.sessions.is_empty());
        assert_eq!(snap.stats.ingest_batches, 1);
        assert_eq!(snap.stats.ingest_bytes, lines.len() as u64);
        assert!(snap.events.iter().any(|e| e.text.contains("录制已定稿")));

        let file = out
            .join(REC_SUB)
            .join("u42")
            .join("dashcam-rec-20260615T100000-run one.ndjson");
        assert!(file.exists());
        let content = fs::read_to_string(&file).unwrap();
        assert!(!content.contains("SECRET-A"));
        assert!(content.contains(r#""serverInfoToken":"***""#));
        assert!(!content.contains("abcdefghijklmnopqrstuvwxyz"));
        assert!(content.contains("token=***"));
        assert!(part_files(file.parent().unwrap()).is_empty());

        let rows = read_index(&out, "u42");
        assert_eq!(rows.len(), 1);
        let r = &rows[0];
        assert_eq!(r["file"], "rec/u42/dashcam-rec-20260615T100000-run one.ndjson");
        assert_eq!(r["uid"], "u42");
        assert_eq!(r["sessionId"], "sess-1");
        assert_eq!(r["session"], "sess-1");
        assert_eq!(r["seg"], 0);
        assert_eq!(r["start"], t0);
        assert_eq!(r["end"], t0 + 3000);
        assert_eq!(r["durMs"], 3000);
        assert_eq!(r["lines"], 3);
        assert_eq!(r["slug"], "");
        assert_eq!(r["note"], "run one");
        assert_eq!(r["finalized"], true);
        assert_eq!(r["top"], json!([["GET_BETA", 2], ["GET_ALPHA", 1]]));
        assert_eq!(
            r["logRef"],
            json!({"dir": "log/u42", "from": t0, "to": t0 + 3000})
        );
    }

    #[test]
    fn auto_slug_and_resolve_name_collision() {
        let dir = tempfile::tempdir().unwrap();
        let out = dir.path().join("data");
        let t0 = local_ms(2026, 6, 15, 11, 0, 0);
        let clock = Arc::new(AtomicI64::new(t0 + 5000));
        let store = store_with_clock(&out, 1024 * 1024, clock);
        let lines = format!(
            "{}\n{}\n{}\n{}\n{}\n{}\n{}\n",
            json!({"ts": t0, "name": "PING"}),
            json!({"ts": t0, "name": "GET_ALPHA"}),
            json!({"ts": t0, "name": "GET_ALPHA"}),
            json!({"ts": t0, "name": "GET_ALPHA"}),
            json!({"ts": t0 + 100, "name": "GET_BETA"}),
            json!({"ts": t0 + 100, "name": "GET_BETA"}),
            json!({"ts": t0 + 200, "dir": "GET_GAMMA", "cmd": "GET_GAMMA"}),
        );
        let h = headers("sess-2", "u7", &t0.to_string(), None, Some("1"));
        store.ingest(&h, &lines).unwrap();

        let file = out
            .join(REC_SUB)
            .join("u7")
            .join("dashcam-rec-20260615T110000-alpha+beta.ndjson");
        assert!(file.exists());
        let rows = read_index(&out, "u7");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["slug"], "alpha+beta");
        assert_eq!(rows[0]["lines"], 7);
        assert_eq!(
            rows[0]["top"],
            json!([
                ["GET_ALPHA", 3],
                ["GET_BETA", 2],
                ["PING", 1],
                ["GET_GAMMA:GET_GAMMA", 1]
            ])
        );

        let rec_dir = out.join(REC_SUB).join("u7");
        let first = resolve_name(&rec_dir, "20260615T120000", "", "alpha+beta", 123);
        assert_eq!(first.0, "dashcam-rec-20260615T120000-alpha+beta.ndjson");
        fs::write(&first.1, b"").unwrap();
        let second = resolve_name(&rec_dir, "20260615T120000", "", "alpha+beta", 123);
        assert_eq!(second.0, "dashcam-rec-20260615T120000-alpha+beta-01.ndjson");
        fs::write(&second.1, b"").unwrap();
        let third = resolve_name(&rec_dir, "20260615T120000", "", "alpha+beta", 123);
        assert_eq!(third.0, "dashcam-rec-20260615T120000-alpha+beta-02.ndjson");
    }

    #[test]
    fn cross_day_roll_finalizes_segments_in_index_order() {
        let dir = tempfile::tempdir().unwrap();
        let out = dir.path().join("data");
        let d1 = local_ms(2026, 6, 15, 23, 59, 50);
        let d2 = local_ms(2026, 6, 16, 0, 0, 5);
        let clock = Arc::new(AtomicI64::new(d2 + 2000));
        let store = store_with_clock(&out, 1024 * 1024, clock.clone());
        let batch1 = format!(
            "{}\n{}\n",
            json!({"ts": d1 + 500, "name": "GET_DAYONE"}),
            json!({"ts": d2, "name": "GET_DAYTWO"}),
        );
        let h = headers("sess-roll", "u9", &d1.to_string(), None, None);
        store.ingest(&h, &batch1).unwrap();

        let rec_dir = out.join(REC_SUB).join("u9");
        assert!(rec_dir
            .join("dashcam-rec-20260616T000005-sess-roll.part.ndjson")
            .exists());
        let snap = store.snapshot();
        assert_eq!(snap.sessions.len(), 1);
        assert_eq!(snap.sessions[0].seg, 1);
        assert_eq!(snap.sessions[0].lines, 1);
        assert_eq!(snap.sessions[0].start, d2);
        let rows = read_index(&out, "u9");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["sessionId"], "sess-roll");
        assert_eq!(rows[0]["seg"], 0);
        assert_eq!(rows[0]["lines"], 1);
        assert_eq!(rows[0]["slug"], "dayone");
        assert_eq!(
            rows[0]["file"],
            "rec/u9/dashcam-rec-20260615T235950-dayone.ndjson"
        );

        clock.store(d2 + 5000, Ordering::SeqCst);
        let batch2 = format!("{}\n", json!({"ts": d2 + 1000, "name": "GET_DAYTWO"}));
        let h2 = headers("sess-roll", "u9", &d1.to_string(), None, Some("1"));
        store.ingest(&h2, &batch2).unwrap();

        assert!(part_files(&rec_dir).is_empty());
        let rows = read_index(&out, "u9");
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["sessionId"], "sess-roll");
        assert_eq!(rows[0]["file"], "rec/u9/dashcam-rec-20260615T235950-dayone.ndjson");
        assert_eq!(rows[0]["start"], d1);
        assert_eq!(rows[0]["end"], d2 + 2000);
        assert_eq!(rows[0]["durMs"], d2 + 2000 - d1);
        assert_eq!(rows[1]["sessionId"], "sess-roll#1");
        assert_eq!(rows[1]["session"], "sess-roll");
        assert_eq!(rows[1]["seg"], 1);
        assert_eq!(rows[1]["file"], "rec/u9/dashcam-rec-20260616T000005-daytwo.ndjson");
        assert_eq!(rows[1]["start"], d2);
        assert_eq!(rows[1]["end"], d2 + 5000);
        assert_eq!(rows[1]["durMs"], 5000);
        assert_eq!(rows[1]["lines"], 2);
        assert_eq!(rows[1]["slug"], "daytwo");
        assert_eq!(rows[1]["top"], json!([["GET_DAYTWO", 2]]));
        assert!(rec_dir.join("dashcam-rec-20260615T235950-dayone.ndjson").exists());
        assert!(rec_dir.join("dashcam-rec-20260616T000005-daytwo.ndjson").exists());
        assert!(store.snapshot().sessions.is_empty());
    }

    #[test]
    fn idle_sweep_and_close_all_finalize() {
        let dir = tempfile::tempdir().unwrap();
        let out = dir.path().join("data");
        let t0 = local_ms(2026, 6, 15, 12, 0, 0);
        let clock = Arc::new(AtomicI64::new(t0));
        let store = store_with_clock(&out, 1024 * 1024, clock.clone());
        let h1 = headers("s1", "u1", &t0.to_string(), None, None);
        store
            .ingest(&h1, &format!("{}\n", json!({"ts": t0, "name": "GET_ONE"})))
            .unwrap();

        clock.store(t0 + IDLE_FINALIZE_MS, Ordering::SeqCst);
        assert_eq!(store.sweep_expired(), 0);
        clock.store(t0 + IDLE_FINALIZE_MS + 1, Ordering::SeqCst);
        assert_eq!(store.sweep_expired(), 1);
        assert!(store.snapshot().sessions.is_empty());
        let rows = read_index(&out, "u1");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["sessionId"], "s1");
        assert_eq!(rows[0]["end"], t0);

        let h2 = headers("s2", "u1", &t0.to_string(), None, None);
        store
            .ingest(&h2, &format!("{}\n", json!({"ts": t0, "name": "GET_TWO"})))
            .unwrap();
        assert_eq!(store.snapshot().sessions.len(), 1);
        assert_eq!(store.close_all(), 1);
        assert!(store.snapshot().sessions.is_empty());
        let rows = read_index(&out, "u1");
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[1]["sessionId"], "s2");
        assert!(part_files(&out.join(REC_SUB).join("u1")).is_empty());
    }

    #[test]
    fn restart_recovers_part_stats_and_finalized_resume_window() {
        let dir = tempfile::tempdir().unwrap();
        let out = dir.path().join("data");
        let t0 = local_ms(2026, 6, 15, 13, 0, 0);
        let clock1 = Arc::new(AtomicI64::new(t0 + 1000));
        let store1 = store_with_clock(&out, 1024 * 1024, clock1);
        let h = headers("sR", "uR", &t0.to_string(), None, None);
        let batch1 = format!(
            "{}\n{}\n",
            json!({"ts": t0, "name": "GET_ALPHA"}),
            json!({"ts": t0 + 100, "name": "GET_ALPHA"}),
        );
        store1.ingest(&h, &batch1).unwrap();
        drop(store1);

        let rec_dir = out.join(REC_SUB).join("uR");
        assert!(rec_dir.join("dashcam-rec-20260615T130000-sR.part.ndjson").exists());

        let clock2 = Arc::new(AtomicI64::new(t0 + 3000));
        let store2 = store_with_clock(&out, 1024 * 1024, clock2.clone());
        let h2 = headers("sR", "uR", &t0.to_string(), None, Some("1"));
        let batch2 = format!("{}\n", json!({"ts": t0 + 2000, "name": "GET_BETA"}));
        store2.ingest(&h2, &batch2).unwrap();

        assert!(part_files(&rec_dir).is_empty());
        let rows = read_index(&out, "uR");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["sessionId"], "sR");
        assert_eq!(rows[0]["lines"], 3);
        assert_eq!(rows[0]["slug"], "alpha+beta");
        assert_eq!(
            rows[0]["file"],
            "rec/uR/dashcam-rec-20260615T130000-alpha+beta.ndjson"
        );
        assert_eq!(
            rows[0]["top"],
            json!([["GET_ALPHA", 2], ["GET_BETA", 1]])
        );
        let final_file = rec_dir.join("dashcam-rec-20260615T130000-alpha+beta.ndjson");
        assert_eq!(fs::read_to_string(&final_file).unwrap().lines().count(), 3);

        clock2.store(t0 + 63_000, Ordering::SeqCst);
        let h3 = headers("sR", "uR", &t0.to_string(), None, Some("1"));
        let batch3 = format!("{}\n", json!({"ts": t0 + 4000, "name": "GET_GAMMA"}));
        store2.ingest(&h3, &batch3).unwrap();

        let rows = read_index(&out, "uR");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["sessionId"], "sR");
        assert_eq!(rows[0]["lines"], 4);
        assert_eq!(rows[0]["slug"], "alpha+beta");
        assert_eq!(rows[0]["end"], t0 + 63_000);
        assert_eq!(
            rows[0]["top"],
            json!([["GET_ALPHA", 2], ["GET_BETA", 1], ["GET_GAMMA", 1]])
        );
        assert_eq!(
            rows[0]["file"],
            "rec/uR/dashcam-rec-20260615T130000-alpha+beta.ndjson"
        );
        assert!(!rec_dir.join("dashcam-rec-20260615T130000-gamma.ndjson").exists());
        let content = fs::read_to_string(&final_file).unwrap();
        assert_eq!(content.lines().count(), 4);
        assert!(content.contains("GET_GAMMA"));
    }

    #[test]
    fn log_groups_by_day_redacts_and_sanitizes_uid() {
        let dir = tempfile::tempdir().unwrap();
        let out = dir.path().join("data");
        let t0 = local_ms(2026, 6, 15, 12, 0, 0);
        let day2 = local_ms(2026, 6, 16, 12, 0, 0);
        let store = store_with_clock(&out, 1024 * 1024, Arc::new(AtomicI64::new(t0)));
        let batch = format!(
            "{}\nnot json\n{}\n{}\n",
            json!({"ts": t0 + 1000, "msg": "a", "serverInfoToken": "SECRET"}),
            json!({"msg": "no-ts"}),
            json!({"ts": day2 + 1000, "msg": "day2"}),
        );
        store.ingest_log(Some("../evil uid"), &batch).unwrap();

        let uid_dir = out.join(LOG_SUB).join("evil_uid");
        let c1 = fs::read_to_string(uid_dir.join("dashcam-log-20260615.ndjson")).unwrap();
        let c2 = fs::read_to_string(uid_dir.join("dashcam-log-20260616.ndjson")).unwrap();
        assert_eq!(c1.lines().count(), 2);
        assert!(!c1.contains("SECRET"));
        assert!(c1.contains(r#""serverInfoToken":"***""#));
        assert!(c1.contains("no-ts"));
        assert!(!c1.contains("not json"));
        assert_eq!(c2.lines().count(), 1);
        assert!(c2.contains("day2"));
        let snap = store.snapshot();
        assert_eq!(snap.stats.log_batches, 1);
        assert_eq!(snap.stats.log_bytes, batch.len() as u64);
    }

    #[test]
    fn log_rotates_after_segment_exceeds_limit() {
        let dir = tempfile::tempdir().unwrap();
        let out = dir.path().join("data");
        let t0 = local_ms(2026, 6, 15, 12, 0, 0);
        let store = store_with_clock(&out, 50, Arc::new(AtomicI64::new(t0)));
        let line = json!({"ts": t0, "msg": "x".repeat(60)}).to_string();
        let batch = format!("{line}\n");
        for _ in 0..3 {
            store.ingest_log(Some("u1"), &batch).unwrap();
        }
        let uid_dir = out.join(LOG_SUB).join("u1");
        let base = uid_dir.join("dashcam-log-20260615.ndjson");
        let f01 = uid_dir.join("dashcam-log-20260615-01.ndjson");
        let f02 = uid_dir.join("dashcam-log-20260615-02.ndjson");
        for f in [&base, &f01, &f02] {
            assert!(f.exists(), "missing {}", f.display());
            assert_eq!(fs::read_to_string(f).unwrap(), batch);
            assert!(fs::metadata(f).unwrap().len() > 50);
        }
        assert!(!uid_dir.join("dashcam-log-20260615-03.ndjson").exists());
    }
}
