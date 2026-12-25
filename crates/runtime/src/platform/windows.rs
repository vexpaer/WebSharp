//! Windows AppContainer OS kernel sandbox launcher (`PlatformSandbox`).
//!
//! Creates/derives a deterministic per-app AppContainer profile SID, applies
//! least-privilege NTFS DACL entries ONLY for `app`, `cache`, read-only
//! `artifacts`, and active user `selection:*` paths, attaches optional network
//! capability SIDs, and spawns suspended child processes via `CreateProcessW`
//! with `PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES`.
use super::{build_windows_cmdline, PlatformSandbox, SandboxSpec, SpawnRequest};
use anyhow::{bail, ensure, Result};
use std::{
    collections::BTreeMap,
    ffi::OsStr,
    fs::{self, File},
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        fs::MetadataExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle},
    },
    path::{Path, PathBuf},
    ptr,
};
use windows_sys::Win32::{
    Foundation::*,
    Security::{
        Authorization::*, CreateWellKnownSid, FreeSid, Isolation::*,
        WinCapabilityInternetClientSid, WinCapabilityPrivateNetworkClientServerSid, ACL,
        CONTAINER_INHERIT_ACE, DACL_SECURITY_INFORMATION, OBJECT_INHERIT_ACE, PSECURITY_DESCRIPTOR,
        PSID, SECURITY_ATTRIBUTES, SECURITY_CAPABILITIES, SID_AND_ATTRIBUTES,
    },
    Storage::FileSystem::{
        GetLongPathNameW, FILE_ALL_ACCESS, FILE_ATTRIBUTE_REPARSE_POINT, FILE_GENERIC_EXECUTE,
        FILE_GENERIC_READ,
    },
    System::{
        Console::{ClosePseudoConsole, CreatePseudoConsole, ResizePseudoConsole, COORD, HPCON},
        Pipes::CreatePipe,
        Threading::{
            CreateProcessW, DeleteProcThreadAttributeList, GetExitCodeProcess,
            InitializeProcThreadAttributeList, ResumeThread, TerminateProcess,
            UpdateProcThreadAttribute, CREATE_NO_WINDOW, CREATE_SUSPENDED,
            CREATE_UNICODE_ENVIRONMENT, EXTENDED_STARTUPINFO_PRESENT, LPPROC_THREAD_ATTRIBUTE_LIST,
            PROCESS_INFORMATION, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
            PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES,
            STARTF_USESTDHANDLES, STARTUPINFOEXW,
        },
    },
};

const SE_GROUP_ENABLED: u32 = 4;
const HRESULT_ALREADY_EXISTS: i32 = 0x800700B7u32 as i32;

fn wide_null(s: impl AsRef<OsStr>) -> Vec<u16> {
    s.as_ref().encode_wide().chain([0]).collect()
}

struct OwnedSid(PSID);

impl Drop for OwnedSid {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                FreeSid(self.0);
            }
        }
    }
}

struct LocalAllocGuard(*mut core::ffi::c_void);

impl Drop for LocalAllocGuard {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                LocalFree(self.0);
            }
        }
    }
}

struct AttrListGuard {
    buf: Vec<u8>,
    initialized: bool,
}

impl AttrListGuard {
    fn new(count: u32) -> Result<Self> {
        let mut size = 0usize;
        unsafe {
            InitializeProcThreadAttributeList(ptr::null_mut(), count, 0, &mut size);
        }
        ensure!(size > 0, "SANDBOX_UNAVAILABLE");
        let mut buf = vec![0u8; size];
        let ok = unsafe {
            InitializeProcThreadAttributeList(
                buf.as_mut_ptr() as LPPROC_THREAD_ATTRIBUTE_LIST,
                count,
                0,
                &mut size,
            )
        };
        ensure!(ok != 0, "SANDBOX_UNAVAILABLE");
        Ok(Self {
            buf,
            initialized: true,
        })
    }

    fn as_ptr(&mut self) -> LPPROC_THREAD_ATTRIBUTE_LIST {
        self.buf.as_mut_ptr() as LPPROC_THREAD_ATTRIBUTE_LIST
    }
}

impl Drop for AttrListGuard {
    fn drop(&mut self) {
        if self.initialized {
            unsafe {
                DeleteProcThreadAttributeList(self.buf.as_mut_ptr() as LPPROC_THREAD_ATTRIBUTE_LIST);
            }
        }
    }
}

/// Suspended or running Windows AppContainer child process.
pub struct SandboxedProcess {
    process: OwnedHandle,
    thread: Option<OwnedHandle>,
    pid: u32,
    pub stdin: Option<File>,
    pub stdout: Option<File>,
    pub stderr: Option<File>,
}

impl SandboxedProcess {
    pub fn id(&self) -> u32 {
        self.pid
    }

    pub fn as_raw_handle(&self) -> RawHandle {
        self.process.as_raw_handle()
    }

    pub fn resume(&mut self) -> Result<()> {
        if let Some(t) = self.thread.take() {
            let prev = unsafe { ResumeThread(t.as_raw_handle()) };
            ensure!(prev != u32::MAX, "PROCESS_FAILED");
        }
        Ok(())
    }

    pub fn try_wait(&mut self) -> Result<Option<i32>> {
        let mut code = 0u32;
        let ok = unsafe { GetExitCodeProcess(self.process.as_raw_handle(), &mut code) };
        ensure!(ok != 0, "IO_ERROR");
        if code == STILL_ACTIVE as u32 {
            Ok(None)
        } else {
            Ok(Some(code as i32))
        }
    }

    pub fn kill(&mut self) -> Result<()> {
        let ok = unsafe { TerminateProcess(self.process.as_raw_handle(), 1) };
        ensure!(ok != 0, "PROCESS_FAILED");
        Ok(())
    }
}

fn ensure_app_container_sid(name: &str) -> Result<OwnedSid> {
    let wname = wide_null(name);
    let wdisp = wide_null("WebSharp Sandboxed App");
    let wdesc = wide_null("Isolated Windows AppContainer for WebSharp Web App");
    let mut sid: PSID = ptr::null_mut();
    let hr = unsafe {
        CreateAppContainerProfile(
            wname.as_ptr(),
            wdisp.as_ptr(),
            wdesc.as_ptr(),
            ptr::null(),
            0,
            &mut sid,
        )
    };
    if hr == HRESULT_ALREADY_EXISTS {
        let hr2 = unsafe { DeriveAppContainerSidFromAppContainerName(wname.as_ptr(), &mut sid) };
        ensure!(hr2 >= 0 && !sid.is_null(), "SANDBOX_UNAVAILABLE");
        return Ok(OwnedSid(sid));
    }
    ensure!(hr >= 0 && !sid.is_null(), "SANDBOX_UNAVAILABLE");
    Ok(OwnedSid(sid))
}

fn grant_sid_access(path: &Path, sid: PSID, writable: bool) -> Result<()> {
    if !path.exists() {
        return Ok(());
    }
    let wpath = wide_null(path);
    let mut old_dacl: *mut ACL = ptr::null_mut();
    let mut sd: PSECURITY_DESCRIPTOR = ptr::null_mut();
    let err = unsafe {
        GetNamedSecurityInfoW(
            wpath.as_ptr(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            ptr::null_mut(),
            ptr::null_mut(),
            &mut old_dacl,
            ptr::null_mut(),
            &mut sd,
        )
    };
    let _sd_guard = LocalAllocGuard(sd);
    ensure!(err == ERROR_SUCCESS, "SANDBOX_UNAVAILABLE");

    let access_mask = if writable {
        FILE_ALL_ACCESS
    } else {
        FILE_GENERIC_READ | FILE_GENERIC_EXECUTE
    };
    let ea = EXPLICIT_ACCESS_W {
        grfAccessPermissions: access_mask,
        grfAccessMode: GRANT_ACCESS,
        grfInheritance: CONTAINER_INHERIT_ACE | OBJECT_INHERIT_ACE,
        Trustee: TRUSTEE_W {
            pMultipleTrustee: ptr::null_mut(),
            MultipleTrusteeOperation: 0,
            TrusteeForm: TRUSTEE_IS_SID,
            TrusteeType: TRUSTEE_IS_UNKNOWN,
            ptstrName: sid as windows_sys::core::PWSTR,
        },
    };
    let mut new_dacl: *mut ACL = ptr::null_mut();
    let err2 = unsafe { SetEntriesInAclW(1, &ea, old_dacl, &mut new_dacl) };
    let _acl_guard = LocalAllocGuard(new_dacl.cast());
    ensure!(err2 == ERROR_SUCCESS, "SANDBOX_UNAVAILABLE");

    let err3 = unsafe {
        SetNamedSecurityInfoW(
            wpath.as_ptr(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            ptr::null_mut(),
            ptr::null_mut(),
            new_dacl,
            ptr::null(),
        )
    };
    ensure!(err3 == ERROR_SUCCESS, "SANDBOX_UNAVAILABLE");
    Ok(())
}

fn make_capability_sid(kind: i32) -> Result<Vec<u8>> {
    let mut size = 68u32;
    let mut buf = vec![0u8; size as usize];
    let ok =
        unsafe { CreateWellKnownSid(kind, ptr::null_mut(), buf.as_mut_ptr() as PSID, &mut size) };
    if ok == 0 {
        buf.resize(size as usize, 0);
        let ok2 = unsafe {
            CreateWellKnownSid(kind, ptr::null_mut(), buf.as_mut_ptr() as PSID, &mut size)
        };
        ensure!(ok2 != 0, "SANDBOX_UNAVAILABLE");
    }
    Ok(buf)
}

fn create_pipe(parent_writes: bool) -> Result<(OwnedHandle, OwnedHandle)> {
    let sa = SECURITY_ATTRIBUTES {
        nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: ptr::null_mut(),
        bInheritHandle: 1,
    };
    let mut read_h: HANDLE = ptr::null_mut();
    let mut write_h: HANDLE = ptr::null_mut();
    ensure!(
        unsafe { CreatePipe(&mut read_h, &mut write_h, &sa, 0) } != 0,
        "IO_ERROR"
    );
    let read_owned = unsafe { OwnedHandle::from_raw_handle(read_h) };
    let write_owned = unsafe { OwnedHandle::from_raw_handle(write_h) };
    // Prevent parent's end from leaking into the sandboxed child process.
    let parent_end = if parent_writes {
        write_owned.as_raw_handle()
    } else {
        read_owned.as_raw_handle()
    };
    ensure!(
        unsafe { SetHandleInformation(parent_end, HANDLE_FLAG_INHERIT, 0) } != 0,
        "IO_ERROR"
    );
    Ok((read_owned, write_owned))
}

// .NET Framework expands 8.3 names when reading CurrentDirectory. Under a
// lowbox token this can require listing a denied ancestor (e.g. RUNNER~1).
// Expand before launch without resolving junctions or adding a verbatim prefix.
fn long_path(path: &Path) -> Result<PathBuf> {
    if !path.as_os_str().as_encoded_bytes().contains(&b'~') {
        return Ok(path.to_owned());
    }
    let input = wide_null(path);
    let mut buffer = vec![0u16; 260];
    loop {
        let n =
            unsafe { GetLongPathNameW(input.as_ptr(), buffer.as_mut_ptr(), buffer.len() as u32) }
                as usize;
        if n == 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        if n < buffer.len() {
            return Ok(std::ffi::OsString::from_wide(&buffer[..n]).into());
        }
        buffer.resize(n + 1, 0);
    }
}

// Do not follow a junction planted inside writable app storage while
// preparing the next process's profile as the supervisor.
fn profile_dir(parent: &Path, name: &str) -> Result<PathBuf> {
    let path = parent.join(name);
    match fs::create_dir(&path) {
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => (),
        result => result?,
    }
    let meta = fs::symlink_metadata(&path)?;
    ensure!(
        meta.is_dir() && meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0,
        "DENIED"
    );
    Ok(path)
}

fn build_env_block(spec: &SandboxSpec, req: &SpawnRequest) -> Result<Vec<u16>> {
    let home_base = spec.app_dir.as_deref().unwrap_or(&spec.runtime_dir);
    let cache_base = spec.cache_dir.as_deref().unwrap_or(&spec.runtime_dir);
    fs::create_dir_all(home_base)?;
    fs::create_dir_all(cache_base)?;
    let cache = long_path(cache_base)?;
    let home = profile_dir(&long_path(home_base)?, "home")?;
    let roaming = profile_dir(&home, "AppData")?;
    let local = profile_dir(&cache, "LocalAppData")?;
    // Windows rewrites LOCALAPPDATA and TEMP for lowbox tokens at startup.
    // Prepare the redirected paths as well as the ordinary Win32 defaults.
    let packages = profile_dir(&local, "Packages")?;
    let package = profile_dir(&packages, &spec.container_name())?;
    let ac = profile_dir(&package, "AC")?;
    let temp = profile_dir(&ac, "Temp")?;
    let analysis = cache.join("ModuleAnalysisCache");
    let mut map = BTreeMap::new();
    if req.inherit_env {
        for (k, v) in std::env::vars_os() {
            map.insert(k.to_string_lossy().to_uppercase(), (k, v));
        }
    }
    for (k, v) in [
        ("TEMP", &temp),
        ("TMP", &temp),
        ("TMPDIR", &temp),
        ("USERPROFILE", &home),
        ("HOME", &home),
        ("DOTNET_CLI_HOME", &home),
        ("LOCALAPPDATA", &local),
        ("APPDATA", &roaming),
        ("PSModuleAnalysisCachePath", &analysis),
    ] {
        map.insert(k.to_uppercase(), (k.into(), v.as_os_str().to_owned()));
    }
    for (k, v) in &req.env_overrides {
        match v {
            Some(val) => {
                map.insert(k.to_uppercase(), (k.into(), val.into()));
            }
            None => {
                map.remove(&k.to_uppercase());
            }
        }
    }
    let mut block: Vec<u16> = Vec::new();
    for (k, v) in map.into_values() {
        block.extend(k.encode_wide());
        block.push(b'=' as u16);
        block.extend(v.encode_wide());
        block.push(0);
    }
    if block.is_empty() {
        block.push(0);
    }
    block.push(0);
    Ok(block)
}

pub struct Console(HPCON);
impl Console {
    pub fn resize(&self, cols: u16, rows: u16) -> Result<()> {
        let size = COORD {
            X: cols as i16,
            Y: rows as i16,
        };
        ensure!(
            unsafe { ResizePseudoConsole(self.0, size) } >= 0,
            "PROCESS_FAILED"
        );
        Ok(())
    }
}
impl Drop for Console {
    fn drop(&mut self) {
        unsafe {
            ClosePseudoConsole(self.0);
        }
    }
}

pub struct WindowsSandbox;

impl PlatformSandbox for WindowsSandbox {
    type Child = SandboxedProcess;

    fn spawn_sandboxed(&self, spec: &SandboxSpec, req: &SpawnRequest) -> Result<Self::Child> {
        Ok(self.spawn(spec, req, None)?.0)
    }
}

impl WindowsSandbox {
    pub fn spawn(
        &self,
        spec: &SandboxSpec,
        req: &SpawnRequest,
        terminal: Option<(u16, u16)>,
    ) -> Result<(SandboxedProcess, Option<Console>)> {
        if spec.app_dir.is_none() || spec.cache_dir.is_none() {
            fs::create_dir_all(&spec.runtime_dir)?;
        }
        let sid = ensure_app_container_sid(&spec.container_name())?;
        for grant in spec.effective_grants() {
            grant_sid_access(&grant.path, sid.0, grant.writable)?;
        }

        // Grant read+execute on the executable's parent directory if it lives inside artifacts/app,
        // or on the executable file itself so AppContainer can load the image.
        if let Some(parent) = req.executable.parent() {
            if parent.starts_with(&spec.artifacts_dir)
                || spec
                    .app_dir
                    .as_deref()
                    .is_some_and(|dir| parent.starts_with(dir))
            {
                grant_sid_access(parent, sid.0, false)?;
            }
        }

        let mut cap_bufs: Vec<Vec<u8>> = Vec::new();
        let mut cap_sids: Vec<SID_AND_ATTRIBUTES> = Vec::new();
        if spec.allow_network {
            cap_bufs.push(make_capability_sid(WinCapabilityInternetClientSid)?);
            cap_bufs.push(make_capability_sid(
                WinCapabilityPrivateNetworkClientServerSid,
            )?);
            for b in &mut cap_bufs {
                cap_sids.push(SID_AND_ATTRIBUTES {
                    Sid: b.as_mut_ptr() as PSID,
                    Attributes: SE_GROUP_ENABLED,
                });
            }
        }

        let mut sec_caps = SECURITY_CAPABILITIES {
            AppContainerSid: sid.0,
            Capabilities: if cap_sids.is_empty() {
                ptr::null_mut()
            } else {
                cap_sids.as_mut_ptr()
            },
            CapabilityCount: cap_sids.len() as u32,
            Reserved: 0,
        };

        let mut attr_list = AttrListGuard::new(2)?;
        let ok = unsafe {
            UpdateProcThreadAttribute(
                attr_list.as_ptr(),
                0,
                PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES as usize,
                (&mut sec_caps as *mut SECURITY_CAPABILITIES).cast(),
                std::mem::size_of::<SECURITY_CAPABILITIES>(),
                ptr::null_mut(),
                ptr::null(),
            )
        };
        ensure!(ok != 0, "SANDBOX_UNAVAILABLE");

        let (stdout_parent, stdout_child) = create_pipe(false)?;
        let (stdin_child, writer) = create_pipe(true)?;
        let mut si = STARTUPINFOEXW::default();
        si.StartupInfo.cb = std::mem::size_of::<STARTUPINFOEXW>() as u32;
        let stderr = if terminal.is_none() {
            Some(create_pipe(false)?)
        } else {
            None
        };
        let handles = [
            stdin_child.as_raw_handle(),
            stdout_child.as_raw_handle(),
            stderr
                .as_ref()
                .map(|(_, child)| child.as_raw_handle())
                .unwrap_or(ptr::null_mut()),
        ];
        // The second attribute selects either a console or private stdio handles.
        // Both use the same AppContainer and suspended process creation.
        let console = if let Some((cols, rows)) = terminal {
            // Prevent redirected supervisor handles from taking precedence over ConPTY.
            si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
            si.StartupInfo.hStdInput = INVALID_HANDLE_VALUE;
            si.StartupInfo.hStdOutput = INVALID_HANDLE_VALUE;
            si.StartupInfo.hStdError = INVALID_HANDLE_VALUE;
            let mut handle = 0;
            let size = COORD {
                X: cols as i16,
                Y: rows as i16,
            };
            ensure!(
                unsafe { CreatePseudoConsole(size, handles[0], handles[1], 0, &mut handle) } >= 0,
                "SANDBOX_UNAVAILABLE"
            );
            let console = Console(handle);
            ensure!(
                unsafe {
                    UpdateProcThreadAttribute(
                        attr_list.as_ptr(),
                        0,
                        PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE as usize,
                        handle as *const _,
                        std::mem::size_of::<HPCON>(),
                        ptr::null_mut(),
                        ptr::null(),
                    )
                } != 0,
                "SANDBOX_UNAVAILABLE"
            );
            Some(console)
        } else {
            ensure!(
                unsafe {
                    UpdateProcThreadAttribute(
                        attr_list.as_ptr(),
                        0,
                        PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
                        handles.as_ptr().cast(),
                        std::mem::size_of_val(&handles),
                        ptr::null_mut(),
                        ptr::null(),
                    )
                } != 0,
                "SANDBOX_UNAVAILABLE"
            );
            si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
            si.StartupInfo.hStdInput = handles[0];
            si.StartupInfo.hStdOutput = handles[1];
            si.StartupInfo.hStdError = handles[2];
            None
        };
        si.lpAttributeList = attr_list.as_ptr();

        let mut cmdline = wide_null(build_windows_cmdline(&req.executable, &req.args));
        let app_name = wide_null(&req.executable);
        let cwd_wide = req
            .cwd
            .as_deref()
            .map(long_path)
            .transpose()?
            .map(wide_null);
        let env_block = build_env_block(spec, req)?;
        let flags = EXTENDED_STARTUPINFO_PRESENT
            | CREATE_SUSPENDED
            | CREATE_UNICODE_ENVIRONMENT
            | if req.native_window || terminal.is_some() {
                0
            } else {
                CREATE_NO_WINDOW
            };

        let mut pi = PROCESS_INFORMATION::default();
        let created = unsafe {
            CreateProcessW(
                app_name.as_ptr(),
                cmdline.as_mut_ptr(),
                ptr::null(),
                ptr::null(),
                i32::from(terminal.is_none()),
                flags,
                env_block.as_ptr().cast(),
                cwd_wide.as_ref().map_or(ptr::null(), |w| w.as_ptr()),
                &si.StartupInfo,
                &mut pi,
            )
        };
        // Drop child pipe ends in parent immediately after CreateProcessW so EOF works properly.
        drop(stdout_child);

        drop(stdin_child);

        if created == 0 {
            bail!("PROCESS_FAILED");
        }

        let process = unsafe { OwnedHandle::from_raw_handle(pi.hProcess) };
        let thread = unsafe { OwnedHandle::from_raw_handle(pi.hThread) };

        Ok((
            SandboxedProcess {
                process,
                thread: Some(thread),
                pid: pi.dwProcessId,
                stdin: (req.stdin_piped || terminal.is_some()).then(|| File::from(writer)),
                stdout: Some(File::from(stdout_parent)),
                stderr: stderr.map(|(parent, _)| File::from(parent)),
            },
            console,
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows_sys::Win32::Storage::FileSystem::GetShortPathNameW;

    #[test]
    fn expand_short_working_directory_before_entering_appcontainer() -> Result<()> {
        let name = format!("WebSharp profile {}", uuid::Uuid::new_v4());
        let dir = std::env::temp_dir().join(&name);
        fs::create_dir(&dir)?;
        let input = wide_null(&dir);
        let mut short = vec![0u16; 32768];
        let n = unsafe { GetShortPathNameW(input.as_ptr(), short.as_mut_ptr(), short.len() as u32) }
            as usize;
        let expanded = if n > 0 && n < short.len() {
            long_path(Path::new(&std::ffi::OsString::from_wide(&short[..n])))
        } else {
            Err(std::io::Error::last_os_error().into())
        };
        fs::remove_dir(&dir)?;
        // Volumes with 8.3 disabled return the original long name.
        assert!(expanded?.ends_with(name));
        Ok(())
    }
}
