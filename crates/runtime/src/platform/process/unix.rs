use super::*;
use crate::platform::{
    unix::{SandboxedProcess, UnixSandbox},
    PlatformSandbox,
};
use std::os::unix::process::CommandExt;

pub(super) struct ProcessGroup {
    pgid: i32,
}

impl ProcessGroup {
    fn new(pgid: i32) -> Self {
        Self { pgid }
    }

    pub(super) fn has_active_processes(&self) -> bool {
        if self.pgid <= 0 {
            return false;
        }
        // SAFETY: signal 0 probes whether any process remains in the group.
        unsafe { libc::kill(-self.pgid, 0) == 0 }
    }

    pub(super) fn terminate(&self) -> Result<()> {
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

pub(super) fn terminal(child: &mut dyn portable_pty::Child) -> Result<ProcessGroup> {
    let pid = child
        .process_id()
        .ok_or_else(|| anyhow::anyhow!("PROCESS_FAILED"))?;
    Ok(ProcessGroup::new(pid as i32))
}
pub(super) fn sandboxed(
    spec: &SandboxSpec,
    req: &SpawnRequest,
    size: Option<PtySize>,
) -> Result<(SandboxedProcess, ProcessGroup, Option<Terminal>)> {
    ensure!(size.is_none(), "SANDBOX_UNAVAILABLE");
    let child = UnixSandbox.spawn_sandboxed(spec, req)?;
    let group = ProcessGroup::new(child.pgid());
    Ok((child, group, None))
}
pub(super) fn plain(
    mut command: Command,
    _native: bool,
) -> Result<(std::process::Child, ProcessGroup)> {
    let child = command.process_group(0).spawn()?;
    let group = ProcessGroup::new(child.id() as i32);
    Ok((child, group))
}
