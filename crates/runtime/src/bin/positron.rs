use positron::*;
use serde_json::json;
fn main() {
    let check = (|| -> anyhow::Result<_> {
        let c = config()?;
        let mut p = pipe(&c)?;
        auth(&mut p, &c)?;
        send(&mut p, &json!({"v":1,"op":"hello","id":"doctor"}))?;
        let hello = read(&mut p)?;
        if std::env::args().nth(1).as_deref() == Some("shutdown") {
            send(
                &mut p,
                &json!({"v":1,"op":"local.shutdown","auth":c["secret"]}),
            )?;
            let response = read(&mut p)?;
            if response["ok"] != true {
                anyhow::bail!("BUSY")
            }
        }
        Ok(hello)
    })();
    println!(
        "{}",
        json!({"runtime":env!("CARGO_PKG_VERSION"),"os":sysinfo::System::long_os_version(),"home":home(),"registered":std::process::Command::new("reg.exe").args(["query",r"HKCU\Software\Google\Chrome\NativeMessagingHosts\dev.positron.runtime"]).output().is_ok_and(|o|o.status.success()),"hello":check.as_ref().ok(),"error":check.as_ref().err().map(|e|if e.to_string()=="BUSY"{"BUSY"}else{"NOT_CONNECTED"})})
    );
    if check.is_err() {
        std::process::exit(1)
    }
}
