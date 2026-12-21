//! One exact HTTP method and destination per user decision. Only the ticketed
//! data channel sees request bodies and bearer tokens, never the grants DB.
use super::*;
use ureq::tls::{RootCerts, TlsConfig, TlsProvider};

pub struct Endpoint {
    url: url::Url,
    post: bool,
}

impl Endpoint {
    pub fn parse(p: &V) -> Result<Self> {
        let raw = s(p, "url")?;
        let method = s(p, "method")?;
        ensure!(
            p.as_object().is_some_and(|o| o.len() == 2)
                && matches!(method, "GET" | "POST")
                && raw.len() <= 2048,
            "INVALID_ARGUMENT"
        );
        let mut url = url::Url::parse(raw).map_err(|_| anyhow::anyhow!("INVALID_ARGUMENT"))?;
        ensure!(
            url.as_str() == raw
                && url.username().is_empty()
                && url.password().is_none()
                && url.query().is_none()
                && url.fragment().is_none()
                && url.port() != Some(0),
            "INVALID_ARGUMENT"
        );
        match (url.scheme(), url.host_str()) {
            ("https", Some(_)) => (),
            ("http", Some("127.0.0.1" | "[::1]")) => (),
            ("http", Some("localhost")) => url.set_host(Some("127.0.0.1"))?,
            _ => bail!("DENIED"),
        }
        Ok(Self {
            url,
            post: method == "POST",
        })
    }

    pub fn send(self, data: &[u8]) -> Result<(V, impl Read)> {
        let fields: V = serde_json::from_slice(data)?;
        let token = s(&fields, "bearer")?;
        let body = s(&fields, "body")?;
        ensure!(self.post || body.is_empty(), "INVALID_ARGUMENT");
        ensure!(
            token.len() <= 8192 && token.bytes().all(|c| c.is_ascii_graphic()),
            "INVALID_ARGUMENT"
        );
        // No ambient proxies, cookies, redirects or browser credentials.
        let agent = ureq::Agent::config_builder()
            .proxy(None)
            .tls_config(
                TlsConfig::builder()
                    .provider(TlsProvider::NativeTls)
                    .root_certs(RootCerts::PlatformVerifier)
                    .build(),
            )
            .timeout_connect(Some(Duration::from_secs(10)))
            .timeout_global(Some(Duration::from_secs(180)))
            .max_redirects(0)
            .http_status_as_error(false)
            .build()
            .new_agent();
        let mut req = ureq::http::Request::builder().uri(self.url.as_str());
        if !token.is_empty() {
            req = req.header("Authorization", format!("Bearer {token}"));
        }
        let response = if self.post {
            agent.run(
                req.method("POST")
                    .header("Content-Type", "application/json")
                    .body(body)?,
            )?
        } else {
            agent.run(req.method("GET").body(())?)?
        };
        let status = response.status().as_u16();
        ensure!(
            (200..600).contains(&status) && !(300..400).contains(&status),
            "DENIED"
        );
        let content_type = response
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("application/octet-stream");
        Ok((
            json!({"status":status,"contentType":content_type}),
            response.into_body().into_reader(),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_canonical_https_and_loopback_http_endpoints() {
        let endpoint = |url: &str| Endpoint::parse(&json!({"url":url, "method":"GET"}));
        assert!(endpoint("https://public.test/path").is_ok());
        assert_eq!(
            endpoint("http://localhost:8910/").unwrap().url.host_str(),
            Some("127.0.0.1")
        );
        assert!(endpoint("http://[::1]:8000/test").is_ok());
        for url in [
            "http://public.test/",
            "file:///sample.txt",
            "http://localhost.example/",
            "https://name:pw@a.test/",
            "https://a.test/path?token=secret",
            "https://a.test/#abc",
            "http://127.0.0.1:0/",
        ] {
            assert!(endpoint(url).is_err(), "{url}");
        }
        assert!(Endpoint::parse(&json!({"url":"https://a.test/", "method":"CONNECT"})).is_err());
        assert!(
            Endpoint::parse(&json!({"url":"https://a.test/", "method":"GET","headers":{}}))
                .is_err()
        );
    }
}
