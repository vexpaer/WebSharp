//! OS adapters for isolation, process trees and native terminals.
pub mod process;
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
pub enum LocalAccess {
    /// No local access: no workspace directory allocated/accessible, no file I/O, no local process execution.
    /// Picking a directory via `fs.select` (with user gesture) upgrades directly to `Sandbox`.
    None,
    /// Default OS-enforced kernel isolation (Windows AppContainer / macOS Seatbelt / Linux Landlock).
    /// Confines both file operations and child processes to approved workspace/selected directories.
    #[default]
    Sandbox,
    /// Unsandboxed global local access (sensitive permission).
    /// Allows `root: "host"` paths and runs child processes with full host user privileges.
    Global,
}

impl LocalAccess {
    pub fn parse(raw: &str) -> Result<Self> {
        Ok(match raw {
            "none" => Self::None,
            "sandbox" => Self::Sandbox,
            "global" => Self::Global,
            _ => bail!("INVALID_ARGUMENT"),
        })
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Sandbox => "sandbox",
            Self::Global => "global",
        }
    }

    pub fn is_none(self) -> bool {
        matches!(self, Self::None)
    }

    pub fn is_sandboxed(self) -> bool {
        matches!(self, Self::Sandbox)
    }

    pub fn is_global(self) -> bool {
        matches!(self, Self::Global)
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
    /// Persistent app workspace (`root: "app"`), present ONLY when storage permission was granted.
    pub app_dir: Option<PathBuf>,
    /// Persistent app cache (`root: "cache"`), present ONLY when storage permission was granted.
    pub cache_dir: Option<PathBuf>,
    /// Ephemeral per-job sandbox scratch directory used when no persistent app workspace is granted.
    pub runtime_dir: PathBuf,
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

    /// Default working directory for a sandboxed process when caller omits `cwd`.
    pub fn default_cwd(&self) -> PathBuf {
        if let Some(dir) = &self.app_dir {
            return dir.clone();
        }
        if let Some(sel) = self.selections.iter().rev().find(|g| g.path.is_dir()) {
            return sel.path.clone();
        }
        self.runtime_dir.clone()
    }

    /// Collect all filesystem ACL grants required by this sandboxed process.
    pub fn effective_grants(&self) -> Vec<SandboxGrant> {
        let mut grants = Vec::with_capacity(4 + self.selections.len());
        if let Some(app_dir) = &self.app_dir {
            grants.push(SandboxGrant {
                path: app_dir.clone(),
                writable: true,
            });
        }
        if let Some(cache_dir) = &self.cache_dir {
            grants.push(SandboxGrant {
                path: cache_dir.clone(),
                writable: true,
            });
        }
        if self.app_dir.is_none() || self.cache_dir.is_none() {
            grants.push(SandboxGrant {
                path: self.runtime_dir.clone(),
                writable: true,
            });
        }
        if self.artifacts_dir.exists() {
            grants.push(SandboxGrant {
                path: self.artifacts_dir.clone(),
                writable: false,
            });
        }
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
    fn local_access_defaults_to_sandbox_and_generates_stable_container_name() -> Result<()> {
        assert_eq!(LocalAccess::default(), LocalAccess::Sandbox);
        assert_eq!(LocalAccess::parse("none")?, LocalAccess::None);
        assert_eq!(LocalAccess::parse("sandbox")?, LocalAccess::Sandbox);
        assert_eq!(LocalAccess::parse("global")?, LocalAccess::Global);
        assert!(LocalAccess::parse("unsandboxed").is_err());
        assert!(LocalAccess::parse("full").is_err());

        let tmp = tempfile::tempdir()?;
        let artifacts_dir = tmp.path().join("artifacts");
        std::fs::create_dir_all(&artifacts_dir)?;
        let spec = SandboxSpec {
            app_key: "profile-1|https://studio.example".into(),
            app_dir: Some(PathBuf::from("/apps/a/data")),
            cache_dir: Some(PathBuf::from("/apps/a/cache")),
            runtime_dir: PathBuf::from("/spool/sandbox/job1"),
            artifacts_dir,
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

        // Without persistent storage granted, app_dir is absent and runtime_dir is used instead.
        let minimal = SandboxSpec {
            app_key: "profile-1|https://minimal.example".into(),
            app_dir: None,
            cache_dir: None,
            runtime_dir: PathBuf::from("/spool/sandbox/job2"),
            artifacts_dir: tmp.path().join("missing-artifacts"),
            selections: vec![],
            allow_network: false,
        };
        let minimal_grants = minimal.effective_grants();
        assert_eq!(minimal_grants.len(), 1);
        assert_eq!(minimal_grants[0].path, PathBuf::from("/spool/sandbox/job2"));
        assert_eq!(minimal.default_cwd(), PathBuf::from("/spool/sandbox/job2"));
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
    fn generates_least_privilege_macos_seatbelt_profile() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let artifacts_dir = tmp.path().join("artifacts");
        std::fs::create_dir_all(&artifacts_dir)?;
        let spec = SandboxSpec {
            app_key: "p|https://studio.example".into(),
            app_dir: Some(PathBuf::from(
                "/Users/dev/Library/Application Support/WebSharp/apps/a/data",
            )),
            cache_dir: Some(PathBuf::from(
                "/Users/dev/Library/Application Support/WebSharp/apps/a/cache",
            )),
            runtime_dir: PathBuf::from("/tmp/websharp-rt"),
            artifacts_dir: artifacts_dir.clone(),
            selections: vec![SandboxGrant {
                path: PathBuf::from("/Users/dev/Projects/My \"Demo\""),
                writable: false,
            }],
            allow_network: false,
        };
        let sbpl = macos::build_seatbelt_profile(&spec, std::path::Path::new("/usr/bin/env"));
        assert!(sbpl.contains("(deny default)"));
        assert!(sbpl.contains("(allow file-read* file-write* (subpath \"/Users/dev/Library/Application Support/WebSharp/apps/a/data\"))"));
        let escaped_artifacts = artifacts_dir
            .to_string_lossy()
            .replace('\\', "\\\\")
            .replace('"', "\\\"");
        assert!(sbpl.contains(&format!(
            "(allow file-read* (subpath \"{escaped_artifacts}\"))"
        )));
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
        Ok(())
    }
}
