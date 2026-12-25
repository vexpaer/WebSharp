use super::*;
use notify::Watcher;
use permissions::Scope;
use streams::Resource;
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

// Coalesce writes per application. Eviction never holds the control or queue lock.
fn schedule_cache_trim(dir: PathBuf) {
    use std::collections::HashSet;
    #[derive(Default)]
    struct CacheQueue {
        dirty: HashSet<PathBuf>,
        running: bool,
    }
    static QUEUE: std::sync::OnceLock<Mutex<CacheQueue>> = std::sync::OnceLock::new();
    let queue = QUEUE.get_or_init(Default::default);
    let mut state = queue.lock().unwrap();
    state.dirty.insert(dir);
    if state.running {
        return;
    }
    state.running = true;
    thread::spawn(move || loop {
        thread::sleep(Duration::from_secs(2));
        let dirs = std::mem::take(&mut queue.lock().unwrap().dirty);
        for dir in dirs {
            let _ = websharp::pathref::trim_cache(&dir, MAX_CACHE_BYTES);
        }
        let mut state = queue.lock().unwrap();
        if state.dirty.is_empty() {
            state.running = false;
            break;
        }
    });
}

pub fn execute_handle_io(
    handles: &websharp::handles::HandleStore<Scope>,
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
    pub(super) fn resolve_path_ref(
        &self,
        conn: &str,
        app: &str,
        r: &V,
        writable: bool,
    ) -> Result<(PathBuf, websharp::pathref::PathRoot)> {
        use websharp::pathref::{self, PathRef, PathRoot};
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
                        schedule_cache_trim(cache_dir);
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
    #[cfg(test)]
    pub fn request(&mut self, conn: &str, profile: &str, q: &V) -> Result<V> {
        if let Some(work) = self.directory(conn, q)? {
            return match work.execute(conn, &q["params"])? {
                Some(page) => self.publish_page(conn, page),
                None => Ok(V::Null),
            };
        }
        self.dispatch(conn, profile, q, site::Site::resolve(q)?)
    }
    pub fn dispatch(
        &mut self,
        conn: &str,
        profile: &str,
        q: &V,
        site: Option<site::Site>,
    ) -> Result<V> {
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
            let mut session_entries: Vec<(&str, &str, &str, &V)> = self
                .sessions
                .iter()
                .filter_map(|(conn_id, ss)| {
                    let grant_origin = ss["app"].as_str()?.strip_prefix(&prefix)?;
                    let page_origin = ss["origin"].as_str()?;
                    Some((conn_id.as_str(), grant_origin, page_origin, ss))
                })
                .collect();
            session_entries.sort_by(|a, b| {
                a.1.cmp(b.1)
                    .then_with(|| a.3["doc"].as_str().cmp(&b.3["doc"].as_str()))
                    .then_with(|| a.3["sessionId"].as_str().cmp(&b.3["sessionId"].as_str()))
            });

            let tier_rank = |level: websharp::platform::LocalAccess| match level {
                websharp::platform::LocalAccess::None => 0u8,
                websharp::platform::LocalAccess::Sandbox => 1u8,
                websharp::platform::LocalAccess::Global => 2u8,
            };
            struct IdentityAgg<'a> {
                location: &'a str,
                identity: &'a V,
                local_access: websharp::platform::LocalAccess,
                storage_granted: bool,
                session_count: usize,
                session_global_count: usize,
            }
            let mut merged: std::collections::BTreeMap<&str, IdentityAgg<'_>> =
                std::collections::BTreeMap::new();
            let mut live_sessions = Vec::with_capacity(session_entries.len());
            for (conn_id, grant_origin, page_origin, ss) in &session_entries {
                let access = permissions::local_access_of(ss);
                let storage_granted = self.is_storage_granted(conn_id);
                live_sessions.push(json!({
                    "sessionId": ss["sessionId"],
                    "doc": ss["doc"],
                    "origin": grant_origin,
                    "location": page_origin,
                    "identity": ss["identity"],
                    "localAccess": access.as_str(),
                    "storageGranted": storage_granted,
                }));
                match merged.get_mut(grant_origin) {
                    Some(agg) => {
                        agg.session_count += 1;
                        if access.is_global() {
                            agg.session_global_count += 1;
                        }
                        agg.storage_granted |= storage_granted;
                        if tier_rank(access) > tier_rank(agg.local_access) {
                            agg.local_access = access;
                            agg.location = page_origin;
                            agg.identity = &ss["identity"];
                        }
                    }
                    None => {
                        merged.insert(
                            grant_origin,
                            IdentityAgg {
                                location: page_origin,
                                identity: &ss["identity"],
                                local_access: access,
                                storage_granted,
                                session_count: 1,
                                session_global_count: usize::from(access.is_global()),
                            },
                        );
                    }
                }
            }
            let mut identities = serde_json::Map::new();
            for (grant_origin, agg) in merged {
                identities.insert(
                    grant_origin.to_owned(),
                    json!({
                        "location": agg.location,
                        "identity": agg.identity,
                        "localAccess": agg.local_access.as_str(),
                        "storageGranted": agg.storage_granted,
                        "sessionCount": agg.session_count,
                        "sessionGlobalCount": agg.session_global_count,
                    }),
                );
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
                json!({"origins":origins,"identities":identities,"liveSessions":live_sessions,"selections":selections,"grants":grants,"jobs":jobs,"snapshot":snapshot,"version":env!("CARGO_PKG_VERSION"),"sessions":session_entries.len()}),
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
        if op == "grant.review" {
            return self.review(conn, q);
        }
        if let Some(site) = site {
            return self.manage_site(conn, &prefix, q, site);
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
        // Refresh session snapshot after authorize (access.global.request / storageGranted may have updated it).
        let session = self.sessions[conn].clone();
        let owner = s(&session, "sessionId")?;
        let local_access = permissions::local_access_of(&session);
        if op == "session.mux.open" {
            return self.open_mux(conn);
        }
        if op == "session.info" {
            return Ok(json!({
                "origin": session["origin"],
                "grantOrigin": session["grantOrigin"],
                "mode": session["mode"],
                "localAccess": local_access.as_str(),
                "storageGranted": self.is_storage_granted(conn),
                "capabilities": permissions::capabilities(local_access).collect::<Vec<_>>(),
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
        if op == permissions::GLOBAL_ACCESS_OP {
            return Ok(json!({
                "localAccess": local_access.as_str(),
                "capabilities": permissions::capabilities(local_access).collect::<Vec<_>>(),
            }));
        }
        if op == permissions::STORAGE_OP {
            let app_dir = websharp::pathref::app_storage_dir(&home(), app, "data")?;
            let _ = websharp::pathref::app_storage_dir(&home(), app, "cache")?;
            return Ok(json!({
                "ref": { "root": "app", "path": "" },
                "cacheRef": { "root": "cache", "path": "" },
                "displayPath": app_dir,
            }));
        }
        if let Some(launch) = jobs::Launch::plan(op, p) {
            let proc_params = launch.params;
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
            let sandbox_spec = if local_access.is_sandboxed() {
                let has_storage = self.is_storage_granted(conn);
                let app_dir = if has_storage {
                    Some(websharp::pathref::app_storage_dir(&home(), app, "data")?)
                } else {
                    None
                };
                let cache_dir = if has_storage {
                    Some(websharp::pathref::app_storage_dir(&home(), app, "cache")?)
                } else {
                    None
                };
                let runtime_dir = home().join("spool").join("sandbox").join(id());
                let artifacts_dir = home().join("artifacts");
                let selections = self
                    .selections
                    .get(conn)
                    .map(|items| {
                        items
                            .iter()
                            .map(|item| websharp::platform::SandboxGrant {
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
                Some(websharp::platform::SandboxSpec {
                    app_key: app.to_owned(),
                    app_dir,
                    cache_dir,
                    runtime_dir,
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
            return if let Some(key) = q["operationKey"].as_str() {
                let payload = launch.fingerprint();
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
                let result = jobs::Job::launch(self, app, owner, launch, launch_ctx)?;
                self.db.execute(
                    "UPDATE operations SET result=? WHERE app=? AND key=?",
                    params![result.to_string(), app, key],
                )?;
                Ok(result)
            } else {
                jobs::Job::launch(self, app, owner, launch, launch_ctx)
            };
        }
        match op {
            "artifact.remove" => websharp::artifact::remove_artifact(&home(), app, s(p, "sha256")?),
            "artifact.list" => websharp::artifact::list_artifacts(&home(), app),
            "system.snapshot" => Ok(self.snapshot()),
            "environment.resolve" => Ok(tool(s(p, "tool")?)),
            "environment.inspect" => Ok(json!({
                "platform": std::env::consts::OS,
                "arch": std::env::consts::ARCH,
                "runtimeVersion": env!("CARGO_PKG_VERSION"),
                "osVersion": sysinfo::System::long_os_version(),
                "gpu": self.snapshot()["gpu"]
            })),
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
            "fs.open" => {
                let mode = websharp::handles::OpenMode::parse(s(p, "mode")?)?;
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
                let writable = matches!(op, "fs.mkdir" | "fs.write.open");
                let (path, _) = self.resolve_path_ref(conn, app, &p["ref"], writable)?;
                match op {
                    "fs.stat" => entry(&path),
                    "fs.mkdir" => {
                        if flag(p, "recursive") {
                            fs::create_dir_all(path)?
                        } else {
                            fs::create_dir(path)?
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
