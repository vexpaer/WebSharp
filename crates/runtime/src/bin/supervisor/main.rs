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
mod jobs;
mod ops;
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
    resources: Map<(String, PathBuf)>,
    system: sysinfo::System,
    sampled: Instant,
    snapshot: V,
    pending: Map<File>,
    limited: Map<File>,
    picked: Map<PathBuf>,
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
        resources: Map::new(),
        system: sysinfo::System::new(),
        sampled: Instant::now() - Duration::from_secs(2),
        snapshot: V::Null,
        pending: Map::new(),
        limited: Map::new(),
        picked: Map::new(),
        watches: Map::new(),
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
        });
    }
}
fn run(p: &mut File, st: &Shared, secret: &V, conn: &str) -> Result<()> {
    ensure!(read(p)?["auth"] == *secret);
    send(p, &json!(true))?;
    let mut profile = String::new();
    let mut cache: Map<(V, V)> = Map::new();
    while let Ok(q) = read(p) {
        let req = &q["id"];
        let result = (|| -> Result<V> {
            ensure!(q["v"] == 1, "VERSION_MISMATCH");
            let mut state = st.lock().unwrap();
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
                return Ok(
                    json!({"version":"0.1.0","major":1,"minor":0,"connectionId":conn,"maxControlBytes":positron::MAX,"port":state.port,"capabilities":["process","terminal","fs","stdio-framed-v1"]}),
                );
            }
            ensure!(!profile.is_empty(), "DENIED");
            let rid = s(&q, "id")?;
            if let Some((old, res)) = cache.get(rid) {
                ensure!(old == &q, "CONFLICT");
                ensure!(state.sessions.contains_key(conn), "SESSION_EXPIRED");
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
                    .is_some_and(|v| v["sessionId"] == q["sessionId"] && v["mode"] == "full")
            {
                drop(state);
                let dialog = rfd::FileDialog::new();
                let path = if q["params"]["kind"] == "directory" {
                    dialog.pick_folder()
                } else {
                    dialog.pick_file()
                }
                .ok_or(anyhow::anyhow!("CANCELLED"))?;
                state = st.lock().unwrap();
                state.picked.insert(conn.into(), path);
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
                cache.insert(rid.into(), (q.clone(), result.clone()));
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
                    json!({"code":code,"requestId":req,"message":code,"retryable":false})
            }
        }
        send(p, &reply)?;
    }
    Ok(())
}
