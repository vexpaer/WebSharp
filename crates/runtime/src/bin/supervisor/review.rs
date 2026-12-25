//! A grant is not proof that an unverified document is unchanged.
//! Confirmation belongs to this connection and revision, never to page input.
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
            matches!(choice, "keep" | "fresh" | "reject"),
            "INVALID_ARGUMENT"
        );
        if choice != "keep" {
            session["mode"] = "basic".into();
            if session["localAccess"] == "global" {
                session["localAccess"] = "sandbox".into();
            }
        }
        session["review"] = if choice == "keep" {
            json!([])
        } else {
            choice.into()
        };
        session["revision"] = id().into();
        Ok(V::Null)
    }
}
