//! Cross-platform GPU probe: NVML on Windows & Linux, DRM sysfs fallback on Linux,
//! and Metal / SPDisplaysDataType on macOS.
use super::*;
use libloading::Library;
use std::ffi::c_void;

type Device = *mut c_void;

#[repr(C)]
#[derive(Default)]
struct Memory {
    total: u64,
    free: u64,
    used: u64,
}

pub enum GpuProbe {
    Nvml(Library),
    #[cfg(not(windows))]
    Static(Vec<V>),
}

impl GpuProbe {
    pub fn load() -> Option<Self> {
        if let Some(lib) = Self::load_nvml() {
            return Some(Self::Nvml(lib));
        }
        #[cfg(target_os = "macos")]
        if let Some(rows) = Self::probe_macos_metal() {
            return Some(Self::Static(rows));
        }
        #[cfg(target_os = "linux")]
        if let Some(rows) = Self::probe_linux_drm() {
            return Some(Self::Static(rows));
        }
        None
    }

    fn load_nvml() -> Option<Library> {
        // Never search the working directory or user PATH for a driver library.
        #[cfg(windows)]
        let candidates =
            vec![PathBuf::from(std::env::var_os("SystemRoot")?).join(r"System32\nvml.dll")];
        #[cfg(target_os = "linux")]
        let candidates = vec![
            PathBuf::from("/usr/lib/x86_64-linux-gnu/libnvidia-ml.so.1"),
            PathBuf::from("/usr/lib/aarch64-linux-gnu/libnvidia-ml.so.1"),
            PathBuf::from("/usr/lib64/libnvidia-ml.so.1"),
            PathBuf::from("/usr/lib/libnvidia-ml.so.1"),
        ];
        #[cfg(not(any(windows, target_os = "linux")))]
        let candidates: Vec<PathBuf> = vec![];

        for path in candidates {
            if !path.is_file() {
                continue;
            }
            unsafe {
                let Ok(lib) = Library::new(&path) else {
                    continue;
                };
                if lib
                    .get::<unsafe extern "C" fn() -> i32>(b"nvmlInit_v2")
                    .ok()
                    .is_some_and(|init| init() == 0)
                {
                    return Some(lib);
                }
            }
        }
        None
    }

    #[cfg(target_os = "macos")]
    fn probe_macos_metal() -> Option<Vec<V>> {
        let out = std::process::Command::new("/usr/sbin/system_profiler")
            .args(["SPDisplaysDataType", "-json"])
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let parsed: V = serde_json::from_slice(&out.stdout).ok()?;
        let items = parsed["SPDisplaysDataType"].as_array()?;
        let mut rows = Vec::new();
        for (i, item) in items.iter().enumerate() {
            let name = item["sppci_model"]
                .as_str()
                .or_else(|| item["_name"].as_str())
                .unwrap_or("Apple GPU");
            rows.push(json!({
                "name": name,
                "deviceId": i.to_string(),
                "engineUtilization": V::Null,
                "vramUsed": V::Null,
                "vramTotal": V::Null,
                "backend": "Metal"
            }));
        }
        (!rows.is_empty()).then_some(rows)
    }

    #[cfg(target_os = "linux")]
    fn probe_linux_drm() -> Option<Vec<V>> {
        let entries = std::fs::read_dir("/sys/class/drm").ok()?;
        let mut rows = Vec::new();
        for entry in entries.flatten() {
            let name = entry.file_name();
            let card = name.to_string_lossy();
            if !card.starts_with("card") || card.contains('-') {
                continue;
            }
            let vendor_path = entry.path().join("device/vendor");
            let Ok(vendor_raw) = std::fs::read_to_string(vendor_path) else {
                continue;
            };
            let vendor_lower = vendor_raw.trim().to_ascii_lowercase();
            let vendor = match vendor_lower.as_str() {
                "0x10de" => "NVIDIA GPU",
                "0x1002" => "AMD GPU",
                "0x8086" => "Intel GPU",
                "0x1af4" => "VirtIO GPU",
                other => other,
            };
            rows.push(json!({
                "name": format!("{vendor} ({card})"),
                "deviceId": card,
                "engineUtilization": V::Null,
                "vramUsed": V::Null,
                "vramTotal": V::Null,
                "backend": "DRM"
            }));
        }
        (!rows.is_empty()).then_some(rows)
    }

    pub fn sample(&self) -> Option<Vec<V>> {
        match self {
            #[cfg(not(windows))]
            Self::Static(rows) => Some(rows.clone()),
            Self::Nvml(lib) => Self::sample_nvml(lib),
        }
    }

    fn sample_nvml(lib: &Library) -> Option<Vec<V>> {
        unsafe {
            let count = lib
                .get::<unsafe extern "C" fn(*mut u32) -> i32>(b"nvmlDeviceGetCount_v2")
                .ok()?;
            let get = lib
                .get::<unsafe extern "C" fn(u32, *mut Device) -> i32>(
                    b"nvmlDeviceGetHandleByIndex_v2",
                )
                .ok()?;
            let name = lib
                .get::<unsafe extern "C" fn(Device, *mut u8, u32) -> i32>(b"nvmlDeviceGetName")
                .ok()?;
            let usage = lib
                .get::<unsafe extern "C" fn(Device, *mut u32) -> i32>(
                    b"nvmlDeviceGetUtilizationRates",
                )
                .ok()?;
            let mem = lib
                .get::<unsafe extern "C" fn(Device, *mut Memory) -> i32>(b"nvmlDeviceGetMemoryInfo")
                .ok()?;
            let mut n = 0;
            if count(&mut n) != 0 {
                return None;
            }
            let mut rows = Vec::new();
            for i in 0..n {
                let mut d = std::ptr::null_mut();
                if get(i, &mut d) != 0 {
                    continue;
                }
                let mut label = [0; 128];
                let mut util = [0; 2];
                let mut m = Memory::default();
                let valid = mem(d, &mut m) == 0;
                let device = if name(d, label.as_mut_ptr(), 128) == 0 {
                    String::from_utf8_lossy(&label)
                        .trim_end_matches('\0')
                        .to_owned()
                } else {
                    format!("GPU {i}")
                };
                let load = (usage(d, util.as_mut_ptr()) == 0).then_some(util[0]);
                rows.push(json!({"name":device,"deviceId":i.to_string(),"engineUtilization":load,"vramUsed":valid.then(||m.used.to_string()),"vramTotal":valid.then(||m.total.to_string()),"backend":"NVML"}));
            }
            Some(rows)
        }
    }
}
