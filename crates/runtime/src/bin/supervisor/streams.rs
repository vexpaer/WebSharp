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
    Input(std::sync::Weak<Mutex<Box<dyn Write + Send>>>, bool),
    Job(output::Subscription),
    Watch {
        overflow: Arc<std::sync::atomic::AtomicBool>,
        _handle: notify::RecommendedWatcher,
        events: std::sync::mpsc::Receiver<V>,
    },
    Frames(jobs::Frames),
}
pub struct Ticket {
    access: std::sync::Weak<permissions::Scope>,
    origin: String,
    pub expires: Instant,
    pub resource: Resource,
    session: String,
}
const MAX_STREAMS: usize = 64;
impl State {
    // A session owns the only strong reference for each grant. The ticket
    // transfers its weak reference to the data thread. Revocation drops the
    // grant, so a frame check needs neither the global lock nor a JSON copy.
    pub fn revoke_streams(&mut self, conn: &str, affected: impl Fn(permissions::Scope) -> bool) {
        if let Some(grants) = self.streams.get_mut(conn) {
            grants.retain(|grant| !affected(**grant));
            if grants.is_empty() {
                self.streams.remove(conn);
            }
            self.tickets
                .retain(|_, ticket| ticket.access.strong_count() != 0);
        }
    }
    pub fn ticket(
        &mut self,
        conn: &str,
        scope: permissions::Scope,
        resource: Resource,
    ) -> Result<V> {
        let [ticket] = self.issue(conn, scope, [resource])?;
        Ok(ticket)
    }
    // Reserve both halves of a service channel or neither.
    pub fn issue<const N: usize>(
        &mut self,
        conn: &str,
        scope: permissions::Scope,
        resources: [Resource; N],
    ) -> Result<[V; N]> {
        let session = &self.sessions[conn];
        let origin = s(session, "origin")?;
        let session_id = s(session, "sessionId")?;
        let grants = self.streams.entry(conn.into()).or_default();
        grants.retain(|grant| Arc::weak_count(grant) > 0);
        ensure!(grants.len() + N <= MAX_STREAMS, "RESOURCE_EXHAUSTED");
        let expires = Instant::now() + Duration::from_secs(30);
        let wake = self.tickets.is_empty();
        let result = resources.map(|resource| {
            let key = id();
            let grant = Arc::new(scope);
            self.tickets.insert(
                key.clone(),
                Ticket {
                    access: Arc::downgrade(&grant),
                    origin: origin.into(),
                    expires,
                    resource,
                    session: session_id.into(),
                },
            );
            grants.push(grant);
            json!({
                "url": format!("ws://127.0.0.1:{}", self.port),
                "ticket": key,
                "sessionId": session_id
            })
        });
        if wake {
            self.wake_monitor();
        }
        Ok(result)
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
    decode(ws.read()?, offset)
}
fn decode(message: Message, offset: u64) -> Result<(u8, Vec<u8>)> {
    let Message::Binary(b) = message else {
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
pub struct Download<'a> {
    ws: &'a mut Socket,
    pos: &'a mut u64,
    valid: &'a dyn Fn() -> Result<()>,
}
impl Download<'_> {
    pub fn send(&mut self, data: &[u8]) -> Result<()> {
        (self.valid)()?;
        self.ws.send(packet(1, *self.pos, data))?;
        *self.pos += data.len() as u64;
        ensure!(
            receive(self.ws, *self.pos)? == (2, vec![]),
            "INVALID_ARGUMENT"
        );
        Ok(())
    }

    // Between events there is no outstanding ACK. Detect peer closure
    // without emitting periodic application messages.
    pub fn idle(&mut self) -> Result<()> {
        (self.valid)()?;
        let socket = self.ws.get_ref();
        socket.set_nonblocking(true)?;
        let ready = socket.peek(&mut [0]);
        socket.set_nonblocking(false)?;
        match ready {
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => Ok(()),
            _ => bail!("STREAM_CLOSED"),
        }
    }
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
    let valid = || -> Result<()> {
        ensure!(t.access.strong_count() != 0, "REVOKED");
        Ok(())
    };
    valid()?;
    ws.send(packet(2, 0, &[]))?;
    let mut pos = 0u64;
    let result = (|| -> Result<()> {
        let mut download = Download {
            ws: &mut ws,
            pos: &mut pos,
            valid: &valid,
        };
        match t.resource {
            Resource::Job(subscription) => subscription.stream(&mut download)?,
            Resource::Watch {
                overflow,
                _handle,
                events,
            } => loop {
                match events.recv_timeout(Duration::from_secs(1)) {
                    Ok(mut event) => {
                        if overflow.swap(false, std::sync::atomic::Ordering::AcqRel) {
                            for _ in 0..512 {
                                if events.try_recv().is_err() {
                                    break;
                                }
                            }
                            event = json!({"kind":"reset"});
                        }
                        download.send(&serde_json::to_vec(&event)?)?;
                    }
                    Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                    Err(_) => download.idle()?,
                }
            },
            Resource::Network(endpoint) => {
                let (kind, payload) = receive(download.ws, 0)?;
                ensure!(kind == 1, "INVALID_ARGUMENT");
                valid()?;
                let (head, mut stream) = endpoint.send(&payload)?;
                download.send(head.to_string().as_bytes())?;
                let mut buf = [0u8; 32 * 1024];
                loop {
                    valid()?;
                    let n = stream.read(&mut buf)?;
                    if n == 0 {
                        break;
                    }
                    download.send(&buf[..n])?;
                }
            }
            Resource::Read(mut f, mut remaining) => {
                let mut data = vec![0; remaining.min(LIMIT as u64) as usize];
                while remaining > 0 {
                    let n = f.read(&mut data[..remaining.min(LIMIT as u64) as usize])?;
                    if n == 0 {
                        break;
                    }
                    download.send(&data[..n])?;
                    remaining -= n as u64;
                }
            }
            Resource::Frames(rx) => loop {
                let frame = rx.lock().unwrap().recv_timeout(Duration::from_secs(1));
                match frame {
                    Ok(frame) => {
                        for part in frame.chunks(LIMIT) {
                            download.send(part)?;
                        }
                    }
                    Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                    Err(_) => download.idle()?,
                }
            },
            Resource::Input(input, framed) => {
                // Waiting for a command has no deadline. The handshake and
                // acknowledgements keep their own deadlines.
                ws.get_mut()
                    .set_read_timeout(Some(Duration::from_secs(1)))?;
                loop {
                    let received = ws.read();
                    valid()?;
                    let input = input.upgrade().ok_or(anyhow::anyhow!("STREAM_CLOSED"))?;
                    let (kind, b) = match received {
                        Err(tungstenite::Error::Io(e))
                            if matches!(
                                e.kind(),
                                std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                            ) =>
                        {
                            continue
                        }
                        other => decode(other?, pos)?,
                    };
                    if kind == 3 {
                        break;
                    }
                    ensure!(kind == 1 && !b.is_empty(), "CANCELLED");
                    {
                        let mut out = input.lock().unwrap();
                        valid()?;
                        if framed {
                            out.write_all(&(b.len() as u32).to_le_bytes())?;
                        }
                        out.write_all(&b)?;
                        out.flush()?;
                    }
                    pos += b.len() as u64;
                    ws.send(packet(2, pos, &[]))?;
                }
            }
            Resource::Write(path, mode, _parents) => {
                let mut upload = |out: &mut dyn Write| -> Result<()> {
                    loop {
                        let (kind, b) = receive(&mut ws, pos)?;
                        valid()?;
                        if kind == 3 {
                            out.flush()?;
                            break;
                        }
                        ensure!(kind == 1 && !b.is_empty(), "CANCELLED");
                        out.write_all(&b)?;
                        out.flush()?;
                        pos += b.len() as u64;
                        ws.send(packet(2, pos, &[]))?;
                    }
                    Ok(())
                };
                if mode == "append" {
                    upload(&mut OpenOptions::new().append(true).create(true).open(path)?)?
                } else {
                    let mut f = tempfile::NamedTempFile::new_in(
                        path.parent().ok_or(anyhow::anyhow!("INVALID_ARGUMENT"))?,
                    )?;
                    upload(f.as_file_mut())?;
                    f.as_file().sync_all()?;
                    // Serialize the final rename with a permission change.
                    let _state = st.lock().unwrap();
                    valid()?;
                    if mode == "create" {
                        f.persist_noclobber(path)?
                    } else {
                        f.persist(path)?
                    };
                }
            }
        }
        Ok(())
    })();
    match result {
        Ok(()) => ws.send(packet(
            3,
            pos,
            json!({"length":pos.to_string(),"committed":true})
                .to_string()
                .as_bytes(),
        ))?,
        Err(error) => {
            let code = match error.to_string().as_str() {
                "REVOKED" => "REVOKED",
                "STREAM_CLOSED" => "STREAM_CLOSED",
                _ => "IO_ERROR",
            };
            ws.send(packet(5, pos, &serde_json::to_vec(&json!({"code":code}))?))?
        }
    }
    Ok(())
}
pub fn range(mut f: File, offset: u64, length: u64) -> Result<Resource> {
    f.seek(SeekFrom::Start(offset))?;
    Ok(Resource::Read(f, length))
}

#[cfg(test)]
mod tests {
    use super::*;
    use permissions::Scope;

    fn resource() -> Resource {
        Resource::Write(PathBuf::new(), "create".into(), vec![])
    }

    #[test]
    fn capacity_includes_claimed_tickets_and_releases_on_drop() -> Result<()> {
        let (mut state, _) = initialize(Connection::open_in_memory()?)?;
        state.request(
            "a",
            "test",
            &json!({"op":"session.open","origin":"https://a.test","doc":"page"}),
        )?;
        let first = state.ticket("a", Scope::MONITOR, resource())?;
        let active = state.tickets.remove(s(&first, "ticket")?).unwrap();
        for _ in 1..MAX_STREAMS - 1 {
            state.ticket("a", Scope::NETWORK, resource())?;
        }
        assert!(state
            .issue("a", Scope::FILES, [resource(), resource()])
            .is_err());
        assert_eq!(state.tickets.len(), MAX_STREAMS - 2);
        state.revoke_streams("a", |scope| scope.affected("files"));
        assert_eq!(active.access.strong_count(), 0);
        assert_eq!(state.tickets.len(), MAX_STREAMS - 2);
        let [read, _] = state.issue("a", Scope::FILES, [resource(), resource()])?;
        assert!(state.ticket("a", Scope::FILES, resource()).is_err());
        state.tickets.remove(s(&read, "ticket")?);
        state.ticket("a", Scope::FILES, resource())?;
        state.close("a");
        assert!(state.tickets.is_empty() && state.streams.is_empty());
        Ok(())
    }
}
