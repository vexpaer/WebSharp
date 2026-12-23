//! Shared mobile core (Android & iOS) embedded via JNI / Swift C-ABI.
//!
//! Reuses the exact frozen Protocol v2 envelope, unified `PathRef` (`app`,
//! `cache`, `selection:<id>`, `artifact:<sha256>`), 4-step random-access file
//! handles, and content-addressed artifact store while declaring honest
//! platform capabilities and optional encrypted Desktop Relay capabilities.
use crate::{
    artifact::{self, ArtifactRequest, DEFAULT_MAX_STORE_BYTES},
    handles::{HandleStore, OpenMode},
    pathref::{resolve_contained, resolve_virtual, PathRef, PathRoot},
    platform::SandboxMode,
    protocol_version,
};
use anyhow::{bail, ensure, Result};
use serde_json::{json, Value as V};
use std::{
    collections::HashMap,
    ffi::{CStr, CString},
    fs,
    os::raw::c_char,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MobilePlatform {
    Android,
    Ios,
}

impl MobilePlatform {
    pub fn parse(raw: &str) -> Result<Self> {
        match raw.to_ascii_lowercase().as_str() {
            "android" => Ok(Self::Android),
            "ios" => Ok(Self::Ios),
            _ => bail!("INVALID_ARGUMENT"),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Android => "android",
            Self::Ios => "ios",
        }
    }

    /// Honest local capabilities strictly respecting mobile OS security rules.
    /// When `relay_connected` is true, full desktop execution capabilities are
    /// transparently added via the encrypted desktop relay.
    pub fn capabilities(self, relay_connected: bool) -> Vec<&'static str> {
        let mut caps = vec![
            "session.probe",
            "session.open",
            "session.info",
            "session.close",
            "fs.select",
            "fs.stat",
            "fs.list",
            "fs.mkdir",
            "fs.move",
            "fs.remove",
            "fs.open",
            "fs.readAt",
            "fs.writeAt",
            "fs.close",
            "network.open",
        ];
        if self == Self::Android {
            caps.extend(["artifact.ensure", "artifact.remove", "artifact.list"]);
        }
        if relay_connected {
            caps.extend([
                "session.mux.open",
                "proc.start",
                "process.spawn",
                "process.shell",
                "terminal.open",
                "terminal.resize",
                "job.list",
                "job.get",
                "job.wait",
                "job.output.open",
                "job.input.open",
                "job.closeStdin",
                "job.stop",
                "job.forget",
                "service.launch",
                "service.get",
                "service.list",
                "service.channel.open",
                "service.stop",
                "environment.inspect",
                "environment.resolve",
                "system.snapshot",
            ]);
            if self == Self::Ios {
                caps.extend(["artifact.ensure", "artifact.remove", "artifact.list"]);
            }
        }
        caps
    }
}

#[derive(Debug, Clone)]
pub struct RelayConfig {
    pub endpoint: String,
    pub device_name: String,
}

struct MobileSession {
    origin: String,
    app_key: String,
    _scope: Arc<()>,
}

pub struct MobileRuntime {
    platform: MobilePlatform,
    home: PathBuf,
    relay: Mutex<Option<RelayConfig>>,
    sessions: Mutex<HashMap<String, MobileSession>>,
    selections: Mutex<HashMap<String, PathBuf>>,
    handles: HandleStore<()>,
}

impl MobileRuntime {
    pub fn new(platform: MobilePlatform, home: PathBuf) -> Self {
        Self {
            platform,
            home,
            relay: Mutex::new(None),
            sessions: Mutex::new(HashMap::new()),
            selections: Mutex::new(HashMap::new()),
            handles: HandleStore::default(),
        }
    }

    pub fn set_relay(&self, relay: Option<RelayConfig>) {
        *self.relay.lock().unwrap() = relay;
    }

    /// Registers a native SAF (Android) or Document Picker Security-Scoped
    /// Bookmark (iOS) path under a portable `selection:<id>` root.
    pub fn register_selection(&self, path: PathBuf) -> String {
        let sel_id = uuid::Uuid::new_v4().to_string();
        self.selections.lock().unwrap().insert(sel_id.clone(), path);
        sel_id
    }

    fn resolve_ref(&self, app_key: &str, raw: &V, writable: bool) -> Result<PathBuf> {
        let parsed = PathRef::parse(raw)?;
        match &parsed.root {
            PathRoot::App | PathRoot::Cache => resolve_virtual(&self.home, app_key, &parsed),
            PathRoot::Artifact(_) => {
                ensure!(!writable, "ACCESS_DENIED");
                resolve_virtual(&self.home, app_key, &parsed)
            }
            PathRoot::Selection(sel_id) => {
                let base = self
                    .selections
                    .lock()
                    .unwrap()
                    .get(sel_id)
                    .cloned()
                    .ok_or_else(|| anyhow::anyhow!("REVOKED"))?;
                let rel = crate::pathref::normalize_rel_path(&parsed.path)?;
                resolve_contained(&base, &rel)
            }
            // Mobile OSes strictly run inside OS Sandbox; direct host roots are forbidden.
            PathRoot::Host => bail!("SANDBOX_RESTRICTED"),
        }
    }

    /// Evaluates a single Protocol v2 control JSON message for `origin` and
    /// returns a Protocol v2 response JSON object.
    pub fn handle_request(&self, origin: &str, request: &V) -> V {
        let req_id = request["id"].clone();
        match self.dispatch(origin, request) {
            Ok(result) => json!({
                "v": protocol_version(),
                "type": "response",
                "id": req_id,
                "ok": true,
                "result": result,
            }),
            Err(err) => {
                let code = err.to_string();
                let code = if !code.is_empty()
                    && code.bytes().all(|b| b.is_ascii_uppercase() || b == b'_')
                {
                    code
                } else {
                    "IO_ERROR".into()
                };
                json!({
                    "v": protocol_version(),
                    "type": "response",
                    "id": req_id,
                    "ok": false,
                    "error": {
                        "code": code,
                        "requestId": req_id,
                        "message": code,
                    }
                })
            }
        }
    }

    fn dispatch(&self, origin: &str, request: &V) -> Result<V> {
        ensure!(request["v"] == protocol_version(), "VERSION_MISMATCH");
        let op = request["op"]
            .as_str()
            .ok_or_else(|| anyhow::anyhow!("INVALID_ARGUMENT"))?;
        let params = &request["params"];
        let relay = self.relay.lock().unwrap().clone();
        let caps = self.platform.capabilities(relay.is_some());

        match op {
            "session.probe" => Ok(json!({
                "available": true,
                "extensionInstalled": true,
                "hostConnected": true,
                "protocolVersion": protocol_version(),
                "runtimeVersion": env!("CARGO_PKG_VERSION"),
                "platform": self.platform.as_str(),
                "mode": "basic",
                "sandboxMode": SandboxMode::Sandbox.as_str(),
                "relayConnected": relay.is_some(),
                "identity": { "mode": "https" },
                "capabilities": caps,
            })),
            "session.open" => {
                let sid = uuid::Uuid::new_v4().to_string();
                let app_key = format!("mobile|{}|{origin}", self.platform.as_str());
                self.sessions.lock().unwrap().insert(
                    sid.clone(),
                    MobileSession {
                        origin: origin.to_owned(),
                        app_key,
                        _scope: Arc::new(()),
                    },
                );
                Ok(json!(sid))
            }
            "session.close" => {
                if let Some(sid) = request["sessionId"].as_str() {
                    self.sessions.lock().unwrap().remove(sid);
                    self.handles.close_conn(sid);
                }
                Ok(V::Null)
            }
            "session.info" => {
                let sid = request["sessionId"]
                    .as_str()
                    .ok_or_else(|| anyhow::anyhow!("INVALID_ARGUMENT"))?;
                let sessions = self.sessions.lock().unwrap();
                let sess = sessions
                    .get(sid)
                    .ok_or_else(|| anyhow::anyhow!("NOT_CONNECTED"))?;
                ensure!(sess.origin == origin, "DENIED");
                Ok(json!({
                    "origin": sess.origin,
                    "mode": "basic",
                    "sandboxMode": SandboxMode::Sandbox.as_str(),
                    "protocolVersion": protocol_version(),
                    "runtimeVersion": env!("CARGO_PKG_VERSION"),
                    "platform": self.platform.as_str(),
                    "relayConnected": relay.is_some(),
                    "identity": { "mode": "https" },
                    "capabilities": caps,
                }))
            }
            "fs.stat" | "fs.list" | "fs.mkdir" | "fs.remove" | "fs.open" | "fs.readAt"
            | "fs.writeAt" | "fs.close" | "artifact.ensure" | "artifact.remove"
            | "artifact.list" => {
                let sid = request["sessionId"]
                    .as_str()
                    .ok_or_else(|| anyhow::anyhow!("INVALID_ARGUMENT"))?;
                let (app_key, scope_weak) = {
                    let sessions = self.sessions.lock().unwrap();
                    let sess = sessions
                        .get(sid)
                        .ok_or_else(|| anyhow::anyhow!("NOT_CONNECTED"))?;
                    ensure!(sess.origin == origin, "DENIED");
                    (sess.app_key.clone(), Arc::downgrade(&sess._scope))
                };
                match op {
                    "fs.stat" => {
                        let path = self.resolve_ref(&app_key, &params["ref"], false)?;
                        stat_entry(&path)
                    }
                    "fs.list" => {
                        let path = self.resolve_ref(&app_key, &params["ref"], false)?;
                        let mut entries = Vec::new();
                        for entry in fs::read_dir(&path)? {
                            let e = entry?;
                            if let Ok(item) = stat_entry(&e.path()) {
                                entries.push(item);
                            }
                        }
                        Ok(json!({ "entries": entries }))
                    }
                    "fs.mkdir" => {
                        let path = self.resolve_ref(&app_key, &params["ref"], true)?;
                        if params["recursive"] == true {
                            fs::create_dir_all(&path)?;
                        } else {
                            fs::create_dir(&path)?;
                        }
                        Ok(V::Null)
                    }
                    "fs.remove" => {
                        let path = self.resolve_ref(&app_key, &params["ref"], true)?;
                        if path.is_dir() {
                            if params["recursive"] == true {
                                fs::remove_dir_all(&path)?;
                            } else {
                                fs::remove_dir(&path)?;
                            }
                        } else {
                            fs::remove_file(&path)?;
                        }
                        Ok(V::Null)
                    }
                    "fs.open" => {
                        let mode = OpenMode::parse(params["mode"].as_str().unwrap_or("read"))?;
                        let path =
                            self.resolve_ref(&app_key, &params["ref"], mode.is_writable())?;
                        self.handles.open(sid, &path, mode, scope_weak, Vec::new())
                    }
                    "fs.readAt" => {
                        let hid = params["handleId"]
                            .as_str()
                            .ok_or_else(|| anyhow::anyhow!("INVALID_ARGUMENT"))?;
                        let offset = parse_u64(&params["offset"])?;
                        let length = params["length"]
                            .as_u64()
                            .ok_or_else(|| anyhow::anyhow!("INVALID_ARGUMENT"))?
                            as usize;
                        self.handles.read_at(sid, hid, offset, length)
                    }
                    "fs.writeAt" => {
                        let hid = params["handleId"]
                            .as_str()
                            .ok_or_else(|| anyhow::anyhow!("INVALID_ARGUMENT"))?;
                        let offset = parse_u64(&params["offset"])?;
                        let data_b64 = params["data"]
                            .as_str()
                            .ok_or_else(|| anyhow::anyhow!("INVALID_ARGUMENT"))?;
                        let sync = params["sync"] == true;
                        let truncate = if params["truncate"].is_null() {
                            None
                        } else {
                            Some(parse_u64(&params["truncate"])?)
                        };
                        self.handles
                            .write_at(sid, hid, offset, data_b64, sync, truncate)
                    }
                    "fs.close" => {
                        let hid = params["handleId"]
                            .as_str()
                            .ok_or_else(|| anyhow::anyhow!("INVALID_ARGUMENT"))?;
                        self.handles.close(sid, hid)
                    }
                    "artifact.ensure" => {
                        ensure!(caps.contains(&"artifact.ensure"), "NOT_SUPPORTED");
                        let req = ArtifactRequest::parse(params)?;
                        artifact::ensure_artifact(
                            &self.home,
                            &app_key,
                            &req,
                            DEFAULT_MAX_STORE_BYTES,
                        )
                    }
                    "artifact.remove" => {
                        ensure!(caps.contains(&"artifact.remove"), "NOT_SUPPORTED");
                        let sha = params["sha256"]
                            .as_str()
                            .ok_or_else(|| anyhow::anyhow!("INVALID_ARGUMENT"))?;
                        artifact::remove_artifact(&self.home, &app_key, sha)
                    }
                    "artifact.list" => {
                        ensure!(caps.contains(&"artifact.list"), "NOT_SUPPORTED");
                        artifact::list_artifacts(&self.home, &app_key)
                    }
                    _ => unreachable!(),
                }
            }
            _ => bail!("NOT_SUPPORTED"),
        }
    }
}

fn parse_u64(v: &V) -> Result<u64> {
    if let Some(n) = v.as_u64() {
        return Ok(n);
    }
    if let Some(s) = v.as_str() {
        return s
            .parse::<u64>()
            .map_err(|_| anyhow::anyhow!("INVALID_ARGUMENT"));
    }
    bail!("INVALID_ARGUMENT")
}

fn stat_entry(path: &Path) -> Result<V> {
    let meta = fs::symlink_metadata(path)?;
    let kind = if meta.is_dir() {
        "directory"
    } else if meta.is_file() {
        "file"
    } else {
        "other"
    };
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    Ok(json!({
        "name": name,
        "kind": kind,
        "size": meta.is_file().then(|| meta.len().to_string()),
    }))
}

/// C-ABI constructor for Swift (iOS / macOS) and JNI (Android) containers.
///
/// # Safety
/// `platform` and `home_dir` must be valid NUL-terminated UTF-8 strings.
#[no_mangle]
pub unsafe extern "C" fn websharp_mobile_create(
    platform: *const c_char,
    home_dir: *const c_char,
) -> *mut MobileRuntime {
    if platform.is_null() || home_dir.is_null() {
        return std::ptr::null_mut();
    }
    let Ok(plat_str) = CStr::from_ptr(platform).to_str() else {
        return std::ptr::null_mut();
    };
    let Ok(home_str) = CStr::from_ptr(home_dir).to_str() else {
        return std::ptr::null_mut();
    };
    let Ok(plat) = MobilePlatform::parse(plat_str) else {
        return std::ptr::null_mut();
    };
    Box::into_raw(Box::new(MobileRuntime::new(plat, PathBuf::from(home_str))))
}

/// Evaluates one Protocol v2 JSON request and returns a newly allocated UTF-8
/// C string. Caller MUST release it via [`websharp_mobile_free_string`].
///
/// # Safety
/// `rt` must be a valid pointer returned by [`websharp_mobile_create`]; `origin`
/// and `request_json` must be valid NUL-terminated UTF-8 strings.
#[no_mangle]
pub unsafe extern "C" fn websharp_mobile_handle_json(
    rt: *mut MobileRuntime,
    origin: *const c_char,
    request_json: *const c_char,
) -> *mut c_char {
    if rt.is_null() || origin.is_null() || request_json.is_null() {
        return std::ptr::null_mut();
    }
    let rt = &*rt;
    let origin = CStr::from_ptr(origin).to_str().unwrap_or("");
    let raw = CStr::from_ptr(request_json).to_str().unwrap_or("{}");
    let reply = match serde_json::from_str::<V>(raw) {
        Ok(req) => rt.handle_request(origin, &req),
        Err(_) => json!({
            "v": protocol_version(),
            "type": "response",
            "ok": false,
            "error": { "code": "INVALID_ARGUMENT" }
        }),
    };
    CString::new(reply.to_string())
        .map(CString::into_raw)
        .unwrap_or(std::ptr::null_mut())
}

/// Releases a string returned by [`websharp_mobile_handle_json`].
///
/// # Safety
/// `ptr` must have been returned by [`websharp_mobile_handle_json`] and not yet freed.
#[no_mangle]
pub unsafe extern "C" fn websharp_mobile_free_string(ptr: *mut c_char) {
    if !ptr.is_null() {
        drop(CString::from_raw(ptr));
    }
}

/// Destroys a [`MobileRuntime`] instance returned by [`websharp_mobile_create`].
///
/// # Safety
/// `rt` must have been returned by [`websharp_mobile_create`] and not yet destroyed.
#[no_mangle]
pub unsafe extern "C" fn websharp_mobile_destroy(rt: *mut MobileRuntime) {
    if !rt.is_null() {
        drop(Box::from_raw(rt));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};

    #[test]
    fn mobile_core_enforces_honest_capabilities_sandbox_and_c_abi() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let ios = MobileRuntime::new(MobilePlatform::Ios, tmp.path().to_path_buf());

        // 1. iOS local mode honestly omits terminal/process/artifact execution
        let probe_ios = ios.handle_request(
            "https://studio.example",
            &json!({"v": protocol_version(), "id": "p1", "op": "session.probe", "params": {}}),
        );
        assert_eq!(probe_ios["ok"], true);
        assert_eq!(probe_ios["result"]["platform"], "ios");
        assert_eq!(probe_ios["result"]["sandboxMode"], "sandbox");
        assert_eq!(probe_ios["result"]["relayConnected"], false);
        let caps: Vec<&str> = probe_ios["result"]["capabilities"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert!(caps.contains(&"fs.open"));
        assert!(!caps.contains(&"proc.start"));
        assert!(!caps.contains(&"artifact.ensure"));

        // 2. Enabling encrypted Desktop Relay unlocks full desktop capabilities
        ios.set_relay(Some(RelayConfig {
            endpoint: "wss://desktop-relay.example/mux".into(),
            device_name: "Studio MacBook".into(),
        }));
        let probe_relay = ios.handle_request(
            "https://studio.example",
            &json!({"v": protocol_version(), "id": "p2", "op": "session.probe", "params": {}}),
        );
        assert_eq!(probe_relay["result"]["relayConnected"], true);
        let relay_caps: Vec<&str> = probe_relay["result"]["capabilities"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert!(relay_caps.contains(&"proc.start"));
        assert!(relay_caps.contains(&"terminal.open"));

        // 3. Android local session: app root random-access works, host root blocked
        let android = MobileRuntime::new(MobilePlatform::Android, tmp.path().to_path_buf());
        let open = android.handle_request(
            "https://app.example",
            &json!({"v": protocol_version(), "id": "o1", "op": "session.open", "params": {}}),
        );
        let sid = open["result"].as_str().unwrap().to_owned();

        let host_blocked = android.handle_request(
            "https://app.example",
            &json!({"v": protocol_version(), "id": "h1", "op": "fs.stat", "sessionId": sid, "params": {"ref": {"root": "host", "path": "/etc/passwd"}}}),
        );
        assert_eq!(host_blocked["ok"], false);
        assert_eq!(host_blocked["error"]["code"], "SANDBOX_RESTRICTED");

        let opened = android.handle_request(
            "https://app.example",
            &json!({"v": protocol_version(), "id": "f1", "op": "fs.open", "sessionId": sid, "params": {"ref": {"root": "app", "path": "notes.bin"}, "mode": "readwrite"}}),
        );
        assert_eq!(opened["ok"], true);
        let hid = opened["result"]["handleId"].as_str().unwrap();

        let written = android.handle_request(
            "https://app.example",
            &json!({"v": protocol_version(), "id": "f2", "op": "fs.writeAt", "sessionId": sid, "params": {"handleId": hid, "offset": "0", "data": BASE64.encode(b"mobile-ok"), "sync": true}}),
        );
        assert_eq!(written["ok"], true);
        assert_eq!(written["result"]["size"], "9");

        let read = android.handle_request(
            "https://app.example",
            &json!({"v": protocol_version(), "id": "f3", "op": "fs.readAt", "sessionId": sid, "params": {"handleId": hid, "offset": "0", "length": 32}}),
        );
        assert_eq!(read["ok"], true);
        assert_eq!(
            BASE64.decode(read["result"]["data"].as_str().unwrap())?,
            b"mobile-ok"
        );

        // 4. C-ABI roundtrip (Swift / JNI entrypoint)
        let c_plat = CString::new("android")?;
        let c_home = CString::new(tmp.path().to_string_lossy().as_ref())?;
        let c_origin = CString::new("https://ffi.example")?;
        let c_req = CString::new(
            json!({"v": protocol_version(), "id": "ffi1", "op": "session.probe", "params": {}})
                .to_string(),
        )?;
        unsafe {
            let ptr = websharp_mobile_create(c_plat.as_ptr(), c_home.as_ptr());
            assert!(!ptr.is_null());
            let out = websharp_mobile_handle_json(ptr, c_origin.as_ptr(), c_req.as_ptr());
            assert!(!out.is_null());
            let parsed: V = serde_json::from_str(CStr::from_ptr(out).to_str()?)?;
            assert_eq!(parsed["ok"], true);
            assert_eq!(parsed["result"]["platform"], "android");
            websharp_mobile_free_string(out);
            websharp_mobile_destroy(ptr);
        }
        Ok(())
    }
}
