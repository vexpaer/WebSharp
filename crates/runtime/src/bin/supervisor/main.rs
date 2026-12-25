#![cfg_attr(not(test), windows_subsystem = "windows")]
use anyhow::{bail, ensure, Result};
use rusqlite::{params, Connection};
use serde_json::{json, Value as V};
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{Read, Write},
    path::PathBuf,
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant},
};
use websharp::{home, protocol_version, read, send};
mod directory;
mod gpu;
mod jobs;
mod network;
mod ops;
mod os;
mod output;
mod permissions;
mod review;
mod selection;
mod site;
mod streams;
type Map<T> = HashMap<String, T>;
type Shared = Arc<Mutex<State>>;
fn id() -> String {
    uuid::Uuid::new_v4().to_string()
}
fn now() -> String {
    chrono::Utc::now().to_rfc3339()
}
fn s<'a>(p: &'a V, k: &str) -> Result<&'a str> {
    p[k].as_str()
        .filter(|x| !x.contains('\0'))
        .ok_or(anyhow::anyhow!("INVALID_ARGUMENT"))
}
fn flag(v: &V, k: &str) -> bool {
    v[k] == true
}
struct State {
    db: Connection,
    grants: Map<V>,
    sessions: Map<V>,
    session_tokens: Map<tokio::sync::watch::Sender<()>>,
    jobs: Map<jobs::Job>,
    data: streams::DataPlane,
    streams: Map<Vec<streams::StreamGrant>>,
    port: u16,
    selections: Map<Vec<selection::Selection>>,
    gpu: Option<gpu::GpuProbe>,
    system: sysinfo::System,
    sampled: Instant,
    snapshot: V,
    cursors: Map<directory::Cursor>,
    running: std::collections::HashSet<String>,
    monitor: Option<thread::Thread>,
    last_active: Instant,
    last_grant_source: Map<permissions::GrantSource>,
}
fn idle_sleep_timeout(cfg: &V) -> Option<Duration> {
    if cfg["idleSleep"] != true {
        return None;
    }
    let mins = cfg["idleSleepMinutes"]
        .as_u64()
        .unwrap_or(10)
        .clamp(1, 1440);
    Some(Duration::from_secs(mins * 60))
}
fn spawn_idle_watchdog(st: Shared) {
    thread::spawn(move || loop {
        thread::sleep(Duration::from_secs(30));
        let Some(timeout) = websharp::config()
            .ok()
            .and_then(|cfg| idle_sleep_timeout(&cfg))
        else {
            continue;
        };
        let mut state = st.lock().unwrap();
        if !state.sessions.is_empty() || !state.running.is_empty() {
            state.last_active = Instant::now();
            continue;
        }
        if state.last_active.elapsed() >= timeout {
            std::process::exit(0);
        }
    });
}
fn main() -> Result<()> {
    let c = websharp::config()?;
    let _lock = os::lock()?;
    let db = Connection::open(home().join("state/websharp.sqlite"))?;
    let (state, tcp) = initialize(db)?;
    let data = state.data.clone();
    let st = Arc::new(Mutex::new(state));
    streams::serve(tcp, data);
    jobs::monitor(st.clone());
    spawn_idle_watchdog(st.clone());
    let endpoint = websharp::control_endpoint(&c)?;
    let listener = os::ControlListener::bind(&endpoint)?;
    loop {
        let mut p = listener.accept()?;
        let st = st.clone();
        let secret = c["secret"].clone();
        thread::spawn(move || {
            let conn = id();
            let _ = run(&mut p, &st, &secret, &conn);
            let mut state = st.lock().unwrap();
            if state.sessions.contains_key(&conn) {
                state.last_active = Instant::now();
            }
            state.close(&conn);
        });
    }
}
fn run(p: &mut websharp::ControlStream, st: &Shared, secret: &V, conn: &str) -> Result<()> {
    ensure!(read(p)?["auth"] == *secret);
    send(p, &json!(true))?;
    let mut profile = String::new();
    while let Ok(q) = read(p) {
        let req = &q["id"];
        let mut revision = V::Null;
        let mut identity = V::Null;
        let mut one_time = false;
        let mut full = false;
        let mut local_access = V::Null;
        let result = (|| -> Result<V> {
            ensure!(q["v"] == protocol_version(), "VERSION_MISMATCH");
            let site = if profile.is_empty() {
                None
            } else {
                site::Site::resolve(&q)?
            };
            let mut state = st.lock().unwrap();
            state.last_grant_source.remove(conn);
            if q["op"] == "local.shutdown" && q["auth"] == *secret {
                ensure!(
                    state.sessions.is_empty() && state.running.is_empty(),
                    "BUSY"
                );
                send(p, &json!({"ok":true}))?;
                os::flush(p);
                std::process::exit(0)
            }
            if q["op"] == "hello" {
                ensure!(profile.is_empty(), "CONFLICT");
                if q["profile"].is_string() {
                    let key = s(&q, "profile")?;
                    let token = s(&q, "token")?;
                    ensure!(
                        uuid::Uuid::parse_str(key).is_ok() && token.len() >= 32,
                        "DENIED"
                    );
                    state
                        .db
                        .execute("INSERT OR IGNORE INTO profiles VALUES(?,?)", [key, token])?;
                    ensure!(
                        state.db.query_row(
                            "SELECT secret FROM profiles WHERE id=?",
                            [key],
                            |r| r.get::<_, String>(0)
                        )? == token,
                        "DENIED"
                    );
                    profile = key.into();
                }
                return Ok(json!({
                    "version": env!("CARGO_PKG_VERSION"),
                    "protocol": protocol_version(),
                    "platform": std::env::consts::OS,
                    "capabilities": permissions::capabilities(websharp::platform::LocalAccess::Sandbox).collect::<Vec<_>>(),
                    "connectionId": conn,
                    "maxControlBytes": websharp::MAX,
                    "port": state.port
                }));
            }
            ensure!(!profile.is_empty(), "DENIED");
            ensure!((1..=128).contains(&s(&q, "id")?.len()), "INVALID_ARGUMENT");
            if q["op"] != "admin.ping" {
                state.last_active = Instant::now();
            }
            if let Some(ss) = state.sessions.get(conn) {
                revision = ss["revision"].clone();
                identity = ss["identity"].clone();
                one_time = review::once_only(ss);
                full = ss["mode"] == "full";
                local_access = ss["localAccess"].clone();
            }
            if q["op"] == "fs.select" {
                state.authorize(conn, &q)?;
                let origin = s(&state.sessions[conn], "origin")?.to_owned();
                let from_none = permissions::local_access_of(&state.sessions[conn]).is_none();
                drop(state);
                let selection = selection::Selection::pick(&origin, &q["params"], from_none)?;
                state = st.lock().unwrap();
                ensure!(
                    state
                        .sessions
                        .get(conn)
                        .is_some_and(|s| s["revision"] == revision),
                    "REVOKED"
                );
                return state.accept_selection(conn, &q, selection);
            }
            if q["op"] == "artifact.ensure" {
                state.authorize(conn, &q)?;
                let req_art = websharp::artifact::ArtifactRequest::parse(&q["params"])?;
                let app = s(&state.sessions[conn], "app")?.to_owned();
                drop(state);
                let result = websharp::artifact::ensure_artifact(
                    &home(),
                    &app,
                    &req_art,
                    websharp::artifact::DEFAULT_MAX_STORE_BYTES,
                )?;
                state = st.lock().unwrap();
                ensure!(
                    state
                        .sessions
                        .get(conn)
                        .is_some_and(|s| s["revision"] == revision),
                    "REVOKED"
                );
                return Ok(result);
            }
            if matches!(
                q["op"].as_str(),
                Some("fs.readAt" | "fs.writeAt" | "fs.close")
            ) {
                state.authorize(conn, &q)?;
                let handles = state.data.handles.clone();
                drop(state);
                return ops::execute_handle_io(&handles, conn, s(&q, "op")?, &q["params"]);
            }
            if let Some(work) = state.directory(conn, &q)? {
                drop(state);
                return match work.execute(conn, &q["params"])? {
                    Some(page) => st.lock().unwrap().publish_page(conn, page),
                    None => Ok(V::Null),
                };
            }
            state.dispatch(conn, &profile, &q, site)
        })();
        let grant_source = st.lock().unwrap().last_grant_source.remove(conn);
        let mut reply = json!({"v":protocol_version(),"type":"response","id":req});
        match result {
            Ok(x) => {
                reply["ok"] = true.into();
                reply["result"] = x;
                if let Some(src) = grant_source {
                    reply["grantSource"] = src.as_str().into();
                }
            }
            Err(e) => {
                let raw = e.to_string();
                let is_code =
                    !raw.is_empty() && raw.bytes().all(|c| c.is_ascii_uppercase() || c == b'_');
                let code = if is_code {
                    raw.as_str()
                } else {
                    match e.downcast_ref::<std::io::Error>().map(|x| x.kind()) {
                        Some(std::io::ErrorKind::NotFound) => "NOT_FOUND",
                        Some(std::io::ErrorKind::AlreadyExists) => "ALREADY_EXISTS",
                        Some(std::io::ErrorKind::PermissionDenied) => "ACCESS_DENIED",
                        _ => "IO_ERROR",
                    }
                };
                let message = if is_code || raw.trim().is_empty() {
                    code.to_string()
                } else {
                    format!("{code}: {}", raw.trim())
                };
                reply["ok"] = false.into();
                reply["error"] = json!({"code":code,"requestId":req,"message":message});
                if matches!(code, "PERMISSION_REQUIRED" | "IDENTITY_REVIEW_REQUIRED") {
                    if code == "IDENTITY_REVIEW_REQUIRED" {
                        reply["error"]["review"] = json!({"full":full});
                    }
                    let op = q["op"].as_str().unwrap_or("");
                    let storage_scope = permissions::is_storage_request(op, &q["params"]);
                    reply["error"]["canRemember"] =
                        ((permissions::can_remember(op) || storage_scope) && !one_time).into();
                    reply["error"]["category"] = permissions::category(op)?.into();
                    reply["error"]["background"] = permissions::background(op, &q["params"]).into();
                    reply["error"]["localAccess"] = local_access;
                    reply["error"]["revision"] = revision;
                    if permissions::is_sensitive(op) {
                        reply["error"]["sensitive"] = true.into();
                    }
                    if storage_scope {
                        reply["error"]["storageScope"] = true.into();
                    }
                    if !identity.is_null() {
                        reply["error"]["identity"] = identity;
                    }
                }
            }
        }
        send(p, &reply)?;
    }
    Ok(())
}

fn initialize(db: Connection) -> Result<(State, std::net::TcpListener)> {
    db.execute_batch("PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS profiles(id TEXT PRIMARY KEY,secret TEXT);
 CREATE TABLE IF NOT EXISTS grants(app TEXT PRIMARY KEY,data TEXT);
 CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,app TEXT,data TEXT);
 CREATE TABLE IF NOT EXISTS operations(app TEXT,key TEXT,payload TEXT,result TEXT,PRIMARY KEY(app,key));
")?;
    let tcp = std::net::TcpListener::bind("127.0.0.1:0")?;
    let mut state = State {
        db,
        grants: Map::new(),
        sessions: Map::new(),
        session_tokens: Map::new(),
        jobs: Map::new(),
        data: streams::DataPlane::default(),
        streams: Map::new(),
        port: tcp.local_addr()?.port(),
        selections: Map::new(),
        gpu: gpu::GpuProbe::load(),
        system: sysinfo::System::new(),
        sampled: Instant::now() - Duration::from_secs(2),
        snapshot: V::Null,
        cursors: Map::new(),
        running: Default::default(),
        monitor: None,
        last_active: Instant::now(),
        last_grant_source: Map::new(),
    };
    {
        let mut q = state.db.prepare("SELECT app,data FROM grants")?;
        let mut rows = q.query([])?;
        while let Some(r) = rows.next()? {
            state
                .grants
                .insert(r.get(0)?, serde_json::from_str(&r.get::<_, String>(1)?)?);
        }
    }
    jobs::restore(&mut state)?;
    Ok((state, tcp))
}

#[test]
fn parses_idle_sleep_config() {
    assert_eq!(idle_sleep_timeout(&json!({})), None);
    assert_eq!(idle_sleep_timeout(&json!({"idleSleep": false})), None);
    assert_eq!(
        idle_sleep_timeout(&json!({"idleSleep": true})),
        Some(Duration::from_secs(600))
    );
    assert_eq!(
        idle_sleep_timeout(&json!({"idleSleep": true, "idleSleepMinutes": 5})),
        Some(Duration::from_secs(300))
    );
    assert_eq!(
        idle_sleep_timeout(&json!({"idleSleep": true, "idleSleepMinutes": 0})),
        Some(Duration::from_secs(60))
    );
}
