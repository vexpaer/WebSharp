#[cfg(not(target_os = "linux"))]
fn main() {
    eprintln!("websharp-manager CLI is built for Linux; on Windows use WebSharp.exe and on macOS use WebSharp.app.");
}

#[cfg(target_os = "linux")]
fn main() -> anyhow::Result<()> {
    linux_app::run()
}

#[cfg(target_os = "linux")]
mod linux_app {
    use anyhow::{anyhow, bail, Result};
    use serde_json::{json, Value as V};
    use std::{
        collections::HashSet,
        fs,
        io::{BufRead, BufReader, Read, Write},
        net::{TcpListener, TcpStream},
        os::unix::fs::{symlink, PermissionsExt},
        path::{Path, PathBuf},
        process::{Command, Stdio},
        sync::{
            atomic::{AtomicBool, Ordering},
            Arc, Mutex,
        },
        thread,
        time::Duration,
    };

    const VERSION: &str = env!("CARGO_PKG_VERSION");
    const HOST_NAME: &str = "dev.websharp.runtime";
    const FIREFOX_GECKO: &str = "websharp@vexpaer.com";
    const RELEASES_API: &str = "https://api.github.com/repos/vexpaer/WebSharp/releases/latest";
    const RELEASES_PAGE: &str = "https://github.com/vexpaer/WebSharp/releases/latest";
    const MANAGER_HTML: &str = include_str!("../../../../installer/manager-ui.html");
    const DISPLAY_ORDER: [&str; 4] = ["Firefox", "Edge", "Chrome", "Opera"];

    fn browser_ext_id(browser: &str) -> Option<&'static str> {
        match browser {
            "Chrome" => Some("eabkhmniagfalhaghnicjfgnccniiiob"),
            "Edge" => Some("akndfhhbhdnmlmpdpnkppefgkjifliji"),
            "Opera" => Some("idjoimjbhclinaeeindfkdkljjpbbmco"),
            _ => None,
        }
    }

    fn is_zh_locale() -> bool {
        for var in ["LC_ALL", "LC_MESSAGES", "LANG"] {
            if let Ok(val) = std::env::var(var) {
                let lower = val.to_lowercase();
                if lower.starts_with("zh") {
                    return true;
                }
                if !lower.is_empty() && lower != "c" && lower != "posix" {
                    return false;
                }
            }
        }
        false
    }

    fn l<'a>(zh: &'a str, en: &'a str) -> &'a str {
        if is_zh_locale() {
            zh
        } else {
            en
        }
    }

    fn user_home() -> PathBuf {
        std::env::var_os("HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("/tmp"))
    }

    pub(crate) struct LinuxRuntime {
        pub home_dir: PathBuf,
        pub root_dir: PathBuf,
        pub source_bin_dir: PathBuf,
        pub source_ext_dir: Option<PathBuf>,
        pub sandbox: bool,
    }

    impl LinuxRuntime {
        fn new() -> Self {
            let home_dir = user_home();
            let root_dir = std::env::var_os("XDG_DATA_HOME")
                .map(PathBuf::from)
                .unwrap_or_else(|| home_dir.join(".local/share"))
                .join("websharp");
            let exe_dir = std::env::current_exe()
                .ok()
                .and_then(|p| p.parent().map(|d| d.to_path_buf()))
                .unwrap_or_else(|| PathBuf::from("/usr/lib/websharp/bin"));
            let source_bin_dir = if exe_dir.join("supervisor").is_file() {
                exe_dir.clone()
            } else if Path::new("/usr/lib/websharp/bin/supervisor").is_file() {
                PathBuf::from("/usr/lib/websharp/bin")
            } else {
                root_dir.join("bin")
            };
            let source_ext_dir = exe_dir
                .parent()
                .map(|p| p.join("extensions"))
                .filter(|p| p.is_dir())
                .or_else(|| {
                    let sys = PathBuf::from("/usr/lib/websharp/extensions");
                    sys.is_dir().then_some(sys)
                });
            Self {
                home_dir,
                root_dir,
                source_bin_dir,
                source_ext_dir,
                sandbox: false,
            }
        }

        fn bin(&self, name: &str) -> PathBuf {
            self.root_dir.join("bin").join(name)
        }

        fn config(&self, name: &str) -> PathBuf {
            self.root_dir.join("config").join(format!("{name}.json"))
        }

        fn autostart_desktop(&self) -> PathBuf {
            let cfg_home = if self.sandbox {
                self.home_dir.join(".config")
            } else {
                std::env::var_os("XDG_CONFIG_HOME")
                    .map(PathBuf::from)
                    .unwrap_or_else(|| self.home_dir.join(".config"))
            };
            cfg_home.join("autostart/websharp-supervisor.desktop")
        }

        fn missing_core_files(&self) -> Vec<&'static str> {
            let mut missing = Vec::new();
            if !self.config("install").is_file() {
                missing.push("config/install.json");
            }
            if !self.bin("supervisor").is_file() {
                missing.push("bin/supervisor");
            }
            if !self.bin("websharp").is_file() {
                missing.push("bin/websharp");
            }
            if !self.bin("websharp-host").is_file() {
                missing.push("bin/websharp-host");
            }
            missing
        }

        fn has_any_binary(&self) -> bool {
            self.bin("supervisor").is_file()
                || self.bin("websharp").is_file()
                || self.bin("websharp-host").is_file()
        }

        fn is_installed(&self) -> bool {
            self.missing_core_files().is_empty()
        }

        fn is_corrupted(&self) -> bool {
            !self.is_installed() && (self.has_any_binary() || self.find_supervisor_pid().is_some())
        }

        fn read_config(&self) -> Option<V> {
            let data = fs::read(self.config("install")).ok()?;
            serde_json::from_slice(&data).ok()
        }

        fn save_json(&self, path: &Path, val: &V, mode: u32) -> Result<()> {
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent)?;
            }
            let tmp = path.with_extension(format!("tmp.{}", uuid::Uuid::new_v4().simple()));
            let bytes = serde_json::to_vec_pretty(val)?;
            fs::write(&tmp, bytes)?;
            let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(mode));
            fs::rename(&tmp, path)?;
            Ok(())
        }

        fn native_host_paths(&self, browser: &str) -> Vec<PathBuf> {
            match browser {
                "Chrome" => vec![
                    self.home_dir.join(format!(
                        ".config/google-chrome/NativeMessagingHosts/{HOST_NAME}.json"
                    )),
                    self.home_dir.join(format!(
                        ".config/chromium/NativeMessagingHosts/{HOST_NAME}.json"
                    )),
                ],
                "Edge" => vec![self.home_dir.join(format!(
                    ".config/microsoft-edge/NativeMessagingHosts/{HOST_NAME}.json"
                ))],
                "Opera" => vec![self.home_dir.join(format!(
                    ".config/opera/NativeMessagingHosts/{HOST_NAME}.json"
                ))],
                "Firefox" => vec![self
                    .home_dir
                    .join(format!(".mozilla/native-messaging-hosts/{HOST_NAME}.json"))],
                _ => vec![],
            }
        }

        fn is_browser_detected(&self, browser: &str) -> bool {
            let candidates: &[&str] = match browser {
                "Firefox" => &["firefox", "firefox-esr"],
                "Chrome" => &[
                    "google-chrome",
                    "google-chrome-stable",
                    "chromium",
                    "chromium-browser",
                ],
                "Edge" => &["microsoft-edge", "microsoft-edge-stable"],
                "Opera" => &["opera"],
                _ => &[],
            };
            candidates.iter().any(|c| which::which(c).is_ok())
        }

        fn find_supervisor_pid(&self) -> Option<u32> {
            let expected = fs::canonicalize(self.bin("supervisor")).ok()?;
            let entries = fs::read_dir("/proc").ok()?;
            for entry in entries.flatten() {
                let name = entry.file_name();
                let Some(pid_str) = name.to_str() else {
                    continue;
                };
                let Ok(pid) = pid_str.parse::<u32>() else {
                    continue;
                };
                if let Ok(exe) = fs::read_link(entry.path().join("exe")) {
                    if exe == expected {
                        return Some(pid);
                    }
                }
            }
            None
        }

        fn supervisor_memory_mb(&self) -> f64 {
            let Some(pid) = self.find_supervisor_pid() else {
                return 0.0;
            };
            let Ok(status) = fs::read_to_string(format!("/proc/{pid}/status")) else {
                return 0.0;
            };
            for line in status.lines() {
                if let Some(rest) = line.strip_prefix("VmRSS:") {
                    if let Some(kb) = rest
                        .split_whitespace()
                        .next()
                        .and_then(|s| s.parse::<f64>().ok())
                    {
                        return (kb / 1024.0 * 10.0).round() / 10.0;
                    }
                }
            }
            0.0
        }

        fn run_doctor_json(&self) -> (bool, String) {
            let cli = self.bin("websharp");
            if !cli.is_file() {
                return (false, r#"{"error":"NOT_INSTALLED"}"#.into());
            }
            match Command::new(&cli).args(["doctor", "--json"]).output() {
                Ok(out) => {
                    let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
                    (
                        out.status.success(),
                        if text.is_empty() {
                            r#"{"error":"NOT_CONNECTED"}"#.into()
                        } else {
                            text
                        },
                    )
                }
                Err(_) => (false, r#"{"error":"NOT_CONNECTED"}"#.into()),
            }
        }

        fn stop_supervisor(&self) -> Result<()> {
            let Some(pid) = self.find_supervisor_pid() else {
                return Ok(());
            };
            let cli = self.bin("websharp");
            if !cli.is_file() {
                let _ = Command::new("kill")
                    .args(["-TERM", &pid.to_string()])
                    .status();
                for _ in 0..20 {
                    if self.find_supervisor_pid().is_none() {
                        return Ok(());
                    }
                    thread::sleep(Duration::from_millis(100));
                }
                let _ = Command::new("kill")
                    .args(["-KILL", &pid.to_string()])
                    .status();
                return Ok(());
            }
            let out = Command::new(&cli).args(["shutdown", "--json"]).output()?;
            if !out.status.success() {
                let err_code = serde_json::from_slice::<V>(&out.stdout)
                    .ok()
                    .and_then(|v| v["error"].as_str().map(str::to_string))
                    .unwrap_or_default();
                if err_code != "BUSY"
                    && matches!(err_code.as_str(), "VERSION_MISMATCH" | "NOT_CONNECTED" | "")
                {
                    let _ = Command::new("kill")
                        .args(["-TERM", &pid.to_string()])
                        .status();
                    for _ in 0..20 {
                        if self.find_supervisor_pid().is_none() {
                            return Ok(());
                        }
                        thread::sleep(Duration::from_millis(100));
                    }
                    let _ = Command::new("kill")
                        .args(["-KILL", &pid.to_string()])
                        .status();
                    return Ok(());
                }
                bail!(
                    "{}",
                    l(
                        "当前服务仍在使用。请先断开网页连接并等待本机任务完成。",
                        "Web# runtime is still in use. Disconnect open web sessions and wait for tasks to finish."
                    )
                );
            }
            for _ in 0..25 {
                if self.find_supervisor_pid().is_none() {
                    return Ok(());
                }
                thread::sleep(Duration::from_millis(100));
            }
            Ok(())
        }

        fn start_supervisor(&self) -> Result<()> {
            let missing = self.missing_core_files();
            if !missing.is_empty() {
                bail!(
                    "{}",
                    l(
                        &format!(
                            "安装文件不完整（缺少 {}），请点击“修复”重新安装。",
                            missing.join(", ")
                        ),
                        &format!(
                            "Incomplete installation (missing {}). Click Repair to reinstall.",
                            missing.join(", ")
                        )
                    )
                );
            }
            if self.run_doctor_json().0 {
                return Ok(());
            }
            if self.find_supervisor_pid().is_some() {
                self.stop_supervisor()?;
            }
            let sup = self.bin("supervisor");
            Command::new(&sup)
                .current_dir(self.root_dir.join("bin"))
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()?;
            for _ in 0..30 {
                thread::sleep(Duration::from_millis(200));
                if self.run_doctor_json().0 {
                    return Ok(());
                }
            }
            bail!(
                "{}",
                l(
                    "运行时未响应，请重试。",
                    "Web# runtime did not respond. Please retry."
                )
            )
        }

        fn apply_login_autostart(&self, enabled: bool) -> Result<()> {
            let desktop = self.autostart_desktop();
            if enabled {
                if let Some(parent) = desktop.parent() {
                    fs::create_dir_all(parent)?;
                }
                let content = format!(
                    "[Desktop Entry]\nType=Application\nName=Web# Runtime\nExec={}\nHidden=false\nNoDisplay=true\nX-GNOME-Autostart-enabled=true\n",
                    self.bin("supervisor").display()
                );
                fs::write(&desktop, content)?;
            } else if desktop.exists() {
                let _ = fs::remove_file(&desktop);
            }
            Ok(())
        }

        fn sync_browser_manifests(&self, enabled: &HashSet<String>) -> Result<()> {
            let host_bin = self.bin("websharp-host").to_string_lossy().into_owned();
            let chromium_cfg = self.config("chromium");
            let firefox_cfg = self.config(HOST_NAME);

            let origins: Vec<String> = ["Chrome", "Edge", "Opera"]
                .iter()
                .filter(|b| enabled.contains(**b))
                .filter_map(|b| browser_ext_id(b).map(|id| format!("chrome-extension://{id}/")))
                .collect();

            if !origins.is_empty() {
                let m = json!({
                    "name": HOST_NAME,
                    "description": "Web# Native Host",
                    "path": host_bin,
                    "type": "stdio",
                    "allowed_origins": origins
                });
                self.save_json(&chromium_cfg, &m, 0o644)?;
            } else {
                let _ = fs::remove_file(&chromium_cfg);
            }

            for b in ["Chrome", "Edge", "Opera"] {
                for target in self.native_host_paths(b) {
                    if enabled.contains(b) {
                        if let Some(id) = browser_ext_id(b) {
                            let m = json!({
                                "name": HOST_NAME,
                                "description": "Web# Native Host",
                                "path": host_bin,
                                "type": "stdio",
                                "allowed_origins": [format!("chrome-extension://{id}/")]
                            });
                            self.save_json(&target, &m, 0o644)?;
                        }
                    } else {
                        let _ = fs::remove_file(&target);
                    }
                }
            }

            if enabled.contains("Firefox") {
                let ff = json!({
                    "name": HOST_NAME,
                    "description": "Web# Native Host",
                    "path": host_bin,
                    "type": "stdio",
                    "allowed_extensions": [FIREFOX_GECKO]
                });
                self.save_json(&firefox_cfg, &ff, 0o644)?;
                for target in self.native_host_paths("Firefox") {
                    if let Some(parent) = target.parent() {
                        fs::create_dir_all(parent)?;
                    }
                    let _ = fs::remove_file(&target);
                    symlink(&firefox_cfg, &target)?;
                }
            } else {
                for target in self.native_host_paths("Firefox") {
                    let _ = fs::remove_file(&target);
                }
                let _ = fs::remove_file(&firefox_cfg);
            }
            Ok(())
        }

        fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<()> {
            fs::create_dir_all(dst)?;
            for entry in fs::read_dir(src)? {
                let entry = entry?;
                let target = dst.join(entry.file_name());
                if entry.file_type()?.is_dir() {
                    Self::copy_dir_recursive(&entry.path(), &target)?;
                } else {
                    fs::copy(entry.path(), &target)?;
                }
            }
            Ok(())
        }

        pub(crate) fn install_all(&self, login_autostart: bool, idle_sleep: bool) -> Result<()> {
            for sub in ["bin", "config", "state", "spool", "extensions", "apps"] {
                fs::create_dir_all(self.root_dir.join(sub))?;
            }
            let _ = fs::set_permissions(&self.root_dir, fs::Permissions::from_mode(0o700));
            let _ = fs::set_permissions(
                self.root_dir.join("state"),
                fs::Permissions::from_mode(0o700),
            );
            let _ = fs::set_permissions(
                self.root_dir.join("config"),
                fs::Permissions::from_mode(0o700),
            );
            let _ = fs::set_permissions(
                self.root_dir.join("apps"),
                fs::Permissions::from_mode(0o700),
            );

            self.stop_supervisor()?;

            for name in ["websharp", "supervisor", "websharp-host"] {
                let src = self.source_bin_dir.join(name);
                let dst = self.bin(name);
                if src.is_file() && src != dst {
                    let tmp = dst.with_extension(format!("tmp.{}", uuid::Uuid::new_v4().simple()));
                    fs::copy(&src, &tmp)?;
                    fs::set_permissions(&tmp, fs::Permissions::from_mode(0o755))?;
                    fs::rename(&tmp, &dst)?;
                }
            }
            if !self.bin("supervisor").is_file() {
                bail!(
                    "Missing runtime binary in {}",
                    self.source_bin_dir.display()
                );
            }

            if let Some(ext_src) = &self.source_ext_dir {
                let ext_dst = self.root_dir.join("extensions");
                if ext_src != &ext_dst {
                    let _ = Self::copy_dir_recursive(ext_src, &ext_dst);
                }
            }

            let mut cfg = self
                .read_config()
                .and_then(|v| v.as_object().cloned())
                .unwrap_or_default();
            if !cfg.contains_key("secret") {
                let secret = format!(
                    "{}{}",
                    uuid::Uuid::new_v4().simple(),
                    uuid::Uuid::new_v4().simple()
                );
                cfg.insert("secret".into(), json!(secret));
            }
            if !cfg.contains_key("socket") {
                cfg.insert(
                    "socket".into(),
                    json!(self
                        .root_dir
                        .join("state/supervisor.sock")
                        .to_string_lossy()),
                );
            }

            let mut selected: HashSet<String> = DISPLAY_ORDER
                .iter()
                .filter(|b| self.is_browser_detected(b))
                .map(|b| (*b).to_string())
                .collect();
            if selected.is_empty() {
                selected.insert("Firefox".into());
                selected.insert("Chrome".into());
                selected.insert("Edge".into());
            }
            self.sync_browser_manifests(&selected)?;

            let origins: Vec<String> = ["Chrome", "Edge", "Opera"]
                .iter()
                .filter(|b| selected.contains(**b))
                .filter_map(|b| browser_ext_id(b).map(|id| format!("chrome-extension://{id}/")))
                .collect();
            let browsers_vec: Vec<String> = selected.iter().cloned().collect();
            cfg.insert("browsers".into(), json!(browsers_vec));
            cfg.insert("origins".into(), json!(origins));
            cfg.insert("firefox".into(), json!(selected.contains("Firefox")));
            cfg.insert("opera".into(), json!(selected.contains("Opera")));
            cfg.insert("safari".into(), json!(false));
            cfg.insert("autoStart".into(), json!(true));
            cfg.insert("loginAutoStart".into(), json!(login_autostart));
            cfg.insert("idleSleep".into(), json!(idle_sleep));
            cfg.entry("idleSleepMinutes").or_insert_with(|| json!(10));
            cfg.entry("langPref").or_insert_with(|| json!("auto"));
            cfg.insert("version".into(), json!(VERSION));

            self.save_json(&self.config("install"), &V::Object(cfg), 0o600)?;
            self.apply_login_autostart(login_autostart)?;
            if !self.sandbox {
                self.start_supervisor()?;
            }
            Ok(())
        }

        pub(crate) fn set_browser(&self, browser: &str, enabled: bool) -> Result<()> {
            if !DISPLAY_ORDER.contains(&browser) {
                bail!("Unknown browser: {browser}");
            }
            if !self.is_installed() {
                bail!(
                    "{}",
                    l("请先安装 Web# Runtime。", "Install Web# Runtime first.")
                );
            }
            let mut cfg = self
                .read_config()
                .and_then(|v| v.as_object().cloned())
                .ok_or_else(|| anyhow!("Missing config"))?;
            let mut set: HashSet<String> = cfg
                .get("browsers")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str().map(|s| s.to_string()))
                        .collect()
                })
                .unwrap_or_default();
            if enabled {
                set.insert(browser.to_string());
            } else {
                set.remove(browser);
            }
            self.sync_browser_manifests(&set)?;
            let origins: Vec<String> = ["Chrome", "Edge", "Opera"]
                .iter()
                .filter(|b| set.contains(**b))
                .filter_map(|b| browser_ext_id(b).map(|id| format!("chrome-extension://{id}/")))
                .collect();
            let browsers_vec: Vec<String> = set.iter().cloned().collect();
            cfg.insert("browsers".into(), json!(browsers_vec));
            cfg.insert("origins".into(), json!(origins));
            cfg.insert("firefox".into(), json!(set.contains("Firefox")));
            cfg.insert("opera".into(), json!(set.contains("Opera")));
            self.save_json(&self.config("install"), &V::Object(cfg), 0o600)?;
            Ok(())
        }

        fn bridge_all_detected(&self) -> Result<()> {
            let mut targets: Vec<&str> = DISPLAY_ORDER
                .iter()
                .copied()
                .filter(|b| self.is_browser_detected(b))
                .collect();
            if targets.is_empty() {
                targets.extend_from_slice(&DISPLAY_ORDER);
            }
            for b in targets {
                self.set_browser(b, true)?;
            }
            Ok(())
        }

        pub(crate) fn set_opt(&self, key: &str, value: &V) -> Result<()> {
            let Some(mut cfg) = self.read_config().and_then(|v| v.as_object().cloned()) else {
                return Ok(());
            };
            match key {
                "loginAutoStart" => {
                    let b = value.as_bool().unwrap_or(false);
                    cfg.insert("loginAutoStart".into(), json!(b));
                    self.save_json(&self.config("install"), &V::Object(cfg), 0o600)?;
                    self.apply_login_autostart(b)?;
                }
                "idleSleep" => {
                    let b = value.as_bool().unwrap_or(true);
                    cfg.insert("idleSleep".into(), json!(b));
                    cfg.entry("idleSleepMinutes").or_insert_with(|| json!(10));
                    self.save_json(&self.config("install"), &V::Object(cfg), 0o600)?;
                }
                "langPref" => {
                    if let Some(s) = value.as_str() {
                        if matches!(s, "auto" | "zh" | "en") {
                            cfg.insert("langPref".into(), json!(s));
                            self.save_json(&self.config("install"), &V::Object(cfg), 0o600)?;
                        }
                    }
                }
                _ => {}
            }
            Ok(())
        }

        pub(crate) fn uninstall(&self, keep_grants: bool) -> Result<()> {
            if !self.sandbox {
                self.stop_supervisor()?;
            }
            self.apply_login_autostart(false)?;
            self.sync_browser_manifests(&HashSet::new())?;
            for sub in ["bin", "extensions", "spool"] {
                let p = self.root_dir.join(sub);
                if p.exists() {
                    let _ = fs::remove_dir_all(&p);
                }
            }
            if keep_grants {
                if let Some(mut cfg) = self.read_config().and_then(|v| v.as_object().cloned()) {
                    cfg.insert("browsers".into(), json!([]));
                    cfg.insert("origins".into(), json!([]));
                    cfg.insert("firefox".into(), json!(false));
                    cfg.insert("opera".into(), json!(false));
                    let _ = self.save_json(&self.config("install"), &V::Object(cfg), 0o600);
                }
            } else if self.root_dir.exists() {
                let _ = fs::remove_dir_all(&self.root_dir);
            }
            Ok(())
        }

        fn parse_release_tag_url(raw_url: &str) -> Option<(String, String)> {
            let trimmed = raw_url.trim();
            if trimmed.is_empty() {
                return None;
            }
            let abs = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
                trimmed.to_string()
            } else if trimmed.starts_with('/') {
                format!("https://github.com{trimmed}")
            } else {
                format!("{RELEASES_PAGE}/{trimmed}")
            };
            let lower = abs.to_ascii_lowercase();
            let marker = "/releases/tag/";
            let idx = lower.find(marker)?;
            let rest = &abs[idx + marker.len()..];
            let cut = rest.find(['?', '#', '/']).unwrap_or(rest.len());
            let tag = rest[..cut].trim();
            if tag.is_empty() {
                return None;
            }
            let ver = tag.trim_start_matches(['v', 'V']).to_string();
            if ver.is_empty() {
                None
            } else {
                Some((ver, abs))
            }
        }

        fn fetch_redirect_release(&self, use_head: bool) -> Option<(String, String)> {
            let agent: ureq::Agent = ureq::Agent::config_builder()
                .max_redirects(0)
                .max_redirects_will_error(false)
                .http_status_as_error(false)
                .build()
                .into();
            let ua = format!("WebSharp-Manager/{VERSION}");
            let resp = if use_head {
                agent.head(RELEASES_PAGE).header("User-Agent", &ua).call()
            } else {
                agent.get(RELEASES_PAGE).header("User-Agent", &ua).call()
            }
            .ok()?;
            resp.headers()
                .get("location")
                .and_then(|v| v.to_str().ok())
                .and_then(Self::parse_release_tag_url)
        }

        fn check_latest_release(&self) -> Result<(String, String)> {
            if let Some(res) = self.fetch_redirect_release(true) {
                return Ok(res);
            }
            if let Some(res) = self.fetch_redirect_release(false) {
                return Ok(res);
            }
            let text = ureq::get(RELEASES_API)
                .header("User-Agent", &format!("WebSharp-Manager/{VERSION}"))
                .header("Accept", "application/vnd.github+json")
                .call()?
                .body_mut()
                .read_to_string()?;
            let body: V = serde_json::from_str(&text)?;
            let tag = body["tag_name"].as_str().unwrap_or("");
            let ver = tag.trim_start_matches(['v', 'V']).to_string();
            let url = body["html_url"]
                .as_str()
                .filter(|s| !s.is_empty())
                .unwrap_or(RELEASES_PAGE)
                .to_string();
            Ok((ver, url))
        }

        fn read_staged_extension_version(&self, browser: &str) -> String {
            if browser == "Firefox" {
                return String::new();
            }
            let path = self.root_dir.join("extensions/chromium/manifest.json");
            fs::read(&path)
                .ok()
                .and_then(|b| serde_json::from_slice::<V>(&b).ok())
                .and_then(|v| v["version"].as_str().map(str::to_string))
                .unwrap_or_default()
        }

        fn is_websharp_manifest(manifest: &V) -> bool {
            let name = manifest["name"].as_str().unwrap_or("");
            if name.eq_ignore_ascii_case("Web#") || name.eq_ignore_ascii_case("WebSharp") {
                return true;
            }
            manifest["description"]
                .as_str()
                .is_some_and(|d| d.to_ascii_lowercase().contains("web# runtime"))
        }

        pub(crate) fn inspect_browser_extension(
            &self,
            browser: &str,
            target_version: &str,
        ) -> (&'static str, String, String) {
            let staged = self.read_staged_extension_version(browser);
            if browser == "Firefox" {
                let bases = [
                    self.home_dir.join(".mozilla/firefox"),
                    self.home_dir.join("snap/firefox/common/.mozilla/firefox"),
                    self.home_dir
                        .join(".var/app/org.mozilla.firefox/.mozilla/firefox"),
                ];
                let mut files = Vec::new();
                for base in bases {
                    if !base.is_dir() {
                        continue;
                    }
                    let direct = base.join("extensions.json");
                    if direct.is_file() {
                        files.push(direct);
                    }
                    if let Ok(entries) = fs::read_dir(&base) {
                        for entry in entries.flatten() {
                            let f = entry.path().join("extensions.json");
                            if f.is_file() {
                                files.push(f);
                            }
                        }
                    }
                }
                if files.is_empty() {
                    return ("unknown", String::new(), staged);
                }
                let mut parsed_any = false;
                let mut found_any = false;
                let mut found_active = false;
                let mut found_ver = String::new();
                for f in files {
                    let Ok(bytes) = fs::read(&f) else { continue };
                    let Ok(doc) = serde_json::from_slice::<V>(&bytes) else {
                        continue;
                    };
                    let Some(addons) = doc["addons"].as_array() else {
                        continue;
                    };
                    parsed_any = true;
                    for addon in addons {
                        if !addon["id"]
                            .as_str()
                            .is_some_and(|id| id.eq_ignore_ascii_case(FIREFOX_GECKO))
                        {
                            continue;
                        }
                        let ver = addon["version"].as_str().unwrap_or("").to_string();
                        let active = addon["active"].as_bool().unwrap_or(true)
                            && !addon["userDisabled"].as_bool().unwrap_or(false);
                        if !found_any
                            || (active && !found_active)
                            || (active && ver == target_version)
                        {
                            found_any = true;
                            found_active = active;
                            found_ver = ver;
                        }
                    }
                }
                if !parsed_any {
                    return ("unknown", String::new(), staged);
                }
                if !found_any {
                    return ("not_installed", String::new(), staged);
                }
                if !found_active {
                    return ("disabled", found_ver, staged);
                }
                let status = if !target_version.is_empty() && found_ver == target_version {
                    "ok"
                } else {
                    "outdated"
                };
                return (status, found_ver, staged);
            }

            let Some(expected_id) = browser_ext_id(browser) else {
                return ("unknown", String::new(), staged);
            };
            let roots: Vec<PathBuf> = match browser {
                "Chrome" => vec![
                    self.home_dir.join(".config/google-chrome"),
                    self.home_dir.join(".config/chromium"),
                ],
                "Edge" => vec![self.home_dir.join(".config/microsoft-edge")],
                "Opera" => vec![self.home_dir.join(".config/opera")],
                _ => vec![],
            };
            let mut pref_files = Vec::new();
            for root in roots {
                if !root.is_dir() {
                    continue;
                }
                let mut profile_dirs = Vec::new();
                if browser == "Opera"
                    || root.join("Preferences").is_file()
                    || root.join("Secure Preferences").is_file()
                {
                    profile_dirs.push(root.clone());
                }
                if let Ok(entries) = fs::read_dir(&root) {
                    for entry in entries.flatten() {
                        let name = entry.file_name();
                        let s = name.to_string_lossy();
                        if s.eq_ignore_ascii_case("Default") || s.starts_with("Profile ") {
                            profile_dirs.push(entry.path());
                        }
                    }
                }
                for dir in profile_dirs {
                    for fn_name in ["Secure Preferences", "Preferences"] {
                        let p = dir.join(fn_name);
                        if p.is_file() {
                            pref_files.push(p);
                        }
                    }
                }
            }
            if pref_files.is_empty() {
                return ("unknown", String::new(), staged);
            }

            let mut parsed_any = false;
            let mut has_expected = false;
            let mut exp_ver = String::new();
            let mut exp_enabled = false;
            let mut exp_unpacked = false;
            let mut has_wrong_id = false;
            let mut wrong_ver = String::new();

            for pf in pref_files {
                let Ok(bytes) = fs::read(&pf) else { continue };
                let Ok(doc) = serde_json::from_slice::<V>(&bytes) else {
                    continue;
                };
                parsed_any = true;
                let Some(settings) = doc["extensions"]["settings"].as_object() else {
                    continue;
                };
                for (id, entry) in settings {
                    let manifest = &entry["manifest"];
                    if !manifest.is_object() {
                        continue;
                    }
                    let ver = manifest["version"].as_str().unwrap_or("").to_string();
                    let enabled = entry["state"].as_i64().unwrap_or(1) == 1;
                    let unpacked = entry["location"].as_i64().unwrap_or(0) == 4;
                    if id.eq_ignore_ascii_case(expected_id) {
                        if !has_expected
                            || (enabled && !exp_enabled)
                            || (enabled && ver == target_version)
                        {
                            has_expected = true;
                            exp_ver = ver;
                            exp_enabled = enabled;
                            exp_unpacked = unpacked;
                        }
                    } else if Self::is_websharp_manifest(manifest) && (!has_wrong_id || enabled) {
                        has_wrong_id = true;
                        wrong_ver = ver;
                    }
                }
            }

            if !parsed_any {
                return ("unknown", String::new(), staged);
            }
            if has_expected {
                if !exp_enabled {
                    return ("disabled", exp_ver, staged);
                }
                if !target_version.is_empty() && exp_ver == target_version {
                    return ("ok", exp_ver, staged);
                }
                if exp_unpacked
                    && !staged.is_empty()
                    && staged == target_version
                    && exp_ver != target_version
                {
                    return ("reload_needed", exp_ver, staged);
                }
                return ("outdated", exp_ver, staged);
            }
            if has_wrong_id {
                return ("wrong_id", wrong_ver, staged);
            }
            ("not_installed", String::new(), staged)
        }

        pub(crate) fn snapshot(&self, latest_ver: &str, release_url: &str) -> V {
            let cfg = self.read_config();
            let missing = self.missing_core_files();
            let installed = missing.is_empty();
            let running_proc = self.find_supervisor_pid().is_some();
            let corrupted = self.is_corrupted();
            let running = installed && running_proc;

            let mut healthy = false;
            let mut doctor_error = String::new();
            let mut live_version = String::new();
            if installed && running {
                let (ok, raw) = self.run_doctor_json();
                healthy = ok;
                if let Ok(parsed) = serde_json::from_str::<V>(&raw) {
                    if let Some(err) = parsed["error"].as_str() {
                        doctor_error = err.to_string();
                    }
                    if let Some(v) = parsed["hello"]["result"]["version"]
                        .as_str()
                        .or_else(|| parsed["hello"]["version"].as_str())
                    {
                        live_version = v.to_string();
                    }
                }
                if !healthy && doctor_error.is_empty() {
                    doctor_error = "NOT_CONNECTED".to_string();
                }
            } else if corrupted {
                doctor_error = "NOT_INSTALLED".to_string();
            }

            let cfg_ver = cfg
                .as_ref()
                .and_then(|c| c["version"].as_str())
                .unwrap_or("")
                .to_string();
            let mut reported_ver = if installed {
                if !live_version.is_empty() {
                    live_version
                } else {
                    cfg_ver
                }
            } else if corrupted {
                cfg_ver
            } else {
                VERSION.to_string()
            };
            if installed && reported_ver.is_empty() {
                reported_ver = "0.1.0".to_string();
            }
            let needs_repair = corrupted || (installed && running && !healthy);
            let target_ext_ver = if !reported_ver.is_empty() {
                reported_ver.as_str()
            } else {
                VERSION
            };

            let bridged: HashSet<String> = cfg
                .as_ref()
                .and_then(|c| c["browsers"].as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str().map(|s| s.to_string()))
                        .collect()
                })
                .unwrap_or_default();
            let browsers: Vec<V> = DISPLAY_ORDER
                .iter()
                .map(|b| {
                    let (ext_status, ext_version, staged_version) =
                        self.inspect_browser_extension(b, target_ext_ver);
                    json!({
                        "id": b,
                        "name": b,
                        "detected": self.is_browser_detected(b),
                        "bridged": installed && bridged.contains(*b),
                        "extStatus": ext_status,
                        "extVersion": ext_version,
                        "stagedVersion": staged_version
                    })
                })
                .collect();
            let mut snap = json!({
                "platform": "linux",
                "sysLang": if is_zh_locale() { "zh" } else { "en" },
                "installed": installed,
                "corrupted": corrupted,
                "missingFiles": if corrupted { missing } else { vec![] },
                "needsRepair": needs_repair,
                "running": running || (corrupted && running_proc),
                "healthy": healthy,
                "doctorError": doctor_error,
                "version": reported_ver,
                "bundledVersion": VERSION,
                "memoryMb": if running_proc { self.supervisor_memory_mb() } else { 0.0 },
                "rootPath": self.root_dir.to_string_lossy(),
                "loginAutoStart": self.autostart_desktop().is_file(),
                "idleSleep": cfg.as_ref().and_then(|c| c["idleSleep"].as_bool()).unwrap_or(true),
                "langPref": cfg.as_ref().and_then(|c| c["langPref"].as_str()).unwrap_or("auto"),
                "browsers": browsers
            });
            if !latest_ver.is_empty() {
                snap["latestVersion"] = json!(latest_ver);
            }
            if !release_url.is_empty() {
                snap["releaseUrl"] = json!(release_url);
            }
            snap
        }
    }

    fn open_external(target: &str) {
        let _ = Command::new("xdg-open")
            .arg(target)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn();
    }

    fn store_url(browser: &str) -> &'static str {
        match browser {
            "Firefox" => "https://addons.mozilla.org/firefox/search/?q=WebSharp",
            "Edge" => "https://microsoftedge.microsoft.com/addons/search/WebSharp",
            "Chrome" => "https://chromewebstore.google.com/search/WebSharp",
            _ => RELEASES_PAGE,
        }
    }

    fn launch_app_window(url: &str) {
        for chrome in [
            "google-chrome",
            "google-chrome-stable",
            "chromium",
            "chromium-browser",
            "microsoft-edge",
            "microsoft-edge-stable",
            "brave-browser",
        ] {
            if let Ok(exe) = which::which(chrome) {
                if Command::new(exe)
                    .arg(format!("--app={url}"))
                    .arg("--window-size=880,580")
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()
                    .is_ok()
                {
                    return;
                }
            }
        }
        open_external(url);
    }

    struct AppState {
        rt: LinuxRuntime,
        latest_ver: String,
        release_url: String,
    }

    fn handle_rpc(state: &Mutex<AppState>, req: &V) -> V {
        let id = req["id"].as_str().unwrap_or("").to_string();
        let action = req["action"].as_str().unwrap_or("");
        let mut st = state.lock().unwrap();
        let mut ok_msg: Option<String> = None;
        let mut clipboard: Option<String> = None;

        let res: Result<()> = match action {
            "ready" | "poll" => Ok(()),
            "openRelease" => {
                let u = req["url"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .unwrap_or(RELEASES_PAGE);
                open_external(u);
                Ok(())
            }
            "openDir" => {
                let _ = fs::create_dir_all(&st.rt.root_dir);
                open_external(&st.rt.root_dir.to_string_lossy());
                Ok(())
            }
            "openStore" => {
                open_external(store_url(req["browser"].as_str().unwrap_or("")));
                Ok(())
            }
            "openLocalExt" => {
                let b = req["browser"].as_str().unwrap_or("");
                let target = if b == "Firefox" {
                    st.rt.root_dir.join("extensions")
                } else {
                    st.rt.root_dir.join("extensions/chromium")
                };
                open_external(&target.to_string_lossy());
                ok_msg = Some(l("已打开本地扩展目录", "Opened local extension folder").to_string());
                Ok(())
            }
            "copyDiag" => {
                let (_, diag) = st.rt.run_doctor_json();
                clipboard = Some(diag);
                Ok(())
            }
            "setOpt" => {
                let key = req["key"].as_str().unwrap_or("");
                st.rt.set_opt(key, &req["value"])
            }
            "install" => {
                let login = req["loginAutoStart"].as_bool().unwrap_or(false);
                let idle = req["idleSleep"].as_bool().unwrap_or(true);
                st.rt.install_all(login, idle)
            }
            "start" => st.rt.start_supervisor(),
            "restart" => st
                .rt
                .stop_supervisor()
                .and_then(|_| st.rt.start_supervisor()),
            "sleep" => st.rt.stop_supervisor(),
            "uninstall" => {
                let keep = req["keepGrants"].as_bool().unwrap_or(true);
                st.rt.uninstall(keep)
            }
            "setBrowser" => {
                let b = req["browser"].as_str().unwrap_or("");
                let en = req["enabled"].as_bool().unwrap_or(true);
                st.rt.set_browser(b, en).map(|_| {
                    ok_msg = Some(if en {
                        l(&format!("{b} 已开启连接"), &format!("{b} bridge enabled")).to_string()
                    } else {
                        l(&format!("{b} 已关闭连接"), &format!("{b} bridge disabled")).to_string()
                    });
                })
            }
            "bridgeAll" => st.rt.bridge_all_detected(),
            "doctor" => {
                let (ok, raw) = st.rt.run_doctor_json();
                if ok {
                    ok_msg = Some(l("健康检查通过", "Health check passed").to_string());
                    Ok(())
                } else if raw.contains("VERSION_MISMATCH") {
                    Err(anyhow!(
                        "{}",
                        l(
                            "运行中的服务协议版本不匹配，请点击“立即更新”或“重启”。",
                            "Running runtime protocol mismatch. Click Update or Restart."
                        )
                    ))
                } else if raw.contains("NOT_INSTALLED") {
                    Err(anyhow!(
                        "{}",
                        l(
                            "安装文件不完整，请点击“修复”重新安装。",
                            "Installation is incomplete. Click Repair to reinstall."
                        )
                    ))
                } else {
                    ok_msg = Some(
                        l(
                            "服务未连接（可点击启动）",
                            "Runtime is idle or disconnected",
                        )
                        .to_string(),
                    );
                    Ok(())
                }
            }
            "checkUpdate" => match st.rt.check_latest_release() {
                Ok((ver, url)) => {
                    st.latest_ver = ver.clone();
                    st.release_url = url;
                    let cur = st
                        .rt
                        .read_config()
                        .and_then(|c| {
                            c["version"]
                                .as_str()
                                .filter(|s| !s.is_empty())
                                .map(|s| s.to_string())
                        })
                        .unwrap_or_else(|| VERSION.to_string());
                    ok_msg = Some(if !ver.is_empty() && ver != cur {
                        l(
                            &format!("发现新版本 v{ver}"),
                            &format!("New version v{ver} available"),
                        )
                        .to_string()
                    } else {
                        l(
                            &format!("已是最新版本 v{cur}"),
                            &format!("Up to date (v{cur})"),
                        )
                        .to_string()
                    });
                    Ok(())
                }
                Err(e) => Err(e),
            },
            _ => Err(anyhow!("Unknown action")),
        };

        let snap = st.rt.snapshot(&st.latest_ver, &st.release_url);
        let mut reply = match res {
            Ok(()) => json!({ "type": "reply", "id": id, "ok": true, "state": snap }),
            Err(e) => {
                json!({ "type": "reply", "id": id, "ok": false, "error": e.to_string(), "state": snap })
            }
        };
        if let Some(m) = ok_msg {
            reply["message"] = json!(m);
        }
        if let Some(clip) = clipboard {
            reply["clipboard"] = json!(clip);
        }
        reply
    }

    fn write_http(stream: &mut TcpStream, status: &str, content_type: &str, body: &[u8]) {
        let header = format!(
            "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
            body.len()
        );
        let _ = stream.write_all(header.as_bytes());
        let _ = stream.write_all(body);
        let _ = stream.flush();
    }

    fn handle_http_conn(
        mut stream: TcpStream,
        token: &str,
        html: &str,
        state: &Arc<Mutex<AppState>>,
        shutdown: &Arc<AtomicBool>,
    ) {
        let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
        let mut reader = BufReader::new(match stream.try_clone() {
            Ok(s) => s,
            Err(_) => return,
        });
        let mut req_line = String::new();
        if reader.read_line(&mut req_line).unwrap_or(0) == 0 {
            return;
        }
        let mut parts = req_line.split_whitespace();
        let method = parts.next().unwrap_or("");
        let path = parts.next().unwrap_or("");

        let mut content_len: usize = 0;
        let mut header_token = String::new();
        loop {
            let mut line = String::new();
            if reader.read_line(&mut line).unwrap_or(0) == 0 {
                break;
            }
            let trimmed = line.trim();
            if trimmed.is_empty() {
                break;
            }
            if let Some((k, v)) = trimmed.split_once(':') {
                if k.eq_ignore_ascii_case("content-length") {
                    content_len = v.trim().parse().unwrap_or(0).min(1024 * 1024);
                } else if k.eq_ignore_ascii_case("x-websharp-token") {
                    header_token = v.trim().to_string();
                }
            }
        }

        if method == "GET" && (path == "/" || path.starts_with("/?")) {
            write_http(
                &mut stream,
                "200 OK",
                "text/html; charset=utf-8",
                html.as_bytes(),
            );
            return;
        }

        if method == "POST" && path == "/api/rpc" {
            if header_token != token {
                write_http(
                    &mut stream,
                    "403 Forbidden",
                    "application/json",
                    br#"{"ok":false,"error":"DENIED"}"#,
                );
                return;
            }
            let mut body = vec![0u8; content_len];
            if reader.read_exact(&mut body).is_err() {
                write_http(
                    &mut stream,
                    "400 Bad Request",
                    "application/json",
                    br#"{"ok":false,"error":"BAD_BODY"}"#,
                );
                return;
            }
            let req: V = match serde_json::from_slice(&body) {
                Ok(v) => v,
                Err(_) => {
                    write_http(
                        &mut stream,
                        "400 Bad Request",
                        "application/json",
                        br#"{"ok":false,"error":"INVALID_JSON"}"#,
                    );
                    return;
                }
            };
            let reply = handle_rpc(state, &req);
            let out = serde_json::to_vec(&reply).unwrap_or_default();
            write_http(
                &mut stream,
                "200 OK",
                "application/json; charset=utf-8",
                &out,
            );
            return;
        }

        if method == "POST" && path.starts_with("/api/bye") {
            if path.ends_with(&format!("token={token}")) || header_token == token {
                write_http(&mut stream, "200 OK", "text/plain", b"bye");
                shutdown.store(true, Ordering::SeqCst);
                return;
            }
            write_http(&mut stream, "403 Forbidden", "text/plain", b"denied");
            return;
        }

        write_http(&mut stream, "404 Not Found", "text/plain", b"not found");
    }

    pub fn run() -> Result<()> {
        let args: Vec<String> = std::env::args().skip(1).collect();
        let no_open = args.iter().any(|a| a == "--no-open");

        let listener = TcpListener::bind("127.0.0.1:0")?;
        let port = listener.local_addr()?.port();
        listener.set_nonblocking(true)?;

        let token = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        let inject =
            format!("<script>window.__WEBSHARP_HTTP__={{token:\"{token}\"}};</script></head>");
        let html = Arc::new(MANAGER_HTML.replacen("</head>", &inject, 1));
        let state = Arc::new(Mutex::new(AppState {
            rt: LinuxRuntime::new(),
            latest_ver: String::new(),
            release_url: String::new(),
        }));
        let shutdown = Arc::new(AtomicBool::new(false));
        let url = format!("http://127.0.0.1:{port}/");

        if no_open {
            println!("{url}");
        } else {
            launch_app_window(&url);
        }

        let mut shutdown_since: Option<std::time::Instant> = None;
        loop {
            match listener.accept() {
                Ok((stream, _)) => {
                    let tok = token.clone();
                    let h = html.clone();
                    let st = state.clone();
                    let sd = shutdown.clone();
                    thread::spawn(move || handle_http_conn(stream, &tok, &h, &st, &sd));
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    if shutdown.load(Ordering::SeqCst) {
                        let since = shutdown_since.get_or_insert_with(std::time::Instant::now);
                        if since.elapsed() >= Duration::from_millis(450) {
                            break;
                        }
                    }
                    thread::sleep(Duration::from_millis(30));
                }
                Err(_) => break,
            }
        }
        Ok(())
    }

    #[test]
    fn linux_manager_install_toggle_and_uninstall_preserve_grants() {
        let tmp = tempfile::tempdir().unwrap();
        let src_bin = tmp.path().join("src-bin");
        fs::create_dir_all(&src_bin).unwrap();
        for name in ["websharp", "supervisor", "websharp-host"] {
            let p = src_bin.join(name);
            fs::write(&p, b"#!/bin/sh\nexit 0\n").unwrap();
            fs::set_permissions(&p, fs::Permissions::from_mode(0o755)).unwrap();
        }
        let rt = LinuxRuntime {
            home_dir: tmp.path().join("home"),
            root_dir: tmp.path().join("home/.local/share/websharp"),
            source_bin_dir: src_bin,
            source_ext_dir: None,
            sandbox: true,
        };
        rt.install_all(true, true).unwrap();
        assert!(rt.is_installed());
        assert!(rt.autostart_desktop().is_file());

        // Zero-XPI Firefox bridge toggle
        rt.set_browser("Firefox", true).unwrap();
        let ff_link = rt
            .home_dir
            .join(".mozilla/native-messaging-hosts/dev.websharp.runtime.json");
        assert!(ff_link.exists());
        assert!(fs::read_to_string(&ff_link)
            .unwrap()
            .contains(FIREFOX_GECKO));
        rt.set_browser("Firefox", false).unwrap();
        assert!(!ff_link.exists());

        // Settings update
        rt.set_opt("loginAutoStart", &json!(false)).unwrap();
        assert!(!rt.autostart_desktop().exists());
        rt.set_opt("langPref", &json!("zh")).unwrap();
        let snap = rt.snapshot("", "");
        assert_eq!(snap["platform"], "linux");
        assert_eq!(snap["langPref"], "zh");
        assert_eq!(snap["idleSleep"], true);

        // Uninstall keeping grants preserves secret and is NOT flagged corrupted
        let secret = rt.read_config().unwrap()["secret"].clone();
        rt.uninstall(true).unwrap();
        assert!(!rt.is_installed());
        assert!(!rt.is_corrupted());
        assert_eq!(rt.read_config().unwrap()["secret"], secret);

        // Full uninstall removes root
        rt.uninstall(false).unwrap();
        assert!(!rt.root_dir.exists());
    }

    #[test]
    fn detects_corrupted_missing_cli_legacy_version_and_release_redirect() {
        let tmp = tempfile::tempdir().unwrap();
        let src_bin = tmp.path().join("src-bin");
        fs::create_dir_all(&src_bin).unwrap();
        for name in ["websharp", "supervisor", "websharp-host"] {
            let p = src_bin.join(name);
            fs::write(&p, b"#!/bin/sh\nexit 0\n").unwrap();
            fs::set_permissions(&p, fs::Permissions::from_mode(0o755)).unwrap();
        }
        let rt = LinuxRuntime {
            home_dir: tmp.path().join("home"),
            root_dir: tmp.path().join("home/.local/share/websharp"),
            source_bin_dir: src_bin,
            source_ext_dir: None,
            sandbox: true,
        };
        rt.install_all(false, true).unwrap();

        // Simulate legacy v0.1.0 install.json without a "version" field
        let mut cfg = rt.read_config().unwrap();
        cfg.as_object_mut().unwrap().remove("version");
        rt.save_json(&rt.config("install"), &cfg, 0o600).unwrap();
        let legacy_snap = rt.snapshot("", "");
        assert_eq!(legacy_snap["installed"], true);
        assert_eq!(legacy_snap["version"], "0.1.0");
        assert_ne!(legacy_snap["version"], legacy_snap["bundledVersion"]);

        // Simulate missing bin/websharp (e.g., Defender quarantine or partial uninstall)
        fs::remove_file(rt.bin("websharp")).unwrap();
        let broken_snap = rt.snapshot("", "");
        assert_eq!(broken_snap["installed"], false);
        assert_eq!(broken_snap["corrupted"], true);
        assert!(broken_snap["missingFiles"]
            .as_array()
            .unwrap()
            .iter()
            .any(|x| x == "bin/websharp"));
        assert!(rt.start_supervisor().is_err());

        // Repair restores cleanly
        rt.install_all(false, true).unwrap();
        assert!(rt.is_installed());
        assert!(!rt.is_corrupted());

        // Rate-limit-free 302 Location tag parser
        assert_eq!(
            LinuxRuntime::parse_release_tag_url(
                "https://github.com/vexpaer/WebSharp/releases/tag/v0.1.4"
            ),
            Some((
                "0.1.4".into(),
                "https://github.com/vexpaer/WebSharp/releases/tag/v0.1.4".into()
            ))
        );
        assert_eq!(
            LinuxRuntime::parse_release_tag_url("/vexpaer/WebSharp/releases/tag/v0.1.5?foo=1"),
            Some((
                "0.1.5".into(),
                "https://github.com/vexpaer/WebSharp/releases/tag/v0.1.5?foo=1".into()
            ))
        );
        assert_eq!(
            LinuxRuntime::parse_release_tag_url("https://github.com/vexpaer/WebSharp/releases"),
            None
        );
    }

    #[test]
    fn inspects_chromium_and_firefox_extension_versions_reload_and_wrong_id() {
        let tmp = tempfile::tempdir().unwrap();
        let home_dir = tmp.path().join("home");
        let root_dir = home_dir.join(".local/share/websharp");
        fs::create_dir_all(root_dir.join("extensions/chromium")).unwrap();
        fs::write(
            root_dir.join("extensions/chromium/manifest.json"),
            r#"{"name":"Web#","version":"0.1.4"}"#,
        )
        .unwrap();

        let rt = LinuxRuntime {
            home_dir: home_dir.clone(),
            root_dir,
            source_bin_dir: tmp.path().join("src"),
            source_ext_dir: None,
            sandbox: true,
        };

        // Edge: unpacked 0.1.2 loaded while disk has 0.1.4 -> reload_needed
        let edge_def = home_dir.join(".config/microsoft-edge/Default");
        fs::create_dir_all(&edge_def).unwrap();
        fs::write(
            edge_def.join("Preferences"),
            json!({
                "extensions": {
                    "settings": {
                        "akndfhhbhdnmlmpdpnkppefgkjifliji": {
                            "state": 1,
                            "location": 4,
                            "manifest": { "name": "Web#", "version": "0.1.2" }
                        }
                    }
                }
            })
            .to_string(),
        )
        .unwrap();
        assert_eq!(
            rt.inspect_browser_extension("Edge", "0.1.4"),
            ("reload_needed", "0.1.2".into(), "0.1.4".into())
        );

        // Edge reloaded to 0.1.4 -> ok
        fs::write(
            edge_def.join("Preferences"),
            json!({
                "extensions": {
                    "settings": {
                        "akndfhhbhdnmlmpdpnkppefgkjifliji": {
                            "state": 1,
                            "location": 4,
                            "manifest": { "name": "Web#", "version": "0.1.4" }
                        }
                    }
                }
            })
            .to_string(),
        )
        .unwrap();
        assert_eq!(
            rt.inspect_browser_extension("Edge", "0.1.4"),
            ("ok", "0.1.4".into(), "0.1.4".into())
        );

        // Chrome: loaded extension.zip with random wrong ID -> wrong_id
        let chrome_def = home_dir.join(".config/google-chrome/Default");
        fs::create_dir_all(&chrome_def).unwrap();
        fs::write(
            chrome_def.join("Preferences"),
            json!({
                "extensions": {
                    "settings": {
                        "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa": {
                            "state": 1,
                            "location": 4,
                            "manifest": { "name": "Web#", "version": "0.1.4" }
                        }
                    }
                }
            })
            .to_string(),
        )
        .unwrap();
        assert_eq!(
            rt.inspect_browser_extension("Chrome", "0.1.4"),
            ("wrong_id", "0.1.4".into(), "0.1.4".into())
        );

        // Firefox: outdated 0.1.3 -> outdated; updated 0.1.4 -> ok
        let ff_prof = home_dir.join(".mozilla/firefox/abc.default-release");
        fs::create_dir_all(&ff_prof).unwrap();
        fs::write(
            ff_prof.join("extensions.json"),
            json!({
                "addons": [
                    { "id": FIREFOX_GECKO, "version": "0.1.3", "active": true, "userDisabled": false }
                ]
            })
            .to_string(),
        )
        .unwrap();
        assert_eq!(
            rt.inspect_browser_extension("Firefox", "0.1.4"),
            ("outdated", "0.1.3".into(), "".into())
        );
        fs::write(
            ff_prof.join("extensions.json"),
            json!({
                "addons": [
                    { "id": FIREFOX_GECKO, "version": "0.1.4", "active": true, "userDisabled": false }
                ]
            })
            .to_string(),
        )
        .unwrap();
        assert_eq!(
            rt.inspect_browser_extension("Firefox", "0.1.4"),
            ("ok", "0.1.4".into(), "".into())
        );
    }
}
