use anyhow::{ensure, Result};
use positron::*;
fn main() -> Result<()> {
    let c = config()?;
    ensure!(
        std::env::args().nth(1).as_deref() == c["origin"].as_str() && c["origin"].is_string(),
        "DENIED"
    );
    let mut p = pipe(&c)?;
    auth(&mut p, &c)?;
    let mut stdin = std::io::stdin().lock();
    let mut stdout = std::io::stdout().lock();
    while let Ok(v) = read(&mut stdin) {
        send(&mut p, &v)?;
        send(&mut stdout, &read(&mut p)?)?
    }
    Ok(())
}
