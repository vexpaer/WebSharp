//! Unix platform sandbox placeholder (Phase 4 fills in macOS App Sandbox and Linux Landlock LSM).
use super::{PlatformSandbox, SandboxSpec, SpawnRequest};
use anyhow::{bail, Result};

pub struct UnixSandbox;

impl PlatformSandbox for UnixSandbox {
    type Child = std::process::Child;

    fn spawn_sandboxed(&self, _spec: &SandboxSpec, _req: &SpawnRequest) -> Result<Self::Child> {
        bail!("SANDBOX_UNAVAILABLE")
    }
}
