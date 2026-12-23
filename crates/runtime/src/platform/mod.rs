//! Layer 4 cross-platform OS boundary (`mod platform`).
//!
//! Defines the platform-agnostic sandbox contract (`SandboxMode`, `SandboxSpec`,
//! `SpawnRequest`, `PlatformSandbox`) implemented by Windows AppContainer today
//! and ready for macOS App Sandbox & Linux Landlock LSM in Phase 4.
use anyhow::{bail, Result};
use sha2::{Digest, Sha256};
use std::path::PathBuf;

#[cfg(target_os = "linux")]
pub mod linux;
pub mod macos;
#[cfg(unix)]
pub mod unix;
#[cfg(windows)]
pub mod windows;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum SandboxMode {
    /// Default OS-enforced kernel isolation (Windows AppContainer / macOS App Sandbox / Linux Landlock).
    #[default]
    Sandbox,
    /// Full host user privileges; only toggleable manually by the user in Extension Dashboard.
    Unsandboxed,
}

impl SandboxMode {
    pub fn parse(raw: &str) -> Result<Self> {
        Ok(match raw {
            "sandbox" => Self::Sandbox,
            "unsandboxed" => Self::Unsandboxed,
            _ => bail!("INVALID_ARGUMENT"),
        })
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Sandbox => "sandbox",
            Self::Unsandboxed => "unsandboxed",
        }
    }

    pub fn is_sandboxed(self) -> bool {
        matches!(self, Self::Sandbox)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SandboxGrant {
    pub path: PathBuf,
    pub writable: bool,
}

#[derive(Debug, Clone)]
pub struct SandboxSpec {
    pub app_key: String,
    pub mode: SandboxMode,
    pub app_dir: PathBuf,
    pub cache_dir: PathBuf,
    pub artifacts_dir: PathBuf,
    pub selections: Vec<SandboxGrant>,
    pub allow_network: bool,
}

impl SandboxSpec {
    /// Deterministic, valid OS container profile name (<= 64 ASCII chars).
    pub fn container_name(&self) -> String {
        let digest = format!("{:x}", Sha256::digest(self.app_key.as_bytes()));
        format!("websharp.app.{}", &digest[..24])
    }

    /// Collect all filesystem ACL grants required by this sandboxed process.
    pub fn effective_grants(&self) -> Vec<SandboxGrant> {
        let mut grants = Vec::with_capacity(3 + self.selections.len());
        grants.push(SandboxGrant {
            path: self.app_dir.clone(),
            writable: true,
        });
        grants.push(SandboxGrant {
            path: self.cache_dir.clone(),
            writable: true,
        });
        grants.push(SandboxGrant {
            path: self.artifacts_dir.clone(),
            writable: false,
        });
        grants.extend(self.selections.iter().cloned());
        grants
    }
}

#[derive(Debug, Clone)]
pub struct SpawnRequest {
    pub executable: PathBuf,
    pub args: Vec<String>,
    pub cwd: Option<PathBuf>,
    pub env_overrides: Vec<(String, Option<String>)>,
    pub inherit_env: bool,
    pub stdin_piped: bool,
    pub native_window: bool,
}

/// Platform-specific sandbox backend trait.
pub trait PlatformSandbox {
    type Child;
    fn spawn_sandboxed(&self, spec: &SandboxSpec, req: &SpawnRequest) -> Result<Self::Child>;
}

/// Standard Win32 CommandLineToArgvW-compatible argument quoting.
pub fn quote_windows_arg(arg: &str) -> String {
    if !arg.is_empty() && !arg.chars().any(|c| matches!(c, ' ' | '\t' | '"')) {
        return arg.to_owned();
    }
    let mut out = String::with_capacity(arg.len() + 2);
    out.push('"');
    let mut backslashes = 0usize;
    for ch in arg.chars() {
        match ch {
            '\\' => backslashes += 1,
            '"' => {
                for _ in 0..backslashes * 2 + 1 {
                    out.push('\\');
                }
                backslashes = 0;
                out.push('"');
            }
            other => {
                for _ in 0..backslashes {
                    out.push('\\');
                }
                backslashes = 0;
                out.push(other);
            }
        }
    }
    for _ in 0..backslashes * 2 {
        out.push('\\');
    }
    out.push('"');
    out
}

pub fn build_windows_cmdline(executable: &std::path::Path, args: &[String]) -> String {
    let mut cmd = quote_windows_arg(&executable.to_string_lossy());
    for arg in args {
        cmd.push(' ');
        cmd.push_str(&quote_windows_arg(arg));
    }
    cmd
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sandbox_mode_defaults_to_sandbox_and_generates_stable_container_name() -> Result<()> {
        assert_eq!(SandboxMode::default(), SandboxMode::Sandbox);
        assert_eq!(SandboxMode::parse("sandbox")?, SandboxMode::Sandbox);
        assert_eq!(SandboxMode::parse("unsandboxed")?, SandboxMode::Unsandboxed);
        assert!(SandboxMode::parse("full").is_err());

        let spec = SandboxSpec {
            app_key: "profile-1|https://studio.example".into(),
            mode: SandboxMode::Sandbox,
            app_dir: PathBuf::from("/apps/a/data"),
            cache_dir: PathBuf::from("/apps/a/cache"),
            artifacts_dir: PathBuf::from("/artifacts"),
            selections: vec![SandboxGrant {
                path: PathBuf::from("/projects/demo"),
                writable: false,
            }],
            allow_network: false,
        };
        let name = spec.container_name();
        assert!(name.starts_with("websharp.app."));
        assert_eq!(name.len(), 13 + 24);
        assert_eq!(name, spec.container_name());

        let grants = spec.effective_grants();
        assert_eq!(grants.len(), 4);
        assert!(grants[0].writable);
        assert!(grants[1].writable);
        assert!(!grants[2].writable);
        assert!(!grants[3].writable);
        Ok(())
    }

    #[test]
    fn quotes_windows_command_line_safely() {
        assert_eq!(quote_windows_arg("simple"), "simple");
        assert_eq!(quote_windows_arg("hello world"), "\"hello world\"");
        assert_eq!(quote_windows_arg("a\"b"), "\"a\\\"b\"");
        assert_eq!(
            quote_windows_arg("C:\\Program Files\\"),
            "\"C:\\Program Files\\\\\""
        );
        assert_eq!(
            build_windows_cmdline(
                std::path::Path::new("C:\\Tools\\app.exe"),
                &["--flag".into(), "my file.txt".into()]
            ),
            "C:\\Tools\\app.exe --flag \"my file.txt\""
        );
    }

    #[test]
    fn generates_least_privilege_macos_seatbelt_profile() {
        let spec = SandboxSpec {
            app_key: "p|https://studio.example".into(),
            mode: SandboxMode::Sandbox,
            app_dir: PathBuf::from("/Users/dev/Library/Application Support/WebSharp/apps/a/data"),
            cache_dir: PathBuf::from(
                "/Users/dev/Library/Application Support/WebSharp/apps/a/cache",
            ),
            artifacts_dir: PathBuf::from(
                "/Users/dev/Library/Application Support/WebSharp/artifacts",
            ),
            selections: vec![SandboxGrant {
                path: PathBuf::from("/Users/dev/Projects/My \"Demo\""),
                writable: false,
            }],
            allow_network: false,
        };
        let sbpl = macos::build_seatbelt_profile(&spec, std::path::Path::new("/usr/bin/env"));
        assert!(sbpl.contains("(deny default)"));
        assert!(sbpl.contains("(allow file-read* file-write* (subpath \"/Users/dev/Library/Application Support/WebSharp/apps/a/data\"))"));
        assert!(sbpl.contains("(allow file-read* (subpath \"/Users/dev/Library/Application Support/WebSharp/artifacts\"))"));
        assert!(
            sbpl.contains("(allow file-read* (subpath \"/Users/dev/Projects/My \\\"Demo\\\"\"))")
        );
        assert!(sbpl.contains("(deny network*)"));
        assert!(!sbpl.contains("(allow network-outbound"));

        let mut net_spec = spec;
        net_spec.allow_network = true;
        let sbpl_net =
            macos::build_seatbelt_profile(&net_spec, std::path::Path::new("/usr/bin/env"));
        assert!(sbpl_net.contains("(allow network-outbound"));
    }
}
