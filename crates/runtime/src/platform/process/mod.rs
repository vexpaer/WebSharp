//! Native process creation, pipes, terminals and process-tree lifetime.
use super::{SandboxSpec, SpawnRequest};
use anyhow::{bail, ensure, Result};
use portable_pty::{CommandBuilder, MasterPty, PtySize};
use std::{
    io::{Read, Write},
    path::PathBuf,
    process::{Command, Stdio},
};

#[cfg(unix)]
mod unix;
#[cfg(windows)]
mod windows;
#[cfg(unix)]
use unix as os;
#[cfg(windows)]
use windows as os;

pub const SANDBOX_TERMINAL: bool = cfg!(windows);

pub fn shell(
    name: &str,
    command: Option<&str>,
    distribution: Option<&str>,
    sandboxed: bool,
) -> Result<(PathBuf, Vec<String>)> {
    let mut args = Vec::new();
    if name == "wsl" {
        if let Some(d) = distribution {
            args.extend(["-d".into(), d.into()]);
        }
    }
    if let Some(command) = command {
        let flags: &[&str] = match name {
            "cmd" => &["/d", "/s", "/c"],
            "bash" | "zsh" => &["-lc"],
            "sh" => &["-c"],
            "wsl" => &["--", "sh", "-lc"],
            "powershell" => &["-NoProfile", "-Command"],
            _ => bail!("INVALID_ARGUMENT"),
        };
        args.extend(flags.iter().map(|s| s.to_string()));
        args.push(command.to_owned());
    }
    let exe = match (name, sandboxed) {
        #[cfg(windows)]
        ("powershell", true) => os::sandbox_powershell()?,
        ("powershell", _) => which::which("pwsh")
            .or_else(|_| which::which("powershell"))
            .map_err(|_| anyhow::anyhow!("TOOL_MISSING"))?,
        _ => which::which(name).map_err(|_| anyhow::anyhow!("TOOL_MISSING"))?,
    };
    Ok((exe, args))
}

enum Child {
    Process(std::process::Child),
    #[cfg(windows)]
    Sandboxed(crate::platform::windows::SandboxedProcess),
    #[cfg(unix)]
    Sandboxed(crate::platform::unix::SandboxedProcess),
    Terminal(Box<dyn portable_pty::Child + Send + Sync>),
}

pub enum Terminal {
    Portable(Box<dyn MasterPty + Send>),
    #[cfg(windows)]
    Sandboxed(crate::platform::windows::Console),
}
impl Terminal {
    pub fn resize(&self, size: PtySize) -> Result<()> {
        match self {
            Self::Portable(pty) => pty.resize(size),
            #[cfg(windows)]
            Self::Sandboxed(console) => console.resize(size.cols, size.rows),
        }
    }
}

pub struct Process {
    child: Child,
    group: os::ProcessGroup,
}
impl Process {
    pub fn try_wait(&mut self) -> Result<Option<i32>> {
        let exit = match &mut self.child {
            Child::Process(c) => c.try_wait()?.map(|s| s.code().unwrap_or(-1)),
            Child::Sandboxed(c) => c.try_wait()?,
            Child::Terminal(c) => c.try_wait()?.map(|s| s.exit_code() as i32),
        };
        Ok(exit.filter(|_| !self.group.has_active_processes()))
    }
    pub fn terminate(&mut self) -> Result<()> {
        self.group.terminate()?;
        match &mut self.child {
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
        Ok(())
    }
}

pub struct Spawned {
    pub process: Process,
    pub pid: Option<u32>,
    pub terminal: Option<Terminal>,
    pub input: Option<Box<dyn Write + Send>>,
    pub output: Box<dyn Read + Send>,
    pub error: Option<Box<dyn Read + Send>>,
}
fn reader(r: impl Read + Send + 'static) -> Box<dyn Read + Send> {
    Box::new(r)
}
fn writer(w: impl Write + Send + 'static) -> Box<dyn Write + Send> {
    Box::new(w)
}

pub fn spawn(
    mut req: SpawnRequest,
    sandbox: Option<&SandboxSpec>,
    size: Option<PtySize>,
    _service: bool,
) -> Result<Spawned> {
    if let Some(spec) = sandbox {
        ensure!(spec.mode.is_sandboxed(), "INVALID_ARGUMENT");
        req.cwd.get_or_insert_with(|| spec.app_dir.clone());
        #[cfg(windows)]
        if !_service && size.is_none() {
            os::prepare_powershell(&req.executable, &mut req.args, &mut req.env_overrides);
        }
        let (mut c, group, terminal) = os::sandboxed(spec, &req, size)?;
        return Ok(Spawned {
            pid: Some(c.id()),
            terminal,
            input: c.stdin.take().map(writer),
            output: reader(c.stdout.take().expect("sandbox stdout")),
            error: c.stderr.take().map(reader),
            process: Process {
                group,
                child: Child::Sandboxed(c),
            },
        });
    }
    if let Some(size) = size {
        let mut builder = CommandBuilder::new(&req.executable);
        builder.args(&req.args);
        if !req.inherit_env {
            builder.env_clear();
        }
        for (key, value) in &req.env_overrides {
            if let Some(v) = value {
                builder.env(key, v)
            } else {
                builder.env_remove(key)
            }
        }
        if let Some(dir) = &req.cwd {
            builder.cwd(dir);
        }
        let pair = portable_pty::native_pty_system().openpty(size)?;
        let output = pair.master.try_clone_reader()?;
        let input = pair.master.take_writer()?;
        let mut c = pair.slave.spawn_command(builder)?;
        let group = os::terminal(c.as_mut()).inspect_err(|_| {
            let _ = c.kill();
        })?;
        return Ok(Spawned {
            pid: c.process_id(),
            terminal: Some(Terminal::Portable(pair.master)),
            input: Some(input),
            output,
            error: None,
            process: Process {
                group,
                child: Child::Terminal(c),
            },
        });
    }
    let mut command = Command::new(&req.executable);
    command.args(req.args);
    if !req.inherit_env {
        command.env_clear();
    }
    for (key, value) in req.env_overrides {
        if let Some(v) = value {
            command.env(key, v);
        } else {
            command.env_remove(key);
        }
    }
    if let Some(dir) = req.cwd {
        command.current_dir(dir);
    }
    command
        .stdin(if req.stdin_piped {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let (mut c, group) = os::plain(command, req.native_window)?;
    Ok(Spawned {
        pid: Some(c.id()),
        terminal: None,
        input: c.stdin.take().map(writer),
        output: reader(c.stdout.take().expect("piped stdout")),
        error: c.stderr.take().map(reader),
        process: Process {
            group,
            child: Child::Process(c),
        },
    })
}
