//! Native control transport and Windows filesystem primitives.
use super::*;
pub fn lock() -> Result<File> {
    use std::os::windows::fs::OpenOptionsExt;
    Ok(File::options()
        .create(true)
        .write(true)
        .truncate(false)
        .share_mode(0)
        .open(home().join("state/lock"))?)
}
pub fn listen(name: &str) -> Result<File> {
    use std::os::windows::io::FromRawHandle;
    use windows_sys::Win32::{
        Foundation::*,
        Security::{Authorization::*, SECURITY_ATTRIBUTES},
        Storage::FileSystem::*,
        System::Pipes::*,
    };
    let name: Vec<_> = name.encode_utf16().chain([0]).collect();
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
        if ConnectNamedPipe(h, std::ptr::null_mut()) == 0 && GetLastError() != ERROR_PIPE_CONNECTED
        {
            return Err(std::io::Error::last_os_error().into());
        }
        Ok(f)
    }
}

pub fn flush(p: &File) {
    unsafe {
        windows_sys::Win32::Storage::FileSystem::FlushFileBuffers(
            std::os::windows::io::AsRawHandle::as_raw_handle(p),
        );
    }
}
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
pub fn local_document(url: &url::Url) -> bool {
    let path = url.path().to_ascii_lowercase();
    let bytes = path.as_bytes();
    url.host().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
        && bytes.get(1).is_some_and(u8::is_ascii_alphabetic)
        && bytes.get(2..4) == Some(b":/")
        && (path.ends_with(".html") || path.ends_with(".htm"))
        && !["%00", "%2f", "%5c"].iter().any(|s| path.contains(s))
}
