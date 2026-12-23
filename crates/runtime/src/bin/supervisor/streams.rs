//! Async `tokio` data plane serving both legacy PB1 (`/`) and Phase 2 PB2
//! single-connection multiplexed WebSockets (`/mux`), isolated from the control
//! plane via sharded locks and per-app quotas.
use super::*;
use futures_util::{SinkExt, StreamExt};
use std::{
    fs::OpenOptions,
    io::{Seek, SeekFrom},
    net::TcpListener,
    sync::{
        atomic::{AtomicBool, Ordering},
        Condvar, RwLock, Weak,
    },
};
use tokio::sync::mpsc as async_mpsc;
use tokio_tungstenite::{
    accept_hdr_async_with_config,
    tungstenite::{
        handshake::server::{Request, Response},
        protocol::WebSocketConfig,
        Message,
    },
};
use websharp::pb2::{Frame, Kind, DEFAULT_INITIAL_CREDIT, MAX_FRAME_PAYLOAD};

pub const MAX_STREAMS: usize = 256;
pub const MAX_STREAMS_PER_APP: usize = 256;
pub const MAX_WATCHERS_PER_APP: usize = 32;
const LIMIT: usize = MAX_FRAME_PAYLOAD;

pub enum Resource {
    Read(File, u64),
    Network(network::Endpoint),
    Write(PathBuf, String, Vec<File>),
    Input(Weak<Mutex<Box<dyn Write + Send>>>, bool),
    Job(output::Subscription),
    Watch {
        overflow: Arc<AtomicBool>,
        _handle: notify::RecommendedWatcher,
        events: std::sync::mpsc::Receiver<V>,
    },
    Frames(jobs::Frames),
}

pub struct Ticket {
    pub access: Weak<permissions::Scope>,
    pub origin: String,
    pub expires: Instant,
    pub resource: Resource,
    pub session: String,
    pub _quota: Arc<()>,
}

pub struct MuxTicket {
    pub session_alive: Weak<()>,
    pub origin: String,
    pub expires: Instant,
    pub session: String,
}

pub struct StreamGrant {
    pub scope: Arc<permissions::Scope>,
    pub _live: Arc<()>,
}

#[derive(Default)]
pub struct QuotaState {
    streams_by_app: Map<Vec<(Weak<()>, Weak<()>)>>,
    watchers_by_app: Map<Vec<(Weak<()>, Weak<()>)>>,
}

impl QuotaState {
    fn is_live(slot: &(Weak<()>, Weak<()>)) -> bool {
        slot.0.strong_count() > 0 && slot.1.strong_count() > 0
    }

    pub fn check_and_track(
        &mut self,
        app: &str,
        tokens: &[(Weak<()>, Weak<()>)],
        is_watch: bool,
    ) -> Result<()> {
        let app_streams = self.streams_by_app.entry(app.to_owned()).or_default();
        app_streams.retain(Self::is_live);
        ensure!(
            app_streams.len() + tokens.len() <= MAX_STREAMS_PER_APP,
            "RESOURCE_EXHAUSTED"
        );
        if is_watch {
            let app_watchers = self.watchers_by_app.entry(app.to_owned()).or_default();
            app_watchers.retain(Self::is_live);
            ensure!(
                app_watchers.len() + tokens.len() <= MAX_WATCHERS_PER_APP,
                "RESOURCE_EXHAUSTED"
            );
            app_watchers.extend(tokens.iter().cloned());
        }
        app_streams.extend(tokens.iter().cloned());
        Ok(())
    }

    pub fn prune(&mut self) {
        self.streams_by_app.retain(|_, list| {
            list.retain(Self::is_live);
            !list.is_empty()
        });
        self.watchers_by_app.retain(|_, list| {
            list.retain(Self::is_live);
            !list.is_empty()
        });
    }
}

/// Sharded data-plane state. Data tasks access ONLY these fine-grained shards
/// and never acquire the global control-plane `State` mutex.
#[derive(Clone, Default)]
pub struct DataPlane {
    pub tickets: Arc<Mutex<Map<Ticket>>>,
    pub mux_tickets: Arc<Mutex<Map<MuxTicket>>>,
    pub commit_lock: Arc<RwLock<()>>,
    pub handles: Arc<websharp::handles::HandleStore<permissions::Scope>>,
    pub quotas: Arc<Mutex<QuotaState>>,
}

impl DataPlane {
    pub fn prune_expired(&self, now: Instant) -> Option<Instant> {
        let mut min_exp: Option<Instant> = None;
        {
            let mut tickets = self.tickets.lock().unwrap();
            tickets.retain(|_, t| t.expires > now && t.access.strong_count() > 0);
            for t in tickets.values() {
                min_exp = Some(min_exp.map_or(t.expires, |cur| cur.min(t.expires)));
            }
        }
        {
            let mut mux = self.mux_tickets.lock().unwrap();
            mux.retain(|_, t| t.expires > now && t.session_alive.strong_count() > 0);
            for t in mux.values() {
                min_exp = Some(min_exp.map_or(t.expires, |cur| cur.min(t.expires)));
            }
        }
        self.quotas.lock().unwrap().prune();
        self.handles.prune_revoked();
        min_exp
    }
}

impl State {
    // A session owns the only strong reference for each grant. Tickets, streams,
    // and open file handles keep Weak refs. Dropping the Arc revokes immediately
    // with zero global lock acquisition on the data plane.
    pub fn revoke_streams(&mut self, conn: &str, affected: impl Fn(permissions::Scope) -> bool) {
        let _commit_guard = self.data.commit_lock.write().unwrap();
        if let Some(grants) = self.streams.get_mut(conn) {
            grants.retain(|grant| !affected(*grant.scope));
            if grants.is_empty() {
                self.streams.remove(conn);
            }
            self.data
                .tickets
                .lock()
                .unwrap()
                .retain(|_, ticket| ticket.access.strong_count() != 0);
            self.data.handles.prune_revoked();
            self.data.quotas.lock().unwrap().prune();
        }
    }

    pub fn track_handle_grant(
        &mut self,
        conn: &str,
        scope: permissions::Scope,
    ) -> Weak<permissions::Scope> {
        let grant = Arc::new(scope);
        let weak = Arc::downgrade(&grant);
        let grants = self.streams.entry(conn.into()).or_default();
        grants.retain(|g| Arc::weak_count(&g.scope) > 0);
        grants.push(StreamGrant {
            scope: grant,
            _live: Arc::new(()),
        });
        weak
    }

    pub fn open_mux(&mut self, conn: &str) -> Result<V> {
        let session = &self.sessions[conn];
        let origin = s(session, "origin")?;
        let session_id = s(session, "sessionId")?;
        let alive = self
            .session_tokens
            .entry(conn.into())
            .or_insert_with(|| Arc::new(()));
        let key = id();
        let expires = Instant::now() + Duration::from_secs(30);
        let wake = {
            let mut mux = self.data.mux_tickets.lock().unwrap();
            let was_empty = mux.is_empty();
            mux.insert(
                key.clone(),
                MuxTicket {
                    session_alive: Arc::downgrade(alive),
                    origin: origin.into(),
                    expires,
                    session: session_id.into(),
                },
            );
            was_empty
        };
        if wake {
            self.wake_monitor();
        }
        Ok(json!({
            "url": format!("ws://127.0.0.1:{}/mux", self.port),
            "ticket": key,
            "sessionId": session_id,
            "protocol": "pb2"
        }))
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

    // Reserve all halves of a stream (e.g. bidirectional service channel) atomically.
    pub fn issue<const N: usize>(
        &mut self,
        conn: &str,
        scope: permissions::Scope,
        resources: [Resource; N],
    ) -> Result<[V; N]> {
        let session = &self.sessions[conn];
        let app = s(session, "app")?.to_owned();
        let origin = s(session, "origin")?.to_owned();
        let session_id = s(session, "sessionId")?.to_owned();
        let is_watch = resources
            .iter()
            .any(|r| matches!(r, Resource::Watch { .. }));

        let grants = self.streams.entry(conn.into()).or_default();
        grants.retain(|grant| Arc::weak_count(&grant.scope) > 0);
        ensure!(grants.len() + N <= MAX_STREAMS, "RESOURCE_EXHAUSTED");

        let new_grants: Vec<StreamGrant> = (0..N)
            .map(|_| StreamGrant {
                scope: Arc::new(scope),
                _live: Arc::new(()),
            })
            .collect();
        let quota_guards: Vec<Arc<()>> = (0..N).map(|_| Arc::new(())).collect();
        let quota_weaks: Vec<(Weak<()>, Weak<()>)> = quota_guards
            .iter()
            .zip(new_grants.iter())
            .map(|(q, g)| (Arc::downgrade(q), Arc::downgrade(&g._live)))
            .collect();
        self.data
            .quotas
            .lock()
            .unwrap()
            .check_and_track(&app, &quota_weaks, is_watch)?;

        let expires = Instant::now() + Duration::from_secs(30);
        let mut tickets_guard = self.data.tickets.lock().unwrap();
        let wake = tickets_guard.is_empty();
        let mut grant_iter = new_grants.into_iter();
        let mut quota_iter = quota_guards.into_iter();
        let result = resources.map(|resource| {
            let key = id();
            let grant = grant_iter.next().unwrap();
            let quota_guard = quota_iter.next().unwrap();
            tickets_guard.insert(
                key.clone(),
                Ticket {
                    access: Arc::downgrade(&grant.scope),
                    origin: origin.clone(),
                    expires,
                    resource,
                    session: session_id.clone(),
                    _quota: quota_guard,
                },
            );
            grants.push(grant);
            json!({
                "url": format!("ws://127.0.0.1:{}", self.port),
                "ticket": key,
                "sessionId": session_id
            })
        });
        drop(tickets_guard);
        if wake {
            self.wake_monitor();
        }
        Ok(result)
    }
}

pub trait Sink {
    fn send(&mut self, data: &[u8]) -> Result<()>;
    fn idle(&mut self) -> Result<()>;
    /// Optional single-RTT combined data + end frame (used by PB2 for small payloads).
    fn send_fin(&mut self, data: &[u8]) -> Result<bool> {
        self.send(data)?;
        Ok(false)
    }
}

pub fn serve(tcp: TcpListener, data: DataPlane) {
    thread::spawn(move || {
        let rt = tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .thread_name("websharp-data")
            .build()
            .expect("tokio data runtime");
        rt.block_on(async move {
            let _ = tcp.set_nonblocking(true);
            let Ok(listener) = tokio::net::TcpListener::from_std(tcp) else {
                return;
            };
            while let Ok((stream, _)) = listener.accept().await {
                let d = data.clone();
                tokio::spawn(async move {
                    let _ = handle_connection(stream, d).await;
                });
            }
        });
    });
}

fn origin_matches(expected: &str, actual: &str) -> bool {
    if expected.starts_with("file:///") {
        matches!(actual, "null" | "file://")
    } else {
        actual == expected
    }
}

async fn handle_connection(stream: tokio::net::TcpStream, data: DataPlane) -> Result<()> {
    let addr = stream.local_addr()?.to_string();
    let _ = stream.set_nodelay(true);
    let mut origin = String::new();
    let mut path = String::new();
    let ws = tokio::time::timeout(
        Duration::from_secs(5),
        accept_hdr_async_with_config(
            stream,
            |q: &Request, r: Response| {
                if q.headers().get("host").and_then(|v| v.to_str().ok()) == Some(addr.as_str()) {
                    path = q.uri().path().to_owned();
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
        ),
    )
    .await
    .map_err(|_| anyhow::anyhow!("TIMEOUT"))?
    .map_err(|_| anyhow::anyhow!("DENIED"))?;

    match path.as_str() {
        "/" => handle_pb1(ws, origin, data).await,
        "/mux" => handle_pb2_mux(ws, origin, data).await,
        _ => bail!("DENIED"),
    }
}

// ============================================================================
// Streaming HTTP Request Body Adapter
// ============================================================================

struct ChunkReader {
    rx: std::sync::mpsc::Receiver<Option<Vec<u8>>>,
    cur: Vec<u8>,
    pos: usize,
    done: bool,
}

impl ChunkReader {
    fn new(rx: std::sync::mpsc::Receiver<Option<Vec<u8>>>) -> Self {
        Self {
            rx,
            cur: Vec::new(),
            pos: 0,
            done: false,
        }
    }
}

impl Read for ChunkReader {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.done {
            return Ok(0);
        }
        while self.pos >= self.cur.len() {
            match self.rx.recv() {
                Ok(Some(chunk)) => {
                    if chunk.is_empty() {
                        continue;
                    }
                    self.cur = chunk;
                    self.pos = 0;
                }
                Ok(None) => {
                    self.done = true;
                    return Ok(0);
                }
                Err(_) => {
                    self.done = true;
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::BrokenPipe,
                        "STREAM_CLOSED",
                    ));
                }
            }
        }
        let n = buf.len().min(self.cur.len() - self.pos);
        buf[..n].copy_from_slice(&self.cur[self.pos..self.pos + n]);
        self.pos += n;
        Ok(n)
    }
}

// ============================================================================
// Legacy PB1 Handler (`ws://127.0.0.1:<port>/`) — 100% v2.0 compatible
// ============================================================================

fn pb1_packet(kind: u8, offset: u64, data: &[u8]) -> Message {
    let mut b = vec![80, 66, 49, 0, kind, 0, 0, 0];
    b.extend(offset.to_le_bytes());
    b.extend((data.len() as u32).to_le_bytes());
    b.extend([0; 4]);
    b.extend(data);
    Message::Binary(b.into())
}

fn pb1_decode(message: Message, offset: u64) -> Result<(u8, Vec<u8>)> {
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

struct Pb1Bridge {
    out_tx: async_mpsc::Sender<Message>,
    in_rx: std::sync::mpsc::Receiver<Result<Message>>,
    closed: Arc<AtomicBool>,
    pos: u64,
    access: Weak<permissions::Scope>,
}

impl Pb1Bridge {
    fn valid(&self) -> Result<()> {
        ensure!(self.access.strong_count() != 0, "REVOKED");
        ensure!(!self.closed.load(Ordering::Acquire), "STREAM_CLOSED");
        Ok(())
    }

    fn send_msg(&self, msg: Message) -> Result<()> {
        self.out_tx
            .blocking_send(msg)
            .map_err(|_| anyhow::anyhow!("STREAM_CLOSED"))
    }

    fn recv_pb1(&self, offset: u64, timeout: Duration) -> Result<(u8, Vec<u8>)> {
        match self.in_rx.recv_timeout(timeout) {
            Ok(Ok(msg)) => pb1_decode(msg, offset),
            Ok(Err(_)) | Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                bail!("STREAM_CLOSED")
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => bail!("TIMEOUT"),
        }
    }
}

impl Sink for Pb1Bridge {
    fn send(&mut self, data: &[u8]) -> Result<()> {
        self.valid()?;
        self.send_msg(pb1_packet(1, self.pos, data))?;
        self.pos += data.len() as u64;
        ensure!(
            self.recv_pb1(self.pos, Duration::from_secs(30))? == (2, vec![]),
            "INVALID_ARGUMENT"
        );
        Ok(())
    }

    fn idle(&mut self) -> Result<()> {
        self.valid()?;
        if self.closed.load(Ordering::Acquire) {
            bail!("STREAM_CLOSED");
        }
        Ok(())
    }
}

async fn handle_pb1(
    mut ws: tokio_tungstenite::WebSocketStream<tokio::net::TcpStream>,
    origin: String,
    data: DataPlane,
) -> Result<()> {
    let first = tokio::time::timeout(Duration::from_secs(5), ws.next())
        .await
        .map_err(|_| anyhow::anyhow!("TIMEOUT"))?
        .ok_or_else(|| anyhow::anyhow!("STREAM_CLOSED"))??;
    let request: V = serde_json::from_str(first.to_text()?)?;
    let t = data
        .tickets
        .lock()
        .unwrap()
        .remove(s(&request, "ticket")?)
        .ok_or_else(|| anyhow::anyhow!("DENIED"))?;
    ensure!(
        origin_matches(&t.origin, &origin)
            && request["sessionId"] == t.session
            && t.expires > Instant::now()
            && t.access.strong_count() != 0,
        "DENIED"
    );

    ws.send(pb1_packet(2, 0, &[])).await?;
    let (mut ws_sink, mut ws_stream) = ws.split();
    let (out_tx, mut out_rx) = async_mpsc::channel::<Message>(16);
    let (in_tx, in_rx) = std::sync::mpsc::sync_channel::<Result<Message>>(8);
    let closed = Arc::new(AtomicBool::new(false));
    let closed_r = closed.clone();
    let closed_w = closed.clone();

    let writer = tokio::spawn(async move {
        while let Some(msg) = out_rx.recv().await {
            if ws_sink.send(msg).await.is_err() {
                break;
            }
        }
        let _ = ws_sink.flush().await;
        closed_w.store(true, Ordering::Release);
    });

    let reader = tokio::spawn(async move {
        while let Some(item) = ws_stream.next().await {
            match item {
                Ok(Message::Ping(_)) | Ok(Message::Pong(_)) => continue,
                Ok(Message::Close(_)) => break,
                Ok(m) => {
                    if in_tx.send(Ok(m)).is_err() {
                        break;
                    }
                }
                Err(e) => {
                    let _ = in_tx.send(Err(e.into()));
                    break;
                }
            }
        }
        closed_r.store(true, Ordering::Release);
    });

    let out_tx_finish = out_tx.clone();
    let access = t.access.clone();
    let resource = t.resource;
    let _quota = t._quota;
    let commit_lock = data.commit_lock.clone();

    let (pos, result) = tokio::task::spawn_blocking(move || {
        let _quota = _quota;
        let mut bridge = Pb1Bridge {
            out_tx,
            in_rx,
            closed,
            pos: 0,
            access,
        };
        let res = run_pb1_resource(&mut bridge, resource, &commit_lock);
        (bridge.pos, res)
    })
    .await
    .unwrap_or_else(|_| (0, Err(anyhow::anyhow!("IO_ERROR"))));

    match result {
        Ok(()) => {
            let _ = out_tx_finish
                .send(pb1_packet(
                    3,
                    pos,
                    json!({"length":pos.to_string(),"committed":true})
                        .to_string()
                        .as_bytes(),
                ))
                .await;
        }
        Err(error) => {
            let code = map_stream_error(&error);
            if let Ok(body) = serde_json::to_vec(&json!({"code":code})) {
                let _ = out_tx_finish.send(pb1_packet(5, pos, &body)).await;
            }
        }
    }
    drop(out_tx_finish);
    let _ = writer.await;
    reader.abort();
    Ok(())
}

fn run_pb1_resource(
    bridge: &mut Pb1Bridge,
    resource: Resource,
    commit_lock: &RwLock<()>,
) -> Result<()> {
    match resource {
        Resource::Job(subscription) => subscription.stream(bridge)?,
        Resource::Watch {
            overflow,
            _handle,
            events,
        } => loop {
            match events.recv_timeout(Duration::from_secs(1)) {
                Ok(mut event) => {
                    if overflow.swap(false, Ordering::AcqRel) {
                        for _ in 0..512 {
                            if events.try_recv().is_err() {
                                break;
                            }
                        }
                        event = json!({"kind":"reset"});
                    }
                    bridge.send(&serde_json::to_vec(&event)?)?;
                }
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                Err(_) => bridge.idle()?,
            }
        },
        Resource::Network(endpoint) => {
            let (kind, payload) = bridge.recv_pb1(0, Duration::from_secs(30))?;
            ensure!(kind == 1, "INVALID_ARGUMENT");
            bridge.valid()?;
            let fields: V = serde_json::from_slice(&payload)?;
            let (head, mut stream) = if fields["hasBody"] == true {
                let mut up_pos = payload.len() as u64;
                bridge.send_msg(pb1_packet(2, up_pos, &[]))?;
                let (body_tx, body_rx) = std::sync::mpsc::sync_channel::<Option<Vec<u8>>>(8);
                let mut reader = ChunkReader::new(body_rx);
                // Read uploaded chunks until kind == 3 on a helper thread so HTTP sends concurrently.
                // On PB1, we receive sequentially then pipe into ureq cleanly.
                let mut buffered = Vec::new();
                loop {
                    let (k, chunk) = bridge.recv_pb1(up_pos, Duration::from_secs(30))?;
                    bridge.valid()?;
                    if k == 3 {
                        break;
                    }
                    ensure!(k == 1 && !chunk.is_empty(), "CANCELLED");
                    up_pos += chunk.len() as u64;
                    buffered.push(chunk);
                    bridge.send_msg(pb1_packet(2, up_pos, &[]))?;
                }
                thread::spawn(move || {
                    for part in buffered {
                        if body_tx.send(Some(part)).is_err() {
                            return;
                        }
                    }
                    let _ = body_tx.send(None);
                });
                endpoint.send(&payload, Some(&mut reader))?
            } else {
                endpoint.send(&payload, None)?
            };
            bridge.send(head.to_string().as_bytes())?;
            let mut buf = [0u8; 32 * 1024];
            loop {
                bridge.valid()?;
                let n = stream.read(&mut buf)?;
                if n == 0 {
                    break;
                }
                bridge.send(&buf[..n])?;
            }
        }
        Resource::Read(mut f, mut remaining) => {
            let mut data = vec![0; remaining.min(LIMIT as u64) as usize];
            while remaining > 0 {
                let n = f.read(&mut data[..remaining.min(LIMIT as u64) as usize])?;
                if n == 0 {
                    break;
                }
                bridge.send(&data[..n])?;
                remaining -= n as u64;
            }
        }
        Resource::Frames(rx) => loop {
            let frame = rx.lock().unwrap().recv_timeout(Duration::from_secs(1));
            match frame {
                Ok(frame) => {
                    for part in frame.chunks(LIMIT) {
                        bridge.send(part)?;
                    }
                }
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                Err(_) => bridge.idle()?,
            }
        },
        Resource::Input(input, framed) => loop {
            let received = bridge.recv_pb1(bridge.pos, Duration::from_secs(1));
            bridge.valid()?;
            let input = input
                .upgrade()
                .ok_or_else(|| anyhow::anyhow!("STREAM_CLOSED"))?;
            let (kind, b) = match received {
                Err(e) if e.to_string() == "TIMEOUT" => continue,
                other => other?,
            };
            if kind == 3 {
                break;
            }
            ensure!(kind == 1 && !b.is_empty(), "CANCELLED");
            {
                let mut out = input.lock().unwrap();
                bridge.valid()?;
                if framed {
                    out.write_all(&(b.len() as u32).to_le_bytes())?;
                }
                out.write_all(&b)?;
                out.flush()?;
            }
            bridge.pos += b.len() as u64;
            bridge.send_msg(pb1_packet(2, bridge.pos, &[]))?;
        },
        Resource::Write(path, mode, _parents) => {
            let mut upload = |out: &mut dyn Write| -> Result<()> {
                loop {
                    let (kind, b) = bridge.recv_pb1(bridge.pos, Duration::from_secs(30))?;
                    bridge.valid()?;
                    if kind == 3 {
                        out.flush()?;
                        break;
                    }
                    ensure!(kind == 1 && !b.is_empty(), "CANCELLED");
                    out.write_all(&b)?;
                    out.flush()?;
                    bridge.pos += b.len() as u64;
                    bridge.send_msg(pb1_packet(2, bridge.pos, &[]))?;
                }
                Ok(())
            };
            if mode == "append" {
                upload(&mut OpenOptions::new().append(true).create(true).open(path)?)?
            } else {
                let mut f = tempfile::NamedTempFile::new_in(
                    path.parent()
                        .ok_or_else(|| anyhow::anyhow!("INVALID_ARGUMENT"))?,
                )?;
                upload(f.as_file_mut())?;
                f.as_file().sync_all()?;
                // Coordinate atomic rename commit with permission revocation via sharded commit RwLock.
                let _commit = commit_lock.read().unwrap();
                bridge.valid()?;
                if mode == "create" {
                    f.persist_noclobber(path)?
                } else {
                    f.persist(path)?
                };
            }
        }
    }
    Ok(())
}

// ============================================================================
// Phase 2 PB2 Single-Connection Multiplexer (`ws://127.0.0.1:<port>/mux`)
// ============================================================================

enum Pb2Inbound {
    Data { payload: Vec<u8>, fin: bool },
    End,
    Cancel,
}

struct Pb2StreamCtl {
    in_tx: std::sync::mpsc::SyncSender<Pb2Inbound>,
    credit: Arc<(Mutex<u64>, Condvar)>,
    cancelled: Arc<AtomicBool>,
}

struct Pb2Bridge {
    stream_id: u32,
    out_tx: async_mpsc::Sender<Frame>,
    in_rx: std::sync::mpsc::Receiver<Pb2Inbound>,
    credit: Arc<(Mutex<u64>, Condvar)>,
    cancelled: Arc<AtomicBool>,
    conn_closed: Arc<AtomicBool>,
    access: Weak<permissions::Scope>,
    session_alive: Weak<()>,
    bytes_transferred: u64,
    fin_sent: bool,
}

impl Pb2Bridge {
    fn valid(&self) -> Result<()> {
        ensure!(
            self.access.strong_count() != 0 && self.session_alive.strong_count() != 0,
            "REVOKED"
        );
        ensure!(!self.cancelled.load(Ordering::Acquire), "CANCELLED");
        ensure!(!self.conn_closed.load(Ordering::Acquire), "STREAM_CLOSED");
        Ok(())
    }

    fn wait_credit(&self, need: u64) -> Result<()> {
        if need == 0 {
            return Ok(());
        }
        let (lock, cvar) = &*self.credit;
        let mut avail = lock.lock().unwrap();
        let deadline = Instant::now() + Duration::from_secs(30);
        while *avail < need {
            self.valid()?;
            let now = Instant::now();
            ensure!(now < deadline, "TIMEOUT");
            let wait = (deadline - now).min(Duration::from_millis(250));
            let (next, _) = cvar.wait_timeout(avail, wait).unwrap();
            avail = next;
        }
        *avail -= need;
        Ok(())
    }

    fn send_frame(&self, frame: Frame) -> Result<()> {
        self.out_tx
            .blocking_send(frame)
            .map_err(|_| anyhow::anyhow!("STREAM_CLOSED"))
    }

    fn recv_in(&self, timeout: Duration) -> Result<Pb2Inbound> {
        match self.in_rx.recv_timeout(timeout) {
            Ok(msg) => Ok(msg),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => bail!("TIMEOUT"),
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => bail!("STREAM_CLOSED"),
        }
    }

    fn grant_peer_credit(&self, bytes: u64) {
        if bytes > 0 {
            let _ = self
                .out_tx
                .blocking_send(Frame::credit(self.stream_id, bytes));
        }
    }
}

impl Sink for Pb2Bridge {
    fn send(&mut self, data: &[u8]) -> Result<()> {
        self.valid()?;
        self.wait_credit(data.len() as u64)?;
        self.valid()?;
        self.send_frame(Frame::data(self.stream_id, data.to_vec(), false))?;
        self.bytes_transferred += data.len() as u64;
        Ok(())
    }

    fn send_fin(&mut self, data: &[u8]) -> Result<bool> {
        self.valid()?;
        self.wait_credit(data.len() as u64)?;
        self.valid()?;
        self.send_frame(Frame::data(self.stream_id, data.to_vec(), true))?;
        self.bytes_transferred += data.len() as u64;
        self.fin_sent = true;
        Ok(true)
    }

    fn idle(&mut self) -> Result<()> {
        self.valid()
    }
}

async fn handle_pb2_mux(
    mut ws: tokio_tungstenite::WebSocketStream<tokio::net::TcpStream>,
    origin: String,
    data: DataPlane,
) -> Result<()> {
    let first = tokio::time::timeout(Duration::from_secs(5), ws.next())
        .await
        .map_err(|_| anyhow::anyhow!("TIMEOUT"))?
        .ok_or_else(|| anyhow::anyhow!("STREAM_CLOSED"))??;
    let req: V = serde_json::from_str(first.to_text()?)?;
    let mux = data
        .mux_tickets
        .lock()
        .unwrap()
        .remove(s(&req, "ticket")?)
        .ok_or_else(|| anyhow::anyhow!("DENIED"))?;
    ensure!(
        origin_matches(&mux.origin, &origin)
            && req["sessionId"] == mux.session
            && mux.expires > Instant::now()
            && mux.session_alive.strong_count() != 0,
        "DENIED"
    );

    ws.send(Message::Binary(
        Frame::open_ok(0, DEFAULT_INITIAL_CREDIT).encode()?.into(),
    ))
    .await?;

    let (mut ws_sink, mut ws_stream) = ws.split();
    let (out_tx, mut out_rx) = async_mpsc::channel::<Frame>(256);
    let conn_closed = Arc::new(AtomicBool::new(false));
    let conn_closed_w = conn_closed.clone();

    let writer = tokio::spawn(async move {
        while let Some(frame) = out_rx.recv().await {
            if let Ok(raw) = frame.encode() {
                if ws_sink.send(Message::Binary(raw.into())).await.is_err() {
                    break;
                }
            }
        }
        let _ = ws_sink.flush().await;
        conn_closed_w.store(true, Ordering::Release);
    });

    let active: Arc<Mutex<HashMap<u32, Pb2StreamCtl>>> = Arc::new(Mutex::new(HashMap::new()));
    let mut heartbeat = tokio::time::interval(Duration::from_secs(1));

    loop {
        tokio::select! {
            _ = heartbeat.tick() => {
                if mux.session_alive.strong_count() == 0 || conn_closed.load(Ordering::Acquire) {
                    break;
                }
            }
            maybe = ws_stream.next() => {
                let Some(item) = maybe else { break };
                let msg = match item {
                    Ok(Message::Binary(b)) => b,
                    Ok(Message::Ping(_)) | Ok(Message::Pong(_)) => continue,
                    Ok(Message::Close(_)) | Err(_) => break,
                    Ok(_) => break,
                };
                let Ok(frame) = Frame::decode(&msg) else {
                    break;
                };
                match frame.kind {
                    Kind::Ping => {
                        let _ = out_tx.send(Frame::pong(frame.credit)).await;
                    }
                    Kind::Pong => {}
                    Kind::Open => {
                        let stream_id = frame.stream_id;
                        if stream_id == 0 {
                            let _ = out_tx.send(Frame::error(stream_id, "INVALID_ARGUMENT")).await;
                            continue;
                        }
                        let claimed = (|| -> Result<Ticket> {
                            let body: V = serde_json::from_slice(&frame.payload)?;
                            let key = s(&body, "ticket")?;
                            let t = data
                                .tickets
                                .lock()
                                .unwrap()
                                .remove(key)
                                .ok_or_else(|| anyhow::anyhow!("DENIED"))?;
                            ensure!(
                                t.session == mux.session
                                    && t.expires > Instant::now()
                                    && t.access.strong_count() != 0,
                                "DENIED"
                            );
                            Ok(t)
                        })();
                        let ticket = match claimed {
                            Ok(t) => t,
                            Err(e) => {
                                let _ = out_tx.send(Frame::error(stream_id, map_stream_error(&e))).await;
                                continue;
                            }
                        };
                        let (in_tx, in_rx) = std::sync::mpsc::sync_channel::<Pb2Inbound>(16);
                        let credit = Arc::new((Mutex::new(DEFAULT_INITIAL_CREDIT), Condvar::new()));
                        let cancelled = Arc::new(AtomicBool::new(false));
                        let conflict = {
                            let mut map = active.lock().unwrap();
                            if let std::collections::hash_map::Entry::Vacant(entry) =
                                map.entry(stream_id)
                            {
                                entry.insert(Pb2StreamCtl {
                                    in_tx,
                                    credit: credit.clone(),
                                    cancelled: cancelled.clone(),
                                });
                                false
                            } else {
                                true
                            }
                        };
                        if conflict {
                            let _ = out_tx.send(Frame::error(stream_id, "CONFLICT")).await;
                            continue;
                        }
                        let _ = out_tx.send(Frame::open_ok(stream_id, DEFAULT_INITIAL_CREDIT)).await;

                        let out_s = out_tx.clone();
                        let active_s = active.clone();
                        let conn_closed_s = conn_closed.clone();
                        let session_alive_s = mux.session_alive.clone();
                        let commit_lock_s = data.commit_lock.clone();

                        tokio::task::spawn_blocking(move || {
                            let _quota = ticket._quota;
                            let mut bridge = Pb2Bridge {
                                stream_id,
                                out_tx: out_s.clone(),
                                in_rx,
                                credit,
                                cancelled,
                                conn_closed: conn_closed_s,
                                access: ticket.access,
                                session_alive: session_alive_s,
                                bytes_transferred: 0,
                                fin_sent: false,
                            };
                            let res = run_pb2_resource(&mut bridge, ticket.resource, &commit_lock_s);
                            match res {
                                Ok(()) => {
                                    if !bridge.fin_sent {
                                        let receipt = json!({
                                            "length": bridge.bytes_transferred.to_string(),
                                            "committed": true
                                        })
                                        .to_string()
                                        .into_bytes();
                                        let _ = out_s.blocking_send(Frame::end(stream_id, receipt));
                                    }
                                }
                                Err(err) => {
                                    let _ = out_s.blocking_send(Frame::error(
                                        stream_id,
                                        map_stream_error(&err),
                                    ));
                                }
                            }
                            active_s.lock().unwrap().remove(&stream_id);
                        });
                    }
                    Kind::Data => {
                        let ctl = active.lock().unwrap().get(&frame.stream_id).map(|c| c.in_tx.clone());
                        if let Some(tx) = ctl {
                            let fin = frame.is_fin();
                            let _ = tx.try_send(Pb2Inbound::Data {
                                payload: frame.payload,
                                fin,
                            });
                        }
                    }
                    Kind::End => {
                        let ctl = active.lock().unwrap().get(&frame.stream_id).map(|c| c.in_tx.clone());
                        if let Some(tx) = ctl {
                            let _ = tx.try_send(Pb2Inbound::End);
                        }
                    }
                    Kind::Credit => {
                        let entry = active
                            .lock()
                            .unwrap()
                            .get(&frame.stream_id)
                            .map(|c| c.credit.clone());
                        if let Some(credit) = entry {
                            let (lock, cvar) = &*credit;
                            let mut avail = lock.lock().unwrap();
                            *avail = avail.saturating_add(frame.credit);
                            cvar.notify_all();
                        }
                    }
                    Kind::Cancel => {
                        if let Some(ctl) = active.lock().unwrap().remove(&frame.stream_id) {
                            ctl.cancelled.store(true, Ordering::Release);
                            let _ = ctl.in_tx.try_send(Pb2Inbound::Cancel);
                            ctl.credit.1.notify_all();
                        }
                    }
                    _ => {}
                }
            }
        }
    }

    conn_closed.store(true, Ordering::Release);
    {
        let mut map = active.lock().unwrap();
        for (_, ctl) in map.drain() {
            ctl.cancelled.store(true, Ordering::Release);
            let _ = ctl.in_tx.try_send(Pb2Inbound::Cancel);
            ctl.credit.1.notify_all();
        }
    }
    drop(out_tx);
    let _ = writer.await;
    Ok(())
}

fn run_pb2_resource(
    bridge: &mut Pb2Bridge,
    resource: Resource,
    commit_lock: &RwLock<()>,
) -> Result<()> {
    match resource {
        Resource::Job(subscription) => subscription.stream(bridge)?,
        Resource::Watch {
            overflow,
            _handle,
            events,
        } => loop {
            match events.recv_timeout(Duration::from_secs(1)) {
                Ok(mut event) => {
                    if overflow.swap(false, Ordering::AcqRel) {
                        for _ in 0..512 {
                            if events.try_recv().is_err() {
                                break;
                            }
                        }
                        event = json!({"kind":"reset"});
                    }
                    bridge.send(&serde_json::to_vec(&event)?)?;
                }
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                Err(_) => bridge.idle()?,
            }
        },
        Resource::Network(endpoint) => {
            let first = bridge.recv_in(Duration::from_secs(30))?;
            let (meta_bytes, first_fin) = match first {
                Pb2Inbound::Data { payload, fin } => (payload, fin),
                Pb2Inbound::Cancel => bail!("CANCELLED"),
                Pb2Inbound::End => bail!("INVALID_ARGUMENT"),
            };
            bridge.grant_peer_credit(meta_bytes.len() as u64);
            bridge.valid()?;
            let fields: V = serde_json::from_slice(&meta_bytes)?;
            let (head, mut stream) = if fields["hasBody"] == true && !first_fin {
                let (body_tx, body_rx) = std::sync::mpsc::sync_channel::<Option<Vec<u8>>>(8);
                let mut reader = ChunkReader::new(body_rx);
                let mut buffered = Vec::new();
                loop {
                    let next = bridge.recv_in(Duration::from_secs(30))?;
                    bridge.valid()?;
                    match next {
                        Pb2Inbound::Data { payload, fin } => {
                            let len = payload.len() as u64;
                            if !payload.is_empty() {
                                buffered.push(payload);
                            }
                            bridge.grant_peer_credit(len);
                            if fin {
                                break;
                            }
                        }
                        Pb2Inbound::End => break,
                        Pb2Inbound::Cancel => bail!("CANCELLED"),
                    }
                }
                thread::spawn(move || {
                    for part in buffered {
                        if body_tx.send(Some(part)).is_err() {
                            return;
                        }
                    }
                    let _ = body_tx.send(None);
                });
                endpoint.send(&meta_bytes, Some(&mut reader))?
            } else {
                endpoint.send(&meta_bytes, None)?
            };
            bridge.send(head.to_string().as_bytes())?;
            let mut buf = [0u8; 64 * 1024];
            loop {
                bridge.valid()?;
                let n = stream.read(&mut buf)?;
                if n == 0 {
                    break;
                }
                bridge.send(&buf[..n])?;
            }
        }
        Resource::Read(mut f, mut remaining) => {
            // Single-RTT optimization: small files fit in 1 `DATA | FIN` frame!
            if remaining <= LIMIT as u64 {
                let mut buf = vec![0u8; remaining as usize];
                let mut total = 0usize;
                while total < buf.len() {
                    let n = f.read(&mut buf[total..])?;
                    if n == 0 {
                        break;
                    }
                    total += n;
                }
                buf.truncate(total);
                bridge.send_fin(&buf)?;
                return Ok(());
            }
            let mut data = vec![0u8; LIMIT];
            while remaining > 0 {
                let want = remaining.min(LIMIT as u64) as usize;
                let n = f.read(&mut data[..want])?;
                if n == 0 {
                    break;
                }
                remaining -= n as u64;
                if remaining == 0 {
                    bridge.send_fin(&data[..n])?;
                } else {
                    bridge.send(&data[..n])?;
                }
            }
        }
        Resource::Frames(rx) => loop {
            let frame = rx.lock().unwrap().recv_timeout(Duration::from_secs(1));
            match frame {
                Ok(frame) => {
                    for part in frame.chunks(LIMIT) {
                        bridge.send(part)?;
                    }
                }
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                Err(_) => bridge.idle()?,
            }
        },
        Resource::Input(input, framed) => loop {
            let received = bridge.recv_in(Duration::from_secs(1));
            bridge.valid()?;
            let input = input
                .upgrade()
                .ok_or_else(|| anyhow::anyhow!("STREAM_CLOSED"))?;
            let (b, fin) = match received {
                Err(e) if e.to_string() == "TIMEOUT" => continue,
                Ok(Pb2Inbound::End) => break,
                Ok(Pb2Inbound::Cancel) => bail!("CANCELLED"),
                Ok(Pb2Inbound::Data { payload, fin }) => (payload, fin),
                Err(e) => return Err(e),
            };
            if !b.is_empty() {
                let mut out = input.lock().unwrap();
                bridge.valid()?;
                if framed {
                    out.write_all(&(b.len() as u32).to_le_bytes())?;
                }
                out.write_all(&b)?;
                out.flush()?;
                bridge.bytes_transferred += b.len() as u64;
                bridge.grant_peer_credit(b.len() as u64);
            }
            if fin {
                break;
            }
        },
        Resource::Write(path, mode, _parents) => {
            let mut upload = |out: &mut dyn Write| -> Result<()> {
                loop {
                    let received = bridge.recv_in(Duration::from_secs(30))?;
                    bridge.valid()?;
                    match received {
                        Pb2Inbound::End => {
                            out.flush()?;
                            break;
                        }
                        Pb2Inbound::Cancel => bail!("CANCELLED"),
                        Pb2Inbound::Data { payload, fin } => {
                            if !payload.is_empty() {
                                out.write_all(&payload)?;
                                out.flush()?;
                                bridge.bytes_transferred += payload.len() as u64;
                                bridge.grant_peer_credit(payload.len() as u64);
                            }
                            if fin {
                                out.flush()?;
                                break;
                            }
                        }
                    }
                }
                Ok(())
            };
            if mode == "append" {
                upload(&mut OpenOptions::new().append(true).create(true).open(path)?)?
            } else {
                let mut f = tempfile::NamedTempFile::new_in(
                    path.parent()
                        .ok_or_else(|| anyhow::anyhow!("INVALID_ARGUMENT"))?,
                )?;
                upload(f.as_file_mut())?;
                f.as_file().sync_all()?;
                let _commit = commit_lock.read().unwrap();
                bridge.valid()?;
                if mode == "create" {
                    f.persist_noclobber(path)?
                } else {
                    f.persist(path)?
                };
            }
        }
    }
    Ok(())
}

fn map_stream_error(error: &anyhow::Error) -> &'static str {
    match error.to_string().as_str() {
        "REVOKED" => "REVOKED",
        "STREAM_CLOSED" => "STREAM_CLOSED",
        "CANCELLED" => "CANCELLED",
        "DENIED" => "DENIED",
        "TIMEOUT" => "TIMEOUT",
        "INVALID_ARGUMENT" => "INVALID_ARGUMENT",
        _ => "IO_ERROR",
    }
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
        let active = state
            .data
            .tickets
            .lock()
            .unwrap()
            .remove(s(&first, "ticket")?)
            .unwrap();
        for _ in 1..MAX_STREAMS - 1 {
            state.ticket("a", Scope::NETWORK, resource())?;
        }
        assert!(state
            .issue("a", Scope::FILES, [resource(), resource()])
            .is_err());
        assert_eq!(state.data.tickets.lock().unwrap().len(), MAX_STREAMS - 2);
        state.revoke_streams("a", |scope| scope.affected("files"));
        assert_eq!(active.access.strong_count(), 0);
        assert_eq!(state.data.tickets.lock().unwrap().len(), MAX_STREAMS - 2);
        let [read, _] = state.issue("a", Scope::FILES, [resource(), resource()])?;
        assert!(state.ticket("a", Scope::FILES, resource()).is_err());
        state
            .data
            .tickets
            .lock()
            .unwrap()
            .remove(s(&read, "ticket")?);
        state.ticket("a", Scope::FILES, resource())?;
        state.close("a");
        assert!(state.data.tickets.lock().unwrap().is_empty() && state.streams.is_empty());
        Ok(())
    }
}
