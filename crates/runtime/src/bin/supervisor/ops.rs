use super::*;
use notify::Watcher;
use permissions::Scope;
use streams::Resource;
pub struct Cursor {
    pub owner: String,
    path: PathBuf,
    modified: std::time::SystemTime,
    entries: std::iter::Peekable<fs::ReadDir>,
    pub expires: Instant,
}
fn tool(name: &str) -> V {
    let path = which::which(name).ok();
    json!({"name":name,"available":path.is_some(),"resolvedPath":path,"reason":if path.is_none(){Some("TOOL_MISSING")}else{None}})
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
const MAX_CACHE_BYTES: u64 = 512 * 1024 * 1024;

pub fn execute_handle_io(
    handles: &positron::handles::HandleStore<Scope>,
    conn: &str,
    op: &str,
    p: &V,
) -> Result<V> {
    let hid = s(p, "handleId")?;
    match op {
        "fs.readAt" => {
            let off = offset(p, "offset", 0)?;
            let len = p["length"]
                .as_u64()
                .ok_or(anyhow::anyhow!("INVALID_ARGUMENT"))? as usize;
            handles.read_at(conn, hid, off, len)
        }
        "fs.writeAt" => {
            let off = offset(p, "offset", 0)?;
            let data = if p["data"].is_null() {
                ""
            } else {
                s(p, "data")?
            };
            let sync = flag(p, "sync");
            let truncate = if p["truncate"].is_null() {
                None
            } else {
                Some(offset(p, "truncate", 0)?)
            };
            handles.write_at(conn, hid, off, data, sync, truncate)
        }
        "fs.close" => handles.close(conn, hid),
        _ => bail!("NOT_SUPPORTED"),
    }
}

impl State {
    fn snapshot(&mut self) -> V {
        if self.sampled.elapsed().as_millis() >= 900 {
            self.system.refresh_cpu_usage();
            self.system.refresh_memory();
            let total = self.system.total_memory();
            let used = self.system.used_memory();
            let gpu = self
                .gpu
                .as_ref()
                .and_then(gpu::GpuProbe::sample)
                .unwrap_or_default();
            self.snapshot = json!({"timestamp":now(),"sampleIntervalMs":self.sampled.elapsed().as_millis() as u64,"cpu":{"logicalCores":self.system.cpus().len(),"usage":if self.snapshot.is_null(){None}else{Some(self.system.global_cpu_usage())}},"memory":{"usedBytes":used.to_string(),"totalBytes":total.to_string()},"gpu":gpu,"gpuStatus":if gpu.is_empty(){"unknown"}else{"available"}});
            self.sampled = Instant::now();
        }
        self.snapshot.clone()
    }
    fn resolve_path_ref(
        &self,
        conn: &str,
        app: &str,
        r: &V,
        writable: bool,
    ) -> Result<(PathBuf, positron::pathref::PathRoot)> {
        use positron::pathref::{self, PathRef, PathRoot};
        let pref = PathRef::parse(r)?;
        if writable {
            ensure!(!pref.is_read_only(), "ACCESS_DENIED");
        }
        match &pref.root {
            PathRoot::Host => Ok((PathBuf::from(&pref.path), PathRoot::Host)),
            PathRoot::App | PathRoot::Cache | PathRoot::Artifact(_) => {
                let resolved = pathref::resolve_virtual(&home(), app, &pref)?;
                if writable && pref.root == PathRoot::Cache {
                    if let Ok(cache_dir) = pathref::app_storage_dir(&home(), app, "cache") {
                        let _ = pathref::evict_cache_lru(&cache_dir, MAX_CACHE_BYTES);
                    }
                }
                Ok((resolved, pref.root))
            }
            PathRoot::Selection(sel_id) => {
                let item = self
                    .selections
                    .get(conn)
                    .and_then(|items| items.iter().find(|x| x.id == *sel_id))
                    .ok_or(anyhow::anyhow!("DENIED"))?;
                Ok((item.resolve_rel(&pref.path)?, pref.root))
            }
        }
    }
    pub fn request(&mut self, conn: &str, profile: &str, q: &V) -> Result<V> {
        let op = s(q, "op")?;
        let p = &q["params"];
        let prefix = format!("{profile}|");
        if op == "admin.ping" {
            let active = self
                .running
                .iter()
                .any(|k| self.jobs[k].app.starts_with(&prefix));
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
            let origins: std::collections::BTreeSet<_> = self
                .sessions
                .values()
                .filter_map(|v| v["app"].as_str().and_then(|a| a.strip_prefix(&prefix)))
                .collect();
            let mut identities = serde_json::Map::new();
            for ss in self.sessions.values() {
                if let Some(grant_origin) = ss["app"].as_str().and_then(|a| a.strip_prefix(&prefix))
                {
                    if let Some(page_origin) = ss["origin"].as_str() {
                        identities.insert(
                            page_origin.to_owned(),
                            json!({"grantOrigin": grant_origin, "identity": ss["identity"]}),
                        );
                    }
                }
            }
            let mut selections = Vec::new();
            for (conn, items) in &self.selections {
                if let Some(session) = self.sessions.get(conn) {
                    if let Some(grant_origin) = s(session, "app")?.strip_prefix(&prefix) {
                        for item in items {
                            selections.push(json!({"id":item.id,"origin":grant_origin,"doc":session["doc"],"path":item.path,"access":item.access}));
                        }
                    }
                }
            }
            let jobs = self.jobs.values().filter(|j| j.app.starts_with(&prefix));
            let jobs: Vec<_> = jobs
                .clone()
                .filter(|j| j.active())
                .chain(jobs.filter(|j| !j.active()))
                .take(200)
                .map(|j| {
                    let mut v = j.info.clone();
                    v["origin"] = j.app[prefix.len()..].into();
                    v
                })
                .collect();
            return Ok(
                json!({"origins":origins,"identities":identities,"selections":selections,"grants":grants,"jobs":jobs,"snapshot":snapshot,"version":env!("CARGO_PKG_VERSION"),"sessions":self.sessions.values().filter(|v|v["app"].as_str().is_some_and(|a|a.starts_with(&prefix))).count()}),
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
            let (file, start) =
                job.log
                    .read(s(p, "id")?, s(p, "channel")?, offset(p, "from", 0)?)?;
            let mut b = vec![];
            file.take(24000).read_to_end(&mut b)?;
            return Ok(
                json!({"text":String::from_utf8_lossy(&b),"next":(start+b.len() as u64).to_string()}),
            );
        }
        if matches!(
            op,
            "grant.approve"
                | "grant.revoke"
                | "grant.sandbox"
                | "session.open"
                | "session.probe"
                | "grant.policy"
                | "grant.release"
        ) {
            return self.manage_site(conn, &prefix, q);
        }
        let session = self
            .sessions
            .get(conn)
            .ok_or(anyhow::anyhow!("SESSION_EXPIRED"))?
            .clone();
        ensure!(session["sessionId"] == q["sessionId"], "SESSION_EXPIRED");
        let app = s(&session, "app")?;
        let allowed: &[&str] = match op {
            "service.launch" => &["process", "protocol"],
            "service.stop" | "job.stop" => &["id", "force"],
            _ => &[],
        };
        if !allowed.is_empty() {
            ensure!(
                p.as_object()
                    .is_some_and(|obj| obj.keys().all(|k| allowed.contains(&k.as_str()))),
                "INVALID_ARGUMENT"
            );
        }
        if op == "network.open" {
            let endpoint = network::Endpoint::parse(p)?;
            self.authorize(conn, q)?;
            return self.ticket(conn, Scope::NETWORK, Resource::Network(endpoint));
        }
        let handles = self.authorize(conn, q)?;
        let owner = s(&session, "sessionId")?;
        if op == "session.mux.open" {
            return self.open_mux(conn);
        }
        if op == "session.info" {
            return Ok(json!({
                "origin": session["origin"],
                "mode": session["mode"],
                "sandboxMode": session["sandboxMode"].as_str().unwrap_or("sandbox"),
                "capabilities": permissions::capabilities().collect::<Vec<_>>(),
                "protocolVersion": protocol_version(),
                "runtimeVersion": env!("CARGO_PKG_VERSION"),
                "platform": std::env::consts::OS,
                "identity": session["identity"],
            }));
        }
        if op == "session.close" {
            self.close(conn);
            return Ok(V::Null);
        }
        match op {
            "artifact.ensure" => {
                let req_art = positron::artifact::ArtifactRequest::parse(p)?;
                positron::artifact::ensure_artifact(
                    &home(),
                    app,
                    &req_art,
                    positron::artifact::DEFAULT_MAX_STORE_BYTES,
                )
            }
            "artifact.remove" => positron::artifact::remove_artifact(&home(), app, s(p, "sha256")?),
            "artifact.list" => positron::artifact::list_artifacts(&home(), app),
            "system.snapshot" => Ok(self.snapshot()),
            "environment.resolve" => Ok(tool(s(p, "tool")?)),
            "environment.inspect" => Ok(
                json!({"platform":std::env::consts::OS,"arch":std::env::consts::ARCH,"runtimeVersion":env!("CARGO_PKG_VERSION"),"osVersion":sysinfo::System::long_os_version(),"tools":(["pwsh","powershell","cmd","bash","zsh","sh","wsl","python3","python","conda","node","git","nvcc"].map(tool)),"gpu":self.snapshot()["gpu"]}),
            ),
            "proc.start" | "process.spawn" | "process.shell" | "terminal.open"
            | "service.launch" => {
                let proc_params = if op == "service.launch" {
                    &p["process"]
                } else {
                    p
                };
                let resolved_cwd = if proc_params["cwd"].is_object() {
                    Some(
                        self.resolve_path_ref(conn, app, &proc_params["cwd"], false)?
                            .0,
                    )
                } else {
                    None
                };
                let resolved_exe = if proc_params["executable"].is_object() {
                    Some(
                        self.resolve_path_ref(conn, app, &proc_params["executable"], false)?
                            .0,
                    )
                } else {
                    None
                };
                let sandbox_mode = match session["sandboxMode"].as_str() {
                    Some("unsandboxed") => positron::platform::SandboxMode::Unsandboxed,
                    _ => positron::platform::SandboxMode::Sandbox,
                };
                let sandbox_spec = if sandbox_mode.is_sandboxed() {
                    let app_dir = positron::pathref::app_storage_dir(&home(), app, "data")?;
                    let cache_dir = positron::pathref::app_storage_dir(&home(), app, "cache")?;
                    let artifacts_dir = positron::artifact::artifacts_root(&home())?;
                    let selections = self
                        .selections
                        .get(conn)
                        .map(|items| {
                            items
                                .iter()
                                .map(|item| positron::platform::SandboxGrant {
                                    path: item.path.clone(),
                                    writable: item.access != "read",
                                })
                                .collect()
                        })
                        .unwrap_or_default();
                    let allow_network = self
                        .grants
                        .get(app)
                        .and_then(|g| g["policies"]["network"].as_str())
                        != Some("deny");
                    Some(positron::platform::SandboxSpec {
                        app_key: app.to_owned(),
                        mode: sandbox_mode,
                        app_dir,
                        cache_dir,
                        artifacts_dir,
                        selections,
                        allow_network,
                    })
                } else {
                    None
                };
                let launch_ctx = jobs::LaunchContext {
                    resolved_cwd: resolved_cwd.as_deref(),
                    resolved_exe: resolved_exe.as_deref(),
                    sandbox_spec: sandbox_spec.as_ref(),
                };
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
                    let result = jobs::Job::launch(self, app, owner, op, p, launch_ctx)?;
                    self.db.execute(
                        "UPDATE operations SET result=? WHERE app=? AND key=?",
                        params![result.to_string(), app, key],
                    )?;
                    Ok(result)
                } else {
                    jobs::Job::launch(self, app, owner, op, p, launch_ctx)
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
            | "job.wait"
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
                if op.starts_with("service.") {
                    ensure!(j.info["protocol"].is_string(), "NOT_FOUND");
                }
                let scope = Scope::job(j, &session);
                match op {
                    "job.stop" | "service.stop" => j.stop(flag(p, "force")),
                    "job.forget" => {
                        ensure!(j.info["endedAt"].is_string(), "CONFLICT");
                        j.log.remove(key)?;
                        self.db.execute("DELETE FROM jobs WHERE id=?", [key])?;
                        self.jobs.remove(key);
                        Ok(V::Null)
                    }
                    "job.output.open" | "job.wait" => {
                        let subscription =
                            j.subscribe(op == "job.wait", p, offset(p, "from", 0)?)?;
                        self.ticket(conn, scope, Resource::Job(subscription))
                    }
                    "job.input.open" => {
                        ensure!(j.info["protocol"].is_null(), "NOT_SUPPORTED");
                        let input = Arc::downgrade(
                            j.input.as_ref().ok_or(anyhow::anyhow!("STREAM_CLOSED"))?,
                        );
                        self.ticket(conn, scope, Resource::Input(input, false))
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
                        let input = Arc::downgrade(
                            j.input.as_ref().ok_or(anyhow::anyhow!("STREAM_CLOSED"))?,
                        );
                        let frames = j.frames.as_ref().ok_or(anyhow::anyhow!("STREAM_CLOSED"))?;
                        ensure!(Arc::strong_count(frames) == 1, "BUSY");
                        let frames = frames.clone();
                        let [read, write] = self.issue(
                            conn,
                            scope,
                            [Resource::Frames(frames), Resource::Input(input, true)],
                        )?;
                        Ok(json!({"read":read,"write":write}))
                    }
                    _ => Ok(j.info.clone()),
                }
            }
            "fs.readAt" | "fs.writeAt" | "fs.close" => {
                execute_handle_io(&self.data.handles, conn, op, p)
            }
            "fs.open" => {
                let mode = positron::handles::OpenMode::parse(s(p, "mode")?)?;
                let (path, _) = self.resolve_path_ref(conn, app, &p["ref"], mode.is_writable())?;
                let weak = self.track_handle_grant(conn, Scope::FILES);
                self.data.handles.open(conn, &path, mode, weak, handles)
            }
            "fs.move" => {
                let (src, _) = self.resolve_path_ref(conn, app, &p["from"], true)?;
                let (dst, _) = self.resolve_path_ref(conn, app, &p["to"], true)?;
                if flag(p, "replace") {
                    fs::rename(src, dst)?
                } else {
                    os::move_new(&src, &dst)?;
                }
                Ok(V::Null)
            }
            _ if op.starts_with("fs.") => {
                let writable = matches!(op, "fs.mkdir" | "fs.remove" | "fs.write.open");
                let (path, _) = self.resolve_path_ref(conn, app, &p["ref"], writable)?;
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
                        self.ticket(
                            conn,
                            Scope::FILES,
                            Resource::Write(path, mode.into(), handles),
                        )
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
                        self.ticket(
                            conn,
                            Scope::MONITOR,
                            Resource::Watch {
                                overflow,
                                _handle: watcher,
                                events: rx,
                            },
                        )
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
                self.wake_monitor();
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
        self.ticket(conn, Scope::FILES, streams::range(f, start, n)?)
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
