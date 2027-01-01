//! A grant is not proof that an unverified document is unchanged.
//! Only the trusted extension may supply a script hint or a review decision.
use super::*;
use std::collections::BTreeSet;

// Only the saved scopes a document has not yet confirmed need review.
// A rule digest, a category policy, and broad access have distinct keys.
pub(super) fn scopes(grant: &V) -> BTreeSet<&str> {
    let mut keys = BTreeSet::new();
    if grant["mode"] == "full" || grant["localAccess"] == "global" {
        keys.insert("broad");
    }
    for (group, policy) in [("system", "metrics"), ("tasks", "list")] {
        if grant["policies"][group] == policy {
            keys.insert(group);
        }
    }
    if let Some(policies) = grant["policies"].as_object() {
        for (group, policy) in policies {
            if policy == "always" {
                keys.insert(group.as_str());
            }
        }
    }
    if let Some(rules) = grant["rules"].as_object() {
        keys.extend(
            rules
                .iter()
                .filter(|(_, r)| r["decision"] == "always")
                .map(|(k, _)| k.as_str()),
        );
    }
    keys
}

pub(super) fn fingerprint(q: &V) -> Option<&str> {
    q["scriptHash"]
        .as_str()
        .filter(|h| h.len() == 64 && h.bytes().all(|b| b.is_ascii_hexdigit()))
}

pub(super) fn clear_broad(grant: &mut V) {
    if let Some(saved) = grant["confirmedScripts"].as_object_mut() {
        saved.remove("broad");
    }
}

pub(super) fn once_only(session: &V) -> bool {
    site::session_only(&session["identity"]) || session["review"] == "fresh"
}

pub(super) fn require(session: &V, key: &str) -> Result<()> {
    ensure!(
        !session["review"]
            .as_array()
            .is_some_and(|keys| keys.iter().any(|k| k == key)),
        "IDENTITY_REVIEW_REQUIRED"
    );
    Ok(())
}

impl State {
    // Internal host operation, deliberately absent from the public SDK table.
    pub(super) fn review(&mut self, conn: &str, q: &V) -> Result<V> {
        let session = self
            .sessions
            .get_mut(conn)
            .ok_or(anyhow::anyhow!("SESSION_EXPIRED"))?;
        ensure!(
            session["sessionId"] == q["sessionId"] && session["revision"] == q["revision"],
            "REVOKED"
        );
        ensure!(
            session["review"]
                .as_array()
                .is_some_and(|keys| !keys.is_empty()),
            "DENIED"
        );
        let choice = s(&q["params"], "choice")?;
        ensure!(
            matches!(choice, "keep" | "trust" | "fresh" | "reject"),
            "INVALID_ARGUMENT"
        );
        if choice == "trust" {
            ensure!(session["identity"]["mode"] == "https", "DENIED");
            let app = s(session, "app")?.to_owned();
            let saved = self.grants.get(&app).ok_or(anyhow::anyhow!("REVOKED"))?;
            let mut grant = saved.clone();
            for key in scopes(saved) {
                grant["confirmedScripts"][key] = "origin".into();
            }
            self.save_grant(&app, grant)?;
        }
        let session = self.sessions.get_mut(conn).unwrap();
        let allow = matches!(choice, "keep" | "trust");
        if !allow {
            session["mode"] = "basic".into();
            if session["localAccess"] == "global" {
                session["localAccess"] = "sandbox".into();
            }
        }
        session["review"] = if allow { json!([]) } else { choice.into() };
        session["revision"] = id().into();
        Ok(V::Null)
    }
}
