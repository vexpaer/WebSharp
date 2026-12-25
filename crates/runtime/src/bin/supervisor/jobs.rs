use super::*;
use portable_pty::PtySize;
use std::sync::mpsc;
use websharp::platform::{
    process::{self, Process, Terminal},
    SpawnRequest,
};
pub type Input = Arc<Mutex<Box<dyn Write + Send>>>;
pub type Frames = Arc<Mutex<mpsc::Receiver<Vec<u8>>>>;

/// One interpretation of the four public execution intents. The wire operation
/// fixes the transport. Caller-supplied fields cannot switch the launch kind.
#[derive(Clone, Copy)]
pub struct Launch<'a> {
    pub params: &'a V,
    pub op: &'a str,
    io: &'static str,
    shell: bool,
}
impl<'a> Launch<'a> {
    pub fn plan(op: &'a str, p: &'a V) -> Option<Self> {
        let (params, io, shell) = match op {
            "process.spawn" => (p, "pipes", false),
            "process.shell" => (p, "pipes", true),
            "terminal.open" => (p, "pty", true),
            "service.launch" => (&p["process"], "framed", false),
            _ => return None,
        };
        Some(Self {
            op,
            params,
            io,
            shell,
        })
    }
    // Service framing is fixed by validate. No raw arguments or environment
    // values are retained for either retry detection or process reuse.
    pub fn fingerprint(self) -> String {
        use sha2::{Digest, Sha256};
        let payload = serde_json::to_vec(&(self.op, self.params)).expect("JSON launch");
        format!("{:x}", Sha256::digest(payload))
    }

    pub fn validate(self, envelope: &V, sandboxed: bool) -> Result<()> {
        let p = self.params;
        ensure!(p["io"].is_null(), "INVALID_ARGUMENT");
        if !p["singletonKey"].is_null() {
            ensure!(
                (1..=128).contains(&s(p, "singletonKey")?.len()),
                "INVALID_ARGUMENT"
            );
        }
        if self.io == "framed" {
            ensure!(envelope["protocol"] == "stdio-framed-v1", "NOT_SUPPORTED");
        }
        if self.shell {
            ensure!(
                p["executable"].is_null() && p["args"].is_null(),
                "INVALID_ARGUMENT"
            );
            ensure!(
                matches!(
                    s(p, "shell")?,
                    "powershell" | "cmd" | "bash" | "wsl" | "sh" | "zsh"
                ),
                "INVALID_ARGUMENT"
            );
            if self.io == "pty" {
                ensure!(p["command"].is_null(), "INVALID_ARGUMENT");
                ensure!(
                    !sandboxed || process::SANDBOX_TERMINAL,
                    "SANDBOX_UNAVAILABLE"
                );
                size(p)?;
            } else {
                s(p, "command")?;
            }
        } else {
            ensure!(
                p["shell"].is_null()
                    && p["command"].is_null()
                    && (p["executable"].is_string() || p["executable"].is_object()),
                "INVALID_ARGUMENT"
            );
        }
        ensure!(
            p["lifetime"].is_null()
                || matches!(p["lifetime"].as_str(), Some("persistent" | "session")),
            "INVALID_ARGUMENT"
        );
        Ok(())
    }
}

pub struct LaunchContext<'a> {
    pub resolved_cwd: Option<&'a std::path::Path>,
    pub resolved_exe: Option<&'a std::path::Path>,
    pub sandbox_spec: Option<&'a websharp::platform::SandboxSpec>,
}

pub struct Job {
    pub permission: &'static str,
    pub info: V,
    pub app: String,
    pub owner: String,
    launch_fingerprint: Option<String>,
    pub access_revoked: bool,
    process: Option<Process>,
    pub input: Option<Input>,
    pub frames: Option<Frames>,
    pub log: output::Log,
    master: Option<Terminal>,
    readers: Vec<thread::JoinHandle<()>>,
    cancelled: bool,
    deadline: Option<Instant>,
    scratch_dir: Option<PathBuf>,
}

impl Drop for Job {
    fn drop(&mut self) {
        if let Some(dir) = self.scratch_dir.take() {
            let _ = fs::remove_dir_all(dir);
        }
    }
}

fn size(p: &V) -> Result<PtySize> {
    let dim = |k: &str, default: u16| -> Result<u16> {
        if p[k].is_null() {
            return Ok(default);
        }
        p[k].as_u64()
            .filter(|n| (1..=4096).contains(n))
            .map(|n| n as u16)
            .ok_or(anyhow::anyhow!("INVALID_ARGUMENT"))
    };
    Ok(PtySize {
        rows: dim("rows", 24)?,
        cols: dim("cols", 80)?,
        ..Default::default()
    })
}

pub fn restore(st: &mut State) -> Result<()> {
    let mut q = st.db.prepare("SELECT id,app,data FROM jobs")?;
    let mut rows = q.query([])?;
    while let Some(r) = rows.next()? {
        let mut info: V = serde_json::from_str(&r.get::<_, String>(2)?)?;
        if info["endedAt"].is_null() {
            info["state"] = "unknown".into();
            info["reason"] = "Supervisor restarted".into();
        }
        let Ok(permission) = s(&info, "operation").and_then(permissions::category) else {
            continue;
        };
        st.jobs.insert(
            r.get(0)?,
            Job {
                permission,
                info,
                app: r.get(1)?,
                owner: String::new(),
                launch_fingerprint: None,
                access_revoked: false,
                process: None,
                input: None,
                frames: None,
                log: output::Log::Finished([0; 3]),
                master: None,
                readers: vec![],
                cancelled: false,
                deadline: None,
                scratch_dir: None,
            },
        );
    }
    output::restore(&mut st.jobs)
}

impl State {
    pub fn wake_monitor(&self) {
        if let Some(monitor) = &self.monitor {
            monitor.unpark();
        }
    }
}

pub fn monitor(st: Shared) {
    thread::spawn(move || {
        st.lock().unwrap().monitor = Some(thread::current());
        loop {
            let (busy, next) = {
                let mut state = st.lock().unwrap();
                let state = &mut *state;
                state.running.retain(|key| {
                    state
                        .jobs
                        .get_mut(key)
                        .is_some_and(|job| job.poll(&state.db))
                });
                let now = Instant::now();
                let data_next = state.data.prune_expired(now);
                state.cursors.retain(|_, c| c.expires > now);
                let cursor_next = state.cursors.values().map(|c| c.expires).min();
                let next = match (data_next, cursor_next) {
                    (Some(a), Some(b)) => Some(a.min(b)),
                    (a, b) => a.or(b),
                };
                let busy = !state.running.is_empty();
                (busy, next)
            };
            if busy {
                thread::park_timeout(Duration::from_millis(50));
            } else if let Some(deadline) = next {
                thread::park_timeout(deadline.saturating_duration_since(Instant::now()));
            } else {
                thread::park();
            }
        }
    });
}

fn spawn_output_readers(
    service: bool,
    key: &str,
    mut out: impl Read + Send + 'static,
    err: impl Read + Send + 'static,
    updates: Arc<output::Updates>,
    readers: &mut Vec<thread::JoinHandle<()>>,
) -> Option<Frames> {
    readers.push(output::drain(err, key, 1, updates.clone()));
    if service {
        let (tx, rx) = mpsc::sync_channel(4);
        readers.push(thread::spawn(move || {
            let mut b = [0; 4];
            while out.read_exact(&mut b).is_ok() {
                let n = u32::from_le_bytes(b) as usize;
                if n > 16 * 1024 * 1024 {
                    break;
                }
                let mut data = vec![0; n];
                if out.read_exact(&mut data).is_err() || tx.send(data).is_err() {
                    break;
                }
            }
        }));
        Some(Arc::new(Mutex::new(rx)))
    } else {
        readers.push(output::drain(out, key, 0, updates));
        None
    }
}

impl Job {
    // Only jobs in the active set are polled. Wait for the process tree and
    // the output readers before publishing the final state.
    fn poll(&mut self, db: &Connection) -> bool {
        if self.deadline.is_some_and(|t| t <= Instant::now()) {
            let _ = self.stop(true);
            self.deadline = None
        }
        match self.process.as_mut().unwrap().try_wait() {
            Ok(None) => return true,
            Ok(Some(code)) => {
                self.master = None;
                self.input = None;
                // A service without a consumer can block in send() when its
                // queue fills. An open channel keeps its own receiver alive.
                self.frames = None;
                if !self.readers.iter().all(|r| r.is_finished()) {
                    return true;
                }
                self.info["exitCode"] = code.into();
                self.info["state"] = if self.cancelled {
                    "cancelled"
                } else {
                    "exited"
                }
                .into();
                self.info["endedAt"] = now().into();
            }
            Err(_) => self.info["state"] = "unknown".into(),
        }
        self.process = None;
        self.readers.clear();
        if let Some(dir) = self.scratch_dir.take() {
            let _ = fs::remove_dir_all(dir);
        }
        self.log.finish(&mut self.info);
        let _ = self.save(db);
        false
    }

    fn save(&self, db: &Connection) -> Result<()> {
        db.execute(
            "INSERT OR REPLACE INTO jobs VALUES(?,?,?)",
            params![self.info["id"].as_str(), self.app, self.info.to_string()],
        )?;
        Ok(())
    }

    pub fn resize(&self, p: &V) -> Result<()> {
        self.master
            .as_ref()
            .ok_or(anyhow::anyhow!("NOT_SUPPORTED"))?
            .resize(size(p)?)
    }

    pub fn active(&self) -> bool {
        self.process.is_some()
    }

    pub fn stop(&mut self, force: bool) -> Result<V> {
        if let Some(process) = &mut self.process {
            if force {
                process.terminate()?;
                self.cancelled = true
            } else if self.master.is_some() {
                if let Some(input) = self.input.clone() {
                    thread::spawn(move || {
                        let _ = input.lock().unwrap().write_all(&[3]);
                    });
                }
            } else {
                self.input = None
            }
            self.info["state"] = "stopping".into();
        } else {
            ensure!(self.info["state"] != "unknown", "CONFLICT")
        }
        Ok(self.info.clone())
    }

    pub fn launch(
        st: &mut State,
        app: &str,
        owner: &str,
        launch: Launch<'_>,
        ctx: LaunchContext<'_>,
    ) -> Result<V> {
        let LaunchContext {
            resolved_cwd,
            resolved_exe,
            sandbox_spec,
        } = ctx;
        let Launch {
            params: p,
            io: io_mode,
            shell: use_shell,
            op,
        } = launch;
        let service = io_mode == "framed";
        let terminal = io_mode == "pty";
        let use_os_sandbox = sandbox_spec.is_some();

        // A singleton is local to its owning session. It never confers
        // authority on another session of the same origin.
        let singleton_key = p["singletonKey"].as_str();
        let launch_fingerprint = singleton_key.map(|_| launch.fingerprint());
        if let Some(skey) = singleton_key {
            if let Some(existing) = st
                .running
                .iter()
                .filter_map(|id| st.jobs.get(id))
                .find(|j| j.owner == owner && j.app == app && j.info["singletonKey"] == skey)
            {
                ensure!(
                    !existing.access_revoked
                        && existing.info["state"] == "running"
                        && existing.launch_fingerprint == launch_fingerprint
                        && (existing.info["localAccess"] == "sandbox") == use_os_sandbox,
                    "CONFLICT"
                );
                let mut reused = existing.info.clone();
                reused["reused"] = true.into();
                return Ok(reused);
            }
        }

        let (exe, args) = if use_shell {
            process::shell(
                s(p, "shell")?,
                if terminal {
                    None
                } else {
                    Some(s(p, "command")?)
                },
                p["distribution"].as_str(),
                use_os_sandbox,
            )?
        } else {
            let exe = match resolved_exe {
                Some(path) => {
                    ensure!(path.is_file(), "TOOL_MISSING");
                    path.to_owned()
                }
                None => which::which(s(p, "executable")?)
                    .map_err(|_| anyhow::anyhow!("TOOL_MISSING"))?,
            };
            let args = if p["args"].is_null() {
                vec![]
            } else {
                serde_json::from_value(p["args"].clone())
                    .map_err(|_| anyhow::anyhow!("INVALID_ARGUMENT"))?
            };
            (exe, args)
        };
        let lifetime = p["lifetime"].as_str().unwrap_or("session");
        let key = id();
        let mut readers = vec![];
        let updates = Arc::new(output::Updates::default());

        let mut env_overrides: Vec<(String, Option<String>)> = Vec::new();
        if let Some(env) = p["env"].as_object() {
            for (k, v) in env {
                if v.is_null() {
                    env_overrides.push((k.clone(), None));
                } else {
                    env_overrides.push((k.clone(), Some(s(&p["env"], k)?.to_owned())));
                }
            }
        }

        let inherit_env = p["inheritEnv"] != false;
        let effective_cwd: Option<PathBuf> = resolved_cwd
            .map(PathBuf::from)
            .or_else(|| p["cwd"].as_str().map(PathBuf::from));

        let actual_local_access = if use_os_sandbox { "sandbox" } else { "global" };
        let scratch_dir = sandbox_spec.and_then(|spec| {
            if spec.app_dir.is_none() || spec.cache_dir.is_none() {
                Some(spec.runtime_dir.clone())
            } else {
                None
            }
        });

        let req = SpawnRequest {
            executable: exe.clone(),
            args,
            cwd: effective_cwd,
            env_overrides,
            inherit_env,
            stdin_piped: service || p["stdin"] == "pipe",
            native_window: p["window"] == "native",
        };
        let process::Spawned {
            process,
            pid,
            input,
            output,
            error,
            terminal: master,
        } = process::spawn(
            req,
            sandbox_spec,
            if terminal { Some(size(p)?) } else { None },
            service,
        )
        .inspect_err(|_| {
            if let Some(dir) = &scratch_dir {
                let _ = fs::remove_dir_all(dir);
            }
        })?;
        let frames = if terminal {
            readers.push(output::drain(output, &key, 2, updates.clone()));
            None
        } else {
            spawn_output_readers(
                service,
                &key,
                output,
                error.expect("piped stderr"),
                updates.clone(),
                &mut readers,
            )
        };

        let mut info = json!({"id":key,"operation":op,"pid":pid,"startedAt":now(),"state":"running","lifetime":lifetime,"outputTruncated":false,"executable":exe,"terminal":terminal,"io":io_mode,"localAccess":actual_local_access});
        if use_shell {
            info["shell"] = p["shell"].clone();
        }
        if let Some(skey) = singleton_key {
            info["singletonKey"] = skey.into();
        }
        if service {
            info["protocol"] = "stdio-framed-v1".into();
            info["jobId"] = key.clone().into()
        }
        let mut job = Job {
            permission: permissions::category(op)?,
            info: info.clone(),
            app: app.into(),
            owner: owner.into(),
            launch_fingerprint,
            access_revoked: false,
            process: Some(process),
            input: input.map(|i| Arc::new(Mutex::new(i))),
            frames,
            log: output::Log::Running(updates),
            master,
            readers,
            cancelled: false,
            deadline: p["timeoutMs"]
                .as_u64()
                .and_then(|ms| Instant::now().checked_add(Duration::from_millis(ms))),
            scratch_dir,
        };
        if job.save(&st.db).is_err() {
            job.stop(true)?;
            bail!("IO_ERROR")
        }
        st.running.insert(key.clone());
        st.jobs.insert(key, job);
        st.wake_monitor();
        Ok(info)
    }
}
