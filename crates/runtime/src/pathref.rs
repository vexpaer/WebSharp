//! Unified `PathRef` resolution and sandbox containment for `app`, `cache`,
//! `selection:<id>`, `artifact:<sha256>`, and `host` roots.
use anyhow::{anyhow, bail, ensure, Result};
use serde_json::Value as V;
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Component, Path, PathBuf},
    time::SystemTime,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PathRoot {
    App,
    Cache,
    Selection(String),
    Artifact(String),
    Host,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PathRef {
    pub root: PathRoot,
    pub path: String,
    /// True when the caller used legacy `{ path }` without an explicit `root` field.
    pub legacy_host: bool,
}

impl PathRef {
    /// Strictly parse a `PathRef` JSON object.
    /// Accepts `{ path }` (legacy host) or `{ root, path }` (plus optional `selectionId`
    /// echoed back when callers pass the object returned by `fs.select()` directly).
    pub fn parse(v: &V) -> Result<Self> {
        let obj = v.as_object().ok_or_else(|| anyhow!("INVALID_ARGUMENT"))?;
        ensure!(!obj.is_empty() && obj.len() <= 3, "INVALID_ARGUMENT");
        for key in obj.keys() {
            ensure!(
                matches!(key.as_str(), "path" | "root" | "selectionId"),
                "INVALID_ARGUMENT"
            );
        }
        let path = obj
            .get("path")
            .and_then(V::as_str)
            .filter(|s| !s.contains('\0'))
            .ok_or_else(|| anyhow!("INVALID_ARGUMENT"))?;

        let Some(root_val) = obj.get("root") else {
            return Ok(Self {
                root: PathRoot::Host,
                path: path.to_owned(),
                legacy_host: true,
            });
        };

        let root_str = root_val
            .as_str()
            .filter(|s| !s.contains('\0'))
            .ok_or_else(|| anyhow!("INVALID_ARGUMENT"))?;

        let root = match root_str {
            "app" => PathRoot::App,
            "cache" => PathRoot::Cache,
            "host" => PathRoot::Host,
            other => {
                if let Some(id) = other.strip_prefix("selection:") {
                    ensure!(
                        !id.is_empty()
                            && id.len() <= 128
                            && id
                                .bytes()
                                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')),
                        "INVALID_ARGUMENT"
                    );
                    PathRoot::Selection(id.to_owned())
                } else if let Some(hash) = other.strip_prefix("artifact:") {
                    ensure!(
                        hash.len() == 64
                            && hash.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')),
                        "INVALID_ARGUMENT"
                    );
                    PathRoot::Artifact(hash.to_owned())
                } else {
                    bail!("INVALID_ARGUMENT");
                }
            }
        };

        Ok(Self {
            root,
            path: path.to_owned(),
            legacy_host: false,
        })
    }

    pub fn is_app_owned(&self) -> bool {
        matches!(self.root, PathRoot::App | PathRoot::Cache)
    }

    pub fn is_read_only(&self) -> bool {
        matches!(self.root, PathRoot::Artifact(_))
    }
}

/// Normalize a POSIX-style relative path under a virtual root (`app`, `cache`,
/// `selection:<id>`, or `artifact:<sha256>`). Rejects traversal, absolute prefixes,
/// backslashes, Windows drive letters, alternate data streams, and trailing dots/spaces.
pub fn normalize_rel_path(raw: &str) -> Result<PathBuf> {
    ensure!(!raw.contains('\0'), "INVALID_ARGUMENT");
    let trimmed = raw.trim_start_matches("./");
    if trimmed.is_empty() || trimmed == "." {
        return Ok(PathBuf::new());
    }
    ensure!(
        !raw.starts_with('/') && !raw.contains('\\') && !raw.contains(':'),
        "DENIED"
    );
    let mut out = PathBuf::new();
    for seg in raw.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        ensure!(seg != "..", "DENIED");
        ensure!(
            !seg.ends_with(['.', ' ']) && !seg.bytes().any(|b| b < 0x20),
            "DENIED"
        );
        out.push(seg);
    }
    Ok(out)
}

/// Deterministic per-app isolated storage directory (`data` for `root: "app"`,
/// `cache` for `root: "cache"`). Keyed by SHA-256 of the canonical profile+grant identity.
pub fn app_storage_dir(home: &Path, app_key: &str, bucket: &str) -> Result<PathBuf> {
    ensure!(matches!(bucket, "data" | "cache"), "INVALID_ARGUMENT");
    let digest = format!("{:x}", Sha256::digest(app_key.as_bytes()));
    let dir = home.join("apps").join(&digest[..32]).join(bucket);
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

/// Resolve a normalized relative path inside `base`, verifying that no existing
/// directory or file component inside `base` is a symlink/reparse point.
pub fn resolve_contained(base: &Path, rel: &Path) -> Result<PathBuf> {
    let mut cur = base.to_path_buf();
    for comp in rel.components() {
        match comp {
            Component::Normal(seg) => {
                cur.push(seg);
                match fs::symlink_metadata(&cur) {
                    Ok(meta) => {
                        ensure!(!meta.file_type().is_symlink(), "DENIED");
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                    Err(e) => return Err(e.into()),
                }
            }
            _ => bail!("DENIED"),
        }
    }
    Ok(cur)
}

/// Resolve a virtual `app`, `cache`, or `artifact` PathRef directly to a contained host PathBuf.
pub fn resolve_virtual(home: &Path, app_key: &str, pref: &PathRef) -> Result<PathBuf> {
    let rel = normalize_rel_path(&pref.path)?;
    match &pref.root {
        PathRoot::App => {
            let base = app_storage_dir(home, app_key, "data")?;
            resolve_contained(&base, &rel)
        }
        PathRoot::Cache => {
            let base = app_storage_dir(home, app_key, "cache")?;
            resolve_contained(&base, &rel)
        }
        PathRoot::Artifact(sha256) => {
            let base = home.join("artifacts").join(sha256);
            ensure!(base.exists(), "NOT_FOUND");
            resolve_contained(&base, &rel)
        }
        PathRoot::Host | PathRoot::Selection(_) => bail!("INVALID_ARGUMENT"),
    }
}

/// Evict oldest files in a `cache` directory (LRU by mtime) until total bytes <= `max_bytes`.
/// Returns the number of bytes reclaimed.
pub fn evict_cache_lru(cache_dir: &Path, max_bytes: u64) -> Result<u64> {
    let mut files: Vec<(PathBuf, u64, SystemTime)> = Vec::new();
    collect_files(cache_dir, &mut files)?;
    let mut total: u64 = files.iter().map(|(_, sz, _)| *sz).sum();
    if total <= max_bytes {
        return Ok(0);
    }
    files.sort_by_key(|(_, _, mtime)| *mtime);
    let mut reclaimed = 0u64;
    for (path, size, _) in files {
        if total <= max_bytes {
            break;
        }
        if fs::remove_file(&path).is_ok() {
            total = total.saturating_sub(size);
            reclaimed = reclaimed.saturating_add(size);
        }
    }
    Ok(reclaimed)
}

fn collect_files(dir: &Path, out: &mut Vec<(PathBuf, u64, SystemTime)>) -> Result<()> {
    let Ok(rd) = fs::read_dir(dir) else {
        return Ok(());
    };
    for entry in rd.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_dir() {
            collect_files(&path, out)?;
        } else if meta.is_file() {
            let mtime = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
            out.push((path, meta.len(), mtime));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_unified_and_legacy_pathrefs_and_rejects_unknown_fields() -> Result<()> {
        let legacy = PathRef::parse(&json!({"path": "C:\\work\\a.txt"}))?;
        assert_eq!(legacy.root, PathRoot::Host);
        assert!(legacy.legacy_host);

        let app = PathRef::parse(&json!({"root": "app", "path": "db/state.sqlite"}))?;
        assert_eq!(app.root, PathRoot::App);
        assert!(app.is_app_owned());

        let cache = PathRef::parse(&json!({"root": "cache", "path": "thumbs/1.png"}))?;
        assert_eq!(cache.root, PathRoot::Cache);

        let sel = PathRef::parse(&json!({"root": "selection:abc-123", "path": "src/main.rs"}))?;
        assert_eq!(sel.root, PathRoot::Selection("abc-123".into()));

        let art = PathRef::parse(&json!({
            "root": format!("artifact:{}", "a".repeat(64)),
            "path": "bin/tool"
        }))?;
        assert!(art.is_read_only());

        // Matches integration test invariant: unknown keys like resourceId MUST fail
        assert!(PathRef::parse(&json!({"resourceId": "x", "path": "C:\\a"})).is_err());
        assert!(PathRef::parse(&json!({"root": "unknown", "path": "a"})).is_err());
        assert!(PathRef::parse(&json!({"root": "artifact:short", "path": "a"})).is_err());
        Ok(())
    }

    #[test]
    fn normalizes_rel_paths_and_blocks_traversal_and_symlinks() -> Result<()> {
        assert_eq!(normalize_rel_path("")?, PathBuf::new());
        assert_eq!(normalize_rel_path(".")?, PathBuf::new());
        assert_eq!(
            normalize_rel_path("sub/dir/file.txt")?,
            PathBuf::from("sub").join("dir").join("file.txt")
        );
        for bad in [
            "../secret",
            "a/../../etc/passwd",
            "/etc/passwd",
            "C:\\Windows\\win.ini",
            "a\\b",
            "foo:stream",
            "trailing.",
            "trailing ",
        ] {
            assert!(normalize_rel_path(bad).is_err(), "Should reject: {bad}");
        }

        let tmp = tempfile::tempdir()?;
        let pref = PathRef::parse(&json!({"root": "app", "path": "nested/data.json"}))?;
        let resolved = resolve_virtual(tmp.path(), "profile|https://app.test", &pref)?;
        fs::create_dir_all(resolved.parent().unwrap())?;
        fs::write(&resolved, b"{}")?;
        assert!(resolved.starts_with(tmp.path().join("apps")));

        #[cfg(unix)]
        {
            let link = resolved.parent().unwrap().join("escape");
            std::os::unix::fs::symlink("/etc", &link)?;
            let bad = PathRef::parse(&json!({"root": "app", "path": "nested/escape/hosts"}))?;
            assert!(resolve_virtual(tmp.path(), "profile|https://app.test", &bad).is_err());
        }
        Ok(())
    }

    #[test]
    fn evicts_oldest_cache_files_under_quota() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let cache = app_storage_dir(tmp.path(), "p|https://a.test", "cache")?;
        let f1 = cache.join("a.bin");
        let f2 = cache.join("b.bin");
        fs::write(&f1, vec![1u8; 600])?;
        std::thread::sleep(std::time::Duration::from_millis(20));
        fs::write(&f2, vec![2u8; 600])?;
        let reclaimed = evict_cache_lru(&cache, 700)?;
        assert_eq!(reclaimed, 600);
        assert!(!f1.exists());
        assert!(f2.exists());
        Ok(())
    }
}
