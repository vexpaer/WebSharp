use positron::*;
use serde_json::json;
fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let Some(code) = identity::run_cli(&args) {
        std::process::exit(code);
    }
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
        registered(r"Opera Software") || (chrome && config().is_ok_and(|c| c["opera"] == true));
    println!(
        "{}",
        json!({"runtime":env!("CARGO_PKG_VERSION"),"os":sysinfo::System::long_os_version(),"home":home(),"registered":chrome || edge || firefox || opera,"browsers":{"chromiumShared":chrome,"edge":edge,"firefox":firefox,"opera":opera},"hello":check.as_ref().ok(),"error":check.as_ref().err().map(|e|match e.to_string().as_str() {"BUSY"=>"BUSY", "VERSION_MISMATCH"=>"VERSION_MISMATCH", _=>"NOT_CONNECTED"})})
    );
    if check.is_err() {
        std::process::exit(1)
    }
}
