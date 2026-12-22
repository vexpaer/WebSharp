//! Decentralized content-addressed read-only artifact store (`artifact.ensure` / `remove` / `list`).
//!
//! No central registry or dependency graph: callers pass `(url, sha256, format?)`.
//! The runtime enforces HTTPS/loopback URL policy, HTTP Range resume, mandatory SHA-256
//! verification, Zip-Slip & zip-bomb defense, global cross-app read-only deduplication,
//! and LRU cache eviction.
use crate::{
    net_policy::{NetEndpoint, ProxyMode, MAX_REDIRECTS},
    pathref::normalize_rel_path,
};
use anyhow::{anyhow, bail, ensure, Result};
use serde_json::{json, Value as V};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    time::Duration,
};
use ureq::tls::{RootCerts, TlsConfig, TlsProvider};

pub const MAX_ARTIFACT_BYTES: u64 = 512 * 1024 * 1024;
pub const DEFAULT_MAX_STORE_BYTES: u64 = 4 * 1024 * 1024 * 1024;
const MAX_ZIP_ENTRIES: usize = 10_000;
const MAX_ZIP_UNCOMPRESSED_BYTES: u64 = 1024 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ArtifactFormat {
    Raw,
    Zip,
}

impl ArtifactFormat {
    pub fn parse(v: &V) -> Result<Self> {
        if v.is_null() {
            return Ok(Self::Raw);
        }
        match v.as_str() {
            Some("raw") => Ok(Self::Raw),
            Some("zip") => Ok(Self::Zip),
            _ => bail!("INVALID_ARGUMENT"),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Raw => "raw",
            Self::Zip => "zip",
        }
    }
}

#[derive(Debug, Clone)]
pub struct ArtifactRequest {
    pub endpoint: NetEndpoint,
    pub sha256: String,
    pub format: ArtifactFormat,
    pub filename: Option<String>,
}

impl ArtifactRequest {
    pub fn parse(p: &V) -> Result<Self> {
        let obj = p.as_object().ok_or_else(|| anyhow!("INVALID_ARGUMENT"))?;
        ensure!((2..=5).contains(&obj.len()), "INVALID_ARGUMENT");
        for k in obj.keys() {
            ensure!(
                matches!(
                    k.as_str(),
                    "url" | "sha256" | "format" | "filename" | "proxy"
                ),
                "INVALID_ARGUMENT"
            );
        }
        let url_str = obj
            .get("url")
            .and_then(V::as_str)
            .ok_or_else(|| anyhow!("INVALID_ARGUMENT"))?;
        let sha256 = obj
            .get("sha256")
            .and_then(V::as_str)
            .map(str::to_ascii_lowercase)
            .ok_or_else(|| anyhow!("INVALID_ARGUMENT"))?;
        ensure!(is_valid_sha256(&sha256), "INVALID_ARGUMENT");

        let format = ArtifactFormat::parse(&p["format"])?;
        let filename = match obj.get("filename") {
            None | Some(V::Null) => None,
            Some(v) => {
                let raw = v.as_str().ok_or_else(|| anyhow!("INVALID_ARGUMENT"))?;
                ensure!(is_safe_filename(raw), "INVALID_ARGUMENT");
                Some(raw.to_owned())
            }
        };
        let mut net_params = json!({
            "url": url_str,
            "method": "GET",
            "redirect": "same-origin",
        });
        if !p["proxy"].is_null() {
            net_params["proxy"] = p["proxy"].clone();
        }
        let endpoint = NetEndpoint::parse(&net_params)?;
        Ok(Self {
            endpoint,
            sha256,
            format,
            filename,
        })
    }

    pub fn resolved_raw_filename(&self) -> String {
        if let Some(name) = &self.filename {
            return name.clone();
        }
        if let Some(seg) = self
            .endpoint
            .url
            .path_segments()
            .and_then(|mut s| s.next_back())
            .filter(|s| is_safe_filename(s))
        {
            return seg.to_owned();
        }
        "payload".to_owned()
    }
}

pub fn is_valid_sha256(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn is_safe_filename(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && name != "."
        && name != ".."
        && !name.contains(['/', '\\', ':', '\0'])
        && !name.ends_with(['.', ' '])
        && !name.bytes().any(|b| b < 0x20)
}

fn app_hash(app_key: &str) -> String {
    let digest = format!("{:x}", Sha256::digest(app_key.as_bytes()));
    digest[..32].to_owned()
}

pub fn artifacts_root(home: &Path) -> Result<PathBuf> {
    let root = home.join("artifacts");
    fs::create_dir_all(&root)?;
    Ok(root)
}

fn meta_path(root: &Path, sha256: &str) -> PathBuf {
    root.join(format!("{sha256}.meta.json"))
}

fn now_rfc3339() -> String {
    chrono::Utc::now().to_rfc3339()
}

fn read_meta(root: &Path, sha256: &str) -> Option<V> {
    let raw = fs::read(meta_path(root, sha256)).ok()?;
    serde_json::from_slice(&raw).ok()
}

fn write_meta(root: &Path, sha256: &str, meta: &V) -> Result<()> {
    let tmp = root.join(format!(".meta-{}.tmp", uuid::Uuid::new_v4()));
    fs::write(&tmp, serde_json::to_vec(meta)?)?;
    fs::rename(&tmp, meta_path(root, sha256))?;
    Ok(())
}

fn add_ref(meta: &mut V, app_id: &str) {
    let refs = meta
        .as_object_mut()
        .unwrap()
        .entry("refs")
        .or_insert_with(|| json!([]));
    if let Some(arr) = refs.as_array_mut() {
        if !arr.iter().any(|v| v.as_str() == Some(app_id)) {
            arr.push(app_id.into());
        }
    }
    meta["lastUsedAt"] = now_rfc3339().into();
}

fn info_from_meta(meta: &V, cached: bool) -> V {
    let sha = meta["sha256"].as_str().unwrap_or("");
    let entry = meta["entry"].as_str().unwrap_or("");
    json!({
        "ref": {
            "root": format!("artifact:{sha}"),
            "path": entry,
        },
        "sha256": sha,
        "format": meta["format"],
        "bytes": meta["bytes"].as_u64().unwrap_or(0).to_string(),
        "cached": cached,
        "lastUsedAt": meta["lastUsedAt"],
    })
}

/// Fast check whether an already-verified artifact exists in the global store.
pub fn is_cached(home: &Path, sha256: &str) -> bool {
    if !is_valid_sha256(sha256) {
        return false;
    }
    let root = home.join("artifacts");
    root.join(sha256).is_dir() && meta_path(&root, sha256).is_file()
}

/// Ensure an artifact with exact `sha256` is present in the global content-addressed store.
/// Returns `ArtifactInfo` whose `ref` is `{ root: "artifact:<sha256>", path }`.
pub fn ensure_artifact(
    home: &Path,
    app_key: &str,
    req: &ArtifactRequest,
    max_store_bytes: u64,
) -> Result<V> {
    let root = artifacts_root(home)?;
    let app_id = app_hash(app_key);
    let target_dir = root.join(&req.sha256);

    // Fast path: already verified & globally deduplicated
    if target_dir.is_dir() {
        if let Some(mut meta) = read_meta(&root, &req.sha256) {
            if meta["format"].as_str() == Some(req.format.as_str()) {
                add_ref(&mut meta, &app_id);
                write_meta(&root, &req.sha256, &meta)?;
                return Ok(info_from_meta(&meta, true));
            }
        }
    }

    // Resumable download into `.partial/<sha256>.part`
    let partial_dir = root.join(".partial");
    fs::create_dir_all(&partial_dir)?;
    let part_path = partial_dir.join(format!("{}.part", req.sha256));
    let downloaded_bytes = download_resumable(&req.endpoint, &part_path)?;

    // Mandatory SHA-256 verification over complete downloaded bytes
    let actual_sha = hash_file(&part_path)?;
    if actual_sha != req.sha256 {
        let _ = fs::remove_file(&part_path);
        bail!("HASH_MISMATCH");
    }

    // Stage into sibling temp dir and atomically commit
    let stage_dir = root.join(format!(".stage-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&stage_dir)?;
    let commit_res = (|| -> Result<(String, u64)> {
        match req.format {
            ArtifactFormat::Raw => {
                let name = req.resolved_raw_filename();
                let dst = stage_dir.join(&name);
                fs::rename(&part_path, &dst)?;
                set_readonly_file(&dst)?;
                Ok((name, downloaded_bytes))
            }
            ArtifactFormat::Zip => {
                let total = extract_zip_safe(&part_path, &stage_dir)?;
                let _ = fs::remove_file(&part_path);
                Ok((String::new(), total))
            }
        }
    })();

    let (entry, stored_bytes) = match commit_res {
        Ok(v) => v,
        Err(e) => {
            let _ = remove_tree_readonly(&stage_dir);
            return Err(e);
        }
    };

    if target_dir.is_dir() {
        // Another concurrent task already committed the exact same content-addressed artifact
        let _ = remove_tree_readonly(&stage_dir);
    } else if fs::rename(&stage_dir, &target_dir).is_err() {
        if target_dir.is_dir() {
            let _ = remove_tree_readonly(&stage_dir);
        } else {
            let _ = remove_tree_readonly(&stage_dir);
            bail!("IO_ERROR");
        }
    }

    let mut meta = read_meta(&root, &req.sha256).unwrap_or_else(|| {
        json!({
            "sha256": req.sha256,
            "format": req.format.as_str(),
            "entry": entry,
            "bytes": stored_bytes,
            "createdAt": now_rfc3339(),
            "lastUsedAt": now_rfc3339(),
            "refs": [],
        })
    });
    add_ref(&mut meta, &app_id);
    write_meta(&root, &req.sha256, &meta)?;

    let _ = evict_artifacts_lru(&root, max_store_bytes, Some(&req.sha256));
    Ok(info_from_meta(&meta, false))
}

/// Remove an app's reference to a cached artifact; deletes disk bytes once unreferenced.
pub fn remove_artifact(home: &Path, app_key: &str, sha256: &str) -> Result<V> {
    let sha = sha256.to_ascii_lowercase();
    ensure!(is_valid_sha256(&sha), "INVALID_ARGUMENT");
    let root = artifacts_root(home)?;
    let app_id = app_hash(app_key);

    let Some(mut meta) = read_meta(&root, &sha) else {
        return Ok(V::Null);
    };
    if let Some(arr) = meta["refs"].as_array_mut() {
        arr.retain(|v| v.as_str() != Some(app_id.as_str()));
    }
    let remaining = meta["refs"].as_array().map_or(0, Vec::len);
    if remaining == 0 {
        let _ = remove_tree_readonly(&root.join(&sha));
        let _ = fs::remove_file(meta_path(&root, &sha));
    } else {
        write_meta(&root, &sha, &meta)?;
    }
    Ok(V::Null)
}

/// List verified artifacts referenced by `app_key`.
pub fn list_artifacts(home: &Path, app_key: &str) -> Result<V> {
    let root = artifacts_root(home)?;
    let app_id = app_hash(app_key);
    let mut out = Vec::new();
    for entry in fs::read_dir(&root)?.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let Some(sha) = name.strip_suffix(".meta.json") else {
            continue;
        };
        if !is_valid_sha256(sha) || !root.join(sha).is_dir() {
            continue;
        }
        let Some(meta) = read_meta(&root, sha) else {
            continue;
        };
        if meta["refs"]
            .as_array()
            .is_some_and(|arr| arr.iter().any(|v| v.as_str() == Some(app_id.as_str())))
        {
            out.push(info_from_meta(&meta, true));
        }
    }
    out.sort_by(|a, b| b["lastUsedAt"].as_str().cmp(&a["lastUsedAt"].as_str()));
    Ok(json!(out))
}

/// Evict least-recently-used artifacts until total store size <= `max_bytes`.
pub fn evict_artifacts_lru(root: &Path, max_bytes: u64, keep: Option<&str>) -> Result<u64> {
    let mut items: Vec<(String, u64, String)> = Vec::new();
    let Ok(rd) = fs::read_dir(root) else {
        return Ok(0);
    };
    for entry in rd.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let Some(sha) = name.strip_suffix(".meta.json") else {
            continue;
        };
        if !is_valid_sha256(sha) {
            continue;
        }
        if let Some(meta) = read_meta(root, sha) {
            let bytes = meta["bytes"].as_u64().unwrap_or(0);
            let ts = meta["lastUsedAt"].as_str().unwrap_or("").to_owned();
            items.push((sha.to_owned(), bytes, ts));
        }
    }
    let mut total: u64 = items.iter().map(|(_, b, _)| *b).sum();
    if total <= max_bytes {
        return Ok(0);
    }
    items.sort_by(|a, b| a.2.cmp(&b.2));
    let mut reclaimed = 0u64;
    for (sha, bytes, _) in items {
        if total <= max_bytes {
            break;
        }
        if keep == Some(sha.as_str()) {
            continue;
        }
        let _ = remove_tree_readonly(&root.join(&sha));
        let _ = fs::remove_file(meta_path(root, &sha));
        total = total.saturating_sub(bytes);
        reclaimed = reclaimed.saturating_add(bytes);
    }
    Ok(reclaimed)
}

fn download_resumable(endpoint: &NetEndpoint, part_path: &Path) -> Result<u64> {
    let proxy = match endpoint.proxy {
        ProxyMode::Direct => None,
        ProxyMode::System => ureq::Proxy::try_from_env(),
    };
    let agent = ureq::Agent::config_builder()
        .proxy(proxy)
        .tls_config(
            TlsConfig::builder()
                .provider(TlsProvider::NativeTls)
                .root_certs(RootCerts::PlatformVerifier)
                .build(),
        )
        .timeout_connect(Some(Duration::from_secs(15)))
        .timeout_global(Some(Duration::from_secs(300)))
        .max_redirects(0)
        .http_status_as_error(false)
        .build()
        .new_agent();

    let existing = fs::metadata(part_path).map(|m| m.len()).unwrap_or(0);
    let mut cur_url = endpoint.url.clone();

    for hop in 0..=MAX_REDIRECTS {
        let mut req = ureq::http::Request::builder()
            .method("GET")
            .uri(cur_url.as_str());
        if existing > 0 {
            req = req.header("Range", format!("bytes={existing}-"));
        }
        let response = agent.run(req.body(ureq::SendBody::none())?)?;
        let status = response.status().as_u16();
        if (300..400).contains(&status) {
            ensure!(hop < MAX_REDIRECTS, "DENIED");
            let loc = response
                .headers()
                .get("location")
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| anyhow!("DENIED"))?;
            cur_url = endpoint.resolve_same_origin_redirect(&cur_url, loc)?;
            continue;
        }
        if status == 416 && existing > 0 {
            // Possibly already completely downloaded — let caller verify SHA-256!
            return Ok(existing);
        }
        ensure!(status == 200 || status == 206, "IO_ERROR");

        let resuming = status == 206 && existing > 0;
        let mut file = if resuming {
            let mut f = OpenOptions::new().write(true).open(part_path)?;
            f.seek(SeekFrom::End(0))?;
            f
        } else {
            OpenOptions::new()
                .write(true)
                .create(true)
                .truncate(true)
                .open(part_path)?
        };
        let mut total = if resuming { existing } else { 0 };
        let mut reader = response.into_body().into_reader();
        let mut buf = [0u8; 64 * 1024];
        loop {
            let n = reader.read(&mut buf)?;
            if n == 0 {
                break;
            }
            total = total.saturating_add(n as u64);
            if total > MAX_ARTIFACT_BYTES {
                drop(file);
                let _ = fs::remove_file(part_path);
                bail!("RESOURCE_EXHAUSTED");
            }
            file.write_all(&buf[..n])?;
        }
        file.sync_all()?;
        return Ok(total);
    }
    bail!("DENIED")
}

fn hash_file(path: &Path) -> Result<String> {
    let mut f = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

fn extract_zip_safe(archive_path: &Path, stage_dir: &Path) -> Result<u64> {
    let file = File::open(archive_path)?;
    let mut archive = zip::ZipArchive::new(file).map_err(|_| anyhow!("INVALID_ARGUMENT"))?;
    ensure!(archive.len() <= MAX_ZIP_ENTRIES, "RESOURCE_EXHAUSTED");
    let mut total_uncompressed = 0u64;

    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|_| anyhow!("INVALID_ARGUMENT"))?;
        ensure!(!entry.is_symlink(), "DENIED");
        let rel = normalize_rel_path(entry.name())?;
        if rel.as_os_str().is_empty() {
            continue;
        }
        let dst = stage_dir.join(&rel);
        if entry.is_dir() {
            fs::create_dir_all(&dst)?;
            continue;
        }
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut out = File::create(&dst)?;
        let mut buf = [0u8; 64 * 1024];
        loop {
            let n = entry.read(&mut buf)?;
            if n == 0 {
                break;
            }
            total_uncompressed = total_uncompressed.saturating_add(n as u64);
            ensure!(
                total_uncompressed <= MAX_ZIP_UNCOMPRESSED_BYTES,
                "RESOURCE_EXHAUSTED"
            );
            out.write_all(&buf[..n])?;
        }
        out.sync_all()?;
        drop(out);
        set_readonly_file(&dst)?;
    }
    Ok(total_uncompressed)
}

fn set_readonly_file(path: &Path) -> Result<()> {
    let mut perms = fs::metadata(path)?.permissions();
    perms.set_readonly(true);
    fs::set_permissions(path, perms)?;
    Ok(())
}

fn remove_tree_readonly(path: &Path) -> Result<()> {
    if !path.exists() {
        return Ok(());
    }
    clear_readonly_recursive(path);
    if path.is_dir() {
        fs::remove_dir_all(path)?;
    } else {
        fs::remove_file(path)?;
    }
    Ok(())
}

fn clear_readonly_recursive(path: &Path) {
    if let Ok(meta) = fs::symlink_metadata(path) {
        if meta.is_dir() {
            if let Ok(rd) = fs::read_dir(path) {
                for entry in rd.flatten() {
                    clear_readonly_recursive(&entry.path());
                }
            }
        }
        let mut perms = meta.permissions();
        if perms.readonly() {
            #[allow(clippy::permissions_set_readonly_false)]
            perms.set_readonly(false);
            let _ = fs::set_permissions(path, perms);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use std::thread;

    fn spawn_range_server(payload: Vec<u8>) -> (String, Arc<AtomicUsize>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let hits = Arc::new(AtomicUsize::new(0));
        let hits_bg = hits.clone();
        thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let mut stream = stream;
                hits_bg.fetch_add(1, Ordering::SeqCst);
                let mut req_buf = [0u8; 4096];
                let n = stream.read(&mut req_buf).unwrap_or(0);
                let req_str = String::from_utf8_lossy(&req_buf[..n]);
                let range_start = req_str.lines().find_map(|line| {
                    let lower = line.to_ascii_lowercase();
                    lower
                        .strip_prefix("range: bytes=")?
                        .split('-')
                        .next()?
                        .trim()
                        .parse::<usize>()
                        .ok()
                });
                if let Some(start) = range_start.filter(|&s| s < payload.len()) {
                    let slice = &payload[start..];
                    let hdr = format!(
                        "HTTP/1.1 206 Partial Content\r\nContent-Length: {}\r\nContent-Range: bytes {}-{}/{}\r\nConnection: close\r\n\r\n",
                        slice.len(),
                        start,
                        payload.len() - 1,
                        payload.len()
                    );
                    let _ = stream.write_all(hdr.as_bytes());
                    let _ = stream.write_all(slice);
                } else {
                    let hdr = format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        payload.len()
                    );
                    let _ = stream.write_all(hdr.as_bytes());
                    let _ = stream.write_all(&payload);
                }
                let _ = stream.flush();
            }
        });
        (format!("http://127.0.0.1:{}/pkg.bin", addr.port()), hits)
    }

    #[test]
    fn downloads_resumes_deduplicates_refcounts_and_rejects_bad_hash() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let payload = b"Positron content-addressed binary payload 1234567890!".to_vec();
        let sha = format!("{:x}", Sha256::digest(&payload));
        let (url, hits) = spawn_range_server(payload.clone());

        // Pre-seed partial download to test HTTP 206 Range resume
        let partial = tmp.path().join("artifacts/.partial");
        fs::create_dir_all(&partial)?;
        fs::write(partial.join(format!("{sha}.part")), &payload[..16])?;

        let req = ArtifactRequest::parse(&json!({
            "url": url,
            "sha256": sha,
            "format": "raw",
            "filename": "tool.bin"
        }))?;
        let info1 = ensure_artifact(
            tmp.path(),
            "p|https://app1.test",
            &req,
            DEFAULT_MAX_STORE_BYTES,
        )?;
        assert_eq!(info1["cached"], false);
        assert_eq!(info1["ref"]["root"], format!("artifact:{sha}"));
        assert_eq!(info1["ref"]["path"], "tool.bin");
        assert_eq!(hits.load(Ordering::SeqCst), 1);

        // Second app gets global read-only dedup with ZERO HTTP hits
        let info2 = ensure_artifact(
            tmp.path(),
            "p|https://app2.test",
            &req,
            DEFAULT_MAX_STORE_BYTES,
        )?;
        assert_eq!(info2["cached"], true);
        assert_eq!(hits.load(Ordering::SeqCst), 1);

        // Stored file matches exact bytes and is read-only
        let stored = tmp.path().join("artifacts").join(&sha).join("tool.bin");
        assert_eq!(fs::read(&stored)?, payload);
        assert!(fs::metadata(&stored)?.permissions().readonly());

        // Ref-counted removal: app1 removing keeps artifact for app2
        remove_artifact(tmp.path(), "p|https://app1.test", &sha)?;
        assert!(stored.exists());
        assert_eq!(
            list_artifacts(tmp.path(), "p|https://app1.test")?
                .as_array()
                .unwrap()
                .len(),
            0
        );
        assert_eq!(
            list_artifacts(tmp.path(), "p|https://app2.test")?
                .as_array()
                .unwrap()
                .len(),
            1
        );

        // Removing final ref deletes from disk
        remove_artifact(tmp.path(), "p|https://app2.test", &sha)?;
        assert!(!tmp.path().join("artifacts").join(&sha).exists());

        // Bad SHA-256 is rejected with HASH_MISMATCH
        let bad_req = ArtifactRequest::parse(&json!({
            "url": url,
            "sha256": "0".repeat(64)
        }))?;
        assert_eq!(
            ensure_artifact(
                tmp.path(),
                "p|https://app1.test",
                &bad_req,
                DEFAULT_MAX_STORE_BYTES
            )
            .unwrap_err()
            .to_string(),
            "HASH_MISMATCH"
        );
        Ok(())
    }

    #[test]
    fn extracts_zip_safely_and_blocks_zip_slip() -> Result<()> {
        let tmp = tempfile::tempdir()?;

        // Build a valid ZIP in memory
        let mut good_zip = Vec::new();
        {
            let mut zw = zip::ZipWriter::new(std::io::Cursor::new(&mut good_zip));
            let opts = zip::write::SimpleFileOptions::default();
            zw.start_file("bin/hello.txt", opts)?;
            zw.write_all(b"zipped-hello")?;
            zw.finish()?;
        }
        let good_sha = format!("{:x}", Sha256::digest(&good_zip));
        let (good_url, _) = spawn_range_server(good_zip);
        let req = ArtifactRequest::parse(&json!({
            "url": good_url,
            "sha256": good_sha,
            "format": "zip"
        }))?;
        let info = ensure_artifact(
            tmp.path(),
            "p|https://zip.test",
            &req,
            DEFAULT_MAX_STORE_BYTES,
        )?;
        assert_eq!(info["format"], "zip");
        assert_eq!(info["ref"]["path"], "");
        let extracted = tmp
            .path()
            .join("artifacts")
            .join(&good_sha)
            .join("bin/hello.txt");
        assert_eq!(fs::read(&extracted)?, b"zipped-hello");
        assert!(fs::metadata(&extracted)?.permissions().readonly());

        // Build a Zip-Slip archive with `../escape.txt`
        let mut slip_zip = Vec::new();
        {
            let mut zw = zip::ZipWriter::new(std::io::Cursor::new(&mut slip_zip));
            let opts = zip::write::SimpleFileOptions::default();
            zw.start_file("../escape.txt", opts)?;
            zw.write_all(b"evil")?;
            zw.finish()?;
        }
        let slip_sha = format!("{:x}", Sha256::digest(&slip_zip));
        let (slip_url, _) = spawn_range_server(slip_zip);
        let slip_req = ArtifactRequest::parse(&json!({
            "url": slip_url,
            "sha256": slip_sha,
            "format": "zip"
        }))?;
        assert!(ensure_artifact(
            tmp.path(),
            "p|https://zip.test",
            &slip_req,
            DEFAULT_MAX_STORE_BYTES
        )
        .is_err());
        assert!(!tmp.path().join("artifacts/escape.txt").exists());
        Ok(())
    }
}
