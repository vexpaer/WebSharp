//! One sleeping listener per Windows extension profile. No supervisor session,
//! polling, network socket, or forwarding of arbitrary manager commands.
use anyhow::{ensure, Result};
use serde_json::{json, Value};
use std::{io, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::windows::named_pipe::ServerOptions,
    time::timeout,
};

pub fn watch(config: &Value, extension: &str, msg: &Value) -> Result<()> {
    let version = msg["version"].as_str().unwrap_or_default();
    ensure!(crate::presence::valid_version(version), "INVALID_ARGUMENT");
    let pipe = format!(
        "{}-extension-{}",
        websharp::control_endpoint(config)?,
        std::process::id()
    );
    let (closed, mut eof) = tokio::sync::oneshot::channel();
    std::thread::spawn(move || {
        // EOF or any further input ends this dedicated connection.
        let _ = websharp::read(&mut io::stdin().lock());
        let _ = closed.send(());
    });
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?
        .block_on(async {
            let hello = format!("{extension} {version}\n");
            let mut server = ServerOptions::new()
                .reject_remote_clients(true)
                .first_pipe_instance(true)
                .create(pipe)?;
            let _presence =
                crate::presence::publish(config, extension, version, &msg["instance"], "control")?;
            websharp::send(&mut io::stdout().lock(), &json!({"op":"manager.ready"}))?;
            loop {
                tokio::select! {
                    _ = &mut eof => return Ok(()),
                    connected = server.connect() => connected?,
                }
                let client = &mut server;
                let command = timeout(Duration::from_secs(1), async {
                    client.write_all(hello.as_bytes()).await?;
                    client.read_u8().await
                })
                .await;
                server.disconnect()?;
                match command {
                    Ok(Ok(b'R')) => {
                        return websharp::send(
                            &mut io::stdout().lock(),
                            &json!({"op":"manager.reload"}),
                        )
                    }
                    Ok(Ok(b'X')) => return Ok(()),
                    _ => {}
                }
            }
        })
}
