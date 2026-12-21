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
    Terminal(Box<dyn portable_pty::Child + Send + Sync>),
}
pub struct Job {
    pub info: V,
    pub app: String,
    pub owner: String,
    pub access_revoked: bool,
    handle: Option<OwnedHandle>,
    child: Option<Child>,
    pub input: Option<Input>,
    pub frames: Option<Frames>,
    master: Option<Box<dyn MasterPty + Send>>,
    readers: Vec<thread::JoinHandle<()>>,
    cancelled: bool,
    deadline: Option<Instant>,
}
pub fn path(key: &str, ch: &str) -> PathBuf {
    home().join("spool").join(format!("{key}.{ch}"))
}
const SEG: u64 = 16 * 1024 * 1024;
fn drain(mut r: impl Read + Send + 'static, key: &str, ch: &str) -> thread::JoinHandle<()> {
    let file = path(key, ch);
    thread::spawn(move || {
        let mut buf = [0; 65536];
        let mut offset = 0;
        let mut out = None;
        while let Ok(n) = r.read(&mut buf) {
            if n == 0 {
                break;
            }
            let mut part = &buf[..n];
            while !part.is_empty() {
                if offset % SEG == 0 {
                    let i = offset / SEG;
                    out = File::create(file.with_added_extension(i.to_string())).ok();
                    if i >= 2 {
                        let _ = fs::remove_file(file.with_added_extension((i - 2).to_string()));
                    }
                }
                let size = part.len().min((SEG - offset % SEG) as usize);
                if let Some(f) = &mut out {
                    if f.write_all(&part[..size]).is_err() {
                        out = None
                    }
                }
                offset += size as u64;
                part = &part[size..];
            }
        }
    })
}
pub fn log(key: &str, ch: &str, from: u64) -> Result<(File, u64, u64)> {
    ensure!(
        matches!(ch, "stdout" | "stderr" | "pty"),
        "INVALID_ARGUMENT"
    );
    let base = path(key, ch);
    let mut i = from / SEG;
    let file = match File::open(base.with_added_extension(i.to_string())) {
        Ok(f) => f,
        Err(_) => {
            let mut found = None;
            for entry in fs::read_dir(home().join("spool"))?.flatten() {
                let p = entry.path();
                if p.with_extension("") == base {
                    if let Some(n) = p
                        .extension()
                        .and_then(|e| e.to_str())
                        .and_then(|e| e.parse::<u64>().ok())
                    {
                        if n >= i {
                            found = Some(found.map_or(n, |prev: u64| prev.min(n)))
                        }
                    }
                }
            }
            i = found.ok_or(anyhow::anyhow!("NOT_FOUND"))?;
            File::open(base.with_added_extension(i.to_string()))?
        }
    };
    let start = from.max(i * SEG);
    let len = file.metadata()?.len().saturating_sub(start % SEG);
    Ok((file, start, len))
}
fn size(p: &V) -> Result<PtySize> {
    let dim = |k: &str| {
        p[k].as_u64()
            .filter(|n| (1..=4096).contains(n))
            .map(|n| n as u16)
            .ok_or(anyhow::anyhow!("INVALID_ARGUMENT"))
    };
    Ok(PtySize {
        rows: dim("rows")?,
        cols: dim("cols")?,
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
        st.jobs.insert(
            r.get(0)?,
            Job {
                info,
                app: r.get(1)?,
                owner: String::new(),
                access_revoked: false,
                child: None,
                handle: None,
                input: None,
                frames: None,
                master: None,
                readers: vec![],
                cancelled: false,
                deadline: None,
            },
        );
    }
    Ok(())
}
pub fn monitor(st: Shared) {
    thread::spawn(move || loop {
        thread::sleep(Duration::from_millis(50));
        let mut state = st.lock().unwrap();
        let state = &mut *state;
        state.tickets.retain(|_, t| t.expires > Instant::now());
        state.cursors.retain(|_, c| c.expires > Instant::now());
        for job in state.jobs.values_mut().filter(|j| j.child.is_some()) {
            if job.deadline.is_some_and(|t| t <= Instant::now()) {
                let _ = job.stop(true);
                job.deadline = None
            }
            let result = match job.child.as_mut().unwrap() {
                Child::Process(c) => c.try_wait().map(|s| s.map(|e| e.code().unwrap_or(-1))),
                Child::Terminal(c) => c.try_wait().map(|s| s.map(|e| e.exit_code() as i32)),
            };
            match result {
                Ok(None) => continue,
                Ok(Some(code)) => {
                    if let Some(handle) = &job.handle {
                        let mut accounting: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION =
                            unsafe { std::mem::zeroed() };
                        let result = unsafe {
                            QueryInformationJobObject(
                                handle.as_raw_handle(),
                                JobObjectBasicAccountingInformation,
                                (&mut accounting as *mut JOBOBJECT_BASIC_ACCOUNTING_INFORMATION)
                                    .cast(),
                                std::mem::size_of_val(&accounting) as u32,
                                std::ptr::null_mut(),
                            )
                        };
                        if result != 0 && accounting.ActiveProcesses > 0 {
                            continue;
                        }
                    }
                    job.master = None;
                    job.input = None;
                    if !job.readers.iter().all(|r| r.is_finished()) {
                        continue;
                    }
                    job.info["exitCode"] = code.into();
                    job.info["state"] = if job.cancelled { "cancelled" } else { "exited" }.into();
                    job.info["endedAt"] = now().into();
                }
                Err(_) => job.info["state"] = "unknown".into(),
            }
            job.child = None;
            job.handle = None;
            let _ = job.save(&state.db);
        }
    });
}
impl Job {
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
    pub fn launch(st: &mut State, app: &str, owner: &str, op: &str, p: &V) -> Result<V> {
        let service = op == "service.launch";
        let p = if service {
            ensure!(p["protocol"] == "stdio-framed-v1", "NOT_SUPPORTED");
            &p["process"]
        } else {
            p
        };
        let terminal = op == "terminal.open";
        let mut args = Vec::<String>::new();
        let exe = if terminal || op == "process.shell" {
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
                _ => bail!("INVALID_ARGUMENT"),
            };
            if sh == "wsl" && p["distribution"].is_string() {
                args.extend(["-d".into(), s(p, "distribution")?.into()])
            }
            if !terminal {
                for a in match sh {
                    "cmd" => vec!["/d", "/s", "/c"],
                    "bash" => vec!["-lc"],
                    "wsl" => vec!["--", "sh", "-lc"],
                    _ => vec!["-NoProfile", "-Command"],
                } {
                    args.push(a.into())
                }
                args.push(s(p, "command")?.into())
            }
            exe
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
            s(p, "executable")?
        };
        let exe = which::which(exe).map_err(|_| anyhow::anyhow!("TOOL_MISSING"))?;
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
        let mut master = None;
        let mut frames = None;
        let mut command = Command::new(&exe);
        let mut builder = CommandBuilder::new(&exe);
        command.args(&args);
        builder.args(&args);
        if p["inheritEnv"] == false {
            command.env_clear();
            builder.env_clear()
        }
        if let Some(env) = p["env"].as_object() {
            for (k, v) in env {
                if v.is_null() {
                    command.env_remove(k);
                    builder.env_remove(k)
                } else {
                    let v = s(&p["env"], k)?;
                    command.env(k, v);
                    builder.env(k, v)
                }
            }
        }
        if let Some(cwd) = p["cwd"].as_str() {
            command.current_dir(cwd);
            builder.cwd(cwd)
        }
        let (child, pid, input): (Child, Option<u32>, Option<Box<dyn Write + Send>>) = if terminal {
            let pair = portable_pty::native_pty_system().openpty(size(p)?)?;
            let mut c = pair.slave.spawn_command(builder)?;
            let raw = c.as_raw_handle().ok_or(anyhow::anyhow!("PROCESS_FAILED"))?;
            if unsafe { AssignProcessToJobObject(h, raw) } == 0 {
                let _ = c.kill();
                bail!("PROCESS_FAILED")
            }
            readers.push(drain(pair.master.try_clone_reader()?, &key, "pty"));
            let writer = pair.master.take_writer()?;
            master = Some(pair.master);
            let pid = c.process_id();
            (Child::Terminal(c), pid, Some(writer))
        } else {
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
            readers.push(drain(c.stderr.take().unwrap(), &key, "stderr"));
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
                readers.push(drain(out, &key, "stdout"))
            }
            let pid = c.id();
            let input = c.stdin.take().map(|x| Box::new(x) as Box<dyn Write + Send>);
            (Child::Process(c), Some(pid), input)
        };
        let mut info = json!({"id":key,"pid":pid,"startedAt":now(),"state":"running","lifetime":lifetime,"outputTruncated":false,"executable":exe,"terminal":terminal});
        if terminal || op == "process.shell" {
            info["shell"] = p["shell"].clone();
        }
        if service {
            info["protocol"] = "stdio-framed-v1".into();
            info["jobId"] = key.clone().into()
        }
        let mut job = Job {
            info: info.clone(),
            app: app.into(),
            owner: owner.into(),
            access_revoked: false,
            handle: Some(handle),
            child: Some(child),
            input: input.map(|i| Arc::new(Mutex::new(i))),
            frames,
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
        st.jobs.insert(key, job);
        Ok(info)
    }
}
