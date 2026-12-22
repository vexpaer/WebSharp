pub mod artifact;
pub mod handles;
pub mod identity;
pub mod net_policy;
pub mod pathref;
pub mod pb2;
pub mod platform;
use anyhow::{ensure, Result};
use serde_json::{json, Value as V};
use std::{
    fs::File,
    io::{Read, Write},
    path::PathBuf,
};
pub const MAX: usize = 256 * 1024;
pub static REQUEST_SCHEMA: std::sync::LazyLock<V> = std::sync::LazyLock::new(|| {
    serde_json::from_str(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../contracts/request.schema.json"
    )))
    .expect("invalid request schema")
});
pub fn protocol_version() -> u64 {
    REQUEST_SCHEMA["properties"]["v"]["const"]
        .as_u64()
        .expect("invalid protocol version")
}
pub fn home() -> PathBuf {
    std::env::current_exe()
        .unwrap()
        .parent()
        .unwrap()
        .parent()
        .unwrap()
        .to_owned()
}
pub fn config() -> Result<V> {
    Ok(serde_json::from_slice(&std::fs::read(
        home().join("config/install.json"),
    )?)?)
}
#[cfg(windows)]
pub fn pipe(c: &V) -> Result<File> {
    use std::os::windows::fs::OpenOptionsExt;
    Ok(std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .security_qos_flags(0x100000)
        .open(c["pipe"].as_str().unwrap())?)
}
pub fn read(r: &mut impl Read) -> Result<V> {
    let mut b = [0; 4];
    r.read_exact(&mut b)?;
    let n = u32::from_le_bytes(b) as usize;
    ensure!((1..=MAX).contains(&n), "INVALID_ARGUMENT");
    let mut data = vec![0; n];
    r.read_exact(&mut data)?;
    Ok(serde_json::from_slice(&data)?)
}
pub fn send(w: &mut impl Write, v: &V) -> Result<()> {
    let data = serde_json::to_vec(v)?;
    ensure!(data.len() <= MAX, "RESOURCE_EXHAUSTED");
    w.write_all(&(data.len() as u32).to_le_bytes())?;
    w.write_all(&data)?;
    w.flush()?;
    Ok(())
}
pub fn auth(p: &mut File, c: &V) -> Result<()> {
    send(p, &json!({"auth":c["secret"]}))?;
    ensure!(read(p)? == true, "DENIED");
    Ok(())
}
#[test]
fn framing() {
    let mut data = vec![];
    send(&mut data, &json!({"a":"工作区"})).unwrap();
    assert_eq!(read(&mut data.as_slice()).unwrap()["a"], "工作区");
    assert!(read(&mut &[255u8; 4][..]).is_err());
    assert!(read(&mut &data[..5]).is_err());
}
