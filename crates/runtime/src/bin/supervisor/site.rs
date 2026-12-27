//! Bind grants and private storage to a verified identity. A path is display
//! metadata and can never authorize a new payload.
use super::*;

pub(super) struct Site {
    pub key: String,
    pub identity: V,
    pub location: String,
}

fn digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn local_key(origin: &str) -> bool {
    origin.strip_prefix("sha256:").is_some_and(digest)
        || origin
            .strip_prefix("signed:")
            .and_then(|value| value.split_once(':'))
            .is_some_and(|(fingerprint, app)| {
                digest(fingerprint) && websharp::identity::valid_app_id(app)
            })
}

pub(super) fn session_only(id: &V) -> bool {
    flag(id, "hasExternalScripts") || id["mode"] == "unverified"
}

pub(super) fn stamp(grant: &mut V, identity: &V, location: &str) {
    let mut clean = identity.clone();
    if let Some(obj) = clean.as_object_mut() {
        obj.remove("contentChanged");
    }
    grant["identity"] = clean;
    if location.starts_with("file:") {
        grant["lastOrigin"] = location.into();
    }
}

impl Site {
    // Called outside the supervisor lock. Only the native host resolves files.
    pub fn resolve(q: &V) -> Result<Option<Self>> {
        let session = match s(q, "op")? {
            "session.probe" | "session.open" => true,
            "grant.policy" | "grant.approve" | "grant.localAccess" | "grant.release"
            | "grant.revoke" => false,
            _ => return Ok(None),
        };
        let requested = s(q, "origin")?;
        // A probe has no durable grant and no session. Resolve the browser's
        // current file again and require the exact identity seen by the user.
        let from_probe = q["op"] == "grant.policy" && q.get("probeLocation").is_some();
        let origin = if from_probe {
            let path = s(q, "probeLocation")?;
            ensure!(local_key(requested) && path.starts_with("file:"), "DENIED");
            path
        } else {
            requested
        };
        let mut site = Self {
            key: origin.into(),
            location: origin.into(),
            identity: V::Null,
        };
        if !session && local_key(origin) {
            return Ok(Some(site));
        }
        let url = url::Url::parse(origin).map_err(|_| anyhow::anyhow!("DENIED"))?;
        match url.scheme() {
            "https" => {
                ensure!(url.origin().ascii_serialization() == origin, "DENIED");
                site.identity = json!({"mode":"https"});
            }
            "file" => {
                ensure!(origin == url.as_str() && os::local_document(&url), "DENIED");
                let path = websharp::identity::file_url_to_path(&url)?;
                let Ok(id) = websharp::identity::inspect_local_file(&path) else {
                    ensure!(!from_probe, "REVOKED");
                    // This request cannot claim any signed or content-addressed identity.
                    site.identity = json!({"mode":"unverified"});
                    return Ok(Some(site));
                };
                site.identity = id.to_json();
                if let Some(key) = id.grant_origin() {
                    site.key = key;
                } else {
                    ensure!(q["op"] == "session.probe", "SIGNATURE_INVALID");
                }
            }
            _ => bail!("DENIED"),
        }
        ensure!(!from_probe || site.key == requested, "REVOKED");
        Ok(Some(site))
    }

    // Management can address a known identity after a file has moved. Never
    // accept a caller-supplied digest or signing key on session.open/probe.
    pub fn bind_management(&mut self, st: &State, app: &str) -> Result<()> {
        if !self.identity.is_null() {
            return Ok(());
        }
        let (id, location) = st
            .sessions
            .values()
            .find(|ss| ss["app"] == app)
            .map(|ss| (&ss["identity"], &ss["origin"]))
            .or_else(|| {
                st.grants
                    .get(app)
                    .map(|g| (&g["identity"], &g["lastOrigin"]))
            })
            .ok_or(anyhow::anyhow!("NOT_FOUND"))?;
        self.identity = id.clone();
        self.location = location.as_str().unwrap_or_default().into();
        Ok(())
    }

    // A location can suggest an old permission set for explicit review. It
    // must never select another app's storage, jobs, Full Access or global access.
    pub fn prior_key(&self, st: &State, prefix: &str) -> Option<String> {
        if self.identity["mode"] != "unverified" {
            return None;
        }
        st.grants
            .iter()
            .filter(|(key, g)| {
                key.starts_with(prefix)
                    && !flag(g, "transient")
                    && g["lastOrigin"] == self.location
                    && local_key(&key[prefix.len()..])
            })
            .max_by_key(|(_, g)| g["createdAt"].as_str())
            .map(|(k, _)| k.clone())
    }

    // Remember only restrictions across an unsigned change at a known location.
    pub fn restrictions(&mut self, st: &State, prefix: &str) -> Option<V> {
        if self.identity["mode"] != "unsigned" {
            return None;
        }
        let prior = st
            .grants
            .iter()
            .filter(|(key, g)| {
                key.starts_with(prefix)
                    && !flag(g, "transient")
                    && g["lastOrigin"] == self.location
                    && g["identity"]["mode"] == "unsigned"
            })
            .map(|(_, g)| g)
            .max_by_key(|g| g["createdAt"].as_str())?;
        self.identity["contentChanged"] = true.into();
        let mut only = json!({"origin":self.key,"mode":if prior["mode"]=="blocked"{"blocked"}else{"basic"},"createdAt":now()});
        if prior["localAccess"] == "none" {
            only["localAccess"] = "none".into();
        }
        for field in ["rules", "policies"] {
            if let Some(entries) = prior[field].as_object() {
                for (key, v) in entries {
                    if v == "deny" || v == "selected" || v["decision"] == "deny" {
                        only[field][key] = v.clone();
                    }
                }
            }
        }
        if only["mode"] != "blocked"
            && only["localAccess"] != "none"
            && only["rules"].is_null()
            && only["policies"].is_null()
        {
            return None;
        }
        stamp(&mut only, &self.identity, &self.location);
        Some(only)
    }
}
