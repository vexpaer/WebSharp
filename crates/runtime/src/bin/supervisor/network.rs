//! Controllable HTTP execution on the data plane.
//! Credentials, safe headers, and streaming request bodies travel strictly on
//! ticketed data channels — never in control messages or the grants database.
use super::*;
use positron::net_policy::{
    is_forbidden_response_header, validate_request_headers, NetEndpoint, ProxyMode, RedirectMode,
    MAX_REDIRECTS,
};
use ureq::tls::{RootCerts, TlsConfig, TlsProvider};

pub struct Endpoint(pub NetEndpoint);

impl Endpoint {
    pub fn parse(p: &V) -> Result<Self> {
        Ok(Self(NetEndpoint::parse(p)?))
    }

    pub fn send(
        self,
        meta_bytes: &[u8],
        mut streamed_body: Option<&mut dyn Read>,
    ) -> Result<(V, Box<dyn Read + Send>)> {
        let fields: V = serde_json::from_slice(meta_bytes)?;
        let token = fields["bearer"].as_str().unwrap_or("");
        ensure!(
            token.len() <= 8192 && token.bytes().all(|c| c.is_ascii_graphic()),
            "INVALID_ARGUMENT"
        );
        let inline_body = fields["body"].as_str().unwrap_or("");
        let has_stream_body = fields["hasBody"] == true;
        ensure!(
            self.0.allows_body() || (inline_body.is_empty() && !has_stream_body),
            "INVALID_ARGUMENT"
        );
        let safe_headers = validate_request_headers(&fields["headers"])?;

        let proxy = match self.0.proxy {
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
            .timeout_connect(Some(Duration::from_secs(10)))
            .timeout_global(Some(Duration::from_secs(180)))
            .max_redirects(0)
            .http_status_as_error(false)
            .build()
            .new_agent();

        let mut cur_url = self.0.url.clone();
        let mut cur_method = self.0.method.clone();
        let mut inline_opt = Some(inline_body.to_owned());

        for hop in 0..=MAX_REDIRECTS {
            let mut req = ureq::http::Request::builder()
                .method(cur_method.as_str())
                .uri(cur_url.as_str());
            let mut has_content_type = false;
            let mut has_authorization = false;
            for (k, v) in &safe_headers {
                let lower = k.to_ascii_lowercase();
                if lower == "content-type" {
                    has_content_type = true;
                }
                if lower == "authorization" {
                    has_authorization = true;
                }
                req = req.header(k.as_str(), v.as_str());
            }
            if !token.is_empty() && !has_authorization {
                req = req.header("Authorization", format!("Bearer {token}"));
            }
            let response = if has_stream_body && hop == 0 {
                let reader = streamed_body
                    .take()
                    .ok_or_else(|| anyhow::anyhow!("INVALID_ARGUMENT"))?;
                if !has_content_type {
                    req = req.header("Content-Type", "application/octet-stream");
                }
                agent.run(req.body(ureq::SendBody::from_reader(reader))?)?
            } else if let Some(body) = inline_opt
                .as_ref()
                .filter(|b| !b.is_empty() || cur_method == "POST")
            {
                if cur_method == "POST" && !has_content_type {
                    req = req.header("Content-Type", "application/json");
                }
                agent.run(req.body(body.as_str())?)?
            } else {
                agent.run(req.body(ureq::SendBody::none())?)?
            };

            let status = response.status().as_u16();
            if (300..400).contains(&status) {
                ensure!(
                    self.0.redirect == RedirectMode::SameOrigin && hop < MAX_REDIRECTS,
                    "DENIED"
                );
                let loc = response
                    .headers()
                    .get("location")
                    .and_then(|v| v.to_str().ok())
                    .ok_or_else(|| anyhow::anyhow!("DENIED"))?;
                cur_url = self.0.resolve_same_origin_redirect(&cur_url, loc)?;
                if status == 303 || ((status == 301 || status == 302) && cur_method == "POST") {
                    cur_method = "GET".into();
                    inline_opt = None;
                } else if has_stream_body {
                    // Streaming request bodies cannot be replayed across 307/308 redirects.
                    bail!("DENIED");
                }
                continue;
            }
            ensure!((200..600).contains(&status), "DENIED");

            let content_type = response
                .headers()
                .get("content-type")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("application/octet-stream")
                .to_owned();
            let mut resp_headers = serde_json::Map::new();
            for (k, v) in response.headers() {
                let name = k.as_str();
                if is_forbidden_response_header(&name.to_ascii_lowercase()) {
                    continue;
                }
                if let Ok(val) = v.to_str() {
                    resp_headers.insert(name.to_owned(), val.into());
                }
            }
            let head = json!({
                "status": status,
                "contentType": content_type,
                "headers": resp_headers,
            });
            if cur_method == "HEAD" {
                return Ok((head, Box::new(std::io::empty())));
            }
            return Ok((head, Box::new(response.into_body().into_reader())));
        }
        bail!("DENIED")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_canonical_https_and_loopback_http_endpoints() {
        let endpoint = |url: &str| Endpoint::parse(&json!({"url":url, "method":"GET"}));
        assert!(endpoint("https://public.test/path").is_ok());
        assert!(endpoint("https://public.test/path?limit=10").is_ok());
        assert_eq!(
            endpoint("http://localhost:8910/").unwrap().0.url.host_str(),
            Some("127.0.0.1")
        );
        assert!(endpoint("http://[::1]:8000/test").is_ok());
        for url in [
            "http://public.test/",
            "file:///sample.txt",
            "http://localhost.example/",
            "https://name:pw@a.test/",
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
