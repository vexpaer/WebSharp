//! Linux Landlock LSM kernel sandbox driver (zero extra crate dependencies).
//!
//! Prepares a Landlock ruleset file descriptor in the parent process *before*
//! `fork()`, then applies `setpgid(0, 0)`, `PR_SET_NO_NEW_PRIVS`, and
//! `landlock_restrict_self` using strictly async-signal-safe syscalls inside
//! `pre_exec`.
use super::{unix::SandboxedProcess, SandboxSpec, SpawnRequest};
use anyhow::Result;
use std::{
    ffi::CString,
    os::unix::{ffi::OsStrExt, process::CommandExt},
    path::Path,
    process::{Command, Stdio},
};

const LANDLOCK_CREATE_RULESET_VERSION: u32 = 1 << 0;
const LANDLOCK_RULE_PATH_BENEATH: u32 = 1;

const LANDLOCK_ACCESS_FS_EXECUTE: u64 = 1 << 0;
const LANDLOCK_ACCESS_FS_WRITE_FILE: u64 = 1 << 1;
const LANDLOCK_ACCESS_FS_READ_FILE: u64 = 1 << 2;
const LANDLOCK_ACCESS_FS_READ_DIR: u64 = 1 << 3;
const LANDLOCK_ACCESS_FS_REMOVE_DIR: u64 = 1 << 4;
const LANDLOCK_ACCESS_FS_REMOVE_FILE: u64 = 1 << 5;
const LANDLOCK_ACCESS_FS_MAKE_CHAR: u64 = 1 << 6;
const LANDLOCK_ACCESS_FS_MAKE_DIR: u64 = 1 << 7;
const LANDLOCK_ACCESS_FS_MAKE_REG: u64 = 1 << 8;
const LANDLOCK_ACCESS_FS_MAKE_SOCK: u64 = 1 << 9;
const LANDLOCK_ACCESS_FS_MAKE_FIFO: u64 = 1 << 10;
const LANDLOCK_ACCESS_FS_MAKE_BLOCK: u64 = 1 << 11;
const LANDLOCK_ACCESS_FS_MAKE_SYM: u64 = 1 << 12;
const LANDLOCK_ACCESS_FS_REFER: u64 = 1 << 13;
const LANDLOCK_ACCESS_FS_TRUNCATE: u64 = 1 << 14;

#[repr(C)]
struct LandlockRulesetAttr {
    handled_access_fs: u64,
}

#[repr(C, packed)]
struct LandlockPathBeneathAttr {
    allowed_access: u64,
    parent_fd: i32,
}

/// Probes the running Linux kernel's Landlock ABI version (1..=N), or `None`
/// if Landlock is disabled/unsupported on this kernel.
pub fn landlock_abi() -> Option<i32> {
    // SAFETY: querying LANDLOCK_CREATE_RULESET_VERSION with null attr and size 0
    // is the documented Linux ABI probe syscall.
    let v = unsafe {
        libc::syscall(
            libc::SYS_landlock_create_ruleset,
            std::ptr::null::<LandlockRulesetAttr>(),
            0usize,
            LANDLOCK_CREATE_RULESET_VERSION,
        )
    };
    if v > 0 {
        Some(v as i32)
    } else {
        None
    }
}

fn handled_fs_mask(abi: i32) -> u64 {
    let mut mask = LANDLOCK_ACCESS_FS_EXECUTE
        | LANDLOCK_ACCESS_FS_WRITE_FILE
        | LANDLOCK_ACCESS_FS_READ_FILE
        | LANDLOCK_ACCESS_FS_READ_DIR
        | LANDLOCK_ACCESS_FS_REMOVE_DIR
        | LANDLOCK_ACCESS_FS_REMOVE_FILE
        | LANDLOCK_ACCESS_FS_MAKE_CHAR
        | LANDLOCK_ACCESS_FS_MAKE_DIR
        | LANDLOCK_ACCESS_FS_MAKE_REG
        | LANDLOCK_ACCESS_FS_MAKE_SOCK
        | LANDLOCK_ACCESS_FS_MAKE_FIFO
        | LANDLOCK_ACCESS_FS_MAKE_BLOCK
        | LANDLOCK_ACCESS_FS_MAKE_SYM;
    if abi >= 2 {
        mask |= LANDLOCK_ACCESS_FS_REFER;
    }
    if abi >= 3 {
        mask |= LANDLOCK_ACCESS_FS_TRUNCATE;
    }
    mask
}

fn add_path_rule(ruleset_fd: i32, path: &Path, writable: bool, abi: i32) {
    let Ok(meta) = std::fs::metadata(path) else {
        return;
    };
    let is_dir = meta.is_dir();
    let Ok(cpath) = CString::new(path.as_os_str().as_bytes()) else {
        return;
    };
    // SAFETY: valid NUL-terminated path, O_PATH | O_CLOEXEC does not require read perms.
    let parent_fd = unsafe { libc::open(cpath.as_ptr(), libc::O_PATH | libc::O_CLOEXEC) };
    if parent_fd < 0 {
        return;
    }
    let allowed_access = if is_dir {
        if writable {
            handled_fs_mask(abi)
        } else {
            LANDLOCK_ACCESS_FS_EXECUTE | LANDLOCK_ACCESS_FS_READ_FILE | LANDLOCK_ACCESS_FS_READ_DIR
        }
    } else if writable {
        let mut m = LANDLOCK_ACCESS_FS_EXECUTE
            | LANDLOCK_ACCESS_FS_READ_FILE
            | LANDLOCK_ACCESS_FS_WRITE_FILE;
        if abi >= 3 {
            m |= LANDLOCK_ACCESS_FS_TRUNCATE;
        }
        m
    } else {
        LANDLOCK_ACCESS_FS_EXECUTE | LANDLOCK_ACCESS_FS_READ_FILE
    };

    let rule = LandlockPathBeneathAttr {
        allowed_access,
        parent_fd,
    };
    // SAFETY: ruleset_fd and rule are valid for the duration of the syscall.
    unsafe {
        let _ = libc::syscall(
            libc::SYS_landlock_add_rule,
            ruleset_fd,
            LANDLOCK_RULE_PATH_BENEATH,
            &rule as *const LandlockPathBeneathAttr,
            0u32,
        );
        libc::close(parent_fd);
    }
}

struct OwnedFd(i32);
impl Drop for OwnedFd {
    fn drop(&mut self) {
        if self.0 >= 0 {
            unsafe {
                libc::close(self.0);
            }
        }
    }
}

fn build_ruleset(spec: &SandboxSpec, executable: &Path) -> Option<OwnedFd> {
    let abi = landlock_abi()?;
    let attr = LandlockRulesetAttr {
        handled_access_fs: handled_fs_mask(abi),
    };
    // SAFETY: valid attr struct and size for landlock_create_ruleset.
    let fd = unsafe {
        libc::syscall(
            libc::SYS_landlock_create_ruleset,
            &attr as *const LandlockRulesetAttr,
            std::mem::size_of::<LandlockRulesetAttr>(),
            0u32,
        )
    };
    if fd < 0 {
        return None;
    }
    let ruleset = OwnedFd(fd as i32);

    // Essential read-only system runtime libraries, dynamic linker, TLS roots, and resolvers.
    for sys_ro in [
        "/usr",
        "/lib",
        "/lib64",
        "/lib32",
        "/bin",
        "/sbin",
        "/etc/ld.so.cache",
        "/etc/ld.so.conf",
        "/etc/ld.so.conf.d",
        "/etc/ssl",
        "/etc/ca-certificates",
        "/etc/resolv.conf",
        "/etc/hosts",
        "/etc/nsswitch.conf",
        "/etc/localtime",
        "/proc/self",
        "/dev/urandom",
        "/dev/random",
    ] {
        add_path_rule(ruleset.0, Path::new(sys_ro), false, abi);
    }
    for dev_rw in ["/dev/null", "/dev/zero"] {
        add_path_rule(ruleset.0, Path::new(dev_rw), true, abi);
    }

    // Executable itself (and canonical target if symlinked, e.g., /usr/bin -> /bin).
    add_path_rule(ruleset.0, executable, false, abi);
    if let Ok(canon) = std::fs::canonicalize(executable) {
        add_path_rule(ruleset.0, &canon, false, abi);
    }

    // Least-privilege grants from SandboxSpec (`app` RW, `cache` RW, `artifacts` RO, `selections`).
    for grant in spec.effective_grants() {
        add_path_rule(ruleset.0, &grant.path, grant.writable, abi);
    }

    Some(ruleset)
}

pub fn spawn_landlock(spec: &SandboxSpec, req: &SpawnRequest) -> Result<SandboxedProcess> {
    if let Some(app_dir) = &spec.app_dir {
        let _ = std::fs::create_dir_all(app_dir);
    }
    if let Some(cache_dir) = &spec.cache_dir {
        let _ = std::fs::create_dir_all(cache_dir);
    }
    if spec.app_dir.is_none() || spec.cache_dir.is_none() {
        let _ = std::fs::create_dir_all(&spec.runtime_dir);
    }

    let ruleset = build_ruleset(spec, &req.executable);
    let ruleset_fd = ruleset.as_ref().map(|f| f.0).unwrap_or(-1);

    let mut cmd = Command::new(&req.executable);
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

    // SAFETY: Only raw async-signal-safe syscalls are invoked in `pre_exec`.
    // `ruleset_fd` stays open in the parent until after `spawn()` returns, so
    // the child inherits the fd, restricts itself, and closes its copy.
    unsafe {
        cmd.pre_exec(move || {
            if libc::setpgid(0, 0) != 0 {
                return Err(std::io::Error::last_os_error());
            }
            if libc::prctl(libc::PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0 {
                return Err(std::io::Error::last_os_error());
            }
            if ruleset_fd >= 0 {
                let rc = libc::syscall(libc::SYS_landlock_restrict_self, ruleset_fd, 0u32);
                libc::close(ruleset_fd);
                if rc != 0 {
                    return Err(std::io::Error::last_os_error());
                }
            }
            Ok(())
        });
    }

    let child = cmd.spawn()?;
    drop(ruleset);
    Ok(SandboxedProcess::from_child(child))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::platform::SandboxGrant;
    use std::io::Read;

    #[test]
    fn landlock_enforces_least_privilege_filesystem_isolation() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let app_dir = tmp.path().join("app");
        let cache_dir = tmp.path().join("cache");
        let runtime_dir = tmp.path().join("runtime");
        let artifacts_dir = tmp.path().join("artifacts");
        let secret_dir = tmp.path().join("secret");
        std::fs::create_dir_all(&app_dir)?;
        std::fs::create_dir_all(&cache_dir)?;
        std::fs::create_dir_all(&artifacts_dir)?;
        std::fs::create_dir_all(&secret_dir)?;

        let allowed_file = app_dir.join("ok.txt");
        let readonly_file = artifacts_dir.join("ro.txt");
        let secret_file = secret_dir.join("private.key");
        std::fs::write(&allowed_file, "allowed-ok")?;
        std::fs::write(&readonly_file, "readonly-ok")?;
        std::fs::write(&secret_file, "top-secret")?;

        let spec = SandboxSpec {
            app_key: "test|https://landlock.example".into(),
            app_dir: Some(app_dir.clone()),
            cache_dir: Some(cache_dir),
            runtime_dir,
            artifacts_dir: artifacts_dir.clone(),
            selections: vec![SandboxGrant {
                path: allowed_file.clone(),
                writable: true,
            }],
            allow_network: false,
        };

        let sh = which::which("sh")?;

        // 1. Reading inside app_dir succeeds
        let mut proc_ok = spawn_landlock(
            &spec,
            &SpawnRequest {
                executable: sh.clone(),
                args: vec!["-c".into(), format!("cat '{}'", allowed_file.display())],
                cwd: Some(app_dir.clone()),
                env_overrides: vec![],
                inherit_env: true,
                stdin_piped: false,
                native_window: false,
            },
        )?;
        let mut out = String::new();
        proc_ok.stdout.take().unwrap().read_to_string(&mut out)?;
        let code = loop {
            if let Some(c) = proc_ok.try_wait()? {
                break c;
            }
            std::thread::sleep(std::time::Duration::from_millis(5));
        };
        assert_eq!(code, 0);
        assert_eq!(out, "allowed-ok");

        // 2. When Landlock is active on this kernel, reading outside allowed dirs
        // and writing inside read-only artifacts MUST be blocked by the Linux kernel.
        if landlock_abi().is_some() {
            let mut proc_secret = spawn_landlock(
                &spec,
                &SpawnRequest {
                    executable: sh.clone(),
                    args: vec!["-c".into(), format!("cat '{}'", secret_file.display())],
                    cwd: Some(app_dir.clone()),
                    env_overrides: vec![],
                    inherit_env: true,
                    stdin_piped: false,
                    native_window: false,
                },
            )?;
            let mut secret_out = String::new();
            proc_secret
                .stdout
                .take()
                .unwrap()
                .read_to_string(&mut secret_out)?;
            let secret_code = loop {
                if let Some(c) = proc_secret.try_wait()? {
                    break c;
                }
                std::thread::sleep(std::time::Duration::from_millis(5));
            };
            assert_ne!(secret_code, 0, "Landlock must block reading secret dir");
            assert!(secret_out.is_empty());

            let mut proc_ro_write = spawn_landlock(
                &spec,
                &SpawnRequest {
                    executable: sh,
                    args: vec![
                        "-c".into(),
                        format!("echo hacked > '{}'", readonly_file.display()),
                    ],
                    cwd: Some(app_dir),
                    env_overrides: vec![],
                    inherit_env: true,
                    stdin_piped: false,
                    native_window: false,
                },
            )?;
            let ro_code = loop {
                if let Some(c) = proc_ro_write.try_wait()? {
                    break c;
                }
                std::thread::sleep(std::time::Duration::from_millis(5));
            };
            assert_ne!(ro_code, 0, "Landlock must block writing to artifacts dir");
            assert_eq!(std::fs::read_to_string(&readonly_file)?, "readonly-ok");
        }
        Ok(())
    }
}
