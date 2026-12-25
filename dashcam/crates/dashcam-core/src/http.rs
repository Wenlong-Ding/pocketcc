use std::io::Read;
use std::net::Ipv4Addr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use tiny_http::{Header, Request, Response, Server};

use crate::store::{IngestHeaders, Store, MAX_BODY, SWEEP_INTERVAL_MS};

const HOST: &str = "127.0.0.1";

/// 本机健康检查探测（CLI `status` 使用）。
pub fn probe_health(port: u16) -> Result<serde_json::Value, String> {
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_millis(800))
        .timeout_read(Duration::from_secs(2))
        .build();
    let url = format!("http://{HOST}:{port}/");
    let response = agent.get(&url).call().map_err(|e| e.to_string())?;
    let text = response.into_string().map_err(|e| e.to_string())?;
    serde_json::from_str(&text).map_err(|e| format!("健康检查返回非 JSON：{e}"))
}

pub struct Receiver {
    store: Arc<Store>,
    port: u16,
    stop: Arc<AtomicBool>,
    join: Option<JoinHandle<()>>,
}

impl Receiver {
    pub fn start(store: Arc<Store>, port: u16) -> Result<Self, String> {
        let server = Server::http((Ipv4Addr::LOCALHOST, port))
            .map_err(|e| format!("监听 {HOST}:{port} 失败：{e}"))?;
        let actual_port = server
            .server_addr()
            .to_ip()
            .map(|a| a.port())
            .unwrap_or(port);
        let stop = Arc::new(AtomicBool::new(false));
        let stop_thread = stop.clone();
        let store_thread = store.clone();
        let join = thread::Builder::new()
            .name("dashcam-http".to_string())
            .spawn(move || serve_loop(server, store_thread, stop_thread, actual_port))
            .map_err(|e| format!("启动接收线程失败：{e}"))?;
        Ok(Self {
            store,
            port: actual_port,
            stop,
            join: Some(join),
        })
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    pub fn store(&self) -> Arc<Store> {
        self.store.clone()
    }

    pub fn is_running(&self) -> bool {
        self.join
            .as_ref()
            .map(|j| !j.is_finished())
            .unwrap_or(false)
    }

    pub fn shutdown(&mut self) -> usize {
        if let Some(join) = self.join.take() {
            self.stop.store(true, Ordering::SeqCst);
            let _ = join.join();
        }
        self.store.close_all()
    }
}

impl Drop for Receiver {
    fn drop(&mut self) {
        if self.join.is_some() {
            let _ = self.shutdown();
        }
    }
}

fn serve_loop(server: Server, store: Arc<Store>, stop: Arc<AtomicBool>, port: u16) {
    let mut last_sweep = Instant::now();
    while !stop.load(Ordering::SeqCst) {
        match server.recv_timeout(Duration::from_millis(100)) {
            Ok(Some(request)) => handle_request(request, &store, port),
            Ok(None) => {}
            Err(e) => {
                eprintln!("[dashcam] accept error: {e}");
                thread::sleep(Duration::from_millis(50));
            }
        }
        if last_sweep.elapsed() >= Duration::from_millis(SWEEP_INTERVAL_MS) {
            store.sweep_expired();
            last_sweep = Instant::now();
        }
    }
}

fn header_value(request: &Request, name: &str) -> Option<String> {
    for h in request.headers() {
        if h.field.to_string().eq_ignore_ascii_case(name) {
            return Some(h.value.as_str().to_string());
        }
    }
    None
}

fn host_ok(host: &str) -> bool {
    let (h, port) = match host.split_once(':') {
        Some((h, p)) => (h, Some(p)),
        None => (host, None),
    };
    if h != "127.0.0.1" && h != "localhost" {
        return false;
    }
    match port {
        None => true,
        Some(p) => !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()),
    }
}

enum BodyError {
    TooLarge,
    Io(String),
}

fn read_body(request: &mut Request) -> Result<Vec<u8>, BodyError> {
    let mut buf = Vec::new();
    let mut limited = request.as_reader().take(MAX_BODY as u64 + 1);
    limited
        .read_to_end(&mut buf)
        .map_err(|e| BodyError::Io(e.to_string()))?;
    if buf.len() > MAX_BODY {
        return Err(BodyError::TooLarge);
    }
    Ok(buf)
}

fn drain_body(request: &mut Request) {
    let mut buf = [0u8; 8192];
    let mut limited = request.as_reader().take(MAX_BODY as u64 + 1);
    loop {
        match limited.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
    }
}

fn json_header() -> Header {
    Header::from_bytes("content-type", "application/json").unwrap()
}

fn respond_json(
    request: Request,
    status: u16,
    body: String,
    base_headers: &[Header],
    content_type: &'static str,
) {
    let mut response = Response::from_string(body).with_status_code(status);
    if !content_type.is_empty() {
        let ct = Header::from_bytes("content-type", content_type).unwrap();
        response = response.with_header(ct);
    } else {
        response = response.with_header(json_header());
    }
    for h in base_headers {
        response = response.with_header(h.clone());
    }
    let _ = request.respond(response);
}

fn handle_request(mut request: Request, store: &Arc<Store>, port: u16) {
    let origin = header_value(&request, "origin").unwrap_or_default();
    let host = header_value(&request, "host")
        .unwrap_or_default()
        .to_ascii_lowercase();
    let origin_ok = origin.is_empty() || origin.starts_with("chrome-extension://");
    if !host_ok(&host) || !origin_ok {
        drain_body(&mut request);
        respond_json(
            request,
            403,
            r#"{"ok":0,"error":"forbidden origin"}"#.to_string(),
            &[],
            "application/json; charset=utf-8",
        );
        return;
    }

    let mut base_headers: Vec<Header> = Vec::new();
    if !origin.is_empty() {
        if let Ok(h) = Header::from_bytes("Access-Control-Allow-Origin", origin.as_bytes()) {
            base_headers.push(h);
        }
        base_headers.push(Header::from_bytes("Vary", "Origin").unwrap());
    }
    base_headers.push(Header::from_bytes("Access-Control-Allow-Methods", "POST, GET, OPTIONS").unwrap());
    base_headers.push(
        Header::from_bytes(
            "Access-Control-Allow-Headers",
            "content-type, x-session, x-uid, x-start, x-note, x-done, x-run",
        )
        .unwrap(),
    );

    let method = request.method().as_str().to_ascii_uppercase();
    if method == "OPTIONS" {
        let mut response = Response::from_string("").with_status_code(204);
        for h in &base_headers {
            response = response.with_header(h.clone());
        }
        let _ = request.respond(response);
        return;
    }

    let url = request.url().split('?').next().unwrap_or("").to_string();

    if method == "GET" && (url == "/" || url == "/health") {
        let snap = store.snapshot();
        let body = serde_json::json!({
            "service": "dashcam",
            "out": snap.out_dir,
            "port": port,
            "activeSessions": snap.sessions.len(),
        });
        respond_json(
            request,
            200,
            body.to_string(),
            &base_headers,
            "application/json; charset=utf-8",
        );
        return;
    }

    if method == "POST" && url == "/ingest" {
        let body = match read_body(&mut request) {
            Ok(b) => b,
            Err(err) => {
                let msg = match err {
                    BodyError::TooLarge => "payload too large".to_string(),
                    BodyError::Io(m) => m,
                };
                store.push_event("error", format!("报文接收失败：{msg}"));
                eprintln!("[dashcam] ingest error: {msg}");
                respond_json(
                    request,
                    413,
                    serde_json::json!({"ok": 0, "error": msg}).to_string(),
                    &base_headers,
                    "application/json",
                );
                return;
            }
        };
        let text = String::from_utf8_lossy(&body).to_string();
        let headers = IngestHeaders {
            session: header_value(&request, "x-session"),
            uid: header_value(&request, "x-uid"),
            start: header_value(&request, "x-start"),
            note: header_value(&request, "x-note"),
            done: header_value(&request, "x-done"),
        };
        match store.ingest(&headers, &text) {
            Ok(()) => respond_json(
                request,
                200,
                r#"{"ok":1}"#.to_string(),
                &base_headers,
                "application/json",
            ),
            Err(msg) => {
                store.push_event("error", format!("报文落盘失败：{msg}"));
                eprintln!("[dashcam] ingest error: {msg}");
                respond_json(
                    request,
                    413,
                    serde_json::json!({"ok": 0, "error": msg}).to_string(),
                    &base_headers,
                    "application/json",
                );
            }
        }
        return;
    }

    if method == "POST" && url == "/log" {
        let body = match read_body(&mut request) {
            Ok(b) => b,
            Err(err) => {
                let (status, msg) = match err {
                    BodyError::TooLarge => (413u16, "payload too large".to_string()),
                    BodyError::Io(m) => (500u16, m),
                };
                store.push_event("error", format!("日志接收失败：{msg}"));
                eprintln!("[dashcam] log error: {msg}");
                respond_json(
                    request,
                    status,
                    serde_json::json!({"ok": 0, "error": msg}).to_string(),
                    &base_headers,
                    "application/json",
                );
                return;
            }
        };
        let text = String::from_utf8_lossy(&body).to_string();
        let uid = header_value(&request, "x-uid");
        match store.ingest_log(uid.as_deref(), &text) {
            Ok(()) => respond_json(
                request,
                200,
                r#"{"ok":1}"#.to_string(),
                &base_headers,
                "application/json",
            ),
            Err(msg) => {
                store.push_event("error", format!("日志落盘失败：{msg}"));
                eprintln!("[dashcam] log error: {msg}");
                respond_json(
                    request,
                    500,
                    serde_json::json!({"ok": 0, "error": msg}).to_string(),
                    &base_headers,
                    "application/json",
                );
            }
        }
        return;
    }

    drain_body(&mut request);
    respond_json(
        request,
        404,
        r#"{"error":"not found"}"#.to_string(),
        &base_headers,
        "application/json",
    );
}
