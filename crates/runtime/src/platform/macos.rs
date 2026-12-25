//! macOS App Sandbox / Seatbelt (SBPL) profile generator and process launcher.
//!
//! `build_seatbelt_profile` is compiled on all targets so SBPL generation and
//! path-escaping invariants are unit-tested across Windows, Linux, and macOS.
use super::SandboxSpec;
use std::path::Path;

fn escape_sbpl_string(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len() + 2);
    out.push('"');
    for ch in raw.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' | '\r' | '\0' => {}
            other => out.push(other),
        }
    }
    out.push('"');
    out
}

fn path_rule(path: &Path) -> String {
    let raw = path.to_string_lossy();
    let escaped = escape_sbpl_string(&raw);
    if path.is_file() {
        format!("(literal {escaped})")
    } else {
        format!("(subpath {escaped})")
    }
}

/// Generates a least-privilege macOS Seatbelt (SBPL) sandbox profile for a
/// managed child process. User home directory, SSH keys, browser cookies, and
/// other apps' data remain denied by `(deny default)`.
pub fn build_seatbelt_profile(spec: &SandboxSpec, executable: &Path) -> String {
    let mut sbpl = String::with_capacity(2048);
    sbpl.push_str("(version 1)\n");
    sbpl.push_str("(deny default)\n");
    sbpl.push_str("(allow process-exec* process-fork signal)\n");
    sbpl.push_str("(allow sysctl-read)\n");
    sbpl.push_str("(allow mach-lookup)\n");
    sbpl.push_str("(allow file-read-metadata)\n");
    sbpl.push_str(
        "(allow file-read*\n\
         \x20 (subpath \"/usr\")\n\
         \x20 (subpath \"/bin\")\n\
         \x20 (subpath \"/sbin\")\n\
         \x20 (subpath \"/System/Library\")\n\
         \x20 (subpath \"/Library/Frameworks\")\n\
         \x20 (subpath \"/private/etc\")\n\
         \x20 (subpath \"/dev\"))\n",
    );
    sbpl.push_str(
        "(allow file-write*\n\
         \x20 (literal \"/dev/null\")\n\
         \x20 (literal \"/dev/zero\")\n\
         \x20 (literal \"/dev/tty\"))\n",
    );

    // Executable itself (and its direct containing directory if inside an artifact/homebrew path).
    sbpl.push_str(&format!("(allow file-read* {})\n", path_rule(executable)));
    if let Some(parent) = executable.parent() {
        sbpl.push_str(&format!("(allow file-read* {})\n", path_rule(parent)));
    }

    // Explicit least-privilege grants from SandboxSpec.
    for grant in spec.effective_grants() {
        let rule = path_rule(&grant.path);
        if grant.writable {
            sbpl.push_str(&format!("(allow file-read* file-write* {rule})\n"));
        } else {
            sbpl.push_str(&format!("(allow file-read* {rule})\n"));
        }
    }

    if spec.allow_network {
        sbpl.push_str("(allow network-outbound network-inbound network-bind)\n");
    } else {
        sbpl.push_str("(deny network*)\n");
    }
    sbpl
}

#[cfg(target_os = "macos")]
pub fn spawn_seatbelt(
    spec: &SandboxSpec,
    req: &super::SpawnRequest,
) -> anyhow::Result<super::unix::SandboxedProcess> {
    use std::os::unix::process::CommandExt;
    use std::process::{Command, Stdio};

    if let Some(app_dir) = &spec.app_dir {
        let _ = std::fs::create_dir_all(app_dir);
    }
    if let Some(cache_dir) = &spec.cache_dir {
        let _ = std::fs::create_dir_all(cache_dir);
    }
    if spec.app_dir.is_none() || spec.cache_dir.is_none() {
        let _ = std::fs::create_dir_all(&spec.runtime_dir);
    }

    let profile = build_seatbelt_profile(spec, &req.executable);
    let mut cmd = Command::new("/usr/bin/sandbox-exec");
    cmd.arg("-p").arg(&profile).arg("--").arg(&req.executable);
    cmd.args(&req.args);
    if !req.inherit_env {
        cmd.env_clear();
    }
    for (k, v) in &req.env_overrides {
        match v {
            Some(val) => {
                cmd.env(k, val);
            }
            None => {
                cmd.env_remove(k);
            }
        }
    }
    if let Some(cwd) = &req.cwd {
        cmd.current_dir(cwd);
    }
    cmd.stdin(if req.stdin_piped {
        Stdio::piped()
    } else {
        Stdio::null()
    })
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());

    // SAFETY: `setpgid(0, 0)` is async-signal-safe and places the sandboxed
    // child into its own process group so WebSharp can terminate the entire tree.
    unsafe {
        cmd.pre_exec(|| {
            if libc::setpgid(0, 0) != 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let child = cmd.spawn()?;
    Ok(super::unix::SandboxedProcess::from_child(child))
}
