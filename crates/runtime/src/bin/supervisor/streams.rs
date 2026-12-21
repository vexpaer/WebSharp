use super::*;
use std::{
    fs::OpenOptions,
    io::{Seek, SeekFrom},
    net::{TcpListener, TcpStream},
};
use tungstenite::{
    handshake::server::{Request, Response},
    protocol::WebSocketConfig,
    Message, WebSocket,
};
type Socket = WebSocket<TcpStream>;
pub enum Resource {
    Read(File, u64),
    Network(network::Endpoint),
    Write(PathBuf, String, Vec<File>),
    Input(jobs::Input, bool),
    Frames(jobs::Frames),
}
pub struct Ticket {
    pub scope: permissions::Scope,
    revision: V,
    pub conn: String,
    origin: String,
    pub expires: Instant,
    pub resource: Resource,
    session: String,
}
impl State {
    pub fn ticket(
        &mut self,
        conn: &str,
        scope: permissions::Scope,
        resource: Resource,
    ) -> Result<V> {
        self.tickets.retain(|_, v| v.expires > Instant::now());
        let session = &self.sessions[conn];
        let key = id();
        self.tickets.insert(
            key.clone(),
            Ticket {
                scope,
                revision: scope.revision(session),
                conn: conn.into(),
                origin: s(session, "origin")?.into(),
                expires: Instant::now() + Duration::from_secs(30),
                resource,
                session: s(session, "sessionId")?.into(),
            },
        );
        Ok(
            json!({"url":format!("ws://127.0.0.1:{}",self.port),"ticket":key,"sessionId":session["sessionId"]}),
        )
    }
}
pub fn serve(tcp: TcpListener, state: Shared) {
    thread::spawn(move || {
        for socket in tcp.incoming().flatten() {
            let st = state.clone();
            thread::spawn(move || {
                let _ = handle(socket, st);
            });
        }
    });
}
const LIMIT: usize = 1024 * 1024;
fn packet(kind: u8, offset: u64, data: &[u8]) -> Message {
    let mut b = vec![80, 66, 49, 0, kind, 0, 0, 0];
    b.extend(offset.to_le_bytes());
    b.extend((data.len() as u32).to_le_bytes());
    b.extend([0; 4]);
    b.extend(data);
    Message::Binary(b.into())
}
fn receive(ws: &mut Socket, offset: u64) -> Result<(u8, Vec<u8>)> {
    let Message::Binary(b) = ws.read()? else {
        bail!("INVALID_ARGUMENT")
    };
    ensure!(
        b.len() >= 24
            && b.len() <= LIMIT + 24
            && b[..4] == [80, 66, 49, 0]
            && b[5..8] == [0; 3]
            && b[8..16] == offset.to_le_bytes()
            && b[16..20] == ((b.len() - 24) as u32).to_le_bytes()
            && b[20..24] == [0; 4],
        "INVALID_ARGUMENT"
    );
    Ok((b[4], b[24..].to_vec()))
}
fn handle(socket: TcpStream, st: Shared) -> Result<()> {
    let addr = socket.local_addr()?.to_string();
    socket.set_nodelay(true)?;
    socket.set_read_timeout(Some(Duration::from_secs(5)))?;
    socket.set_write_timeout(Some(Duration::from_secs(30)))?;
    let mut origin = String::new();
    let mut ws = tungstenite::accept_hdr_with_config(
        socket,
        |q: &Request, r: Response| {
            if q.headers().get("host").and_then(|v| v.to_str().ok()) == Some(addr.as_str())
                && q.uri().path() == "/"
            {
                origin = q
                    .headers()
                    .get("origin")
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("")
                    .to_owned();
            }
            Ok(r)
        },
        Some(
            WebSocketConfig::default()
                .max_message_size(Some(LIMIT + 24))
                .max_frame_size(Some(LIMIT + 24)),
        ),
    )
    .map_err(|_| anyhow::anyhow!("DENIED"))?;
    let request: V = serde_json::from_str(ws.read()?.to_text()?)?;
    let t = st
        .lock()
        .unwrap()
        .tickets
        .remove(s(&request, "ticket")?)
        .ok_or(anyhow::anyhow!("DENIED"))?;
    // File documents have an opaque browser origin. Only a previously
    // authorized file session can mint a matching one-use data ticket.
    let matches_origin = if t.origin.starts_with("file:///") {
        matches!(origin.as_str(), "null" | "file://")
    } else {
        origin == t.origin
    };
    ensure!(
        matches_origin && request["sessionId"] == t.session && t.expires > Instant::now(),
        "DENIED"
    );
    ws.get_mut()
        .set_read_timeout(Some(Duration::from_secs(30)))?;
    let check = |state: &State| -> Result<()> {
        ensure!(
            state
                .sessions
                .get(&t.conn)
                .is_some_and(|v| v["sessionId"] == t.session && t.scope.revision(v) == t.revision),
            "REVOKED"
        );
        Ok(())
    };
    let valid = || check(&st.lock().unwrap());
    valid()?;
    ws.send(packet(2, 0, &[]))?;
    let mut pos = 0u64;
    let result = (|| -> Result<()> {
        match t.resource {
            Resource::Network(endpoint) => {
                // One bounded upload frame. Response metadata and byte chunks
                // use the normal acknowledged download stream.
                let (kind, payload) = receive(&mut ws, 0)?;
                ensure!(kind == 1, "INVALID_ARGUMENT");
                valid()?;
                let (head, mut stream) = endpoint.send(&payload)?;
                let mut send = |data: &[u8]| -> Result<()> {
                    valid()?;
                    ws.send(packet(1, pos, data))?;
                    pos += data.len() as u64;
                    ensure!(receive(&mut ws, pos)? == (2, vec![]), "INVALID_ARGUMENT");
                    Ok(())
                };
                send(head.to_string().as_bytes())?;
                let mut buf = [0u8; 32 * 1024];
                loop {
                    valid()?;
                    let n = stream.read(&mut buf)?;
                    if n == 0 {
                        break;
                    }
                    send(&buf[..n])?;
                }
            }
            Resource::Read(mut f, mut remaining) => {
                let mut data = vec![0; LIMIT];
                while remaining > 0 {
                    let n = f.read(&mut data[..remaining.min(LIMIT as u64) as usize])?;
                    if n == 0 {
                        break;
                    }
                    valid()?;
                    ws.send(packet(1, pos, &data[..n]))?;
                    pos += n as u64;
                    remaining -= n as u64;
                    ensure!(receive(&mut ws, pos)? == (2, vec![]), "INVALID_ARGUMENT");
                }
            }
            Resource::Frames(rx) => loop {
                valid()?;
                match rx.lock().unwrap().recv_timeout(Duration::from_millis(250)) {
                    Ok(frame) => {
                        for part in frame.chunks(LIMIT) {
                            valid()?;
                            ws.send(packet(1, pos, part))?;
                            pos += part.len() as u64;
                            ensure!(receive(&mut ws, pos)? == (2, vec![]))
                        }
                    }
                    Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                    _ => continue,
                }
            },
            resource => {
                let mut upload = |out: &mut dyn Write, framed: bool| -> Result<()> {
                    loop {
                        let (kind, b) = receive(&mut ws, pos)?;
                        valid()?;
                        if kind == 3 {
                            out.flush()?;
                            break;
                        }
                        ensure!(kind == 1 && !b.is_empty(), "CANCELLED");
                        if framed {
                            out.write_all(&(b.len() as u32).to_le_bytes())?
                        }
                        out.write_all(&b)?;
                        out.flush()?;
                        pos += b.len() as u64;
                        ws.send(packet(2, pos, &[]))?;
                    }
                    Ok(())
                };
                match resource {
                    Resource::Write(path, mode, _parents) => {
                        if mode == "append" {
                            upload(
                                &mut OpenOptions::new().append(true).create(true).open(path)?,
                                false,
                            )?
                        } else {
                            let mut f = tempfile::NamedTempFile::new_in(
                                path.parent().ok_or(anyhow::anyhow!("INVALID_ARGUMENT"))?,
                            )?;
                            upload(f.as_file_mut(), false)?;
                            f.as_file().sync_all()?;
                            // Serialize the final rename with a permission change.
                            let state = st.lock().unwrap();
                            check(&state)?;
                            if mode == "create" {
                                f.persist_noclobber(path)?
                            } else {
                                f.persist(path)?
                            };
                        }
                    }
                    Resource::Input(input, framed) => upload(&mut **input.lock().unwrap(), framed)?,
                    _ => unreachable!(),
                }
            }
        }
        Ok(())
    })();
    if result.is_ok() {
        ws.send(packet(
            3,
            pos,
            json!({"length":pos.to_string(),"committed":true})
                .to_string()
                .as_bytes(),
        ))?
    } else {
        ws.send(packet(5, pos, br#"{"code":"IO_ERROR"}"#))?
    }
    Ok(())
}
pub fn range(mut f: File, offset: u64, length: u64) -> Result<Resource> {
    f.seek(SeekFrom::Start(offset))?;
    Ok(Resource::Read(f, length))
}
