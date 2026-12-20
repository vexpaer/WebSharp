use serde_json::{json, Value};
use std::{
    fs::File,
    io::{self, BufRead, BufReader, Read, Write},
};
fn send(v: Value) -> io::Result<()> {
    let b = v.to_string().into_bytes();
    let mut out = io::stdout().lock();
    out.write_all(&(b.len() as u32).to_le_bytes())?;
    out.write_all(&b)?;
    out.flush()
}
fn analyze(v: &Value) -> io::Result<Value> {
    let file = File::open(v["path"].as_str().ok_or(io::ErrorKind::InvalidInput)?)?;
    let bytes = file.metadata()?.len();
    let mut r = BufReader::new(file);
    let mut line = Vec::new();
    let mut rows = 0u64;
    let mut count = 0u64;
    let mut sum = 0.0;
    while r.read_until(b'\n', &mut line)? > 0 {
        rows += 1;
        for x in line.split(|&b| b == b',') {
            if let Some(n) = std::str::from_utf8(x)
                .ok()
                .and_then(|x| x.trim().parse::<f64>().ok())
                .filter(|x| x.is_finite())
            {
                sum += n;
                count += 1;
            }
        }
        line.clear();
    }
    Ok(
        json!({"bytes":bytes.to_string(),"rows":rows,"numericCells":count,"sum":sum,"mean":if count>0{Some(sum/count as f64)}else{None}}),
    )
}
fn main() -> io::Result<()> {
    send(json!({"ready":true,"version":"1"}))?;
    let mut input = io::stdin().lock();
    let mut b = [0; 4];
    while input.read_exact(&mut b).is_ok() {
        let n = u32::from_le_bytes(b) as usize;
        if n > 16777216 {
            break;
        }
        let mut data = vec![0; n];
        input.read_exact(&mut data)?;
        let v: Value = serde_json::from_slice(&data)?;
        send(analyze(&v).unwrap_or_else(|e| json!({"error":e.to_string()})))?
    }
    Ok(())
}
