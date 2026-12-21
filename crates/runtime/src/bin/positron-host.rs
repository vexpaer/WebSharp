use anyhow::{ensure, Result};
use positron::*;
use serde_json::Value;
use std::path::Path;

fn permitted(c: &Value, args: &[String], manifest: &Path) -> bool {
    let Some(first) = args.first() else {
        return false;
    };
    if first.starts_with("chrome-extension://") {
        return c["origin"].as_str() == Some(first)
            || c["origins"]
                .as_array()
                .is_some_and(|list| list.iter().any(|v| v == first));
    }
    c["firefox"] == true
        && Path::new(first) == manifest
        && args
            .get(1)
            .is_some_and(|id| id == "positron@dev.positron.runtime")
}
fn main() -> Result<()> {
    let c = config()?;
    ensure!(
        permitted(
            &c,
            &std::env::args().skip(1).collect::<Vec<_>>(),
            &home().join("config/dev.positron.runtime.json")
        ),
        "DENIED"
    );
    // Browser startup can race Windows logon. The supervisor's exclusive
    // lock makes simultaneous starts safe across browsers.
    let mut p = match pipe(&c) {
        Ok(p) => p,
        Err(_) if c["autoStart"] == true => {
            use std::process::{Command, Stdio};
            Command::new(home().join("bin/supervisor.exe"))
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
    while let Ok(v) = read(&mut stdin) {
        send(&mut p, &v)?;
        send(&mut stdout, &read(&mut p)?)?
    }
    Ok(())
}

#[test]
fn checks_browser_identity() {
    let path = Path::new("host.json");
    let ff = ["host.json".into(), "positron@dev.positron.runtime".into()];
    let c = serde_json::json!({"origins":["chrome-extension://a/"],"firefox":true});
    assert!(permitted(&c, &ff, path));
    assert!(!permitted(&c, &ff, Path::new("other.json")));
    assert!(!permitted(&c, &ff[..1], path));
    assert!(!permitted(&Value::Null, &ff, path));
    assert!(permitted(&c, &["chrome-extension://a/".into()], path));
    assert!(!permitted(&c, &["chrome-extension://b/".into()], path));
    assert!(!permitted(&c, &[], path));
}
