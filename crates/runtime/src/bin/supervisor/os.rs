//! Cross-platform native control transport and OS filesystem primitives.
use super::*;
use websharp::ControlStream;

#[cfg(windows)]
pub fn lock() -> Result<File> {
    use std::os::windows::fs::OpenOptionsExt;
    let lock_path = home().join("state/lock");
    if let Some(parent) = lock_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    Ok(File::options()
        .create(true)
        .write(true)
        .truncate(false)
        .share_mode(0)
        .open(lock_path)?)
}

#[cfg(unix)]
pub fn lock() -> Result<File> {
    use std::os::unix::{fs::OpenOptionsExt, io::AsRawFd};
    let lock_path = home().join("state/lock");
    if let Some(parent) = lock_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let file = File::options()
        .create(true)
        .write(true)
        .truncate(false)
        .mode(0o600)
        .open(lock_path)?;
    // SAFETY: `file` owns a valid open fd. `flock(LOCK_EX | LOCK_NB)` enforces
    // single-instance supervisor exclusivity across concurrent browser starts.
    if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(file)
}

#[cfg(windows)]
pub struct ControlListener {
    pipe_name: String,
}

#[cfg(windows)]
impl ControlListener {
    pub fn bind(endpoint: &str) -> Result<Self> {
        Ok(Self {
            pipe_name: endpoint.to_owned(),
        })
    }

    pub fn accept(&self) -> Result<ControlStream> {
        use std::os::windows::io::FromRawHandle;
        use windows_sys::Win32::{
            Foundation::*,
            Security::{Authorization::*, SECURITY_ATTRIBUTES},
            Storage::FileSystem::*,
            System::Pipes::*,
        };
        let name: Vec<_> = self.pipe_name.encode_utf16().chain([0]).collect();
        unsafe {
            let mut sa = SECURITY_ATTRIBUTES {
                nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as _,
                lpSecurityDescriptor: std::ptr::null_mut(),
                bInheritHandle: 0,
            };
            ensure!(
                ConvertStringSecurityDescriptorToSecurityDescriptorA(
                    c"D:P(A;;GA;;;OW)".as_ptr().cast(),
                    1,
                    &mut sa.lpSecurityDescriptor,
                    std::ptr::null_mut()
                ) != 0
            );
            let h = CreateNamedPipeW(
                name.as_ptr(),
                PIPE_ACCESS_DUPLEX,
                PIPE_REJECT_REMOTE_CLIENTS,
                255,
                65536,
                65536,
                0,
                &sa,
            );
            LocalFree(sa.lpSecurityDescriptor);
            if h == INVALID_HANDLE_VALUE {
                return Err(std::io::Error::last_os_error().into());
            }
            let f = File::from_raw_handle(h);
            if ConnectNamedPipe(h, std::ptr::null_mut()) == 0
                && GetLastError() != ERROR_PIPE_CONNECTED
            {
                return Err(std::io::Error::last_os_error().into());
            }
            Ok(f)
        }
    }
}

#[cfg(unix)]
pub struct ControlListener {
    listener: std::os::unix::net::UnixListener,
    path: PathBuf,
}

#[cfg(unix)]
impl ControlListener {
    pub fn bind(endpoint: &str) -> Result<Self> {
        use std::os::unix::fs::PermissionsExt;
        let path = PathBuf::from(endpoint);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
            let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
        }
        if path.exists() {
            let _ = fs::remove_file(&path);
        }
        let listener = std::os::unix::net::UnixListener::bind(&path)?;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600))?;
        Ok(Self { listener, path })
    }

    pub fn accept(&self) -> Result<ControlStream> {
        let (stream, _) = self.listener.accept()?;
        Ok(stream)
    }
}

#[cfg(unix)]
impl Drop for ControlListener {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

#[cfg(windows)]
pub fn flush(p: &mut ControlStream) {
    unsafe {
        windows_sys::Win32::Storage::FileSystem::FlushFileBuffers(
            std::os::windows::io::AsRawHandle::as_raw_handle(p),
        );
    }
}

#[cfg(unix)]
pub fn flush(p: &mut ControlStream) {
    let _ = p.flush();
}

#[cfg(windows)]
pub fn move_new(src: &std::path::Path, dst: &std::path::Path) -> Result<()> {
    use std::os::windows::ffi::OsStrExt;
    let wide = |x: &std::path::Path| x.as_os_str().encode_wide().chain([0]).collect::<Vec<_>>();
    if unsafe {
        windows_sys::Win32::Storage::FileSystem::MoveFileW(wide(src).as_ptr(), wide(dst).as_ptr())
    } == 0
    {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(())
}

#[cfg(unix)]
pub fn move_new(src: &std::path::Path, dst: &std::path::Path) -> Result<()> {
    if fs::symlink_metadata(dst).is_ok() {
        return Err(
            std::io::Error::new(std::io::ErrorKind::AlreadyExists, "ALREADY_EXISTS").into(),
        );
    }
    let meta = fs::symlink_metadata(src)?;
    if meta.is_dir() {
        fs::rename(src, dst)?;
        return Ok(());
    }
    // Atomic no-clobber move for regular files via hard_link + unlink.
    match fs::hard_link(src, dst) {
        Ok(()) => {
            fs::remove_file(src)?;
            Ok(())
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Err(e.into()),
        Err(_) => {
            // Cross-device or unsupported hard_link fallback after existence check.
            if fs::symlink_metadata(dst).is_ok() {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::AlreadyExists,
                    "ALREADY_EXISTS",
                )
                .into());
            }
            fs::rename(src, dst)?;
            Ok(())
        }
    }
}

pub fn local_document(url: &url::Url) -> bool {
    websharp::identity::is_valid_local_document(url)
}

use std::path::Path;
#[cfg(windows)]
pub(super) type FileIdentity = (u32, u32, u32);
#[cfg(unix)]
pub(super) type FileIdentity = (u64, u64);

pub(super) struct InspectedMeta {
    pub is_dir: bool,
    pub identity: FileIdentity,
    pub nlink: u64,
}

#[cfg(windows)]
pub(super) fn inspect(path: &Path) -> Result<(File, InspectedMeta)> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::*;
    let file = fs::OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)
        .open(path)?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: the file owns a valid handle and info is an initialized out buffer.
    ensure!(
        unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } != 0,
        "IO_ERROR"
    );
    ensure!(
        info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT == 0,
        "DENIED"
    );
    Ok((
        file,
        InspectedMeta {
            is_dir: info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0,
            identity: (
                info.dwVolumeSerialNumber,
                info.nFileIndexHigh,
                info.nFileIndexLow,
            ),
            nlink: info.nNumberOfLinks as u64,
        },
    ))
}

#[cfg(unix)]
pub(super) fn inspect(path: &Path) -> Result<(File, InspectedMeta)> {
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
    let lmeta = fs::symlink_metadata(path)?;
    ensure!(!lmeta.file_type().is_symlink(), "DENIED");
    let file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open(path)?;
    let fmeta = file.metadata()?;
    ensure!(
        (fmeta.dev(), fmeta.ino()) == (lmeta.dev(), lmeta.ino()),
        "REVOKED"
    );
    Ok((
        file,
        InspectedMeta {
            is_dir: fmeta.is_dir(),
            identity: (fmeta.dev(), fmeta.ino()),
            nlink: fmeta.nlink(),
        },
    ))
}
