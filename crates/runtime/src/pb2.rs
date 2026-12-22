//! PB2 single-connection multiplexed binary framing protocol.
//!
//! 24-byte aligned header:
//! - `[0..4]`   magic: `b"PB2\0"` (`0x00324250` LE)
//! - `[4]`      kind: `1=OPEN, 2=OPEN_OK, 3=DATA, 4=CREDIT, 5=END, 6=ERROR, 7=CANCEL, 8=PING, 9=PONG`
//! - `[5]`      flags: bit 0 = `FIN` (single-RTT small payload + graceful end)
//! - `[6..8]`   reserved (`0`)
//! - `[8..12]`  stream_id (`u32` LE; `0` for connection-level `PING`/`PONG`)
//! - `[12..16]` payload_len (`u32` LE; `<= 1 MiB`)
//! - `[16..24]` credit (`u64` LE; flow-control bytes granted or sequence metadata)
use anyhow::{bail, ensure, Result};

pub const PB2_MAGIC: [u8; 4] = *b"PB2\0";
pub const HEADER_LEN: usize = 24;
pub const MAX_FRAME_PAYLOAD: usize = 1024 * 1024;
pub const DEFAULT_INITIAL_CREDIT: u64 = 2 * 1024 * 1024;
pub const FLAG_FIN: u8 = 0x01;

#[repr(u8)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Open = 1,
    OpenOk = 2,
    Data = 3,
    Credit = 4,
    End = 5,
    Error = 6,
    Cancel = 7,
    Ping = 8,
    Pong = 9,
}

impl Kind {
    pub fn from_u8(v: u8) -> Result<Self> {
        Ok(match v {
            1 => Self::Open,
            2 => Self::OpenOk,
            3 => Self::Data,
            4 => Self::Credit,
            5 => Self::End,
            6 => Self::Error,
            7 => Self::Cancel,
            8 => Self::Ping,
            9 => Self::Pong,
            _ => bail!("INVALID_ARGUMENT"),
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Frame {
    pub kind: Kind,
    pub flags: u8,
    pub stream_id: u32,
    pub credit: u64,
    pub payload: Vec<u8>,
}

impl Frame {
    pub fn new(kind: Kind, stream_id: u32, payload: Vec<u8>) -> Self {
        Self {
            kind,
            flags: 0,
            stream_id,
            credit: 0,
            payload,
        }
    }

    pub fn open_ok(stream_id: u32, initial_credit: u64) -> Self {
        Self {
            kind: Kind::OpenOk,
            flags: 0,
            stream_id,
            credit: initial_credit,
            payload: Vec::new(),
        }
    }

    pub fn data(stream_id: u32, payload: Vec<u8>, fin: bool) -> Self {
        Self {
            kind: Kind::Data,
            flags: if fin { FLAG_FIN } else { 0 },
            stream_id,
            credit: 0,
            payload,
        }
    }

    pub fn credit(stream_id: u32, bytes: u64) -> Self {
        Self {
            kind: Kind::Credit,
            flags: 0,
            stream_id,
            credit: bytes,
            payload: Vec::new(),
        }
    }

    pub fn end(stream_id: u32, payload: Vec<u8>) -> Self {
        Self {
            kind: Kind::End,
            flags: FLAG_FIN,
            stream_id,
            credit: 0,
            payload,
        }
    }

    pub fn error(stream_id: u32, code: &str) -> Self {
        let body = serde_json::json!({ "code": code }).to_string().into_bytes();
        Self {
            kind: Kind::Error,
            flags: 0,
            stream_id,
            credit: 0,
            payload: body,
        }
    }

    pub fn pong(seq: u64) -> Self {
        Self {
            kind: Kind::Pong,
            flags: 0,
            stream_id: 0,
            credit: seq,
            payload: Vec::new(),
        }
    }

    pub fn is_fin(&self) -> bool {
        self.flags & FLAG_FIN != 0
    }

    pub fn encode(&self) -> Result<Vec<u8>> {
        ensure!(self.payload.len() <= MAX_FRAME_PAYLOAD, "INVALID_ARGUMENT");
        let mut out = Vec::with_capacity(HEADER_LEN + self.payload.len());
        out.extend_from_slice(&PB2_MAGIC);
        out.push(self.kind as u8);
        out.push(self.flags);
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&self.stream_id.to_le_bytes());
        out.extend_from_slice(&(self.payload.len() as u32).to_le_bytes());
        out.extend_from_slice(&self.credit.to_le_bytes());
        out.extend_from_slice(&self.payload);
        Ok(out)
    }

    pub fn decode(bytes: &[u8]) -> Result<Self> {
        ensure!(
            bytes.len() >= HEADER_LEN && bytes.len() <= HEADER_LEN + MAX_FRAME_PAYLOAD,
            "INVALID_ARGUMENT"
        );
        ensure!(bytes[0..4] == PB2_MAGIC, "INVALID_ARGUMENT");
        let kind = Kind::from_u8(bytes[4])?;
        let flags = bytes[5];
        ensure!(flags & !FLAG_FIN == 0, "INVALID_ARGUMENT");
        ensure!(bytes[6..8] == [0, 0], "INVALID_ARGUMENT");
        let stream_id = u32::from_le_bytes(bytes[8..12].try_into().unwrap());
        let payload_len = u32::from_le_bytes(bytes[12..16].try_into().unwrap()) as usize;
        let credit = u64::from_le_bytes(bytes[16..24].try_into().unwrap());
        ensure!(payload_len == bytes.len() - HEADER_LEN, "INVALID_ARGUMENT");
        Ok(Self {
            kind,
            flags,
            stream_id,
            credit,
            payload: bytes[HEADER_LEN..].to_vec(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrips_pb2_frames_and_rejects_malformed_headers() -> Result<()> {
        let single_rtt = Frame::data(42, b"hello small file".to_vec(), true);
        let raw = single_rtt.encode()?;
        assert_eq!(raw.len(), HEADER_LEN + 16);
        let decoded = Frame::decode(&raw)?;
        assert_eq!(decoded, single_rtt);
        assert!(decoded.is_fin());

        let credit = Frame::credit(7, 1024 * 1024);
        assert_eq!(Frame::decode(&credit.encode()?)?, credit);

        let err = Frame::error(9, "REVOKED");
        let err_dec = Frame::decode(&err.encode()?)?;
        let v: serde_json::Value = serde_json::from_slice(&err_dec.payload)?;
        assert_eq!(v["code"], "REVOKED");

        // Bad magic
        let mut bad = raw.clone();
        bad[0] = b'X';
        assert!(Frame::decode(&bad).is_err());

        // Non-zero reserved byte
        let mut bad_res = raw.clone();
        bad_res[6] = 1;
        assert!(Frame::decode(&bad_res).is_err());

        // Length mismatch
        assert!(Frame::decode(&raw[..raw.len() - 1]).is_err());
        Ok(())
    }

    #[tokio::test]
    async fn multiplexes_concurrent_streams_single_rtt_fin_and_ping_over_ws() -> Result<()> {
        use futures_util::{SinkExt, StreamExt};
        use tokio::net::TcpListener;
        use tokio_tungstenite::{accept_async, connect_async, tungstenite::Message};

        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let addr = listener.local_addr()?;

        let server = tokio::spawn(async move {
            let (tcp, _) = listener.accept().await.unwrap();
            let mut ws = accept_async(tcp).await.unwrap();
            while let Some(Ok(Message::Binary(bin))) = ws.next().await {
                let frame = Frame::decode(&bin).unwrap();
                match frame.kind {
                    Kind::Ping => {
                        ws.send(Message::Binary(
                            Frame::pong(frame.credit).encode().unwrap().into(),
                        ))
                        .await
                        .unwrap();
                    }
                    Kind::Open => {
                        ws.send(Message::Binary(
                            Frame::open_ok(frame.stream_id, DEFAULT_INITIAL_CREDIT)
                                .encode()
                                .unwrap()
                                .into(),
                        ))
                        .await
                        .unwrap();
                        let reply = format!("stream-{}-single-rtt", frame.stream_id).into_bytes();
                        ws.send(Message::Binary(
                            Frame::data(frame.stream_id, reply, true)
                                .encode()
                                .unwrap()
                                .into(),
                        ))
                        .await
                        .unwrap();
                    }
                    _ => {}
                }
            }
        });

        let (mut client, _) = connect_async(format!("ws://{addr}")).await?;
        // Send PING + 2 concurrent OPENs over the single WebSocket
        client
            .send(Message::Binary(
                Frame {
                    kind: Kind::Ping,
                    flags: 0,
                    stream_id: 0,
                    credit: 77,
                    payload: vec![],
                }
                .encode()?
                .into(),
            ))
            .await?;
        for sid in [1u32, 2u32] {
            client
                .send(Message::Binary(
                    Frame::new(Kind::Open, sid, b"{\"ticket\":\"t\"}".to_vec())
                        .encode()?
                        .into(),
                ))
                .await?;
        }

        let mut pong_seen = false;
        let mut results = std::collections::HashMap::new();
        while !pong_seen || results.len() < 2 {
            let Some(Ok(Message::Binary(bin))) = client.next().await else {
                break;
            };
            let f = Frame::decode(&bin)?;
            match f.kind {
                Kind::Pong => {
                    assert_eq!(f.credit, 77);
                    pong_seen = true;
                }
                Kind::Data => {
                    assert!(f.is_fin());
                    results.insert(f.stream_id, String::from_utf8(f.payload)?);
                }
                _ => {}
            }
        }
        assert!(pong_seen);
        assert_eq!(
            results.get(&1).map(String::as_str),
            Some("stream-1-single-rtt")
        );
        assert_eq!(
            results.get(&2).map(String::as_str),
            Some("stream-2-single-rtt")
        );
        let _ = client.close(None).await;
        server.abort();
        Ok(())
    }
}
