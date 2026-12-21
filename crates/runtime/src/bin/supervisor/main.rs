#![cfg_attr(not(test), windows_subsystem = "windows")]
use anyhow::{bail, ensure, Result};
use positron::{home, read, send};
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
mod gpu;
mod jobs;
mod network;
mod ops;
mod permissions;
mod selection;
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
    jobs: Map<jobs::Job>,
    tickets: Map<streams::Ticket>,
    port: u16,
    selections: Map<Vec<selection::Selection>>,
    gpu: Option<gpu::Nvml>,
    system: sysinfo::System,
    sampled: Instant,
    snapshot: V,
    pending: Map<File>,
    limited: Map<File>,
    cursors: Map<ops::Cursor>,
    watches: Map<ops::Watch>,
}
fn listen(name: &str) -> Result<File> {
    use std::os::windows::io::FromRawHandle;
    use windows_sys::Win32::{
        Foundation::*,
        Security::{Authorization::*, SECURITY_ATTRIBUTES},
        Storage::FileSystem::*,
        System::Pipes::*,
    };
    let name: Vec<_> = name.encode_utf16().chain([0]).collect();
    unsafe {
        let mut sa = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as _,
            lpSecurityDescriptor: std::ptr::null_mut(),
            bInheritHandle: 0,
        };
        ensure!(
            ConvertStringSecurityDescriptorToSecurityDescriptorA(
                c"D:P(A;;GA;;;OW)".as_ptr().cast(),
                1,
                &mut sa.lpSecurityDescriptor,
                std::ptr::null_mut()
            ) != 0
        );
        let h = CreateNamedPipeW(
            name.as_ptr(),
            PIPE_ACCESS_DUPLEX,
            PIPE_REJECT_REMOTE_CLIENTS,
            255,
            65536,
            65536,
            0,
            &sa,
        );
        LocalFree(sa.lpSecurityDescriptor);
        if h == INVALID_HANDLE_VALUE {
            return Err(std::io::Error::last_os_error().into());
        }
        let f = File::from_raw_handle(h);
        if ConnectNamedPipe(h, std::ptr::null_mut()) == 0 && GetLastError() != ERROR_PIPE_CONNECTED
        {
            return Err(std::io::Error::last_os_error().into());
        }
        Ok(f)
    }
}
fn main() -> Result<()> {
    use std::os::windows::fs::OpenOptionsExt;
    let c = positron::config()?;
    let _lock = File::options()
        .create(true)
        .write(true)
        .truncate(false)
        .share_mode(0)
        .open(home().join("state/lock"))?;
    let db = Connection::open(home().join("state/db.sqlite"))?;
    let (state, tcp) = initialize(db)?;
    let st = Arc::new(Mutex::new(state));
    streams::serve(tcp, st.clone());
    jobs::monitor(st.clone());
    loop {
        let mut p = listen(s(&c, "pipe")?)?;
        let st = st.clone();
        let secret = c["secret"].clone();
        thread::spawn(move || {
            let conn = id();
            let _ = run(&mut p, &st, &secret, &conn);
            let mut state = st.lock().unwrap();
            state.close(&conn);
            state.pending.remove(&conn);
        });
    }
}
fn run(p: &mut File, st: &Shared, secret: &V, conn: &str) -> Result<()> {
    ensure!(read(p)?["auth"] == *secret);
    send(p, &json!(true))?;
    let mut profile = String::new();
    let mut cache: Map<(V, V, V)> = Map::new();
    while let Ok(q) = read(p) {
        let req = &q["id"];
        let mut revision = V::Null;
        let result = (|| -> Result<V> {
            ensure!(q["v"] == 1, "VERSION_MISMATCH");
            let mut state = st.lock().unwrap();
            if q["op"] == "local.shutdown" && q["auth"] == *secret {
                ensure!(
                    state.sessions.is_empty()
                        && state
                            .jobs
                            .values()
                            .all(|j| !j.info["endedAt"].is_null() || j.info["state"] == "unknown"),
                    "BUSY"
                );
                send(p, &json!({"ok":true}))?;
                unsafe {
                    windows_sys::Win32::Storage::FileSystem::FlushFileBuffers(
                        std::os::windows::io::AsRawHandle::as_raw_handle(p),
                    );
                }
                std::process::exit(0)
            }
            if q["op"] == "hello" {
                ensure!(
                    q["params"]["major"].is_null() || q["params"]["major"] == 1,
                    "VERSION_MISMATCH"
                );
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
                return Ok(
                    json!({"version":env!("CARGO_PKG_VERSION"),"major":1,"minor":0,"connectionId":conn,"maxControlBytes":positron::MAX,"port":state.port,"capabilities":["process","terminal","fs","network","stdio-framed-v1"]}),
                );
            }
            ensure!(!profile.is_empty(), "DENIED");
            let rid = s(&q, "id")?;
            if let Some(ss) = state.sessions.get(conn) {
                revision = ss["revision"].clone();
            }
            if let Some((old, res, issued)) = cache.get(rid) {
                ensure!(issued == &revision, "REVOKED");
                ensure!(old == &q, "CONFLICT");
                ensure!(
                    state
                        .sessions
                        .get(conn)
                        .is_some_and(|v| v["sessionId"] == q["sessionId"]),
                    "SESSION_EXPIRED"
                );
                return Ok(res.clone());
            }
            if q["op"] == "grant.approve" && q["params"]["mode"] == "limited" {
                drop(state);
                let path = rfd::FileDialog::new()
                    .set_title("Positron · Allow read-only access to one file")
                    .pick_file()
                    .ok_or(anyhow::anyhow!("CANCELLED"))?;
                let file = File::open(path)?;
                state = st.lock().unwrap();
                state.pending.insert(conn.into(), file);
            }
            if q["op"] == "fs.select"
                && state
                    .sessions
                    .get(conn)
                    .is_some_and(|v| v["sessionId"] == q["sessionId"] && v["mode"] != "limited")
            {
                state.authorize(conn, &q)?;
                let origin = s(&state.sessions[conn], "origin")?.to_owned();
                drop(state);
                let selection = selection::Selection::pick(&origin, &q["params"])?;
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
            let result = state.request(conn, &profile, &q)?;
            if matches!(
                q["op"].as_str(),
                Some(
                    "process.spawn"
                        | "process.shell"
                        | "terminal.open"
                        | "service.launch"
                        | "fs.mkdir"
                        | "fs.move"
                        | "fs.remove"
                )
            ) {
                cache.insert(rid.into(), (q.clone(), result.clone(), revision.clone()));
            }
            Ok(result)
        })();
        let mut reply = json!({"v":1,"type":"response","id":req});
        match result {
            Ok(x) => {
                reply["ok"] = true.into();
                reply["result"] = x
            }
            Err(e) => {
                let code = e.to_string();
                let code = if code.bytes().all(|c| c.is_ascii_uppercase() || c == b'_') {
                    &code
                } else {
                    match e.downcast_ref::<std::io::Error>().map(|x| x.kind()) {
                        Some(std::io::ErrorKind::NotFound) => "NOT_FOUND",
                        Some(std::io::ErrorKind::AlreadyExists) => "ALREADY_EXISTS",
                        Some(std::io::ErrorKind::PermissionDenied) => "ACCESS_DENIED",
                        _ => "IO_ERROR",
                    }
                };
                reply["ok"] = false.into();
                reply["error"] =
                    json!({"code":code,"requestId":req,"message":code,"retryable":false});
                if code == "PERMISSION_REQUIRED" {
                    let op = q["op"].as_str().unwrap_or("");
                    reply["error"]["canRemember"] = permissions::can_remember(op).into();
                    reply["error"]["category"] = permissions::category(op).into();
                    reply["error"]["background"] = permissions::background(op, &q["params"]).into();
                    reply["error"]["revision"] = revision;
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
 PRAGMA user_version=1;")?;
    let tcp = std::net::TcpListener::bind("127.0.0.1:0")?;
    let mut state = State {
        db,
        grants: Map::new(),
        sessions: Map::new(),
        jobs: Map::new(),
        tickets: Map::new(),
        port: tcp.local_addr()?.port(),
        selections: Map::new(),
        gpu: gpu::Nvml::load(),
        system: sysinfo::System::new(),
        sampled: Instant::now() - Duration::from_secs(2),
        snapshot: V::Null,
        pending: Map::new(),
        limited: Map::new(),
        cursors: Map::new(),
        watches: Map::new(),
    };
    {
        let mut q = state.db.prepare("SELECT app,data FROM grants")?;
        let mut rows = q.query([])?;
        while let Some(r) = rows.next()? {
            let mut grant: V = serde_json::from_str(&r.get::<_, String>(1)?)?;
            if let Some(rules) = grant["rules"].as_object_mut() {
                for rule in rules.values_mut() {
                    rule["category"] =
                        permissions::category(rule["op"].as_str().unwrap_or("")).into();
                }
            }
            state.grants.insert(r.get(0)?, grant);
        }
    }
    jobs::restore(&mut state)?;
    Ok((state, tcp))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn limited_uses_the_chosen_handle_only() -> Result<()> {
        let (mut st, _listener) = initialize(Connection::open_in_memory()?)?;
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("test.txt");
        fs::write(&path, b"authorized")?;
        st.pending.insert("ui".into(), File::open(&path)?);
        let grant=st.request("ui","a",&json!({"origin":"https://local.test","doc":"1","op":"grant.approve","params":{"mode":"limited"}}))?;
        fs::rename(&path, dir.path().join("old.txt"))?;
        fs::write(&path, b"replacement")?;
        let sid = st.request(
            "conn",
            "a",
            &json!({"origin":"https://local.test","doc":"1","op":"session.open"}),
        )?;
        let good = json!({"resourceId":grant["resourceId"],"relative":""});
        for op in [
            "process.spawn",
            "terminal.open",
            "fs.write.open",
            "environment.inspect",
            "service.launch",
            "fs.remove",
        ] {
            assert!(st
                .request(
                    "conn",
                    "a",
                    &json!({"op":op,"sessionId":sid,"params":{"ref":good}})
                )
                .is_err());
        }
        for bad in [
            json!({"path":path}),
            json!({"resourceId":grant["resourceId"],"relative":"../other"}),
            json!({"resourceId":"wrong"}),
        ] {
            assert!(st
                .request(
                    "conn",
                    "a",
                    &json!({"op":"fs.read.open","sessionId":sid,"params":{"ref":bad}})
                )
                .is_err());
        }
        let t = st.request(
            "conn",
            "a",
            &json!({"op":"fs.read.open","sessionId":sid,"params":{"ref":good}}),
        )?;
        let mut text = String::new();
        if let streams::Resource::Read(mut file, _) =
            st.tickets.remove(s(&t, "ticket")?).unwrap().resource
        {
            file.read_to_string(&mut text)?;
        }
        assert_eq!(text, "authorized");
        st.close("conn");
        assert!(st.grants.is_empty());
        Ok(())
    }
}
