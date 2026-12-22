//! Unix sandboxed process wrapper and platform dispatch (Linux Landlock / macOS Seatbelt).
use super::{PlatformSandbox, SandboxSpec, SpawnRequest};
use anyhow::Result;
use std::process::{Child, ChildStderr, ChildStdin, ChildStdout};

pub struct SandboxedProcess {
    child: Child,
    pgid: i32,
    pub stdin: Option<ChildStdin>,
    pub stdout: Option<ChildStdout>,
    pub stderr: Option<ChildStderr>,
}

impl SandboxedProcess {
    pub fn from_child(mut child: Child) -> Self {
        let pgid = child.id() as i32;
        let stdin = child.stdin.take();
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        Self {
            child,
            pgid,
            stdin,
            stdout,
            stderr,
        }
    }

    pub fn id(&self) -> u32 {
        self.child.id()
    }

    pub fn pgid(&self) -> i32 {
        self.pgid
    }

    pub fn try_wait(&mut self) -> Result<Option<i32>> {
        Ok(self.child.try_wait()?.map(|s| s.code().unwrap_or(-1)))
    }

    pub fn kill(&mut self) -> Result<()> {
        if self.pgid > 0 {
            // SAFETY: kill(-pgid, SIGKILL) terminates the entire sandboxed process group.
            unsafe {
                libc::kill(-self.pgid, libc::SIGKILL);
            }
        }
        let _ = self.child.kill();
        Ok(())
    }
}

pub struct UnixSandbox;

impl PlatformSandbox for UnixSandbox {
    type Child = SandboxedProcess;

    fn spawn_sandboxed(&self, spec: &SandboxSpec, req: &SpawnRequest) -> Result<Self::Child> {
        #[cfg(target_os = "linux")]
        {
            super::linux::spawn_landlock(spec, req)
        }
        #[cfg(target_os = "macos")]
        {
            super::macos::spawn_seatbelt(spec, req)
        }
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        {
            let _ = (spec, req);
            anyhow::bail!("SANDBOX_UNAVAILABLE")
        }
    }
}
