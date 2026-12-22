use super::*;
use portable_pty::{CommandBuilder, MasterPty, PtySize};
use std::{
    os::windows::{
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
        process::CommandExt,
    },
    process::{Command, Stdio},
    sync::mpsc,
};
use windows_sys::Win32::{
    Foundation::*,
    System::{JobObjects::*, Threading::*},
};
#[link(name = "ntdll")]
extern "system" {
    fn NtResumeProcess(handle: HANDLE) -> i32;
}
pub type Input = Arc<Mutex<Box<dyn Write + Send>>>;
pub type Frames = Arc<Mutex<mpsc::Receiver<Vec<u8>>>>;
enum Child {
    Process(std::process::Child),
    Sandboxed(positron::platform::windows::SandboxedProcess),
    Terminal(Box<dyn portable_pty::Child + Send + Sync>),
}
pub struct LaunchContext<'a> {
    pub resolved_cwd: Option<&'a std::path::Path>,
    pub resolved_exe: Option<&'a std::path::Path>,
    pub sandbox_spec: Option<&'a positron::platform::SandboxSpec>,
}

pub struct Job {
    pub info: V,
    pub app: String,
    pub owner: String,
    pub singleton_key: Option<String>,
    pub shared_singleton: bool,
    pub access_revoked: bool,
    handle: Option<OwnedHandle>,
    child: Option<Child>,
    pub input: Option<Input>,
    pub frames: Option<Frames>,
    pub log: output::Log,
    master: Option<Box<dyn MasterPty + Send>>,
    readers: Vec<thread::JoinHandle<()>>,
    cancelled: bool,
    deadline: Option<Instant>,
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
        let singleton_key = info["singletonKey"].as_str().map(str::to_owned);
        st.jobs.insert(
            r.get(0)?,
            Job {
                info,
                app: r.get(1)?,
                owner: String::new(),
                singleton_key,
                shared_singleton: false,
                access_revoked: false,
                child: None,
                handle: None,
                input: None,
                frames: None,
                log: output::Log::Finished([0; 3]),
                master: None,
                readers: vec![],
                cancelled: false,
                deadline: None,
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
impl Job {
    // Only jobs in the active set are polled. Wait for the process tree and
    // the output readers before publishing the final state.
    fn poll(&mut self, db: &Connection) -> bool {
        if self.deadline.is_some_and(|t| t <= Instant::now()) {
            let _ = self.stop(true);
            self.deadline = None
        }
        let result = match self.child.as_mut().unwrap() {
            Child::Process(c) => c.try_wait().map(|s| s.map(|e| e.code().unwrap_or(-1))),
            Child::Sandboxed(c) => c
                .try_wait()
                .map_err(|e| std::io::Error::other(e.to_string())),
            Child::Terminal(c) => c.try_wait().map(|s| s.map(|e| e.exit_code() as i32)),
        };
        match result {
            Ok(None) => return true,
            Ok(Some(code)) => {
                if let Some(handle) = &self.handle {
                    let mut accounting: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION =
                        unsafe { std::mem::zeroed() };
                    let result = unsafe {
                        QueryInformationJobObject(
                            handle.as_raw_handle(),
                            JobObjectBasicAccountingInformation,
                            (&mut accounting as *mut JOBOBJECT_BASIC_ACCOUNTING_INFORMATION).cast(),
                            std::mem::size_of_val(&accounting) as u32,
                            std::ptr::null_mut(),
                        )
                    };
                    if result != 0 && accounting.ActiveProcesses > 0 {
                        return true;
                    }
                }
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
        self.child = None;
        self.handle = None;
        self.readers.clear();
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
        self.handle.is_some()
    }
    pub fn stop(&mut self, force: bool) -> Result<V> {
        if let Some(h) = &self.handle {
            if force {
                ensure!(
                    unsafe { TerminateJobObject(h.as_raw_handle(), 1) } != 0,
                    "PROCESS_FAILED"
                );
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
        op: &str,
        p: &V,
        ctx: LaunchContext<'_>,
    ) -> Result<V> {
        let LaunchContext {
            resolved_cwd,
            resolved_exe,
            sandbox_spec,
        } = ctx;
        let unified = op == "proc.start";
        let (io_mode, p) = if op == "service.launch" {
            ensure!(p["protocol"] == "stdio-framed-v1", "NOT_SUPPORTED");
            ("framed", &p["process"])
        } else if op == "terminal.open" {
            ("pty", p)
        } else if unified {
            let io = if p["io"].is_null() {
                "pipes"
            } else {
                s(p, "io")?
            };
            ensure!(matches!(io, "pipes" | "pty" | "framed"), "INVALID_ARGUMENT");
            (io, p)
        } else {
            ("pipes", p)
        };
        let service = io_mode == "framed";
        let terminal = io_mode == "pty";

        let singleton_key = if p["singletonKey"].is_null() {
            None
        } else {
            let skey = s(p, "singletonKey")?;
            ensure!((1..=128).contains(&skey.len()), "INVALID_ARGUMENT");
            Some(skey.to_owned())
        };
        if let Some(skey) = &singleton_key {
            if let Some(existing) = st.jobs.values_mut().find(|j| {
                j.app == app
                    && j.active()
                    && !j.access_revoked
                    && j.singleton_key.as_deref() == Some(skey.as_str())
            }) {
                existing.shared_singleton = true;
                let mut reused = existing.info.clone();
                reused["reused"] = true.into();
                return Ok(reused);
            }
        }

        let use_shell = terminal || op == "process.shell" || (unified && p["shell"].is_string());
        let mut args = Vec::<String>::new();
        let exe = if let Some(path) = resolved_exe {
            if !p["args"].is_null() {
                for a in p["args"]
                    .as_array()
                    .ok_or(anyhow::anyhow!("INVALID_ARGUMENT"))?
                {
                    args.push(
                        a.as_str()
                            .ok_or(anyhow::anyhow!("INVALID_ARGUMENT"))?
                            .into(),
                    )
                }
            }
            ensure!(path.is_file(), "TOOL_MISSING");
            path.to_path_buf()
        } else if use_shell {
            let sh = s(p, "shell")?;
            let exe = match sh {
                "powershell" => {
                    if which::which("pwsh").is_ok() {
                        "pwsh"
                    } else {
                        "powershell"
                    }
                }
                "cmd" => "cmd",
                "bash" => "bash",
                "wsl" => "wsl",
                "sh" => "sh",
                "zsh" => "zsh",
                _ => bail!("INVALID_ARGUMENT"),
            };
            if sh == "wsl" && p["distribution"].is_string() {
                args.extend(["-d".into(), s(p, "distribution")?.into()])
            }
            if !terminal || p["command"].is_string() {
                for a in match sh {
                    "cmd" => vec!["/d", "/s", "/c"],
                    "bash" | "zsh" => vec!["-lc"],
                    "sh" => vec!["-c"],
                    "wsl" => vec!["--", "sh", "-lc"],
                    _ => vec!["-NoProfile", "-Command"],
                } {
                    args.push(a.into())
                }
                args.push(s(p, "command")?.into())
            }
            which::which(exe).map_err(|_| anyhow::anyhow!("TOOL_MISSING"))?
        } else {
            if !p["args"].is_null() {
                for a in p["args"]
                    .as_array()
                    .ok_or(anyhow::anyhow!("INVALID_ARGUMENT"))?
                {
                    args.push(
                        a.as_str()
                            .ok_or(anyhow::anyhow!("INVALID_ARGUMENT"))?
                            .into(),
                    )
                }
            }
            which::which(s(p, "executable")?).map_err(|_| anyhow::anyhow!("TOOL_MISSING"))?
        };
        let lifetime = if p["lifetime"].is_null() {
            "session"
        } else {
            s(p, "lifetime")?
        };
        ensure!(
            matches!(lifetime, "persistent" | "session"),
            "INVALID_ARGUMENT"
        );
        let key = id();
        let h = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        ensure!(!h.is_null(), "RESOURCE_EXHAUSTED");
        let handle = unsafe { OwnedHandle::from_raw_handle(h) };
        let mut readers = vec![];
        let updates = Arc::new(output::Updates::default());
        let mut master = None;
        let mut frames = None;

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

        let use_app_container =
            !terminal && sandbox_spec.is_some_and(|spec| spec.mode.is_sandboxed());
        let actual_sandbox_mode = if use_app_container {
            "sandbox"
        } else {
            "unsandboxed"
        };

        let (child, pid, input): (Child, Option<u32>, Option<Box<dyn Write + Send>>) = if terminal {
            let mut builder = CommandBuilder::new(&exe);
            builder.args(&args);
            if !inherit_env {
                builder.env_clear();
            }
            for (k, v) in &env_overrides {
                match v {
                    Some(val) => builder.env(k, val),
                    None => builder.env_remove(k),
                }
            }
            if let Some(cwd) = &effective_cwd {
                builder.cwd(cwd);
            }
            let pair = portable_pty::native_pty_system().openpty(size(p)?)?;
            let mut c = pair.slave.spawn_command(builder)?;
            let raw = c.as_raw_handle().ok_or(anyhow::anyhow!("PROCESS_FAILED"))?;
            if unsafe { AssignProcessToJobObject(h, raw) } == 0 {
                let _ = c.kill();
                bail!("PROCESS_FAILED")
            }
            readers.push(output::drain(
                pair.master.try_clone_reader()?,
                &key,
                2,
                updates.clone(),
            ));
            let writer = pair.master.take_writer()?;
            master = Some(pair.master);
            let pid = c.process_id();
            (Child::Terminal(c), pid, Some(writer))
        } else if use_app_container {
            use positron::platform::{windows::WindowsSandbox, PlatformSandbox, SpawnRequest};
            let spec = sandbox_spec.unwrap();
            let req = SpawnRequest {
                executable: exe.clone(),
                args: args.clone(),
                cwd: effective_cwd.clone().or_else(|| Some(spec.app_dir.clone())),
                env_overrides,
                inherit_env,
                stdin_piped: service || p["stdin"] == "pipe",
                native_window: p["window"] == "native",
            };
            let mut c = WindowsSandbox.spawn_sandboxed(spec, &req)?;
            if unsafe { AssignProcessToJobObject(h, c.as_raw_handle()) == 0 } || c.resume().is_err()
            {
                let _ = c.kill();
                bail!("PROCESS_FAILED")
            }
            let mut out = c.stdout.take().unwrap();
            readers.push(output::drain(
                c.stderr.take().unwrap(),
                &key,
                1,
                updates.clone(),
            ));
            if service {
                let (tx, rx) = mpsc::sync_channel(4);
                frames = Some(Arc::new(Mutex::new(rx)));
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
            } else {
                readers.push(output::drain(out, &key, 0, updates.clone()))
            }
            let pid = c.id();
            let input = c.stdin.take().map(|x| Box::new(x) as Box<dyn Write + Send>);
            (Child::Sandboxed(c), Some(pid), input)
        } else {
            let mut command = Command::new(&exe);
            command.args(&args);
            if !inherit_env {
                command.env_clear();
            }
            for (k, v) in &env_overrides {
                match v {
                    Some(val) => {
                        command.env(k, val);
                    }
                    None => {
                        command.env_remove(k);
                    }
                }
            }
            if let Some(cwd) = &effective_cwd {
                command.current_dir(cwd);
            }
            let mut c = command
                .creation_flags(
                    CREATE_SUSPENDED
                        | if p["window"] == "native" {
                            0
                        } else {
                            CREATE_NO_WINDOW
                        },
                )
                .stdin(if service || p["stdin"] == "pipe" {
                    Stdio::piped()
                } else {
                    Stdio::null()
                })
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()?;
            if unsafe {
                AssignProcessToJobObject(h, c.as_raw_handle()) == 0
                    || NtResumeProcess(c.as_raw_handle()) < 0
            } {
                let _ = c.kill();
                let _ = c.wait();
                bail!("PROCESS_FAILED")
            }
            let mut out = c.stdout.take().unwrap();
            readers.push(output::drain(
                c.stderr.take().unwrap(),
                &key,
                1,
                updates.clone(),
            ));
            if service {
                let (tx, rx) = mpsc::sync_channel(4);
                frames = Some(Arc::new(Mutex::new(rx)));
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
            } else {
                readers.push(output::drain(out, &key, 0, updates.clone()))
            }
            let pid = c.id();
            let input = c.stdin.take().map(|x| Box::new(x) as Box<dyn Write + Send>);
            (Child::Process(c), Some(pid), input)
        };
        let mut info = json!({"id":key,"pid":pid,"startedAt":now(),"state":"running","lifetime":lifetime,"outputTruncated":false,"executable":exe,"terminal":terminal,"io":io_mode,"sandboxMode":actual_sandbox_mode});
        if use_shell {
            info["shell"] = p["shell"].clone();
        }
        if let Some(skey) = &singleton_key {
            info["singletonKey"] = skey.clone().into();
        }
        if service {
            info["protocol"] = "stdio-framed-v1".into();
            info["jobId"] = key.clone().into()
        }
        let mut job = Job {
            info: info.clone(),
            app: app.into(),
            owner: owner.into(),
            singleton_key,
            shared_singleton: false,
            access_revoked: false,
            handle: Some(handle),
            child: Some(child),
            input: input.map(|i| Arc::new(Mutex::new(i))),
            frames,
            log: output::Log::Running(updates),
            master,
            readers,
            cancelled: false,
            deadline: p["timeoutMs"]
                .as_u64()
                .and_then(|ms| Instant::now().checked_add(Duration::from_millis(ms))),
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
