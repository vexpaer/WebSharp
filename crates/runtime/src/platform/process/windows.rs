use super::*;
use crate::platform::windows::{SandboxedProcess, WindowsSandbox};

use std::os::windows::{
    io::{AsRawHandle, FromRawHandle, OwnedHandle},
    process::CommandExt,
};
use windows_sys::Win32::{
    Foundation::*,
    System::{JobObjects::*, Threading::*},
};
#[link(name = "ntdll")]
extern "system" {
    fn NtResumeProcess(handle: HANDLE) -> i32;
}

pub(super) fn sandbox_powershell() -> Result<PathBuf> {
    use std::env::var_os;
    let root = PathBuf::from(var_os("SystemRoot").ok_or(anyhow::anyhow!("TOOL_MISSING"))?);
    let system = root.join("System32");
    let directories: Vec<_> = ["ProgramW6432", "ProgramFiles", "ProgramFiles(x86)"]
        .into_iter()
        .filter_map(var_os)
        .map(PathBuf::from)
        .chain([system.clone()])
        .collect();
    let targets: Vec<_> = directories
        .iter()
        .filter_map(|p| p.canonicalize().ok())
        .collect();
    let system_install = |path: &std::path::Path, roots: &[PathBuf]| {
        roots.iter().any(|dir| path.starts_with(dir))
            && !path
                .iter()
                .any(|s| s.to_string_lossy().eq_ignore_ascii_case("WindowsApps"))
            && path
                .file_name()
                .is_some_and(|s| s.to_string_lossy().eq_ignore_ascii_case("pwsh.exe"))
    };
    // Check both the PATH entry and the final target, including links.
    if let Ok(mut candidates) = which::which_all("pwsh.exe") {
        if let Some(path) = candidates.find(|p| {
            system_install(p, &directories)
                && p.canonicalize()
                    .is_ok_and(|real| system_install(&real, &targets))
        }) {
            return Ok(path);
        }
    }
    let inbox = system.join(r"WindowsPowerShell\v1.0\powershell.exe");
    ensure!(inbox.is_file(), "TOOL_MISSING");
    Ok(inbox)
}

pub(super) fn prepare_powershell(
    exe: &std::path::Path,
    args: &mut Vec<String>,
    env: &mut Vec<(String, Option<String>)>,
) {
    let Some(name) = exe.file_name().and_then(|s| s.to_str()) else {
        return;
    };
    if !["powershell.exe", "pwsh.exe"]
        .iter()
        .any(|n| name.eq_ignore_ascii_case(n))
    {
        return;
    }
    // A supervisor launched from another PowerShell version can inherit
    // incompatible modules. Start with the selected engine's own cmdlets.
    let default_modules = !env
        .iter()
        .any(|(k, _)| k.eq_ignore_ascii_case("PSModulePath"));
    if default_modules {
        if let Some(dir) = exe.parent() {
            env.push((
                "PSModulePath".into(),
                Some(dir.join("Modules").to_string_lossy().into_owned()),
            ));
        }
    }
    // Programs can execute inline commands. Leave
    // script files, stdin scripts, encoded commands and custom formats alone.
    let [options @ .., flag, command] = args.as_slice() else {
        return;
    };
    if command == "-"
        || !(flag.eq_ignore_ascii_case("-Command") || flag.eq_ignore_ascii_case("-c"))
        || !options.iter().all(|opt| {
            ["-NoLogo", "-NoProfile", "-NonInteractive"]
                .iter()
                .any(|s| opt.eq_ignore_ascii_case(s))
        })
    {
        return;
    }
    let script = powershell_pipeline(command, env, default_modules);
    let interactive = !options
        .iter()
        .any(|s| s.eq_ignore_ascii_case("-NonInteractive"));
    args.truncate(options.len());
    if interactive {
        args.push("-NonInteractive".into());
    }
    args.extend([
        "-OutputFormat".into(),
        "Text".into(),
        "-Command".into(),
        script,
    ]);
}

fn powershell_pipeline(
    command: &str,
    env: &mut Vec<(String, Option<String>)>,
    default_modules: bool,
) -> String {
    // PowerShell 7 can emit ANSI formatting even with -OutputFormat Text
    // when the parent advertises a color terminal. Pipes carry plain text.
    let mut script = String::from("if ($PSStyle) { $PSStyle.OutputRendering = 'PlainText' }\n");
    // AppContainer retargets these three variables *after* CreateProcessW.
    // Carry explicit overrides as data, never as command-line literals.
    for name in ["TEMP", "TMP", "LOCALAPPDATA"] {
        let Some((_, value)) = env
            .iter()
            .rev()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
        else {
            continue;
        };
        let saved = format!("WEBSHARP_{}_{}", name, uuid::Uuid::new_v4().simple());
        env.push((saved.clone(), value.clone()));
        script.push_str(&format!("$env:{name}=$env:{saved};$env:{saved}=$null;\n"));
    }
    // Windows PowerShell adds machine-wide module paths at startup. Resolve
    // the built-in cmdlets from PSHOME before discovery scans unrelated
    // modules on a cold profile. Preserve an explicit module search path.
    if default_modules {
        for module in [
            "Microsoft.PowerShell.Management",
            "Microsoft.PowerShell.Utility",
        ] {
            script.push_str(&format!(
                "Import-Module -Name \"$PSHOME\\Modules\\{module}\\{module}.psd1\" -ErrorAction Stop\n"
            ));
        }
    }
    // PowerShell can fail to initialize its drive when it cannot enumerate
    // a parent of the working directory. Root a session-only drive directly
    // at the already accessible cwd, without granting access to its parents.
    script.push_str(
        "if ($PWD.ProviderPath -ne [Environment]::CurrentDirectory) {\n\
         New-PSDrive -Name WebSharp -PSProvider FileSystem -Root ([Environment]::CurrentDirectory) -ErrorAction Stop | Out-Null\n\
         Set-Location -LiteralPath 'WebSharp:\\' -ErrorAction Stop\n\
         }\n",
    );
    // A pending formatting table (e.g. Get-Location) can be lost at 'exit'.
    // Finish each object before the producer continues, without consuming stdin.
    script.push_str(&format!(
        "& {{\n{command}\nif (!$?) {{ exit 1 }}\n}} | ForEach-Object {{ $_ | Out-Default }}"
    ));
    script
}
pub(super) struct ProcessGroup(OwnedHandle);

impl ProcessGroup {
    fn create() -> Result<Self> {
        let h = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        ensure!(!h.is_null(), "RESOURCE_EXHAUSTED");
        Ok(Self(unsafe { OwnedHandle::from_raw_handle(h) }))
    }

    fn raw(&self) -> HANDLE {
        self.0.as_raw_handle()
    }

    pub(super) fn has_active_processes(&self) -> bool {
        let mut accounting: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION = unsafe { std::mem::zeroed() };
        let result = unsafe {
            QueryInformationJobObject(
                self.0.as_raw_handle(),
                JobObjectBasicAccountingInformation,
                (&mut accounting as *mut JOBOBJECT_BASIC_ACCOUNTING_INFORMATION).cast(),
                std::mem::size_of_val(&accounting) as u32,
                std::ptr::null_mut(),
            )
        };
        result != 0 && accounting.ActiveProcesses > 0
    }

    pub(super) fn terminate(&self) -> Result<()> {
        ensure!(
            unsafe { TerminateJobObject(self.0.as_raw_handle(), 1) } != 0,
            "PROCESS_FAILED"
        );
        Ok(())
    }
}

pub(super) fn terminal(child: &mut dyn portable_pty::Child) -> Result<ProcessGroup> {
    let group = ProcessGroup::create()?;
    let raw = child
        .as_raw_handle()
        .ok_or(anyhow::anyhow!("PROCESS_FAILED"))?;
    ensure!(
        unsafe { AssignProcessToJobObject(group.raw(), raw) } != 0,
        "PROCESS_FAILED"
    );
    Ok(group)
}

pub(super) fn sandboxed(
    spec: &SandboxSpec,
    req: &SpawnRequest,
    size: Option<PtySize>,
) -> Result<(SandboxedProcess, ProcessGroup, Option<Terminal>)> {
    let group = ProcessGroup::create()?;
    let (mut child, console) = WindowsSandbox.spawn(spec, req, size.map(|s| (s.cols, s.rows)))?;
    if unsafe { AssignProcessToJobObject(group.raw(), child.as_raw_handle()) } == 0
        || child.resume().is_err()
    {
        let _ = child.kill();
        bail!("PROCESS_FAILED")
    }
    Ok((child, group, console.map(Terminal::Sandboxed)))
}

pub(super) fn plain(
    mut command: Command,
    native: bool,
) -> Result<(std::process::Child, ProcessGroup)> {
    let group = ProcessGroup::create()?;
    let mut child = command
        .creation_flags(CREATE_SUSPENDED | if native { 0 } else { CREATE_NO_WINDOW })
        .spawn()?;
    if unsafe {
        AssignProcessToJobObject(group.raw(), child.as_raw_handle()) == 0
            || NtResumeProcess(child.as_raw_handle()) < 0
    } {
        let _ = child.kill();
        let _ = child.wait();
        bail!("PROCESS_FAILED")
    }
    Ok((child, group))
}
