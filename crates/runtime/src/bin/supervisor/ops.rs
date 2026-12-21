use super::*;
use notify::Watcher;
use streams::Resource;
pub struct Cursor {
    owner: String,
    path: PathBuf,
    modified: std::time::SystemTime,
    entries: std::iter::Peekable<fs::ReadDir>,
    pub expires: Instant,
}
pub struct Watch {
    overflow: Arc<std::sync::atomic::AtomicBool>,
    pub owner: String,
    _handle: notify::RecommendedWatcher,
    events: std::sync::mpsc::Receiver<V>,
}
fn tool(name: &str) -> V {
    let path = which::which(name).ok();
    json!({"name":name,"available":path.is_some(),"resolvedPath":path,"version":null,"reason":if path.is_none(){Some("TOOL_MISSING")}else{None}})
}
fn entry(path: &std::path::Path) -> Result<V> {
    let m = fs::symlink_metadata(path)?;
    Ok(
        json!({"name":path.file_name().unwrap_or_default().to_string_lossy(),"kind":if m.is_dir(){"directory"}else if m.is_file(){"file"}else{"other"},"size":m.len().to_string(),"modifiedAt":m.modified().ok().map(chrono::DateTime::<chrono::Utc>::from).map(|x|x.to_rfc3339())}),
    )
}
fn offset(p: &V, k: &str, def: u64) -> Result<u64> {
    if p[k].is_null() {
        Ok(def)
    } else {
        s(p, k)?
            .parse()
            .map_err(|_| anyhow::anyhow!("INVALID_ARGUMENT"))
    }
}
impl State {
    // Only the extension worker may attach a decision. Page messages are
    // reconstructed from an allowlist and never supply this envelope.
    pub fn authorize(&mut self, conn: &str, q: &V) -> Result<()> {
        use sha2::{Digest, Sha256};
        let session = self
            .sessions
            .get(conn)
            .ok_or(anyhow::anyhow!("SESSION_EXPIRED"))?;
        ensure!(session["sessionId"] == q["sessionId"], "SESSION_EXPIRED");
        if session["mode"] != "basic" {
            return Ok(());
        }
        let op = s(q, "op")?;
        let p = &q["params"];
        if matches!(
            op,
            "session.info" | "session.close" | "fs.watch.next" | "subscription.close"
        ) {
            return Ok(());
        }
        // A launched task includes its own streams and lifecycle, never
        // another document's tasks or the account-wide job list.
        if matches!(
            op,
            "job.get"
                | "job.stop"
                | "job.output.open"
                | "job.input.open"
                | "job.closeStdin"
                | "terminal.resize"
                | "service.get"
                | "service.stop"
                | "service.channel.open"
        ) && p["id"]
            .as_str()
            .and_then(|k| self.jobs.get(k))
            .is_some_and(|j| j.owner == session["sessionId"])
        {
            return Ok(());
        }
        let app = s(session, "app")?;
        let key = format!("{:x}", Sha256::digest(json!([op, p]).to_string()));
        let grant = self.grants.get_mut(app).ok_or(anyhow::anyhow!("REVOKED"))?;
        ensure!(grant["generation"] == session["generation"], "REVOKED");
        match grant["rules"][&key]["decision"].as_str() {
            Some("always") => return Ok(()),
            Some("deny") => bail!("DENIED"),
            _ => {}
        }
        let decision = q["decision"].as_str().unwrap_or("");
        if decision == "once" {
            return Ok(());
        }
        ensure!(matches!(decision, "always" | "deny"), "PERMISSION_REQUIRED");
        ensure!(
            grant["rules"].as_object().map_or(0, |r| r.len()) < 256,
            "RESOURCE_EXHAUSTED"
        );
        let mut next = grant.clone();
        next["rules"][&key] = json!({"op":op,"decision":decision,"at":now()});
        if flag(grant, "remember") {
            self.db.execute(
                "UPDATE grants SET data=? WHERE app=?",
                params![next.to_string(), app],
            )?;
        }
        *grant = next;
        ensure!(decision == "always", "DENIED");
        Ok(())
    }
    pub fn close(&mut self, conn: &str) {
        self.tickets.retain(|_, x| x.conn != conn);
        self.cursors.retain(|_, x| x.owner != conn);
        self.watches.retain(|_, x| x.owner != conn);
        if let Some(v) = self.sessions.remove(conn) {
            for j in self
                .jobs
                .values_mut()
                .filter(|j| j.owner == v["sessionId"] && j.info["lifetime"] == "session")
            {
                let _ = j.stop(true);
            }
            if let Some(app) = v["app"].as_str() {
                if self
                    .grants
                    .get(app)
                    .is_some_and(|g| g["remember"] == false && g["doc"] == v["doc"])
                {
                    self.grants.remove(app);
                    self.limited.remove(app);
                }
            }
        }
    }
    fn revoke(&mut self, app: &str, stop: bool) -> Result<()> {
        self.db.execute("DELETE FROM grants WHERE app=?", [app])?;
        self.grants.remove(app);
        self.limited.remove(app);
        let keys: Vec<_> = self
            .sessions
            .iter()
            .filter(|(_, v)| v["app"] == app)
            .map(|(k, _)| k.clone())
            .collect();
        for k in keys {
            self.close(&k)
        }
        self.resources.retain(|_, r| r.0 != app);
        if stop {
            for job in self
                .jobs
                .values_mut()
                .filter(|j| j.app == app && j.info["endedAt"].is_null())
            {
                job.stop(true)?;
            }
        }
        Ok(())
    }
    fn snapshot(&mut self) -> V {
        if self.sampled.elapsed().as_millis() >= 900 {
            self.system.refresh_cpu_usage();
            self.system.refresh_memory();
            let total = self.system.total_memory();
            let used = self.system.used_memory();
            let gpu = self
                .gpu
                .as_ref()
                .and_then(gpu::Nvml::sample)
                .unwrap_or_default();
            self.snapshot = json!({"timestamp":now(),"sampleIntervalMs":self.sampled.elapsed().as_millis() as u64,"cpu":{"logicalCores":self.system.cpus().len(),"usage":if self.snapshot.is_null(){None}else{Some(self.system.global_cpu_usage())}},"memory":{"usedBytes":used.to_string(),"totalBytes":total.to_string()},"gpu":gpu,"gpuStatus":if gpu.is_empty(){"unknown"}else{"available"}});
            self.sampled = Instant::now();
        }
        self.snapshot.clone()
    }
    fn path(&self, app: &str, r: &V) -> Result<PathBuf> {
        if r["path"].is_string() {
            ensure!(
                r["resourceId"].is_null() && r["relative"].is_null(),
                "INVALID_ARGUMENT"
            );
            return Ok(s(r, "path")?.into());
        }
        let (a, base) = self
            .resources
            .get(s(r, "resourceId")?)
            .ok_or(anyhow::anyhow!("NOT_FOUND"))?;
        ensure!(a == app, "DENIED");
        Ok(base.join(r["relative"].as_str().unwrap_or("")))
    }
    pub fn request(&mut self, conn: &str, profile: &str, q: &V) -> Result<V> {
        let op = s(q, "op")?;
        let p = &q["params"];
        let prefix = format!("{profile}|");
        if op == "admin.ping" {
            let active = self.jobs.values().any(|j| {
                j.app.starts_with(&prefix)
                    && j.info["endedAt"].is_null()
                    && j.info["state"] != "unknown"
            });
            return Ok(json!({"active":active,"version":env!("CARGO_PKG_VERSION")}));
        }
        if op == "admin.status" {
            let snapshot = self.snapshot();
            let grants: Vec<_> = self
                .grants
                .iter()
                .filter(|(k, _)| k.starts_with(&prefix))
                .map(|(_, g)| g)
                .collect();
            let jobs: Vec<_> = self
                .jobs
                .values()
                .filter(|j| j.app.starts_with(&prefix))
                .take(200)
                .map(|j| {
                    let mut v = j.info.clone();
                    v["origin"] = j.app[prefix.len()..].into();
                    v
                })
                .collect();
            return Ok(
                json!({"grants":grants,"jobs":jobs,"snapshot":snapshot,"version":env!("CARGO_PKG_VERSION"),"sessions":self.sessions.values().filter(|v|v["app"].as_str().is_some_and(|a|a.starts_with(&prefix))).count()}),
            );
        }
        if op == "admin.stop" || op == "admin.logs" {
            let job = self
                .jobs
                .get_mut(s(p, "id")?)
                .ok_or(anyhow::anyhow!("NOT_FOUND"))?;
            ensure!(job.app.starts_with(&prefix), "DENIED");
            if op == "admin.stop" {
                return job.stop(flag(p, "force"));
            }
            let (file, start, _) = jobs::log(s(p, "id")?, s(p, "channel")?, offset(p, "from", 0)?)?;
            let mut b = vec![];
            use std::io::Seek;
            let mut f = file;
            f.seek(std::io::SeekFrom::Start(start % (16 * 1024 * 1024)))?;
            f.take(24000).read_to_end(&mut b)?;
            return Ok(
                json!({"text":String::from_utf8_lossy(&b),"next":(start+b.len() as u64).to_string()}),
            );
        }
        if matches!(
            op,
            "grant.approve" | "grant.revoke" | "session.open" | "grant.expire" | "grant.reset"
        ) {
            let origin = s(q, "origin")?;
            let url = url::Url::parse(origin)?;
            let local = url.scheme() == "file";
            if local {
                let path = url.path().to_ascii_lowercase();
                let bytes = path.as_bytes();
                ensure!(
                    origin == url.as_str()
                        && url.host().is_none()
                        && url.query().is_none()
                        && url.fragment().is_none()
                        && bytes.get(1).is_some_and(u8::is_ascii_alphabetic)
                        && bytes.get(2..4) == Some(b":/")
                        && (path.ends_with(".html") || path.ends_with(".htm"))
                        && !["%00", "%2f", "%5c"].iter().any(|s| path.contains(s)),
                    "DENIED"
                );
            }
            ensure!(
                local || (url.scheme() == "https" && url.origin().ascii_serialization() == origin),
                "DENIED"
            );
            let app = format!("{prefix}{origin}");
            if op == "grant.reset" {
                let grant = self
                    .grants
                    .get_mut(&app)
                    .ok_or(anyhow::anyhow!("NOT_FOUND"))?;
                let mut next = grant.clone();
                if let Some(key) = p["key"].as_str() {
                    if let Some(rules) = next["rules"].as_object_mut() {
                        rules.remove(key);
                    }
                } else {
                    next["rules"] = json!({});
                }
                self.db.execute(
                    "UPDATE grants SET data=? WHERE app=?",
                    params![next.to_string(), app],
                )?;
                *grant = next;
                return Ok(V::Null);
            }
            if op == "grant.revoke" {
                self.revoke(&app, flag(p, "stop"))?;
                return Ok(V::Null);
            }
            let doc = s(q, "doc")?;
            ensure!(!doc.is_empty(), "DENIED");
            if op == "grant.expire" {
                if self
                    .grants
                    .get(&app)
                    .is_some_and(|g| g["remember"] == false && g["doc"] == doc)
                {
                    self.revoke(&app, false)?
                }
                return Ok(V::Null);
            }
            if op == "grant.approve" {
                let mode = s(p, "mode")?;
                let remember = flag(p, "remember");
                ensure!(
                    matches!(mode, "full" | "basic" | "blocked")
                        || (mode == "limited" && !remember && self.pending.contains_key(conn)),
                    "INVALID_ARGUMENT"
                );
                let rules = self
                    .grants
                    .get(&app)
                    .filter(|g| remember && flag(g, "remember"))
                    .and_then(|g| g.get("rules"))
                    .cloned();
                self.revoke(&app, false)?;
                let mut grant = json!({"origin":origin,"doc":doc,"mode":mode,"remember":remember,"generation":id(),"createdAt":now()});
                if let Some(rules) = rules {
                    grant["rules"] = rules;
                }
                if mode == "limited" {
                    let file = self.pending.remove(conn).unwrap();
                    self.limited.insert(app.clone(), file);
                    grant["resourceId"] = id().into();
                }
                if remember {
                    self.db.execute(
                        "INSERT INTO grants VALUES(?,?)",
                        params![app, grant.to_string()],
                    )?;
                }
                self.grants.insert(app, grant.clone());
                return Ok(grant);
            }
            ensure!(!self.sessions.contains_key(conn), "CONFLICT");
            let g = self
                .grants
                .get(&app)
                .ok_or(anyhow::anyhow!("AUTH_REQUIRED"))?;
            ensure!(g["mode"] != "blocked", "DENIED");
            ensure!(flag(g, "remember") || g["doc"] == doc, "AUTH_REQUIRED");
            let session = json!({"app":app,"origin":origin,"mode":g["mode"],"doc":doc,"sessionId":id(),"generation":g["generation"],"capabilities":if g["mode"]=="full"{vec!["fs","terminal","process","stdio-framed-v1"]}else if g["mode"]=="basic"{vec!["ask"]}else{vec!["fs.read"]}});
            self.sessions.insert(conn.into(), session.clone());
            return Ok(session["sessionId"].clone());
        }
        let session = self
            .sessions
            .get(conn)
            .ok_or(anyhow::anyhow!("SESSION_EXPIRED"))?
            .clone();
        ensure!(session["sessionId"] == q["sessionId"], "SESSION_EXPIRED");
        let app = s(&session, "app")?;
        if op != "fs.select" || !self.picked.contains_key(conn) {
            self.authorize(conn, q)?;
        }
        let owner = s(&session, "sessionId")?;
        if op == "session.info" {
            return Ok(
                json!({"origin":session["origin"],"mode":session["mode"],"capabilities":session["capabilities"]}),
            );
        }
        if op == "session.close" {
            self.close(conn);
            return Ok(V::Null);
        }
        if session["mode"] == "limited" {
            let resource = &self.grants[app]["resourceId"];
            if op == "fs.select" && p["kind"] == "file" && p["access"] == "read" {
                return Ok(json!({"resourceId":resource,"relative":""}));
            }
            ensure!(
                op == "fs.read.open"
                    && p["ref"]["resourceId"] == *resource
                    && p["ref"]["path"].is_null()
                    && p["ref"]["relative"].as_str().unwrap_or("").is_empty(),
                "DENIED"
            );
            use std::os::windows::io::{AsRawHandle, FromRawHandle};
            use windows_sys::Win32::{Foundation::*, Storage::FileSystem::*};
            let handle = unsafe {
                ReOpenFile(
                    self.limited[app].as_raw_handle(),
                    GENERIC_READ,
                    FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                    0,
                )
            };
            ensure!(handle != INVALID_HANDLE_VALUE, "IO_ERROR");
            let f = unsafe { File::from_raw_handle(handle) };
            return self.read_file(conn, p, f);
        }
        match op {
            "system.snapshot" => Ok(self.snapshot()),
            "environment.resolve" => Ok(tool(s(p, "tool")?)),
            "environment.inspect" => Ok(
                json!({"platform":"windows","arch":std::env::consts::ARCH,"runtimeVersion":env!("CARGO_PKG_VERSION"),"osVersion":sysinfo::System::long_os_version(),"tools":(["pwsh","powershell","cmd","bash","wsl","python","conda","node","git","nvcc"].map(tool)),"gpu":self.snapshot()["gpu"]}),
            ),
            "process.spawn" | "process.shell" | "terminal.open" | "service.launch" => {
                if let Some(key) = q["operationKey"].as_str() {
                    use sha2::{Digest, Sha256};
                    let payload = format!("{:x}", Sha256::digest(json!([op, p]).to_string()));
                    if self.db.execute(
                        "INSERT OR IGNORE INTO operations VALUES(?,?,?,NULL)",
                        params![app, key, payload],
                    )? == 0
                    {
                        let (old, res): (String, Option<String>) = self.db.query_row(
                            "SELECT payload,result FROM operations WHERE app=? AND key=?",
                            [app, key],
                            |r| Ok((r.get(0)?, r.get(1)?)),
                        )?;
                        ensure!(old == payload, "CONFLICT");
                        return Ok(serde_json::from_str(
                            &res.ok_or(anyhow::anyhow!("COMMIT_UNKNOWN"))?,
                        )?);
                    }
                    let result = jobs::Job::launch(self, app, owner, op, p)?;
                    self.db.execute(
                        "UPDATE operations SET result=? WHERE app=? AND key=?",
                        params![result.to_string(), app, key],
                    )?;
                    Ok(result)
                } else {
                    jobs::Job::launch(self, app, owner, op, p)
                }
            }
            "job.list" | "service.list" => {
                let mut items: Vec<_> = self
                    .jobs
                    .values()
                    .filter(|j| {
                        j.app == app && (op == "job.list" || j.info["protocol"].is_string())
                    })
                    .map(|j| j.info.clone())
                    .collect();
                items.sort_by_key(|v| std::cmp::Reverse(v["startedAt"].to_string()));
                if op == "service.list" {
                    Ok(json!(items))
                } else {
                    page(p, items.into_iter())
                }
            }
            "job.get"
            | "job.stop"
            | "job.forget"
            | "job.output.open"
            | "job.input.open"
            | "job.closeStdin"
            | "terminal.resize"
            | "service.get"
            | "service.channel.open"
            | "service.stop" => {
                let key = s(p, "id")?;
                let j = self
                    .jobs
                    .get_mut(key)
                    .filter(|j| j.app == app)
                    .ok_or(anyhow::anyhow!("NOT_FOUND"))?;
                match op {
                    "job.stop" | "service.stop" => j.stop(flag(p, "force")),
                    "job.forget" => {
                        ensure!(j.info["endedAt"].is_string(), "CONFLICT");
                        self.db.execute("DELETE FROM jobs WHERE id=?", [key])?;
                        self.jobs.remove(key);
                        for f in fs::read_dir(home().join("spool"))?.flatten() {
                            if f.file_name()
                                .to_string_lossy()
                                .starts_with(&format!("{key}."))
                            {
                                fs::remove_file(f.path())?
                            }
                        }
                        Ok(V::Null)
                    }
                    "job.output.open" => {
                        let (f, start, n) =
                            jobs::log(key, s(p, "channel")?, offset(p, "from", 0)?)?;
                        if n == 0 {
                            bail!("NOT_FOUND")
                        }
                        if start > offset(p, "from", 0)? {
                            j.info["outputTruncated"] = true.into()
                        }
                        let mut t =
                            self.ticket(conn, streams::range(f, start % (16 * 1024 * 1024), n)?)?;
                        t["offset"] = start.to_string().into();
                        Ok(t)
                    }
                    "job.input.open" => {
                        let input = j.input.clone().ok_or(anyhow::anyhow!("STREAM_CLOSED"))?;
                        self.ticket(conn, Resource::Input(input, false))
                    }
                    "job.closeStdin" => {
                        j.input = None;
                        Ok(V::Null)
                    }
                    "terminal.resize" => {
                        j.resize(p)?;
                        Ok(V::Null)
                    }
                    "service.channel.open" => {
                        let input = j.input.clone().ok_or(anyhow::anyhow!("STREAM_CLOSED"))?;
                        let frames = j.frames.clone().ok_or(anyhow::anyhow!("NOT_SUPPORTED"))?;
                        Ok(
                            json!({"read":self.ticket(conn,Resource::Frames(frames))?,"write":self.ticket(conn,Resource::Input(input,true))?}),
                        )
                    }
                    _ => Ok(j.info.clone()),
                }
            }
            "fs.select" => {
                let path = self
                    .picked
                    .remove(conn)
                    .ok_or(anyhow::anyhow!("CANCELLED"))?;
                let key = id();
                self.resources
                    .insert(key.clone(), (app.into(), path.clone()));
                Ok(json!({"path":path}))
            }
            "fs.move" => {
                let src = self.path(app, &p["from"])?;
                let dst = self.path(app, &p["to"])?;
                if flag(p, "replace") {
                    fs::rename(src, dst)?
                } else {
                    use std::os::windows::ffi::OsStrExt;
                    let wide =
                        |x: &PathBuf| x.as_os_str().encode_wide().chain([0]).collect::<Vec<_>>();
                    if unsafe {
                        windows_sys::Win32::Storage::FileSystem::MoveFileW(
                            wide(&src).as_ptr(),
                            wide(&dst).as_ptr(),
                        )
                    } == 0
                    {
                        return Err(std::io::Error::last_os_error().into());
                    }
                }
                Ok(V::Null)
            }
            "fs.watch.next" => {
                let w = self
                    .watches
                    .get(s(p, "id")?)
                    .filter(|w| w.owner == conn)
                    .ok_or(anyhow::anyhow!("NOT_FOUND"))?;
                if w.overflow.swap(false, std::sync::atomic::Ordering::AcqRel) {
                    while w.events.try_recv().is_ok() {}
                    return Ok(json!({"kind":"reset"}));
                }
                Ok(w.events.try_recv().unwrap_or(V::Null))
            }
            "subscription.close" => {
                let key = s(p, "id")?;
                if self.watches.get(key).is_some_and(|w| w.owner == conn) {
                    self.watches.remove(key);
                }
                Ok(V::Null)
            }
            _ if op.starts_with("fs.") => {
                let path = self.path(app, &p["ref"])?;
                match op {
                    "fs.stat" => entry(&path),
                    "fs.list" => self.list_dir(conn, p, path),
                    "fs.mkdir" => {
                        if flag(p, "recursive") {
                            fs::create_dir_all(path)?
                        } else {
                            fs::create_dir(path)?
                        }
                        Ok(V::Null)
                    }
                    "fs.remove" => {
                        if path.is_dir() {
                            if flag(p, "recursive") {
                                fs::remove_dir_all(path)?
                            } else {
                                fs::remove_dir(path)?
                            }
                        } else {
                            fs::remove_file(path)?
                        }
                        Ok(V::Null)
                    }
                    "fs.read.open" => self.read_file(conn, p, File::open(path)?),
                    "fs.write.open" => {
                        let mode = s(p, "mode")?;
                        ensure!(
                            matches!(mode, "create" | "replace" | "append"),
                            "INVALID_ARGUMENT"
                        );
                        self.ticket(conn, Resource::Write(path, mode.into()))
                    }
                    "fs.watch.subscribe" => {
                        let (tx, rx) = std::sync::mpsc::sync_channel(512);
                        let overflow = Arc::new(std::sync::atomic::AtomicBool::new(false));
                        let lost = overflow.clone();
                        let mut watcher = notify::recommended_watcher(
                            move |res: notify::Result<notify::Event>| {
                                let data = match res {
                                    Ok(e) => json!({"kind":format!("{:?}",e.kind),"paths":e.paths}),
                                    Err(_) => json!({"kind":"reset"}),
                                };
                                if tx.try_send(data).is_err() {
                                    lost.store(true, std::sync::atomic::Ordering::Release)
                                }
                            },
                        )?;
                        watcher.watch(
                            &path,
                            if flag(p, "recursive") {
                                notify::RecursiveMode::Recursive
                            } else {
                                notify::RecursiveMode::NonRecursive
                            },
                        )?;
                        let key = id();
                        self.watches.insert(
                            key.clone(),
                            Watch {
                                owner: conn.into(),
                                overflow,
                                _handle: watcher,
                                events: rx,
                            },
                        );
                        Ok(key.into())
                    }
                    _ => bail!("NOT_SUPPORTED"),
                }
            }
            _ => bail!("NOT_SUPPORTED"),
        }
    }
    fn list_dir(&mut self, conn: &str, p: &V, path: PathBuf) -> Result<V> {
        let now = Instant::now();
        self.cursors.retain(|_, x| x.expires > now);
        let modified = path.metadata()?.modified()?;
        let mut cursor = if p["cursor"].is_null() {
            Cursor {
                owner: conn.into(),
                entries: fs::read_dir(&path)?.peekable(),
                path,
                modified,
                expires: now,
            }
        } else {
            let key = s(p, "cursor")?;
            ensure!(
                self.cursors
                    .get(key)
                    .is_some_and(|x| x.owner == conn && x.path == path && x.modified == modified),
                "CONFLICT"
            );
            self.cursors.remove(key).unwrap()
        };
        let limit = p["limit"].as_u64().unwrap_or(200).clamp(1, 1000) as usize;
        let mut items = Vec::new();
        let mut bytes = 0;
        while let Some(row) = cursor.entries.peek() {
            let dirent = row.as_ref().map_err(|_| anyhow::anyhow!("IO_ERROR"))?;
            let m = dirent.metadata()?;
            let value = json!({"name":dirent.file_name().to_string_lossy(),"kind":if m.is_file(){"file"}else if m.is_dir(){"directory"}else{"other"},"size":m.len().to_string(),"modifiedAt":m.modified().ok().map(chrono::DateTime::<chrono::Utc>::from).map(|x|x.to_rfc3339())});
            bytes += value.to_string().len() + 1;
            if bytes > 220000 || items.len() >= limit {
                let key = id();
                cursor.expires = now + Duration::from_secs(120);
                self.cursors.insert(key.clone(), cursor);
                return Ok(json!({"items":items,"next":key}));
            }
            items.push(value);
            cursor.entries.next();
        }
        Ok(json!({"items":items}))
    }
    fn read_file(&mut self, conn: &str, p: &V, f: File) -> Result<V> {
        let start = offset(p, "offset", 0)?;
        let n = f
            .metadata()?
            .len()
            .saturating_sub(start)
            .min(offset(p, "length", u64::MAX)?);
        self.ticket(conn, streams::range(f, start, n)?)
    }
}
fn page(p: &V, items: impl Iterator<Item = V>) -> Result<V> {
    let skip = offset(p, "cursor", 0)? as usize;
    let limit = p["limit"].as_u64().unwrap_or(200).clamp(1, 1000) as usize;
    let mut result = vec![];
    let mut bytes = 0;
    for item in items.skip(skip) {
        bytes += item.to_string().len() + 1;
        if bytes > 220000 || result.len() >= limit {
            return Ok(json!({"items":result,"next":(skip+result.len()).to_string()}));
        }
        result.push(item)
    }
    Ok(json!({"items":result}))
}
