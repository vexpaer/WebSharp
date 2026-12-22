//! Controllable HTTP policy validation shared across platforms.
//! Credentials, safe request headers, and bodies travel strictly on ticketed
//! data streams — never in control messages or the grants database.
use anyhow::{anyhow, bail, ensure, Result};
use serde_json::Value as V;

pub const MAX_URL_BYTES: usize = 2048;
pub const MAX_REQUEST_HEADERS: usize = 64;
pub const MAX_REQUEST_HEADER_BYTES: usize = 16 * 1024;
pub const MAX_REDIRECTS: usize = 5;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RedirectMode {
    Error,
    SameOrigin,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProxyMode {
    Direct,
    System,
}

#[derive(Debug, Clone)]
pub struct NetEndpoint {
    pub url: url::Url,
    pub method: String,
    pub redirect: RedirectMode,
    pub proxy: ProxyMode,
    pub loopback: bool,
}

impl NetEndpoint {
    pub fn parse(p: &V) -> Result<Self> {
        let obj = p.as_object().ok_or_else(|| anyhow!("INVALID_ARGUMENT"))?;
        ensure!((2..=4).contains(&obj.len()), "INVALID_ARGUMENT");
        for k in obj.keys() {
            ensure!(
                matches!(k.as_str(), "url" | "method" | "redirect" | "proxy"),
                "INVALID_ARGUMENT"
            );
        }
        let raw = obj
            .get("url")
            .and_then(V::as_str)
            .filter(|s| !s.contains('\0') && s.len() <= MAX_URL_BYTES)
            .ok_or_else(|| anyhow!("INVALID_ARGUMENT"))?;
        let method = obj
            .get("method")
            .and_then(V::as_str)
            .ok_or_else(|| anyhow!("INVALID_ARGUMENT"))?;
        ensure!(
            matches!(method, "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD"),
            "INVALID_ARGUMENT"
        );
        let redirect = match obj.get("redirect") {
            None | Some(V::Null) => RedirectMode::Error,
            Some(v) => match v.as_str() {
                Some("error") => RedirectMode::Error,
                Some("same-origin") => RedirectMode::SameOrigin,
                _ => bail!("INVALID_ARGUMENT"),
            },
        };
        let proxy = match obj.get("proxy") {
            None | Some(V::Null) => ProxyMode::Direct,
            Some(v) => match v.as_str() {
                Some("direct") => ProxyMode::Direct,
                Some("system") => ProxyMode::System,
                _ => bail!("INVALID_ARGUMENT"),
            },
        };
        let mut url = url::Url::parse(raw).map_err(|_| anyhow!("INVALID_ARGUMENT"))?;
        ensure!(
            url.as_str() == raw
                && url.username().is_empty()
                && url.password().is_none()
                && url.fragment().is_none()
                && url.port() != Some(0),
            "INVALID_ARGUMENT"
        );
        let loopback = match (url.scheme(), url.host_str()) {
            ("https", Some(_)) => false,
            ("http", Some("127.0.0.1" | "[::1]")) => true,
            ("http", Some("localhost")) => {
                url.set_host(Some("127.0.0.1"))?;
                true
            }
            _ => bail!("DENIED"),
        };
        Ok(Self {
            url,
            method: method.to_owned(),
            redirect,
            proxy: if loopback { ProxyMode::Direct } else { proxy },
            loopback,
        })
    }

    pub fn allows_body(&self) -> bool {
        matches!(self.method.as_str(), "POST" | "PUT" | "PATCH" | "DELETE")
    }

    /// Resolve a redirect `Location` header, strictly enforcing same-origin
    /// `(scheme, host, port)` and canonical URL constraints.
    pub fn resolve_same_origin_redirect(
        &self,
        current: &url::Url,
        location: &str,
    ) -> Result<url::Url> {
        let mut next = current
            .join(location.trim())
            .map_err(|_| anyhow!("DENIED"))?;
        ensure!(
            next.as_str().len() <= MAX_URL_BYTES
                && next.username().is_empty()
                && next.password().is_none()
                && next.fragment().is_none()
                && next.port() != Some(0),
            "DENIED"
        );
        if next.scheme() == "http" && next.host_str() == Some("localhost") {
            next.set_host(Some("127.0.0.1"))?;
        }
        ensure!(next.origin() == self.url.origin(), "DENIED");
        Ok(next)
    }
}

pub fn is_forbidden_request_header(name_lower: &str) -> bool {
    matches!(
        name_lower,
        "cookie"
            | "cookie2"
            | "host"
            | "origin"
            | "referer"
            | "connection"
            | "keep-alive"
            | "transfer-encoding"
            | "content-length"
            | "upgrade"
            | "te"
            | "trailer"
            | "expect"
            | "dnt"
            | "via"
            | "date"
    ) || name_lower.starts_with("proxy-")
        || name_lower.starts_with("sec-")
}

pub fn is_forbidden_response_header(name_lower: &str) -> bool {
    matches!(name_lower, "set-cookie" | "set-cookie2")
}

/// Validate safe user-supplied HTTP request headers transferred inside the data channel.
pub fn validate_request_headers(raw: &V) -> Result<Vec<(String, String)>> {
    if raw.is_null() {
        return Ok(Vec::new());
    }
    let obj = raw.as_object().ok_or_else(|| anyhow!("INVALID_ARGUMENT"))?;
    ensure!(obj.len() <= MAX_REQUEST_HEADERS, "INVALID_ARGUMENT");
    let mut total_bytes = 0usize;
    let mut out = Vec::with_capacity(obj.len());
    for (k, v) in obj {
        let val = v.as_str().ok_or_else(|| anyhow!("INVALID_ARGUMENT"))?;
        ensure!(
            !k.is_empty()
                && k.len() <= 128
                && k.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')),
            "INVALID_ARGUMENT"
        );
        ensure!(
            !val.bytes().any(|b| b == b'\r' || b == b'\n' || b == 0),
            "INVALID_ARGUMENT"
        );
        let lower = k.to_ascii_lowercase();
        ensure!(!is_forbidden_request_header(&lower), "DENIED");
        total_bytes += k.len() + val.len();
        ensure!(
            total_bytes <= MAX_REQUEST_HEADER_BYTES,
            "RESOURCE_EXHAUSTED"
        );
        out.push((k.clone(), val.to_owned()));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn validates_methods_queries_redirects_and_loopback_direct_proxy() -> Result<()> {
        for m in ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"] {
            let ep = NetEndpoint::parse(&json!({
                "url": "https://api.example/v1/items?limit=20&cursor=abc",
                "method": m
            }))?;
            assert_eq!(ep.method, m);
            assert_eq!(ep.redirect, RedirectMode::Error);
            assert_eq!(ep.proxy, ProxyMode::Direct);
        }

        // Loopback always forces direct proxy even when system proxy is requested
        let local = NetEndpoint::parse(&json!({
            "url": "http://localhost:8910/v1/chat?stream=1",
            "method": "POST",
            "proxy": "system",
            "redirect": "same-origin"
        }))?;
        assert_eq!(local.url.host_str(), Some("127.0.0.1"));
        assert_eq!(local.proxy, ProxyMode::Direct);
        assert_eq!(local.redirect, RedirectMode::SameOrigin);

        // Same-origin redirect resolution
        let same = local.resolve_same_origin_redirect(&local.url, "/v2/chat")?;
        assert_eq!(same.as_str(), "http://127.0.0.1:8910/v2/chat");
        assert!(local
            .resolve_same_origin_redirect(&local.url, "https://evil.example/steal")
            .is_err());

        // Reject unsafe schemes, credentials, fragments, forbidden methods, or headers in control plane
        for bad in [
            json!({"url": "http://public.test/", "method": "GET"}),
            json!({"url": "file:///sample.txt", "method": "GET"}),
            json!({"url": "https://user:pw@a.test/", "method": "GET"}),
            json!({"url": "https://a.test/#frag", "method": "GET"}),
            json!({"url": "http://127.0.0.1:0/", "method": "GET"}),
            json!({"url": "https://a.test/", "method": "CONNECT"}),
            json!({"url": "https://a.test/", "method": "GET", "headers": {}}),
        ] {
            assert!(NetEndpoint::parse(&bad).is_err(), "Should reject: {bad}");
        }
        Ok(())
    }

    #[test]
    fn blocks_dangerous_headers_and_allows_safe_api_headers() -> Result<()> {
        let ok = validate_request_headers(&json!({
            "Accept": "application/json",
            "X-API-Key": "test-123",
            "Content-Type": "text/plain"
        }))?;
        assert_eq!(ok.len(), 3);

        for bad in [
            json!({"Cookie": "sid=1"}),
            json!({"Host": "evil.test"}),
            json!({"Origin": "https://spoof.test"}),
            json!({"Proxy-Authorization": "Basic abc"}),
            json!({"Sec-Fetch-Site": "same-origin"}),
            json!({"X-Test": "bad\r\nInjected: 1"}),
        ] {
            assert!(
                validate_request_headers(&bad).is_err(),
                "Should reject header: {bad}"
            );
        }
        Ok(())
    }
}
