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
pub struct Nvml(Library);
impl Nvml {
    pub fn load() -> Option<Self> {
        // Do not search the working directory or user PATH for a driver DLL.
        let path = PathBuf::from(std::env::var_os("SystemRoot")?).join(r"System32\nvml.dll");
        unsafe {
            let lib = Library::new(path).ok()?;
            if lib
                .get::<unsafe extern "C" fn() -> i32>(b"nvmlInit_v2")
                .ok()?()
                != 0
            {
                return None;
            }
            Some(Self(lib))
        }
    }
    pub fn sample(&self) -> Option<Vec<V>> {
        unsafe {
            let count = self
                .0
                .get::<unsafe extern "C" fn(*mut u32) -> i32>(b"nvmlDeviceGetCount_v2")
                .ok()?;
            let get = self
                .0
                .get::<unsafe extern "C" fn(u32, *mut Device) -> i32>(
                    b"nvmlDeviceGetHandleByIndex_v2",
                )
                .ok()?;
            let name = self
                .0
                .get::<unsafe extern "C" fn(Device, *mut u8, u32) -> i32>(b"nvmlDeviceGetName")
                .ok()?;
            let usage = self
                .0
                .get::<unsafe extern "C" fn(Device, *mut u32) -> i32>(
                    b"nvmlDeviceGetUtilizationRates",
                )
                .ok()?;
            let mem = self
                .0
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
