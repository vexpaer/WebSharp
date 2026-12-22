//! 4-step random-access file handles (`fs.open` / `fs.readAt` / `fs.writeAt` / `fs.close`)
//! with per-handle locking, per-session quotas, and instant revocation via `Weak<T>`.
use anyhow::{anyhow, ensure, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value as V};
use std::{
    collections::HashMap,
    fs::{File, OpenOptions},
    io::{Read, Seek, SeekFrom, Write},
    path::Path,
    sync::{Arc, Mutex, RwLock, Weak},
};

pub const MAX_HANDLES_PER_SESSION: usize = 64;
pub const MAX_INLINE_IO: usize = 128 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OpenMode {
    Read,
    ReadWrite,
    Create,
    Truncate,
}

impl OpenMode {
    pub fn parse(s: &str) -> Result<Self> {
        Ok(match s {
            "read" => Self::Read,
            "readwrite" => Self::ReadWrite,
            "create" => Self::Create,
            "truncate" => Self::Truncate,
            _ => anyhow::bail!("INVALID_ARGUMENT"),
        })
    }

    pub fn is_writable(self) -> bool {
        !matches!(self, Self::Read)
    }
}

struct HandleEntry<S> {
    conn: String,
    writable: bool,
    access: Weak<S>,
    _held: Vec<File>,
    file: Mutex<File>,
}

/// Sharded, thread-safe random-access file handle table.
/// File I/O acquires only the target handle's mutex — never the global table lock.
pub struct HandleStore<S> {
    entries: RwLock<HashMap<String, Arc<HandleEntry<S>>>>,
}

impl<S> Default for HandleStore<S> {
    fn default() -> Self {
        Self {
            entries: RwLock::new(HashMap::new()),
        }
    }
}

impl<S> HandleStore<S> {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn open(
        &self,
        conn: &str,
        path: &Path,
        mode: OpenMode,
        access: Weak<S>,
        held: Vec<File>,
    ) -> Result<V> {
        {
            let mut map = self.entries.write().unwrap();
            map.retain(|_, h| h.access.strong_count() > 0);
            let count = map.values().filter(|h| h.conn == conn).count();
            ensure!(count < MAX_HANDLES_PER_SESSION, "RESOURCE_EXHAUSTED");
        }

        let mut opts = OpenOptions::new();
        opts.read(true);
        match mode {
            OpenMode::Read => {}
            OpenMode::ReadWrite => {
                opts.write(true).create(true);
            }
            OpenMode::Create => {
                opts.write(true).create_new(true);
            }
            OpenMode::Truncate => {
                opts.write(true).create(true).truncate(true);
            }
        }
        let file = opts.open(path)?;
        let size = file.metadata()?.len();
        let handle_id = uuid::Uuid::new_v4().to_string();

        let entry = Arc::new(HandleEntry {
            conn: conn.to_owned(),
            writable: mode.is_writable(),
            access,
            _held: held,
            file: Mutex::new(file),
        });

        let mut map = self.entries.write().unwrap();
        let count = map.values().filter(|h| h.conn == conn).count();
        ensure!(count < MAX_HANDLES_PER_SESSION, "RESOURCE_EXHAUSTED");
        map.insert(handle_id.clone(), entry);

        Ok(json!({
            "handleId": handle_id,
            "size": size.to_string(),
        }))
    }

    pub fn owns(&self, conn: &str, handle_id: &str) -> bool {
        self.entries
            .read()
            .unwrap()
            .get(handle_id)
            .is_some_and(|h| h.conn == conn)
    }

    fn get(&self, conn: &str, handle_id: &str) -> Result<Arc<HandleEntry<S>>> {
        let entry = self
            .entries
            .read()
            .unwrap()
            .get(handle_id)
            .filter(|h| h.conn == conn)
            .cloned()
            .ok_or_else(|| anyhow!("NOT_FOUND"))?;
        if entry.access.strong_count() == 0 {
            self.entries.write().unwrap().remove(handle_id);
            anyhow::bail!("REVOKED");
        }
        Ok(entry)
    }

    pub fn read_at(&self, conn: &str, handle_id: &str, offset: u64, length: usize) -> Result<V> {
        ensure!(length <= MAX_INLINE_IO, "INVALID_ARGUMENT");
        let entry = self.get(conn, handle_id)?;
        let mut f = entry.file.lock().unwrap();
        ensure!(entry.access.strong_count() > 0, "REVOKED");
        let file_len = f.metadata()?.len();
        if offset >= file_len || length == 0 {
            return Ok(json!({
                "data": "",
                "bytesRead": 0,
                "eof": offset >= file_len,
            }));
        }
        f.seek(SeekFrom::Start(offset))?;
        let to_read = (file_len - offset).min(length as u64) as usize;
        let mut buf = vec![0u8; to_read];
        let mut total = 0usize;
        while total < to_read {
            let n = f.read(&mut buf[total..])?;
            if n == 0 {
                break;
            }
            total += n;
        }
        buf.truncate(total);
        Ok(json!({
            "data": STANDARD.encode(&buf),
            "bytesRead": total,
            "eof": offset + total as u64 >= file_len,
        }))
    }

    pub fn write_at(
        &self,
        conn: &str,
        handle_id: &str,
        offset: u64,
        data_b64: &str,
        sync: bool,
        truncate: Option<u64>,
    ) -> Result<V> {
        let bytes = STANDARD
            .decode(data_b64)
            .map_err(|_| anyhow!("INVALID_ARGUMENT"))?;
        ensure!(bytes.len() <= MAX_INLINE_IO, "INVALID_ARGUMENT");
        let entry = self.get(conn, handle_id)?;
        ensure!(entry.writable, "ACCESS_DENIED");
        let mut f = entry.file.lock().unwrap();
        ensure!(entry.access.strong_count() > 0, "REVOKED");
        if !bytes.is_empty() {
            f.seek(SeekFrom::Start(offset))?;
            f.write_all(&bytes)?;
        }
        if let Some(new_len) = truncate {
            f.set_len(new_len)?;
        }
        if sync {
            f.sync_data()?;
        }
        let size = f.metadata()?.len();
        Ok(json!({
            "bytesWritten": bytes.len(),
            "size": size.to_string(),
        }))
    }

    pub fn close(&self, conn: &str, handle_id: &str) -> Result<V> {
        let mut map = self.entries.write().unwrap();
        let owned = map.get(handle_id).is_some_and(|h| h.conn == conn);
        ensure!(owned, "NOT_FOUND");
        map.remove(handle_id);
        Ok(V::Null)
    }

    pub fn close_conn(&self, conn: &str) {
        self.entries.write().unwrap().retain(|_, h| h.conn != conn);
    }

    pub fn prune_revoked(&self) {
        self.entries
            .write()
            .unwrap()
            .retain(|_, h| h.access.strong_count() > 0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn random_access_read_write_truncate_and_instant_revocation() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let path = tmp.path().join("db.sqlite");
        let store: HandleStore<()> = HandleStore::new();
        let grant = Arc::new(());

        let opened = store.open(
            "c1",
            &path,
            OpenMode::ReadWrite,
            Arc::downgrade(&grant),
            vec![],
        )?;
        let hid = opened["handleId"].as_str().unwrap().to_owned();
        assert_eq!(opened["size"], "0");

        // Write page 0 and page 1 (4 KiB offset) out-of-order
        let w1 = store.write_at("c1", &hid, 4096, &STANDARD.encode(b"PAGE1"), false, None)?;
        assert_eq!(w1["bytesWritten"], 5);
        assert_eq!(w1["size"], "4101");

        store.write_at("c1", &hid, 0, &STANDARD.encode(b"HDR0"), true, None)?;
        let r0 = store.read_at("c1", &hid, 0, 4)?;
        assert_eq!(STANDARD.decode(r0["data"].as_str().unwrap())?, b"HDR0");
        let r1 = store.read_at("c1", &hid, 4096, 16)?;
        assert_eq!(STANDARD.decode(r1["data"].as_str().unwrap())?, b"PAGE1");
        assert_eq!(r1["eof"], true);

        // Truncate back down to 4 bytes
        let wt = store.write_at("c1", &hid, 0, "", false, Some(4))?;
        assert_eq!(wt["size"], "4");

        // Read-only handle cannot write
        let ro = store.open("c1", &path, OpenMode::Read, Arc::downgrade(&grant), vec![])?;
        let ro_id = ro["handleId"].as_str().unwrap();
        assert_eq!(
            store
                .write_at("c1", ro_id, 0, &STANDARD.encode(b"x"), false, None)
                .unwrap_err()
                .to_string(),
            "ACCESS_DENIED"
        );

        // Cross-session isolation
        assert_eq!(
            store.read_at("c2", &hid, 0, 4).unwrap_err().to_string(),
            "NOT_FOUND"
        );

        // Instant revocation when grant Arc drops
        drop(grant);
        assert_eq!(
            store.read_at("c1", &hid, 0, 4).unwrap_err().to_string(),
            "REVOKED"
        );
        Ok(())
    }
}
