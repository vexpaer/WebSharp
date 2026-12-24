//! Dual-mode local HTML identity: default Unsigned (SHA-256) and optional Signed (Ed25519).
//! All hashing and signature verification happen in Rust against disk bytes, never page input.
use anyhow::{anyhow, ensure, Result};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use serde_json::{json, Value as V};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
};

pub const SIG_PREFIX: &str = "<!-- websharp-sig:v1 ";
pub const SIG_SUFFIX: &str = " -->";
const MAX_LOCAL_HTML_BYTES: u64 = 64 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LocalIdentity {
    Unsigned {
        sha256: String,
        has_external_scripts: bool,
    },
    Signed {
        app_id: String,
        pub_key: String,
        fingerprint: String,
        body_sha256: String,
        file_sha256: String,
        has_external_scripts: bool,
    },
    InvalidSignature {
        app_id: Option<String>,
        file_sha256: String,
        reason: String,
    },
}

impl LocalIdentity {
    pub fn to_json(&self) -> V {
        match self {
            Self::Unsigned {
                sha256,
                has_external_scripts,
            } => json!({
                "mode": "unsigned",
                "sha256": sha256,
                "hasExternalScripts": has_external_scripts,
            }),
            Self::Signed {
                app_id,
                pub_key,
                fingerprint,
                body_sha256,
                file_sha256,
                has_external_scripts,
            } => json!({
                "mode": "signed",
                "appId": app_id,
                "pubKey": pub_key,
                "fingerprint": fingerprint,
                "sha256": body_sha256,
                "fileSha256": file_sha256,
                "hasExternalScripts": has_external_scripts,
            }),
            Self::InvalidSignature {
                app_id,
                file_sha256,
                reason,
            } => json!({
                "mode": "invalid_signature",
                "appId": app_id,
                "sha256": file_sha256,
                "reason": reason,
            }),
        }
    }

    pub fn grant_origin(&self) -> Option<String> {
        match self {
            Self::Unsigned { sha256, .. } => Some(format!("sha256:{sha256}")),
            Self::Signed {
                app_id,
                fingerprint,
                has_external_scripts: false,
                ..
            } => Some(format!("signed:{fingerprint}:{app_id}")),
            // Never attach unverified dependencies to a publisher's trusted storage.
            Self::Signed { file_sha256, .. } => Some(format!("sha256:{file_sha256}")),
            Self::InvalidSignature { .. } => None,
        }
    }
}

/// Validate a local `file:///` HTML document URL on both Windows (`file:///C:/...`)
/// and POSIX (`file:///Users/...`, `file:///home/...`) platforms.
pub fn is_valid_local_document(url: &url::Url) -> bool {
    if url.scheme() != "file"
        || url.host().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return false;
    }
    let raw = url.path();
    let lower = raw.to_ascii_lowercase();
    if ["%00", "%2f", "%5c"].iter().any(|bad| lower.contains(bad)) {
        return false;
    }
    if !(lower.ends_with(".html") || lower.ends_with(".htm")) {
        return false;
    }
    // Reject traversal segments
    if raw.split('/').any(|seg| seg == "..") {
        return false;
    }
    let bytes = raw.as_bytes();
    let is_windows_drive = bytes.first() == Some(&b'/')
        && bytes.get(1).is_some_and(u8::is_ascii_alphabetic)
        && bytes.get(2..4) == Some(b":/");
    let is_posix_abs = bytes.first() == Some(&b'/')
        && bytes.len() > 6
        && !raw.starts_with("//")
        && bytes.get(2) != Some(&b':');
    is_windows_drive || is_posix_abs
}

/// Validate a raw local document origin string (must already be canonical with no traversal).
pub fn is_valid_local_origin(raw: &str) -> bool {
    let Ok(url) = url::Url::parse(raw) else {
        return false;
    };
    raw == url.as_str() && is_valid_local_document(&url)
}

/// Convert a validated `file:///` document URL into an OS filesystem path.
pub fn file_url_to_path(url: &url::Url) -> Result<PathBuf> {
    ensure!(is_valid_local_document(url), "DENIED");
    if let Ok(path) = url.to_file_path() {
        return Ok(path);
    }
    // Cross-platform fallback (e.g., inspecting a Windows file:///C:/... URL on Linux tests)
    let decoded = percent_decode(url.path())?;
    let bytes = decoded.as_bytes();
    if bytes.first() == Some(&b'/')
        && bytes.get(1).is_some_and(u8::is_ascii_alphabetic)
        && bytes.get(2..4) == Some(b":/")
    {
        return Ok(PathBuf::from(&decoded[1..]));
    }
    Ok(PathBuf::from(decoded))
}

fn percent_decode(input: &str) -> Result<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            ensure!(i + 2 < bytes.len(), "INVALID_ARGUMENT");
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3])
                .map_err(|_| anyhow!("INVALID_ARGUMENT"))?;
            let val = u8::from_str_radix(hex, 16).map_err(|_| anyhow!("INVALID_ARGUMENT"))?;
            ensure!(val != 0, "INVALID_ARGUMENT");
            out.push(val);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| anyhow!("INVALID_ARGUMENT"))
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub fn pub_fingerprint(pub_bytes: &[u8; 32]) -> String {
    sha256_hex(pub_bytes)
}

pub fn valid_app_id(app_id: &str) -> bool {
    let bytes = app_id.as_bytes();
    (2..=96).contains(&bytes.len())
        && bytes[0].is_ascii_alphanumeric()
        && bytes
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
}

fn signing_message(app_id: &str, body_sha256: &str) -> Vec<u8> {
    format!("websharp-sig:v1\napp={app_id}\nsha256={body_sha256}").into_bytes()
}

// Inspect static script references without mistaking JS strings for HTML.
// This cannot attest code downloaded or evaluated dynamically by the page.
pub fn detect_external_scripts(bytes: &[u8]) -> bool {
    use html5gum::{DefaultEmitter, Token, Tokenizer};
    let mut emitter = DefaultEmitter::default();
    emitter.naively_switch_states(true);
    Tokenizer::new_with_emitter(bytes, emitter).any(|token| {
        matches!(token, Ok(Token::StartTag(tag)) if tag.name.as_slice() == b"script"
            && [b"src".as_slice(), b"href", b"xlink:href"].iter().any(|name| tag.attributes.contains_key(*name)))
    })
}

/// Split off a trailing `<!-- websharp-sig:v1 ... -->` comment if present at the end of the file.
/// Returns `(body_bytes, Some(inner_kv_str))` or `(original_bytes, None)`.
pub fn split_signature_trailer(bytes: &[u8]) -> (&[u8], Option<&str>) {
    let trimmed_end = trim_ascii_whitespace_end(bytes);
    if !trimmed_end.ends_with(SIG_SUFFIX.as_bytes()) {
        return (bytes, None);
    }
    let before_suffix = &trimmed_end[..trimmed_end.len() - SIG_SUFFIX.len()];
    // Search within the last 512 bytes for the prefix so huge files are scanned in O(1)
    let window_start = before_suffix.len().saturating_sub(512);
    let window = &before_suffix[window_start..];
    let Some(rel_pos) = find_bytes(window, SIG_PREFIX.as_bytes()) else {
        return (bytes, None);
    };
    let prefix_pos = window_start + rel_pos;
    let kv_bytes = &before_suffix[prefix_pos + SIG_PREFIX.len()..];
    let Ok(kv_str) = std::str::from_utf8(kv_bytes) else {
        return (bytes, None);
    };
    // Strip a single optional newline (`\r\n` or `\n`) right before the signature comment
    let mut body_end = prefix_pos;
    if body_end > 0 && bytes[body_end - 1] == b'\n' {
        body_end -= 1;
        if body_end > 0 && bytes[body_end - 1] == b'\r' {
            body_end -= 1;
        }
    }
    (&bytes[..body_end], Some(kv_str))
}

fn trim_ascii_whitespace_end(mut b: &[u8]) -> &[u8] {
    while let Some(&last) = b.last() {
        if matches!(last, b' ' | b'\t' | b'\r' | b'\n') {
            b = &b[..b.len() - 1];
        } else {
            break;
        }
    }
    b
}

fn find_bytes(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .rposition(|window| window == needle)
}

/// Inspect raw HTML bytes and classify them as Unsigned (SHA-256), Signed (Ed25519), or InvalidSignature.
pub fn inspect_html_bytes(bytes: &[u8]) -> LocalIdentity {
    let file_sha256 = sha256_hex(bytes);
    let (body, trailer) = split_signature_trailer(bytes);
    let has_external_scripts = detect_external_scripts(body);

    let Some(kv) = trailer else {
        return LocalIdentity::Unsigned {
            sha256: file_sha256,
            has_external_scripts,
        };
    };

    let mut app_id: Option<&str> = None;
    let mut pub_b64: Option<&str> = None;
    let mut sig_b64: Option<&str> = None;
    for part in kv.split_whitespace() {
        if let Some((k, v)) = part.split_once('=') {
            match k {
                "app" => app_id = Some(v),
                "pub" => pub_b64 = Some(v),
                "sig" => sig_b64 = Some(v),
                _ => {
                    return LocalIdentity::InvalidSignature {
                        app_id: app_id.map(str::to_owned),
                        file_sha256,
                        reason: "UNKNOWN_FIELD".into(),
                    };
                }
            }
        }
    }

    let (Some(app), Some(pub_s), Some(sig_s)) = (app_id, pub_b64, sig_b64) else {
        return LocalIdentity::InvalidSignature {
            app_id: app_id.map(str::to_owned),
            file_sha256,
            reason: "MALFORMED_TRAILER".into(),
        };
    };

    if !valid_app_id(app) {
        return LocalIdentity::InvalidSignature {
            app_id: Some(app.to_owned()),
            file_sha256,
            reason: "INVALID_APP_ID".into(),
        };
    }

    let pub_vec = match URL_SAFE_NO_PAD.decode(pub_s) {
        Ok(v) if v.len() == 32 => v,
        _ => {
            return LocalIdentity::InvalidSignature {
                app_id: Some(app.to_owned()),
                file_sha256,
                reason: "INVALID_PUBLIC_KEY".into(),
            };
        }
    };
    let pub_arr: [u8; 32] = pub_vec.try_into().unwrap();
    let Ok(verifying_key) = VerifyingKey::from_bytes(&pub_arr) else {
        return LocalIdentity::InvalidSignature {
            app_id: Some(app.to_owned()),
            file_sha256,
            reason: "INVALID_PUBLIC_KEY".into(),
        };
    };

    let sig_vec = match URL_SAFE_NO_PAD.decode(sig_s) {
        Ok(v) if v.len() == 64 => v,
        _ => {
            return LocalIdentity::InvalidSignature {
                app_id: Some(app.to_owned()),
                file_sha256,
                reason: "INVALID_SIGNATURE_FORMAT".into(),
            };
        }
    };
    let sig_arr: [u8; 64] = sig_vec.try_into().unwrap();
    let signature = Signature::from_bytes(&sig_arr);

    let body_sha256 = sha256_hex(body);
    let msg = signing_message(app, &body_sha256);
    if verifying_key.verify(&msg, &signature).is_err() {
        return LocalIdentity::InvalidSignature {
            app_id: Some(app.to_owned()),
            file_sha256,
            reason: "SIGNATURE_MISMATCH".into(),
        };
    }

    LocalIdentity::Signed {
        app_id: app.to_owned(),
        pub_key: pub_s.to_owned(),
        fingerprint: pub_fingerprint(&pub_arr),
        body_sha256,
        file_sha256,
        has_external_scripts,
    }
}

/// Read and inspect a local HTML file directly from disk.
pub fn inspect_local_file(path: &Path) -> Result<LocalIdentity> {
    use std::io::Read;
    let file = fs::File::open(path).map_err(|_| anyhow!("IDENTITY_UNAVAILABLE"))?;
    let meta = file
        .metadata()
        .map_err(|_| anyhow!("IDENTITY_UNAVAILABLE"))?;
    ensure!(
        meta.is_file() && meta.len() <= MAX_LOCAL_HTML_BYTES,
        "IDENTITY_UNAVAILABLE"
    );
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    file.take(MAX_LOCAL_HTML_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| anyhow!("IDENTITY_UNAVAILABLE"))?;
    ensure!(bytes.len() as u64 == meta.len(), "IDENTITY_UNAVAILABLE");
    Ok(inspect_html_bytes(&bytes))
}

/// Generate a new Ed25519 developer signing keypair JSON document.
pub fn generate_keypair_json() -> V {
    let mut rng = rand_core::OsRng;
    let signing = SigningKey::generate(&mut rng);
    let verifying = signing.verifying_key();
    let pub_bytes = verifying.to_bytes();
    json!({
        "v": 1,
        "alg": "Ed25519",
        "fingerprint": pub_fingerprint(&pub_bytes),
        "publicKey": URL_SAFE_NO_PAD.encode(pub_bytes),
        "secretKey": URL_SAFE_NO_PAD.encode(signing.to_bytes()),
    })
}

/// Sign HTML bytes with an Ed25519 secret key (base64url, 32 bytes) and appId.
/// Any existing WebSharp signature trailer is stripped before signing.
pub fn sign_html_bytes(bytes: &[u8], secret_b64: &str, app_id: &str) -> Result<Vec<u8>> {
    ensure!(valid_app_id(app_id), "INVALID_APP_ID");
    let secret_vec = URL_SAFE_NO_PAD
        .decode(secret_b64.trim())
        .map_err(|_| anyhow!("INVALID_KEY"))?;
    let secret_arr: [u8; 32] = secret_vec.try_into().map_err(|_| anyhow!("INVALID_KEY"))?;
    let signing = SigningKey::from_bytes(&secret_arr);
    let verifying = signing.verifying_key();

    let (body, _) = split_signature_trailer(bytes);
    let body_sha256 = sha256_hex(body);
    let msg = signing_message(app_id, &body_sha256);
    let sig = signing.sign(&msg);

    let pub_b64 = URL_SAFE_NO_PAD.encode(verifying.to_bytes());
    let sig_b64 = URL_SAFE_NO_PAD.encode(sig.to_bytes());
    let trailer = format!("\n{SIG_PREFIX}app={app_id} pub={pub_b64} sig={sig_b64}{SIG_SUFFIX}\n");

    let mut out = Vec::with_capacity(body.len() + trailer.len());
    out.extend_from_slice(body);
    out.extend_from_slice(trailer.as_bytes());
    Ok(out)
}

pub fn sign_html_file(html_path: &Path, key_path: &Path, app_id: &str) -> Result<LocalIdentity> {
    let key_json: V = serde_json::from_slice(&fs::read(key_path)?)?;
    let secret = key_json["secretKey"]
        .as_str()
        .ok_or_else(|| anyhow!("INVALID_KEY"))?;
    let original = fs::read(html_path)?;
    let signed = sign_html_bytes(&original, secret, app_id)?;
    let parent = html_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let mut tmp = tempfile::NamedTempFile::new_in(parent)?;
    std::io::Write::write_all(&mut tmp, &signed)?;
    tmp.as_file().sync_all()?;
    tmp.persist(html_path)?;
    Ok(inspect_html_bytes(&signed))
}

/// Parse keygen/sign/verify CLI subcommands. Returns `Some(exit_code)` if handled.
pub fn run_cli(args: &[String]) -> Option<i32> {
    let cmd = args.first()?.as_str();
    match cmd {
        "keygen" => {
            let mut out_path: Option<String> = None;
            let mut i = 1;
            while i < args.len() {
                if args[i] == "--out" && i + 1 < args.len() {
                    out_path = Some(args[i + 1].clone());
                    i += 2;
                } else {
                    eprintln!("Usage: websharp keygen [--out <key.json>]");
                    return Some(2);
                }
            }
            let key = generate_keypair_json();
            if let Some(path) = out_path {
                // Refuse to overwrite a publisher identity on an accidental second run.
                let save = || -> std::io::Result<()> {
                    use std::io::Write;
                    let mut opts = fs::OpenOptions::new();
                    opts.write(true).create_new(true);
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::OpenOptionsExt;
                        opts.mode(0o600);
                    }
                    opts.open(&path)?
                        .write_all(serde_json::to_string_pretty(&key)?.as_bytes())
                };
                if let Err(e) = save() {
                    eprintln!("{}", json!({"ok": false, "error": e.to_string()}));
                    return Some(1);
                }
                println!(
                    "{}",
                    json!({
                        "ok": true,
                        "path": path,
                        "fingerprint": key["fingerprint"],
                        "publicKey": key["publicKey"],
                    })
                );
            } else {
                println!("{}", serde_json::to_string_pretty(&key).unwrap());
            }
            Some(0)
        }
        "sign" => {
            let mut file_path: Option<String> = None;
            let mut key_path: Option<String> = None;
            let mut app_id: Option<String> = None;
            let mut i = 1;
            while i < args.len() {
                match args[i].as_str() {
                    "--key" if i + 1 < args.len() => {
                        key_path = Some(args[i + 1].clone());
                        i += 2;
                    }
                    "--app" if i + 1 < args.len() => {
                        app_id = Some(args[i + 1].clone());
                        i += 2;
                    }
                    v if !v.starts_with("--") && file_path.is_none() => {
                        file_path = Some(v.to_owned());
                        i += 1;
                    }
                    _ => {
                        eprintln!(
                            "Usage: websharp sign <file.html> --key <key.json> --app <appId>"
                        );
                        return Some(2);
                    }
                }
            }
            let (Some(file), Some(key), Some(app)) = (file_path, key_path, app_id) else {
                eprintln!("Usage: websharp sign <file.html> --key <key.json> --app <appId>");
                return Some(2);
            };
            match sign_html_file(Path::new(&file), Path::new(&key), &app) {
                Ok(identity) => {
                    println!(
                        "{}",
                        json!({"ok": true, "file": file, "identity": identity.to_json()})
                    );
                    Some(0)
                }
                Err(e) => {
                    eprintln!("{}", json!({"ok": false, "error": e.to_string()}));
                    Some(1)
                }
            }
        }
        "verify" => {
            let Some(file) = args.get(1) else {
                eprintln!("Usage: websharp verify <file.html>");
                return Some(2);
            };
            match inspect_local_file(Path::new(file)) {
                Ok(identity) => {
                    let ok = !matches!(identity, LocalIdentity::InvalidSignature { .. });
                    println!(
                        "{}",
                        json!({"ok": ok, "file": file, "identity": identity.to_json()})
                    );
                    Some(if ok { 0 } else { 1 })
                }
                Err(e) => {
                    eprintln!("{}", json!({"ok": false, "error": e.to_string()}));
                    Some(1)
                }
            }
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_windows_and_posix_local_html_urls() {
        for valid in [
            "file:///C:/WebSharp/agent.html",
            "file:///d:/app/index.htm",
            "file:///Users/alice/Desktop/agent.html",
            "file:///home/dev/studio/code.html",
        ] {
            assert!(is_valid_local_origin(valid), "should accept {valid}");
        }
        for invalid in [
            "file://server/share/agent.html",
            "file:///C:/a.txt",
            "file:///Users/alice/a.txt",
            "file:///C:/dir/../agent.html",
            "file:///Users/alice/app.html?x=1",
            "file:///Users/alice/app.html#frag",
            "file:///C:/%2e%2e/a%2fb.html",
            "https://example.com/agent.html",
        ] {
            assert!(!is_valid_local_origin(invalid), "should reject {invalid}");
        }
    }

    #[test]
    fn unsigned_html_hashes_and_detects_remote_scripts() {
        let local_only = b"<!doctype html><html><script>console.log(1)</script></html>";
        match inspect_html_bytes(local_only) {
            LocalIdentity::Unsigned {
                sha256,
                has_external_scripts,
            } => {
                assert_eq!(sha256.len(), 64);
                assert!(!has_external_scripts);
            }
            other => panic!("expected Unsigned, got {other:?}"),
        }

        let with_remote = b"<html><script src=\"https://cdn.example.com/a.js\"></script></html>";
        match inspect_html_bytes(with_remote) {
            LocalIdentity::Unsigned {
                has_external_scripts,
                ..
            } => assert!(has_external_scripts),
            other => panic!("expected Unsigned, got {other:?}"),
        }
    }

    #[test]
    fn script_dependencies_and_inline_code_are_distinct() {
        for html in [
            r#"<script src="./dep.js"></script>"#,
            r#"<ScRIpt SRC = 'https://example.test/main.js'></script>"#,
            r#"<svg><script href='app.js'></script></svg>"#,
        ] {
            assert!(detect_external_scripts(html.as_bytes()));
        }
        assert!(!detect_external_scripts(
            br#"<script>const s = '<script src="dep.js">'</script>"#
        ));
    }

    #[test]
    fn signed_html_roundtrip_idempotent_and_tamper_detection() {
        let key = generate_keypair_json();
        let secret = key["secretKey"].as_str().unwrap();
        let expected_fp = key["fingerprint"].as_str().unwrap();

        let html_v1 = b"<!doctype html><html><body>v1</body></html>";
        let signed_v1 = sign_html_bytes(html_v1, secret, "dev.websharp.agent").unwrap();

        let id1 = inspect_html_bytes(&signed_v1);
        let grant1 = id1.grant_origin().unwrap();
        assert_eq!(grant1, format!("signed:{expected_fp}:dev.websharp.agent"));

        // Re-signing an already signed file is idempotent (strips previous trailer)
        let resigned = sign_html_bytes(&signed_v1, secret, "dev.websharp.agent").unwrap();
        assert_eq!(resigned, signed_v1);

        // New version signed with the SAME developer key yields the EXACT SAME grant identity!
        let html_v2 = b"<!doctype html><html><body>v2 upgraded!</body></html>";
        let signed_v2 = sign_html_bytes(html_v2, secret, "dev.websharp.agent").unwrap();
        let id2 = inspect_html_bytes(&signed_v2);
        assert_eq!(id2.grant_origin().unwrap(), grant1);

        // Tampering 1 byte inside body breaks signature verification!
        let mut tampered = signed_v1.clone();
        tampered[20] ^= 0x01;
        assert!(matches!(
            inspect_html_bytes(&tampered),
            LocalIdentity::InvalidSignature { .. }
        ));

        // Swapping appId inside trailer breaks signature verification!
        let swapped = String::from_utf8(signed_v1)
            .unwrap()
            .replace("app=dev.websharp.agent", "app=evil.other.app");
        assert!(matches!(
            inspect_html_bytes(swapped.as_bytes()),
            LocalIdentity::InvalidSignature { .. }
        ));
    }
}
