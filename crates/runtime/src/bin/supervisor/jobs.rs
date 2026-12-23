use super::*;
use portable_pty::{CommandBuilder, MasterPty, PtySize};
use std::{
    process::{Command, Stdio},
    sync::mpsc,
};

#[cfg(windows)]
use std::os::windows::{
    io::{AsRawHandle, FromRawHandle, OwnedHandle},
    process::CommandExt,
};
#[cfg(windows)]
use windows_sys::Win32::{
    Foundation::*,
    System::{JobObjects::*, Threading::*},
};
#[cfg(windows)]
#[link(name = "ntdll")]
extern "system" {
    fn NtResumeProcess(handle: HANDLE) -> i32;
}

pub type Input = Arc<Mutex<Box<dyn Write + Send>>>;
pub type Frames = Arc<Mutex<mpsc::Receiver<Vec<u8>>>>;

#[cfg(windows)]
fn sandbox_powershell() -> Result<PathBuf> {
    use std::env::var_os;
    let root = PathBuf::from(var_os("SystemRoot").ok_or(anyhow::anyhow!("TOOL_MISSING"))?);
    let system = root.join("System32");
    let directories: Vec<_> = ["ProgramW6432", "ProgramFiles", "ProgramFiles(x86)"]
        .into_iter()
        .filter_map(var_os)
        .map(PathBuf::from)
        .chain([system.clone()])
        .collect();
    let targets: Vec<_> = directories
        .iter()
        .filter_map(|p| p.canonicalize().ok())
        .collect();
    let system_install = |path: &std::path::Path, roots: &[PathBuf]| {
        roots.iter().any(|dir| path.starts_with(dir))
            && !path
                .iter()
                .any(|s| s.to_string_lossy().eq_ignore_ascii_case("WindowsApps"))
            && path
                .file_name()
                .is_some_and(|s| s.to_string_lossy().eq_ignore_ascii_case("pwsh.exe"))
    };
    // Check both the PATH entry and the final target, including links.
    if let Ok(mut candidates) = which::which_all("pwsh.exe") {
        if let Some(path) = candidates.find(|p| {
            system_install(p, &directories)
                && p.canonicalize()
                    .is_ok_and(|real| system_install(&real, &targets))
        }) {
            return Ok(path);
        }
    }
    let legacy = system.join(r"WindowsPowerShell\v1.0\powershell.exe");
    ensure!(legacy.is_file(), "TOOL_MISSING");
    Ok(legacy)
}

#[cfg(windows)]
fn prepare_powershell(
    exe: &std::path::Path,
    args: &mut Vec<String>,
    env: &mut Vec<(String, Option<String>)>,
) {
    let Some(name) = exe.file_name().and_then(|s| s.to_str()) else {
        return;
    };
    if !["powershell.exe", "pwsh.exe"]
        .iter()
        .any(|n| name.eq_ignore_ascii_case(n))
    {
        return;
    }
    // A supervisor launched from another PowerShell version can inherit
    // incompatible modules. Start with the selected engine's own cmdlets.
    let default_modules = !env
        .iter()
        .any(|(k, _)| k.eq_ignore_ascii_case("PSModulePath"));
    if default_modules {
        if let Some(dir) = exe.parent() {
            env.push((
                "PSModulePath".into(),
                Some(dir.join("Modules").to_string_lossy().into_owned()),
            ));
        }
    }
    // Both process.spawn and proc.start can run inline commands. Leave
    // script files, stdin scripts, encoded commands and custom formats alone.
    let [options @ .., flag, command] = args.as_slice() else {
        return;
    };
    if command == "-"
        || !(flag.eq_ignore_ascii_case("-Command") || flag.eq_ignore_ascii_case("-c"))
        || !options.iter().all(|opt| {
            ["-NoLogo", "-NoProfile", "-NonInteractive"]
                .iter()
                .any(|s| opt.eq_ignore_ascii_case(s))
        })
    {
        return;
    }
    let script = powershell_pipeline(command, env, default_modules);
    let interactive = !options
        .iter()
        .any(|s| s.eq_ignore_ascii_case("-NonInteractive"));
    args.truncate(options.len());
    if interactive {
        args.push("-NonInteractive".into());
    }
    args.extend([
        "-OutputFormat".into(),
        "Text".into(),
        "-Command".into(),
        script,
    ]);
}

#[cfg(windows)]
fn powershell_pipeline(
    command: &str,
    env: &mut Vec<(String, Option<String>)>,
    default_modules: bool,
) -> String {
    // PowerShell 7 can emit ANSI formatting even with -OutputFormat Text
    // when the parent advertises a color terminal. Pipes carry plain text.
    let mut script = String::from("if ($PSStyle) { $PSStyle.OutputRendering = 'PlainText' }\n");
    // AppContainer retargets these three variables *after* CreateProcessW.
    // Carry explicit overrides as data, never as command-line literals.
    for name in ["TEMP", "TMP", "LOCALAPPDATA"] {
        let Some((_, value)) = env
            .iter()
            .rev()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
        else {
            continue;
        };
        let saved = format!("WEBSHARP_{}_{}", name, uuid::Uuid::new_v4().simple());
        env.push((saved.clone(), value.clone()));
        script.push_str(&format!("$env:{name}=$env:{saved};$env:{saved}=$null;\n"));
    }
    // Windows PowerShell adds machine-wide module paths at startup. Resolve
    // the built-in cmdlets from PSHOME before discovery scans unrelated
    // modules on a cold profile. Preserve an explicit module search path.
    if default_modules {
        for module in [
            "Microsoft.PowerShell.Management",
            "Microsoft.PowerShell.Utility",
        ] {
            script.push_str(&format!(
                "Import-Module -Name \"$PSHOME\\Modules\\{module}\\{module}.psd1\" -ErrorAction Stop\n"
            ));
        }
    }
    // PowerShell can fail to initialize its drive when it cannot enumerate
    // a parent of the working directory. Root a session-only drive directly
    // at the already accessible cwd, without granting access to its parents.
    script.push_str(
        "if ($PWD.ProviderPath -ne [Environment]::CurrentDirectory) {\n\
         New-PSDrive -Name WebSharp -PSProvider FileSystem -Root ([Environment]::CurrentDirectory) -ErrorAction Stop | Out-Null\n\
         Set-Location -LiteralPath 'WebSharp:\\' -ErrorAction Stop\n\
         }\n",
    );
    // A pending formatting table (e.g. Get-Location) can be lost at 'exit'.
    // Finish each object before the producer continues, without consuming stdin.
    script.push_str(&format!(
        "& {{\n{command}\nif (!$?) {{ exit 1 }}\n}} | ForEach-Object {{ $_ | Out-Default }}"
    ));
    script
}

enum Child {
    Process(std::process::Child),
    #[cfg(windows)]
    Sandboxed(websharp::platform::windows::SandboxedProcess),
    #[cfg(unix)]
    Sandboxed(websharp::platform::unix::SandboxedProcess),
    Terminal(Box<dyn portable_pty::Child + Send + Sync>),
}

#[cfg(windows)]
struct ProcessGroup(OwnedHandle);

#[cfg(windows)]
impl ProcessGroup {
    fn create() -> Result<Self> {
        let h = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        ensure!(!h.is_null(), "RESOURCE_EXHAUSTED");
        Ok(Self(unsafe { OwnedHandle::from_raw_handle(h) }))
    }

    fn raw(&self) -> HANDLE {
        self.0.as_raw_handle()
    }

    fn has_active_processes(&self) -> bool {
        let mut accounting: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION = unsafe { std::mem::zeroed() };
        let result = unsafe {
            QueryInformationJobObject(
                self.0.as_raw_handle(),
                JobObjectBasicAccountingInformation,
                (&mut accounting as *mut JOBOBJECT_BASIC_ACCOUNTING_INFORMATION).cast(),
                std::mem::size_of_val(&accounting) as u32,
                std::ptr::null_mut(),
            )
        };
        result != 0 && accounting.ActiveProcesses > 0
    }

    fn terminate(&self) -> Result<()> {
        ensure!(
            unsafe { TerminateJobObject(self.0.as_raw_handle(), 1) } != 0,
            "PROCESS_FAILED"
        );
        Ok(())
    }
}

#[cfg(unix)]
struct ProcessGroup {
    pgid: i32,
}

#[cfg(unix)]
impl ProcessGroup {
    fn new(pgid: i32) -> Self {
        Self { pgid }
    }

    fn has_active_processes(&self) -> bool {
        if self.pgid <= 0 {
            return false;
        }
        // SAFETY: signal 0 probes whether any process remains in the group.
        unsafe { libc::kill(-self.pgid, 0) == 0 }
    }

    fn terminate(&self) -> Result<()> {
        if self.pgid <= 0 {
            return Ok(());
        }
        // SAFETY: SIGKILL terminates every process in the managed group.
        let rc = unsafe { libc::kill(-self.pgid, libc::SIGKILL) };
        if rc != 0 {
            let err = std::io::Error::last_os_error();
            if err.raw_os_error() != Some(libc::ESRCH) {
                bail!("PROCESS_FAILED");
            }
        }
        Ok(())
    }
}

pub struct LaunchContext<'a> {
    pub resolved_cwd: Option<&'a std::path::Path>,
    pub resolved_exe: Option<&'a std::path::Path>,
    pub sandbox_spec: Option<&'a websharp::platform::SandboxSpec>,
}

pub struct Job {
    pub info: V,
    pub app: String,
    pub owner: String,
    pub singleton_key: Option<String>,
    pub shared_singleton: bool,
    pub access_revoked: bool,
    group: Option<ProcessGroup>,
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
                group: None,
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
                if self
                    .group
                    .as_ref()
                    .is_some_and(ProcessGroup::has_active_processes)
                {
                    return true;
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
        self.group = None;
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
        self.group.is_some()
    }

    pub fn stop(&mut self, force: bool) -> Result<V> {
        if let Some(group) = &self.group {
            if force {
                group.terminate()?;
                if let Some(child) = self.child.as_mut() {
                    match child {
                        Child::Process(c) => {
                            let _ = c.kill();
                        }
                        Child::Sandboxed(c) => {
                            let _ = c.kill();
                        }
                        Child::Terminal(c) => {
                            let _ = c.kill();
                        }
                    }
                }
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
        let use_os_sandbox = !terminal && sandbox_spec.is_some_and(|spec| spec.mode.is_sandboxed());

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
                "powershell" => "powershell",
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
                args.push(s(p, "command")?.into());
            }
            match exe {
                #[cfg(windows)]
                "powershell" if use_os_sandbox => sandbox_powershell()?,
                "powershell" => which::which("pwsh")
                    .or_else(|_| which::which("powershell"))
                    .map_err(|_| anyhow::anyhow!("TOOL_MISSING"))?,
                _ => which::which(exe).map_err(|_| anyhow::anyhow!("TOOL_MISSING"))?,
            }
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
        #[cfg(windows)]
        if use_os_sandbox && io_mode == "pipes" {
            prepare_powershell(&exe, &mut args, &mut env_overrides);
        }
        let inherit_env = p["inheritEnv"] != false;
        let effective_cwd: Option<PathBuf> = resolved_cwd
            .map(PathBuf::from)
            .or_else(|| p["cwd"].as_str().map(PathBuf::from));

        let actual_sandbox_mode = if use_os_sandbox {
            "sandbox"
        } else {
            "unsandboxed"
        };

        #[cfg(windows)]
        let (group, child, pid, input): (
            ProcessGroup,
            Child,
            Option<u32>,
            Option<Box<dyn Write + Send>>,
        ) = {
            let group = ProcessGroup::create()?;
            if terminal {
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
                if unsafe { AssignProcessToJobObject(group.raw(), raw) } == 0 {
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
                (group, Child::Terminal(c), pid, Some(writer))
            } else if use_os_sandbox {
                use websharp::platform::{windows::WindowsSandbox, PlatformSandbox, SpawnRequest};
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
                if unsafe { AssignProcessToJobObject(group.raw(), c.as_raw_handle()) == 0 }
                    || c.resume().is_err()
                {
                    let _ = c.kill();
                    bail!("PROCESS_FAILED")
                }
                frames = spawn_output_readers(
                    service,
                    &key,
                    c.stdout.take().unwrap(),
                    c.stderr.take().unwrap(),
                    updates.clone(),
                    &mut readers,
                );
                let pid = c.id();
                let input = c.stdin.take().map(|x| Box::new(x) as Box<dyn Write + Send>);
                (group, Child::Sandboxed(c), Some(pid), input)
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
                    AssignProcessToJobObject(group.raw(), c.as_raw_handle()) == 0
                        || NtResumeProcess(c.as_raw_handle()) < 0
                } {
                    let _ = c.kill();
                    let _ = c.wait();
                    bail!("PROCESS_FAILED")
                }
                frames = spawn_output_readers(
                    service,
                    &key,
                    c.stdout.take().unwrap(),
                    c.stderr.take().unwrap(),
                    updates.clone(),
                    &mut readers,
                );
                let pid = c.id();
                let input = c.stdin.take().map(|x| Box::new(x) as Box<dyn Write + Send>);
                (group, Child::Process(c), Some(pid), input)
            }
        };

        #[cfg(unix)]
        let (group, child, pid, input): (
            ProcessGroup,
            Child,
            Option<u32>,
            Option<Box<dyn Write + Send>>,
        ) = if terminal {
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
            let c = pair.slave.spawn_command(builder)?;
            readers.push(output::drain(
                pair.master.try_clone_reader()?,
                &key,
                2,
                updates.clone(),
            ));
            let writer = pair.master.take_writer()?;
            master = Some(pair.master);
            let pid = c.process_id();
            let group = ProcessGroup::new(pid.unwrap_or(0) as i32);
            (group, Child::Terminal(c), pid, Some(writer))
        } else if use_os_sandbox {
            use websharp::platform::{unix::UnixSandbox, PlatformSandbox, SpawnRequest};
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
            let mut c = UnixSandbox.spawn_sandboxed(spec, &req)?;
            frames = spawn_output_readers(
                service,
                &key,
                c.stdout.take().unwrap(),
                c.stderr.take().unwrap(),
                updates.clone(),
                &mut readers,
            );
            let pid = c.id();
            let group = ProcessGroup::new(c.pgid());
            let input = c.stdin.take().map(|x| Box::new(x) as Box<dyn Write + Send>);
            (group, Child::Sandboxed(c), Some(pid), input)
        } else {
            use std::os::unix::process::CommandExt;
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
            command
                .stdin(if service || p["stdin"] == "pipe" {
                    Stdio::piped()
                } else {
                    Stdio::null()
                })
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());
            // SAFETY: setpgid(0, 0) is async-signal-safe and isolates child process group.
            unsafe {
                command.pre_exec(|| {
                    if libc::setpgid(0, 0) != 0 {
                        return Err(std::io::Error::last_os_error());
                    }
                    Ok(())
                });
            }
            let mut c = command.spawn()?;
            frames = spawn_output_readers(
                service,
                &key,
                c.stdout.take().unwrap(),
                c.stderr.take().unwrap(),
                updates.clone(),
                &mut readers,
            );
            let pid = c.id();
            let group = ProcessGroup::new(pid as i32);
            let input = c.stdin.take().map(|x| Box::new(x) as Box<dyn Write + Send>);
            (group, Child::Process(c), Some(pid), input)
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
            group: Some(group),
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
