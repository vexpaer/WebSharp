//! Windows-only observation. One read-only status record per live native port.
//! The last handle dies with the host, including on crash. No disk state, timer,
//! callback into the extension, supervisor wakeup or command authority.
use anyhow::{ensure, Result};
use serde_json::Value;
use std::os::windows::io::{FromRawHandle, OwnedHandle};
use windows_sys::Win32::{
    Foundation::{GetLastError, ERROR_ALREADY_EXISTS, INVALID_HANDLE_VALUE},
    System::Memory::{
        CreateFileMappingW, MapViewOfFile, UnmapViewOfFile, FILE_MAP_WRITE, PAGE_READWRITE,
    },
};

pub fn valid_version(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 32
        && s.split('.')
            .all(|x| !x.is_empty() && x.bytes().all(|c| c.is_ascii_digit()))
}

// The extension is always derived from the verified native caller. A worker
// UUID groups concurrent ports only. It is unrelated to the profile token.
pub fn publish(
    config: &Value,
    extension: &str,
    version: &str,
    instance: &Value,
    role: &str,
) -> Result<OwnedHandle> {
    const SIZE: usize = 128;
    let pipe = websharp::control_endpoint(config)?;
    let scope = pipe
        .strip_prefix(r"\\.\pipe\")
        .ok_or_else(|| anyhow::anyhow!("INVALID_PIPE"))?;
    ensure!(
        scope.starts_with("websharp-")
            && scope
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-'),
        "INVALID_PIPE"
    );
    ensure!(valid_version(version), "INVALID_VERSION");
    let group = instance
        .as_str()
        .and_then(|s| uuid::Uuid::parse_str(s).ok())
        .unwrap_or_else(uuid::Uuid::new_v4);
    let name: Vec<u16> = format!(r"Local\{}-presence-{}", scope, std::process::id())
        .encode_utf16()
        .chain([0])
        .collect();
    let record = format!("WS1 {role} {extension} {version} {group}\n");
    ensure!(record.len() < SIZE, "INVALID_RECORD");
    // SAFETY: name is NUL-terminated, mapping is pagefile backed. Refuse an
    // existing object before writing. The owned handle outlives the view.
    unsafe {
        let raw = CreateFileMappingW(
            INVALID_HANDLE_VALUE,
            std::ptr::null(),
            PAGE_READWRITE,
            0,
            SIZE as u32,
            name.as_ptr(),
        );
        let error = GetLastError();
        if raw.is_null() {
            return Err(std::io::Error::from_raw_os_error(error as i32).into());
        }
        let mapping = OwnedHandle::from_raw_handle(raw);
        ensure!(error != ERROR_ALREADY_EXISTS, "NAME_IN_USE");
        let view = MapViewOfFile(raw, FILE_MAP_WRITE, 0, 0, SIZE);
        if view.Value.is_null() {
            return Err(std::io::Error::last_os_error().into());
        }
        std::ptr::copy_nonoverlapping(record.as_ptr(), view.Value.cast::<u8>(), record.len());
        UnmapViewOfFile(view);
        Ok(mapping)
    }
}
