#[cfg(windows)]
#[path = "../manager_watch.rs"]
mod manager;
#[cfg(windows)]
#[path = "../presence.rs"]
mod presence;
use anyhow::{ensure, Result};
use serde_json::Value;
use std::path::Path;
use websharp::*;

const FIREFOX_ID: &str = "websharp@vexpaer.com";
const SAFARI_ID: &str = "dev.websharp.runtime.SafariExtension";

fn permitted(c: &Value, args: &[String], manifest: &Path) -> bool {
    let Some(first) = args.first() else {
        return false;
    };
    if first.starts_with("chrome-extension://") {
        return c["origins"]
            .as_array()
            .is_some_and(|list| list.iter().any(|v| v == first));
    }
    if first == "--safari" {
        return c["safari"] == true && args.get(1).is_some_and(|id| id == SAFARI_ID);
    }
    c["firefox"] == true
        && (Path::new(first) == manifest
            || std::fs::canonicalize(first)
                .ok()
                .zip(std::fs::canonicalize(manifest).ok())
                .is_some_and(|(a, b)| a == b))
        && args.get(1).is_some_and(|id| id == FIREFOX_ID)
}

fn main() -> Result<()> {
    let c = config()?;
    let args = std::env::args().skip(1).collect::<Vec<_>>();
    ensure!(
        permitted(&c, &args, &home().join("config/dev.websharp.runtime.json")),
        "DENIED"
    );
    let first = read(&mut std::io::stdin().lock())?;
    #[cfg(windows)]
    // Never take the browser identity from a message payload.
    let extension = args[0]
        .strip_prefix("chrome-extension://")
        .and_then(|v| v.strip_suffix('/'))
        .unwrap_or(FIREFOX_ID);
    #[cfg(windows)]
    if first["op"] == "manager.watch" {
        return manager::watch(&c, extension, &first);
    }
    // Browser startup can race OS login. The supervisor's exclusive lock makes
    // simultaneous starts safe across all browsers.
    let mut p = match pipe(&c) {
        Ok(p) => p,
        Err(_) if c["autoStart"] == true => {
            use std::process::{Command, Stdio};
            Command::new(supervisor_executable())
                .current_dir(home().join("bin"))
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()?;
            (0..50)
                .find_map(|_| {
                    std::thread::sleep(std::time::Duration::from_millis(80));
                    pipe(&c).ok()
                })
                .ok_or_else(|| anyhow::anyhow!("NOT_CONNECTED"))?
        }
        Err(e) => return Err(e),
    };
    auth(&mut p, &c)?;
    let mut stdin = std::io::stdin().lock();
    let mut stdout = std::io::stdout().lock();
    send(&mut p, &first)?;
    let reply = read(&mut p)?;
    #[cfg(windows)]
    let _presence = if first["op"] == "hello" && first["profile"].is_string() && reply["ok"] == true
    {
        first["extensionVersion"].as_str().and_then(|version| {
            presence::publish(&c, extension, version, &first["instance"], "data")
                .map_err(|err| eprintln!("Web# data presence: {err}"))
                .ok()
        })
    } else {
        None
    };
    send(&mut stdout, &reply)?;
    while let Ok(v) = read(&mut stdin) {
        send(&mut p, &v)?;
        send(&mut stdout, &read(&mut p)?)?
    }
    Ok(())
}

#[test]
fn checks_browser_identity() {
    let path = Path::new("host.json");
    let ff = ["host.json".into(), FIREFOX_ID.into()];
    let sf = ["--safari".into(), SAFARI_ID.into()];
    let c = serde_json::json!({"origins":["chrome-extension://a/"],"firefox":true,"safari":true});
    assert!(permitted(&c, &ff, path));
    assert!(!permitted(&c, &ff, Path::new("other.json")));
    assert!(!permitted(&c, &ff[..1], path));
    assert!(!permitted(&Value::Null, &ff, path));
    assert!(permitted(&c, &["chrome-extension://a/".into()], path));
    assert!(!permitted(&c, &["chrome-extension://b/".into()], path));
    assert!(permitted(&c, &sf, path));
    assert!(!permitted(&c, &["--safari".into(), "wrong".into()], path));
    assert!(!permitted(&c, &[], path));
}
