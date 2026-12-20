use positron::*;
use serde_json::json;
fn main() {
    let check = (|| -> anyhow::Result<_> {
        let c = config()?;
        let mut p = pipe(&c)?;
        auth(&mut p, &c)?;
        send(&mut p, &json!({"v":1,"op":"hello","id":"doctor"}))?;
        read(&mut p)
    })();
    println!(
        "{}",
        json!({"runtime":env!("CARGO_PKG_VERSION"),"os":sysinfo::System::long_os_version(),"home":home(),"registered":std::process::Command::new("reg.exe").args(["query",r"HKCU\Software\Google\Chrome\NativeMessagingHosts\dev.positron.runtime"]).output().is_ok_and(|o|o.status.success()),"hello":check.as_ref().ok(),"error":check.as_ref().err().map(|_|"NOT_CONNECTED")})
    );
    if check.is_err() {
        std::process::exit(1)
    }
}
