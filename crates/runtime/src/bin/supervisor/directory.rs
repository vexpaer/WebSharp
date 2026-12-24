//! Claim a cursor under the supervisor lock. Scan and remove outside it.
//! Each native connection processes one request at a time.
use super::*;
pub struct Cursor {
    pub owner: String,
    path: PathBuf,
    identity: os::FileIdentity,
    modified: std::time::SystemTime,
    entries: std::iter::Peekable<fs::ReadDir>,
    pub expires: Instant,
}

enum Work {
    List(Option<Box<Cursor>>),
    Remove { recursive: bool },
}

pub(super) struct Request {
    path: PathBuf,
    work: Work,
    // Keep the verified parents pinned while the supervisor lock is released.
    _pins: Vec<File>,
    access: std::sync::Weak<permissions::Scope>,
}

pub(super) struct Page {
    items: Vec<V>,
    more: Option<Cursor>,
    access: std::sync::Weak<permissions::Scope>,
}

impl State {
    pub(super) fn directory(&mut self, conn: &str, q: &V) -> Result<Option<Request>> {
        let remove = match s(q, "op")? {
            "fs.list" => false,
            "fs.remove" => true,
            _ => return Ok(None),
        };
        let pins = self.authorize(conn, q)?;
        let session = &self.sessions[conn];
        let p = &q["params"];
        let (path, _) = self.resolve_path_ref(conn, s(session, "app")?, &p["ref"], remove)?;
        let work = if remove {
            Work::Remove {
                recursive: flag(p, "recursive"),
            }
        } else if p["cursor"].is_null() {
            Work::List(None)
        } else {
            let key = s(p, "cursor")?;
            ensure!(
                self.cursors.get(key).is_some_and(|c| c.owner == conn
                    && c.path == path
                    && c.expires > Instant::now()),
                "CONFLICT"
            );
            Work::List(self.cursors.remove(key).map(Box::new))
        };
        Ok(Some(Request {
            path,
            work,
            _pins: pins,
            access: self.track_handle_grant(conn, permissions::Scope::FILES),
        }))
    }

    pub(super) fn publish_page(&mut self, conn: &str, page: Page) -> Result<V> {
        ensure!(
            page.access.strong_count() != 0 && self.sessions.contains_key(conn),
            "REVOKED"
        );
        let mut result = json!({});
        result["items"] = V::Array(page.items);
        if let Some(mut cursor) = page.more {
            let key = id();
            cursor.expires = Instant::now() + Duration::from_secs(120);
            self.cursors.insert(key.clone(), cursor);
            self.wake_monitor();
            result["next"] = key.into();
        }
        Ok(result)
    }
}

impl Request {
    pub(super) fn execute(self, conn: &str, p: &V) -> Result<Option<Page>> {
        let Self {
            path,
            work,
            access,
            _pins,
        } = self;
        ensure!(access.strong_count() != 0, "REVOKED");
        let previous = match work {
            // The access check immediately before removal is the commit point.
            // Later revocation cannot roll back an OS removal already in progress.
            Work::Remove { recursive } => {
                let directory = path.is_dir();
                ensure!(access.strong_count() != 0, "REVOKED");
                if !directory {
                    fs::remove_file(path)?;
                } else if recursive {
                    fs::remove_dir_all(path)?;
                } else {
                    fs::remove_dir(path)?;
                }
                return Ok(None);
            }
            Work::List(previous) => previous,
        };
        let (anchor, meta) = os::inspect(&path)?;
        ensure!(meta.is_dir, "INVALID_ARGUMENT");
        let modified = anchor.metadata()?.modified()?;
        let mut cursor = if let Some(cursor) = previous {
            ensure!(
                cursor.modified == modified && cursor.identity == meta.identity,
                "CONFLICT"
            );
            *cursor
        } else {
            Cursor {
                owner: conn.into(),
                entries: fs::read_dir(&path)?.peekable(),
                path,
                identity: meta.identity,
                modified,
                expires: Instant::now(),
            }
        };
        let limit = p["limit"].as_u64().unwrap_or(200).clamp(1, 1000) as usize;
        let mut items = Vec::new();
        let mut bytes = 0;
        while let Some(row) = cursor.entries.peek() {
            ensure!(access.strong_count() != 0, "REVOKED");
            if items.len() >= limit {
                break;
            }
            let dirent = row.as_ref().map_err(|_| anyhow::anyhow!("IO_ERROR"))?;
            let m = dirent.metadata()?;
            let value = json!({"name":dirent.file_name().to_string_lossy(),"kind":if m.is_file(){"file"}else if m.is_dir(){"directory"}else{"other"},"size":m.len().to_string(),"modifiedAt":m.modified().ok().map(chrono::DateTime::<chrono::Utc>::from).map(|x|x.to_rfc3339())});
            bytes += value.to_string().len() + 1;
            if bytes > 220000 {
                break;
            }
            items.push(value);
            cursor.entries.next();
        }
        ensure!(
            anchor.metadata()?.modified()? == modified
                && os::inspect(&cursor.path)?.1.identity == meta.identity,
            "CONFLICT"
        );
        let more = cursor.entries.peek().is_some().then_some(cursor);
        Ok(Some(Page {
            items,
            more,
            access,
        }))
    }
}
