use chrono::{Datelike, Local, NaiveDate, TimeZone, Timelike};
use serde_json::Value;

use crate::util::{js_number, slice_utf16};

pub const NOISE_NAMES: &[&str] = &[
    "HEART",
    "NO_QUEUE_HEART",
    "PING",
    "GET_WORLD_INFO",
    "GET_MIX_TERRITORY_INFO",
    "GET_TERRITORY_INFO",
    "GET_MARCH_TIME",
    "GET_BEHEMOTH_WORLD_INFO",
    "GET_PLAYER_POINT",
];
const NAME_PREFIXES: &[&str] = &["GET_", "REQ_", "CMD_", "C2S_", "SEND_"];

pub fn sanitize(raw: &str, max: usize) -> String {
    let max = if max == 0 { 120 } else { max };
    let no_dots = raw.replace("..", "_");
    let mut out = String::with_capacity(no_dots.len());
    let mut run = String::new();
    let flush = |run: &mut String, out: &mut String| {
        if run.is_empty() {
            return;
        }
        if run.contains(' ') || run == "_" {
            out.push('_');
        }
        run.clear();
    };
    for ch in no_dots.chars() {
        let allowed = ch.is_ascii_alphanumeric() || matches!(ch, '_' | '.' | '-');
        if allowed {
            flush(&mut run, &mut out);
            out.push(ch);
        } else {
            run.push(ch);
        }
    }
    flush(&mut run, &mut out);
    let collapsed = {
        let mut c = String::with_capacity(out.len());
        let mut prev_underscore = false;
        for ch in out.chars() {
            if ch == '_' {
                if !prev_underscore {
                    c.push('_');
                }
                prev_underscore = true;
            } else {
                prev_underscore = false;
                c.push(ch);
            }
        }
        c
    };
    let trimmed = collapsed.trim_matches(|c| c == '.' || c == '_');
    slice_utf16(trimmed, max)
}

pub fn fmt_local(ts_ms: i64) -> String {
    match Local.timestamp_millis_opt(ts_ms).earliest() {
        Some(dt) => format!(
            "{:04}{:02}{:02}T{:02}{:02}{:02}",
            dt.year(),
            dt.month(),
            dt.day(),
            dt.hour(),
            dt.minute(),
            dt.second()
        ),
        None => "19700101T000000".to_string(),
    }
}

pub fn day_key(ts_ms: i64) -> String {
    fmt_local(ts_ms).chars().take(8).collect()
}

pub fn parse_local(s: &str) -> i64 {
    let bytes = s.as_bytes();
    if bytes.len() != 15 || bytes[8] != b'T' || !bytes.iter().enumerate().all(|(i, b)| {
        if i == 8 {
            true
        } else {
            b.is_ascii_digit()
        }
    }) {
        return 0;
    }
    let num = |a: usize, b: usize| s[a..b].parse::<u32>().ok();
    let (Some(y), Some(mo), Some(d), Some(h), Some(mi), Some(sec)) = (
        num(0, 4),
        num(4, 6),
        num(6, 8),
        num(9, 11),
        num(11, 13),
        num(13, 15),
    ) else {
        return 0;
    };
    let Some(date) = NaiveDate::from_ymd_opt(y as i32, mo, d) else {
        return 0;
    };
    let Some(naive) = date.and_hms_opt(h, mi, sec) else {
        return 0;
    };
    Local
        .from_local_datetime(&naive)
        .earliest()
        .map(|dt| dt.timestamp_millis())
        .unwrap_or(0)
}

pub fn valid_ts_number(t: f64) -> i64 {
    if t.is_finite() && t > 978_307_200_000.0 && t < 4_102_444_800_000.0 {
        t as i64
    } else {
        0
    }
}

pub fn valid_ts_field(value: Option<&Value>) -> i64 {
    match value {
        Some(v) => js_number(v).map(valid_ts_number).unwrap_or(0),
        None => 0,
    }
}

pub fn slug_piece(name: &str) -> String {
    let stripped = NAME_PREFIXES
        .iter()
        .find_map(|p| name.strip_prefix(p))
        .unwrap_or(name);
    sanitize(&stripped.to_lowercase(), 24).replace('_', "-")
}

pub fn derive_slug(counts: &[(String, u64)]) -> String {
    let mut ranked: Vec<&(String, u64)> = counts
        .iter()
        .filter(|(name, _)| !name.is_empty() && !NOISE_NAMES.contains(&name.as_str()))
        .collect();
    ranked.sort_by(|a, b| b.1.cmp(&a.1));
    let mut pieces: Vec<String> = Vec::new();
    for (name, _) in ranked {
        let piece = slug_piece(name);
        if !piece.is_empty() && !pieces.contains(&piece) {
            pieces.push(piece);
        }
        if pieces.len() >= 2 {
            break;
        }
    }
    slice_utf16(&pieces.join("+"), 48)
}

pub fn decode_note(raw: Option<&str>) -> String {
    let Some(raw) = raw else {
        return String::new();
    };
    if raw.is_empty() {
        return String::new();
    }
    percent_decode(raw).unwrap_or_else(|| raw.to_string())
}

fn percent_decode(s: &str) -> Option<String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return None;
            }
            let hi = hex_val(bytes[i + 1])?;
            let lo = hex_val(bytes[i + 2])?;
            out.push((hi << 4) | lo);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

pub fn sanitize_note(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| !matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|') && !c.is_control())
        .collect();
    let no_dots = cleaned.replace("..", "_");
    let trimmed = no_dots.trim();
    slice_utf16(trimmed, 40)
}

pub fn seg_key(session_id: &str, seg: i64) -> String {
    if seg == 0 {
        session_id.to_string()
    } else {
        format!("{session_id}#{seg}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn local_ms(y: i32, mo: u32, d: u32, h: u32, mi: u32, s: u32) -> i64 {
        Local
            .with_ymd_and_hms(y, mo, d, h, mi, s)
            .single()
            .expect("valid local time")
            .timestamp_millis()
    }

    #[test]
    fn sanitize_strips_paths_and_collapses_separators() {
        assert_eq!(sanitize("../../etc/passwd", 120), "etcpasswd");
        assert_eq!(sanitize("a b", 120), "a_b");
        assert_eq!(sanitize("a@#b", 120), "ab");
        assert_eq!(sanitize("  hello  world  ", 120), "hello_world");
        assert_eq!(sanitize("foo\\bar", 120), "foobar");
        assert_eq!(sanitize("_.._", 120), "");
        assert_eq!(sanitize("abcdef", 3), "abc");
        assert_eq!(sanitize("", 120), "");
        let emoji = "a\u{1F600}bcd";
        assert_eq!(sanitize(emoji, 2), "ab");
    }

    #[test]
    fn slug_piece_and_derive_slug_skip_noise_and_dedup() {
        assert_eq!(slug_piece("GET_PLAYER_INFO"), "player-info");
        assert_eq!(slug_piece("REQ_FooBar"), "foobar");
        assert_eq!(slug_piece("HEART"), "heart");
        assert_eq!(slug_piece("GET_A B"), "a-b");
        let counts = vec![
            ("PING".to_string(), 50),
            ("GET_BETA".to_string(), 2),
            ("GET_ALPHA".to_string(), 5),
            ("GET_ALPHA2".to_string(), 3),
        ];
        assert_eq!(derive_slug(&counts), "alpha+alpha2");
        let dup = vec![
            ("GET_FOO".to_string(), 4),
            ("REQ_FOO".to_string(), 3),
            ("GET_BAR".to_string(), 2),
        ];
        assert_eq!(derive_slug(&dup), "foo+bar");
        assert_eq!(derive_slug(&[("PING".to_string(), 1)]), "");
    }

    #[test]
    fn decode_and_sanitize_note() {
        assert_eq!(decode_note(Some("hello%20world")), "hello world");
        assert_eq!(decode_note(Some("%E5%BD%95%E5%88%B6")), "录制");
        assert_eq!(decode_note(Some("bad%ZZ")), "bad%ZZ");
        assert_eq!(decode_note(Some("short%2")), "short%2");
        assert_eq!(decode_note(Some("bad%FF")), "bad%FF");
        assert_eq!(decode_note(Some("")), "");
        assert_eq!(decode_note(None), "");
        assert_eq!(sanitize_note("  a/b:c*d?e\"f<g>h|i\\j  "), "abcdefghij");
        assert_eq!(sanitize_note("a..b"), "a_b");
        assert_eq!(sanitize_note("a\u{0007}b"), "ab");
        assert_eq!(sanitize_note(&"x".repeat(60)), "x".repeat(40));
    }

    #[test]
    fn local_time_format_parse_and_day_key() {
        let ts = local_ms(2026, 6, 15, 10, 20, 30);
        let text = fmt_local(ts);
        assert_eq!(text, "20260615T102030");
        assert_eq!(parse_local(&text), ts);
        assert_eq!(parse_local("20260615T102030x"), 0);
        assert_eq!(parse_local("20261340T102030"), 0);
        assert_eq!(parse_local("not-a-time"), 0);
        assert_eq!(day_key(ts), "20260615");
    }

    #[test]
    fn valid_ts_gate_and_seg_key() {
        assert_eq!(valid_ts_number(978_307_200_000.0), 0);
        assert_eq!(valid_ts_number(1_800_000_000_000.0), 1_800_000_000_000);
        assert_eq!(valid_ts_number(4_102_444_800_000.0), 0);
        assert_eq!(valid_ts_number(f64::NAN), 0);
        assert_eq!(seg_key("s1", 0), "s1");
        assert_eq!(seg_key("s1", 2), "s1#2");
    }
}
