use positron::*;
use serde_json::json;

#[cfg(windows)]
fn detect_browsers(cfg: Option<&serde_json::Value>) -> serde_json::Value {
    let registered = |browser: &str| {
        let key = format!(r"HKCU\Software\{browser}\NativeMessagingHosts\dev.positron.runtime");
        std::process::Command::new("reg.exe")
            .args(["query", &key])
            .output()
            .is_ok_and(|o| o.status.success())
    };
    let chrome = registered(r"Google\Chrome");
    let edge = registered(r"Microsoft\Edge");
    let firefox = registered(r"Mozilla");
    let opera =
        registered(r"Opera Software") || (chrome && cfg.is_some_and(|c| c["opera"] == true));
    json!({
        "registered": chrome || edge || firefox || opera,
        "browsers": {
            "chromiumShared": chrome,
            "chrome": chrome,
            "edge": edge,
            "firefox": firefox,
            "opera": opera,
            "safari": false
        }
    })
}

#[cfg(target_os = "macos")]
fn detect_browsers(cfg: Option<&serde_json::Value>) -> serde_json::Value {
    let user_home = std::env::var_os("HOME").map(std::path::PathBuf::from);
    let exists = |rel: &str| user_home.as_ref().is_some_and(|h| h.join(rel).is_file());
    let chrome = exists(
        "Library/Application Support/Google/Chrome/NativeMessagingHosts/dev.positron.runtime.json",
    );
    let edge = exists(
        "Library/Application Support/Microsoft Edge/NativeMessagingHosts/dev.positron.runtime.json",
    );
    let opera = exists("Library/Application Support/com.operasoftware.Opera/NativeMessagingHosts/dev.positron.runtime.json");
    let firefox = exists(
        "Library/Application Support/Mozilla/NativeMessagingHosts/dev.positron.runtime.json",
    );
    let safari = cfg.is_some_and(|c| c["safari"] == true)
        || std::path::Path::new("/Applications/Positron.app").exists();
    json!({
        "registered": chrome || edge || firefox || opera || safari,
        "browsers": {
            "chromiumShared": chrome,
            "chrome": chrome,
            "edge": edge,
            "firefox": firefox,
            "opera": opera,
            "safari": safari
        }
    })
}

#[cfg(all(unix, not(target_os = "macos")))]
fn detect_browsers(_cfg: Option<&serde_json::Value>) -> serde_json::Value {
    let user_home = std::env::var_os("HOME").map(std::path::PathBuf::from);
    let exists = |rel: &str| user_home.as_ref().is_some_and(|h| h.join(rel).is_file());
    let chrome = exists(".config/google-chrome/NativeMessagingHosts/dev.positron.runtime.json")
        || exists(".config/chromium/NativeMessagingHosts/dev.positron.runtime.json");
    let edge = exists(".config/microsoft-edge/NativeMessagingHosts/dev.positron.runtime.json");
    let opera = exists(".config/opera/NativeMessagingHosts/dev.positron.runtime.json");
    let firefox = exists(".mozilla/native-messaging-hosts/dev.positron.runtime.json");
    json!({
        "registered": chrome || edge || firefox || opera,
        "browsers": {
            "chromiumShared": chrome,
            "chrome": chrome,
            "edge": edge,
            "firefox": firefox,
            "opera": opera,
            "safari": false
        }
    })
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let Some(code) = identity::run_cli(&args) {
        std::process::exit(code);
    }
    let cfg = config().ok();
    let check = (|| -> anyhow::Result<_> {
        let c = config()?;
        let mut p = pipe(&c)?;
        auth(&mut p, &c)?;
        send(
            &mut p,
            &json!({"v":protocol_version(),"op":"hello","id":"doctor"}),
        )?;
        let hello = read(&mut p)?;
        anyhow::ensure!(
            hello["ok"] == true && hello["v"] == protocol_version(),
            "VERSION_MISMATCH"
        );
        if std::env::args().nth(1).as_deref() == Some("shutdown") {
            send(
                &mut p,
                &json!({"v":protocol_version(),"op":"local.shutdown","auth":c["secret"]}),
            )?;
            let response = read(&mut p)?;
            if response["ok"] != true {
                anyhow::bail!("BUSY")
            }
        }
        Ok(hello)
    })();
    let detected = detect_browsers(cfg.as_ref());
    println!(
        "{}",
        json!({
            "runtime": env!("CARGO_PKG_VERSION"),
            "platform": std::env::consts::OS,
            "arch": std::env::consts::ARCH,
            "os": sysinfo::System::long_os_version(),
            "home": home(),
            "registered": detected["registered"],
            "browsers": detected["browsers"],
            "hello": check.as_ref().ok(),
            "error": check.as_ref().err().map(|e| match e.to_string().as_str() {
                "BUSY" => "BUSY",
                "VERSION_MISMATCH" => "VERSION_MISMATCH",
                _ => "NOT_CONNECTED",
            })
        })
    );
    if check.is_err() {
        std::process::exit(1)
    }
}
