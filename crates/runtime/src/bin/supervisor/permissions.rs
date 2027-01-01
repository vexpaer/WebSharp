//! Permission decisions for a browser profile and a verified top-level origin.
//! The extension presents decisions. Only the supervisor interprets their scope.
use super::*;
use websharp::platform::LocalAccess;

pub const STORAGE_OP: &str = "fs.storage.request";
pub const GLOBAL_ACCESS_OP: &str = "access.global.request";

static OPERATIONS: std::sync::LazyLock<std::collections::BTreeMap<&'static str, &'static V>> =
    std::sync::LazyLock::new(|| {
        websharp::REQUEST_SCHEMA["properties"]["op"]["oneOf"]
            .as_array()
            .unwrap()
            .iter()
            .map(|op| (op["const"].as_str().unwrap(), op))
            .collect()
    });

pub fn capabilities(local_access: LocalAccess) -> impl Iterator<Item = &'static str> {
    let pty = websharp::platform::process::SANDBOX_TERMINAL || local_access.is_global();
    OPERATIONS
        .keys()
        .copied()
        .filter(move |op| pty || !matches!(*op, "terminal.open" | "terminal.resize"))
}

pub fn local_access_of(session: &V) -> LocalAccess {
    session["localAccess"]
        .as_str()
        .and_then(|raw| LocalAccess::parse(raw).ok())
        .unwrap_or(LocalAccess::Sandbox)
}

pub fn category(op: &str) -> Result<&'static str> {
    OPERATIONS
        .get(op)
        .and_then(|spec| spec["x-permission"].as_str())
        .ok_or(anyhow::anyhow!("NOT_SUPPORTED"))
}

pub fn can_remember(op: &str) -> bool {
    OPERATIONS
        .get(op)
        .is_some_and(|spec| flag(spec, "x-remember"))
}

pub fn is_sensitive(op: &str) -> bool {
    op == GLOBAL_ACCESS_OP
}

pub fn is_storage_request(op: &str, p: &V) -> bool {
    if op == STORAGE_OP {
        return true;
    }
    if !op.starts_with("fs.") {
        return false;
    }
    let app_owned = |v: &V| {
        websharp::pathref::PathRef::parse(v)
            .map(|r| r.is_app_owned())
            .unwrap_or(false)
    };
    if op == "fs.move" {
        app_owned(&p["from"]) || app_owned(&p["to"])
    } else {
        app_owned(&p["ref"])
    }
}

fn requires_local_access(op: &str, group: &str) -> bool {
    if op == "fs.select" {
        return false;
    }
    matches!(group, "files" | "monitor" | "programs" | "terminal") || op == "artifact.ensure"
}

// The process and its lifetime are approved together in a single panel.
// A persistent launch is subject to both the launch and background switches.
pub fn background(op: &str, p: &V) -> bool {
    jobs::Launch::plan(op, p).is_some_and(|plan| plan.params["lifetime"] == "persistent")
}

// Job streams belong to the capability that launched the job. Access from
// another session additionally depends on permission to manage older tasks.
#[derive(Clone, Copy)]
pub struct Scope {
    pub group: &'static str,
    pub prior: bool,
    background: bool,
}

impl Scope {
    pub const FILES: Self = Self {
        group: "files",
        prior: false,
        background: false,
    };
    pub const MONITOR: Self = Self {
        group: "monitor",
        ..Self::FILES
    };
    pub const NETWORK: Self = Self {
        group: "network",
        ..Self::FILES
    };
    pub fn job(job: &jobs::Job, session: &V) -> Self {
        Self {
            group: job.permission,
            background: job.info["lifetime"] == "persistent",
            prior: job.access_revoked || job.owner != session["sessionId"],
        }
    }
    pub fn affected(self, group: &str) -> bool {
        self.group == group
            || (group == "localAccess"
                && matches!(self.group, "files" | "monitor" | "programs" | "terminal"))
            || (self.group == "monitor" && group == "files")
            || (self.prior && group == "tasks")
            || (self.background && group == "background")
    }
}

// Presentation and pagination never change the resource or its authority.
fn rule_key(op: &str, p: &V) -> String {
    use sha2::{Digest, Sha256};
    let mut scope = json!([op, p]);
    let ignored = match op {
        "terminal.open" => &["cols", "rows"][..],
        "fs.list" | "job.list" | "service.list" => &["limit", "cursor"][..],
        _ => &[],
    };
    if let Some(fields) = scope[1].as_object_mut() {
        for &key in ignored {
            fields.remove(key);
        }
    }
    format!("{:x}", Sha256::digest(scope.to_string()))
}

fn global_access_rule_key() -> String {
    rule_key(GLOBAL_ACCESS_OP, &json!({}))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GrantSource {
    Full,
    Remembered,
    Policy,
    Implicit,
    Once,
}

impl GrantSource {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Full => "full",
            Self::Remembered => "remembered",
            Self::Policy => "policy",
            Self::Implicit => "implicit",
            Self::Once => "once",
        }
    }
}

fn remembered_access(grant: &V, op: &str, p: &V) -> Result<Option<(String, GrantSource)>> {
    let rules = &grant["rules"];
    let key = rule_key(op, p);
    let rule = &rules[&key];
    ensure!(rule["decision"] != "deny", "DENIED");
    let group = category(op)?;
    let policy = &grant["policies"][group];
    if (policy == "always" && (!background(op, p) || grant["policies"]["background"] == "always"))
        || (policy == "metrics" && op == "system.snapshot")
        || (policy == "list" && matches!(op, "job.list" | "service.list"))
    {
        return Ok(Some((group.to_owned(), GrantSource::Policy)));
    }
    Ok((rule["decision"] == "always"
        && can_remember(op)
        && (!background(op, p) || flag(rule, "background")))
    .then_some((key, GrantSource::Remembered)))
}

#[derive(Clone, Copy)]
enum GrantChange<'a> {
    Dashboard { group: &'a str },
    Prompt { participant: &'a str },
}

fn new_grant(origin: &str, mode: &str) -> V {
    json!({"origin":origin,"mode":mode,"localAccess":LocalAccess::Sandbox.as_str(),"createdAt":now()})
}

impl State {
    fn allow(&mut self, conn: &str, files: Vec<File>, source: GrantSource) -> Result<Vec<File>> {
        self.last_grant_source.insert(conn.to_owned(), source);
        Ok(files)
    }

    pub fn close(&mut self, conn: &str) {
        self.selections.remove(conn);
        self.session_tokens.remove(conn);
        self.last_grant_source.remove(conn);
        self.data.handles.close_conn(conn);
        self.revoke_streams(conn, |_| true);
        self.cursors.retain(|_, x| x.owner != conn);
        if let Some(v) = self.sessions.remove(conn) {
            if let Some(app) = v["app"].as_str() {
                if self.grants.get(app).is_some_and(|g| flag(g, "transient"))
                    && !self.sessions.values().any(|other| other["app"] == app)
                {
                    self.grants.remove(app);
                }
            }
            for key in &self.running {
                if let Some(j) = self
                    .jobs
                    .get_mut(key)
                    .filter(|j| j.owner == v["sessionId"] && j.info["lifetime"] == "session")
                {
                    let _ = j.stop(true);
                }
            }
        }
    }
    fn disconnect_app(&mut self, app: &str) {
        let keys: Vec<_> = self
            .sessions
            .iter()
            .filter(|(_, v)| v["app"] == app || v["prior"] == app)
            .map(|(k, _)| k.clone())
            .collect();
        for k in keys {
            self.close(&k)
        }
    }
    fn revoke(&mut self, app: &str, stop: bool) -> Result<()> {
        self.db.execute("DELETE FROM grants WHERE app=?", [app])?;
        self.grants.remove(app);
        self.disconnect_app(app);
        if stop {
            for job in self
                .jobs
                .values_mut()
                .filter(|j| j.app == app && j.info["endedAt"].is_null())
            {
                job.stop(true)?;
            }
        }
        Ok(())
    }

    pub fn is_storage_granted(&self, conn: &str) -> bool {
        let Some(session) = self.sessions.get(conn) else {
            return false;
        };
        let local_access = local_access_of(session);
        if local_access.is_none() || session["review"] == "reject" {
            return false;
        }
        if session["mode"] == "full" {
            return review::require(session, "broad").is_ok();
        }
        let Ok(app) = s(session, "app") else {
            return false;
        };
        let grant = self.grants.get(app).unwrap_or(&V::Null);
        let prior = session["prior"]
            .as_str()
            .and_then(|k| self.grants.get(k))
            .unwrap_or(&V::Null);
        let files_restricted =
            |g: &V| matches!(g["policies"]["files"].as_str(), Some("deny" | "selected"));
        if files_restricted(grant) || files_restricted(prior) {
            return false;
        }
        if local_access.is_global() {
            return review::require(session, "broad").is_ok();
        }
        if flag(session, "storageGranted") {
            return true;
        }
        let limited = review::once_only(session);
        let empty = json!({});
        let saved = if !limited {
            remembered_access(grant, STORAGE_OP, &empty).ok().flatten()
        } else if session["review"] != "fresh" && !prior.is_null() {
            remembered_access(prior, STORAGE_OP, &empty).ok().flatten()
        } else {
            None
        };
        saved.is_some_and(|(key, _)| review::require(session, &key).is_ok())
    }

    pub fn manage_site(
        &mut self,
        conn: &str,
        prefix: &str,
        q: &V,
        mut site: site::Site,
    ) -> Result<V> {
        let op = s(q, "op")?;
        let p = &q["params"];
        let app = format!("{prefix}{}", site.key);
        site.bind_management(self, &app)?;
        let limited = site::session_only(&site.identity);
        match op {
            "grant.revoke" => {
                self.revoke(&app, flag(p, "stop"))?;
                return Ok(V::Null);
            }
            "grant.release" => return self.release_item(&app, p),
            "grant.policy" => {
                if limited {
                    ensure!(
                        matches!(s(p, "policy")?, "ask" | "deny" | "selected"),
                        "DENIED"
                    )
                }
                return self.set_policy(&app, &site.key, &site.identity, &site.location, p);
            }
            "grant.localAccess" | "grant.approve" => {
                let mut grant = self
                    .grants
                    .get(&app)
                    .cloned()
                    .unwrap_or_else(|| new_grant(&site.key, "basic"));
                if op == "grant.localAccess" {
                    ensure!(
                        p.as_object().is_some_and(|fields| {
                            fields.contains_key("localAccess")
                                && fields
                                    .keys()
                                    .all(|k| matches!(k.as_str(), "localAccess" | "stop"))
                        }),
                        "INVALID_ARGUMENT"
                    );
                    let next = LocalAccess::parse(s(p, "localAccess")?)?;
                    ensure!(
                        grant["mode"] != "blocked" && (!limited || !next.is_global()),
                        "DENIED"
                    );
                    if let Some(rules) = grant["rules"].as_object_mut() {
                        match next {
                            LocalAccess::None => {
                                rules.retain(|_, r| {
                                    !(r["decision"] == "always"
                                        && matches!(
                                            r["category"].as_str(),
                                            Some("files" | "monitor" | "localAccess")
                                        ))
                                });
                            }
                            LocalAccess::Sandbox => {
                                rules.remove(&global_access_rule_key());
                            }
                            LocalAccess::Global => {
                                rules.remove(&global_access_rule_key());
                            }
                        }
                    }
                    if grant["localAccess"] != next.as_str() {
                        review::clear_broad(&mut grant);
                    }
                    grant["localAccess"] = next.as_str().into();
                    site::stamp(&mut grant, &site.identity, &site.location);
                    self.save_grant(&app, grant.clone())?;
                    self.disconnect_app(&app);
                    if next.is_none() {
                        let stop = flag(p, "stop");
                        for job in self.jobs.values_mut().filter(|j| j.app == app) {
                            job.access_revoked = true;
                            if stop && job.active() {
                                job.stop(true)?;
                            }
                        }
                    }
                    return Ok(grant);
                } else {
                    ensure!(
                        p.as_object().is_some_and(|fields| {
                            fields
                                .keys()
                                .all(|k| matches!(k.as_str(), "mode" | "resetCategories"))
                        }),
                        "INVALID_ARGUMENT"
                    );
                    let mode = s(p, "mode")?;
                    ensure!(
                        matches!(mode, "basic" | "full" | "blocked"),
                        "INVALID_ARGUMENT"
                    );
                    ensure!(!limited || mode != "full", "DENIED");
                    if mode == "basic" && flag(p, "resetCategories") {
                        grant["policies"] = json!({});
                    }
                    if mode == "blocked" {
                        grant = new_grant(&site.key, mode);
                        grant["localAccess"] = LocalAccess::None.as_str().into();
                    }
                    if grant["mode"] != mode {
                        review::clear_broad(&mut grant);
                    }
                    grant["mode"] = mode.into();
                    site::stamp(&mut grant, &site.identity, &site.location);
                    self.save_grant(&app, grant.clone())?;
                    self.disconnect_app(&app);
                    return Ok(grant);
                }
            }
            "session.probe" | "session.open" => {}
            _ => bail!("NOT_SUPPORTED"),
        }
        let probe = op == "session.probe";
        if !probe {
            ensure!(!s(q, "doc")?.is_empty(), "DENIED");
            ensure!(!self.sessions.contains_key(conn), "CONFLICT");
        }
        let carried = if self.grants.contains_key(&app) {
            None
        } else {
            site.restrictions(self, prefix)
        };
        let grant = self
            .grants
            .get(&app)
            .or(carried.as_ref())
            .unwrap_or(&V::Null);
        let prior_key = site.prior_key(self, prefix);
        let prior = prior_key
            .as_ref()
            .and_then(|key| self.grants.get(key))
            .unwrap_or(&V::Null);
        let https = site.identity["mode"] == "https";
        let fingerprint = review::fingerprint(q).filter(|_| https);
        let mut review = review::scopes(if https { grant } else { prior });
        if https {
            review.retain(|key| {
                let saved = grant["confirmedScripts"][*key].as_str();
                saved != Some("origin") && (saved.is_none() || saved != fingerprint)
            });
        }
        let mode = match grant["mode"].as_str() {
            _ if prior["mode"] == "blocked" => "blocked",
            Some("blocked") => "blocked",
            Some("full") if !limited => "full",
            _ => "basic",
        };
        let local_access = if mode == "blocked" || prior["localAccess"] == "none" {
            LocalAccess::None
        } else {
            match grant["localAccess"].as_str() {
                Some("none") => LocalAccess::None,
                Some("global") if !limited => LocalAccess::Global,
                _ => LocalAccess::Sandbox,
            }
        };
        if probe {
            let mut result = json!({
                "available":true,"mode":mode,"localAccess":local_access.as_str(),
                "protocolVersion": protocol_version(),"runtimeVersion": env!("CARGO_PKG_VERSION"),
                "platform":std::env::consts::OS,"identity":site.identity,"grantOrigin":site.key,
                "capabilities":capabilities(local_access).collect::<Vec<_>>()
            });
            let reason = if site.identity["mode"] == "invalid_signature" {
                Some("SIGNATURE_INVALID")
            } else if mode == "blocked" {
                Some("DENIED")
            } else {
                None
            };
            if let Some(code) = reason {
                result["available"] = false.into();
                result["reason"] = code.into();
            }
            return Ok(result);
        }
        ensure!(mode != "blocked", "DENIED");
        let session_id = id();
        self.sessions.insert(conn.into(),json!({
            "app":app,"origin":site.location,"grantOrigin":site.key,"identity":site.identity,
            "mode":mode,"localAccess":local_access.as_str(),"storageGranted":false,
            "scriptHash":fingerprint,"review":review,"prior":prior_key,"doc":q["doc"],"sessionId":session_id,"revision":id(),
        }));
        // A changed document still obeys restrictions, but opening it is not
        // a decision. Keep the overlay only until the last connection closes.
        if let Some(mut restrictions) = carried {
            restrictions["transient"] = true.into();
            self.grants.insert(app.clone(), restrictions);
        }
        Ok(session_id.into())
    }

    fn basic_grant(&self, app: &str, origin: &str) -> Result<V> {
        if let Some(g) = self.grants.get(app) {
            ensure!(g["mode"] == "basic", "DENIED");
            return Ok(g.clone());
        }
        Ok(new_grant(origin, "basic"))
    }

    pub(super) fn save_grant(&mut self, app: &str, mut grant: V) -> Result<()> {
        if let Some(fields) = grant.as_object_mut() {
            fields.remove("transient");
        }
        self.db.execute(
            "INSERT OR REPLACE INTO grants(app,data) VALUES(?,?)",
            params![app, grant.to_string()],
        )?;
        self.grants.insert(app.to_owned(), grant);
        Ok(())
    }

    // A dashboard update has no originating document. A prompt identifies
    // exactly one participant. Neither can confirm grants for another page.
    fn update_grant(&mut self, app: &str, grant: V, change: GrantChange<'_>) -> Result<()> {
        let before = review::scopes(self.grants.get(app).unwrap_or(&V::Null));
        let after = review::scopes(&grant);
        let added: Vec<V> = after.difference(&before).map(|k| json!(k)).collect();
        let removed: std::collections::BTreeSet<String> =
            before.difference(&after).map(|k| (*k).to_owned()).collect();
        let mut grant = grant;
        if let Some(saved) = grant["confirmedScripts"].as_object_mut() {
            for key in &removed {
                saved.remove(key);
            }
            if let GrantChange::Dashboard { group } = change {
                saved.remove(group);
            }
        }
        if let GrantChange::Prompt { participant } = change {
            if let Some(hash) = review::fingerprint(&self.sessions[participant]) {
                for key in &added {
                    grant["confirmedScripts"][key.as_str().unwrap()] = hash.into();
                }
            }
        }
        self.save_grant(app, grant)?;
        let mut reset = Vec::new();
        for (conn, session) in &mut self.sessions {
            if session["app"] != app && session["prior"] != app {
                continue;
            }
            match change {
                GrantChange::Prompt { participant } if participant == conn => continue,
                GrantChange::Prompt { .. } => session["revision"] = id().into(),
                GrantChange::Dashboard { group } => {
                    if group == "files" {
                        session["storageGranted"] = false.into();
                    }
                    reset.push((conn.clone(), group));
                }
            }
            if session["identity"]["mode"] != "https" && session["prior"] != app {
                continue;
            }
            // A page that refused or started fresh keeps that decision.
            if let Some(pending) = session["review"].as_array_mut() {
                pending.retain(|key| !key.as_str().is_some_and(|s| removed.contains(s)));
                pending.extend_from_slice(&added);
            }
        }
        for (conn, group) in reset {
            if group == "files" {
                self.selections.remove(&conn);
            }
            self.invalidate(&conn, group);
        }
        Ok(())
    }

    // Invalidate old dialogs, unclaimed tickets and active streams. The
    // document and unrelated capabilities keep working without a reload.
    fn invalidate(&mut self, conn: &str, group: &str) {
        let session = self.sessions.get_mut(conn).unwrap();
        session["revision"] = id().into();
        self.revoke_streams(conn, |scope| scope.affected(group));
        if group == "files" {
            self.cursors.retain(|_, c| c.owner != conn);
        }
    }

    pub fn release_item(&mut self, app: &str, p: &V) -> Result<V> {
        let key = s(p, "id")?;
        let conn = self
            .selections
            .iter()
            .find(|(conn, items)| {
                self.sessions.get(*conn).is_some_and(|ss| ss["app"] == app)
                    && items.iter().any(|item| item.id == key)
            })
            .map(|(conn, _)| conn.clone())
            .ok_or(anyhow::anyhow!("NOT_FOUND"))?;
        self.selections
            .get_mut(&conn)
            .unwrap()
            .retain(|item| item.id != key);
        self.invalidate(&conn, "files");
        Ok(V::Null)
    }

    pub fn set_policy(
        &mut self,
        app: &str,
        grant_origin: &str,
        identity: &V,
        page_origin: &str,
        p: &V,
    ) -> Result<V> {
        let group = s(p, "category")?;
        let policy = s(p, "policy")?;
        ensure!(
            matches!(
                group,
                "files"
                    | "monitor"
                    | "network"
                    | "background"
                    | "system"
                    | "terminal"
                    | "programs"
                    | "tasks"
            ),
            "INVALID_ARGUMENT"
        );
        ensure!(
            matches!(policy, "ask" | "deny" | "always")
                || matches!(
                    (group, policy),
                    ("files", "selected") | ("system", "metrics") | ("tasks", "list")
                ),
            "INVALID_ARGUMENT"
        );
        // Split a site-wide mode only on an explicit edit from that mode.
        // Never turn a stale category click into a site-wide grant.
        let mut next = self
            .grants
            .get(app)
            .cloned()
            .unwrap_or_else(|| new_grant(grant_origin, "basic"));
        let expected = p["fromMode"].as_str().unwrap_or("basic");
        ensure!(next["mode"] == expected, "REVOKED");
        let split = expected != "basic";
        if split {
            let tier = match expected {
                "full" if !site::session_only(identity) => "always",
                "blocked" => "deny",
                _ => bail!("DENIED"),
            };
            next["mode"] = "basic".into();
            next["policies"] = json!({});
            for key in [
                "files",
                "monitor",
                "terminal",
                "programs",
                "background",
                "network",
                "system",
                "tasks",
            ] {
                next["policies"][key] = tier.into();
            }
            if let Some(rules) = next["rules"].as_object_mut() {
                rules.retain(|_, rule| rule["category"] == "localAccess");
            }
        }
        site::stamp(&mut next, identity, page_origin);
        // Check under the supervisor lock. A dashboard snapshot can be stale or paginated.
        let stop_background = group == "background" && policy == "deny";
        let active_background = |job: &jobs::Job| {
            job.app == app && job.info["lifetime"] == "persistent" && job.active()
        };
        if stop_background && !flag(p, "stop") {
            ensure!(!self.jobs.values().any(active_background), "CONFLICT");
        }
        // Changing a category replaces its saved exceptions. Re-enabling
        // therefore never resurrects an old Allow decision.
        if let Some(rules) = next["rules"].as_object_mut() {
            rules.retain(|_, r| {
                r["category"] != group
                    && !(group == "background" && flag(r, "background"))
                    && !(group == "files" && r["category"] == "monitor")
            });
        }
        next["policies"][group] = policy.into();
        if self.grants.get(app) == Some(&next) && !stop_background {
            return Ok(V::Null);
        }
        self.update_grant(app, next, GrantChange::Dashboard { group })?;
        if split {
            self.disconnect_app(app);
        }
        if policy == "deny" && matches!(group, "programs" | "terminal") {
            for job in self
                .jobs
                .values_mut()
                .filter(|j| j.app == app && j.permission == group)
            {
                // Keep the owner for session lifetime cleanup. Re-enabling the
                // switch cannot silently restore control over a running job.
                job.access_revoked = true;
            }
        }
        if stop_background {
            for job in self.jobs.values_mut().filter(|job| active_background(job)) {
                job.stop(true)?;
            }
        }
        if split {
            return Ok(json!({"origin":grant_origin}));
        }
        Ok(V::Null)
    }

    fn authorize_app_storage(&mut self, conn: &str, q: &V) -> Result<GrantSource> {
        let session = &self.sessions[conn];
        let local_access = local_access_of(session);
        ensure!(!local_access.is_none(), "DENIED");
        let app = s(session, "app")?.to_owned();
        let limited = review::once_only(session);
        let grant = self.grants.get(&app).unwrap_or(&V::Null);
        let prior = session["prior"]
            .as_str()
            .and_then(|k| self.grants.get(k))
            .unwrap_or(&V::Null);
        ensure!(
            grant["policies"]["files"] != "selected" && prior["policies"]["files"] != "selected",
            "DENIED"
        );
        if local_access.is_global() {
            return Ok(GrantSource::Policy);
        }
        if flag(session, "storageGranted") {
            return Ok(GrantSource::Implicit);
        }
        let empty = json!({});
        let current = remembered_access(grant, STORAGE_OP, &empty)?;
        let previous = if prior.is_null() {
            None
        } else {
            remembered_access(prior, STORAGE_OP, &empty)?
        };
        let saved = if !limited {
            current
        } else if session["review"] != "fresh" {
            previous
        } else {
            None
        };
        if let Some((key, source)) = saved {
            review::require(session, &key)?;
            self.sessions.get_mut(conn).unwrap()["storageGranted"] = true.into();
            return Ok(source);
        }
        let decision = q["decision"].as_str().unwrap_or("");
        if decision == "once" {
            self.sessions.get_mut(conn).unwrap()["storageGranted"] = true.into();
            return Ok(GrantSource::Once);
        }
        ensure!(
            decision == "deny" || (decision == "always" && !limited),
            "PERMISSION_REQUIRED"
        );
        self.remember_storage_decision(conn, decision)?;
        ensure!(decision == "always", "DENIED");
        self.sessions.get_mut(conn).unwrap()["storageGranted"] = true.into();
        Ok(GrantSource::Remembered)
    }

    fn remember_storage_decision(&mut self, conn: &str, decision: &str) -> Result<()> {
        let normalized = json!({
            "op": STORAGE_OP,
            "params": {},
            "decision": decision,
        });
        self.remember_decision(conn, &normalized)
    }

    pub fn authorize(&mut self, conn: &str, q: &V) -> Result<Vec<File>> {
        let session = self
            .sessions
            .get(conn)
            .ok_or(anyhow::anyhow!("SESSION_EXPIRED"))?;
        ensure!(session["sessionId"] == q["sessionId"], "SESSION_EXPIRED");
        let op = s(q, "op")?;
        let group = category(op)?;
        let p = &q["params"];
        if group == "session" {
            return Ok(Vec::new());
        }
        ensure!(session["review"] != "reject", "DENIED");
        let local_access = local_access_of(session);
        if local_access.is_global() || session["mode"] == "full" {
            review::require(session, "broad")?;
        }
        if !q["decision"].is_null() {
            ensure!(q["revision"] == session["revision"], "REVOKED");
        }
        let limited = review::once_only(session);
        let app = s(session, "app")?.to_owned();
        let grant = self.grants.get(&app).cloned().unwrap_or(V::Null);
        let prior = session["prior"]
            .as_str()
            .and_then(|k| self.grants.get(k))
            .cloned()
            .unwrap_or(V::Null);

        // Sensitive request to upgrade from sandbox -> global (unsandboxed) local access.
        if op == GLOBAL_ACCESS_OP {
            ensure!(
                p.as_object().is_some_and(|obj| obj.is_empty()),
                "INVALID_ARGUMENT"
            );
            if local_access.is_global() {
                return self.allow(conn, Vec::new(), GrantSource::Implicit);
            }
            ensure!(
                !local_access.is_none()
                    && prior["mode"] != "blocked"
                    && !site::session_only(&self.sessions[conn]["identity"]),
                "DENIED"
            );
            let gkey = global_access_rule_key();
            ensure!(
                grant["rules"][&gkey]["decision"] != "deny"
                    && prior["rules"][&gkey]["decision"] != "deny",
                "DENIED"
            );
            let decision = q["decision"].as_str().unwrap_or("");
            if decision == "once" {
                let ss = self.sessions.get_mut(conn).unwrap();
                ss["localAccess"] = LocalAccess::Global.as_str().into();
                ss["revision"] = id().into();
                return self.allow(conn, Vec::new(), GrantSource::Once);
            }
            ensure!(
                decision == "deny" || (decision == "always" && !limited),
                "PERMISSION_REQUIRED"
            );
            if decision == "deny" {
                self.remember_decision(conn, q)?;
                bail!("DENIED");
            }
            let grant_origin = s(&self.sessions[conn], "grantOrigin")?.to_owned();
            let page_origin = s(&self.sessions[conn], "origin")?.to_owned();
            let identity = self.sessions[conn]["identity"].clone();
            let mut next = self
                .grants
                .get(&app)
                .cloned()
                .unwrap_or_else(|| new_grant(&grant_origin, "basic"));
            if let Some(rules) = next["rules"].as_object_mut() {
                rules.remove(&gkey);
            }
            review::clear_broad(&mut next);
            next["localAccess"] = LocalAccess::Global.as_str().into();
            site::stamp(&mut next, &identity, &page_origin);
            if let Some(id_obj) = self
                .sessions
                .get_mut(conn)
                .and_then(|v| v["identity"].as_object_mut())
            {
                id_obj.remove("contentChanged");
            }
            self.update_grant(&app, next, GrantChange::Prompt { participant: conn })?;
            let ss = self.sessions.get_mut(conn).unwrap();
            ss["localAccess"] = LocalAccess::Global.as_str().into();
            return self.allow(conn, Vec::new(), GrantSource::Remembered);
        }

        // Directory/file selection is implicit authorization via the native OS picker.
        // Selecting a directory from "none" directly transitions the site into "sandbox".
        if op == "fs.select" {
            selection::action(p)?;
            ensure!(
                prior["mode"] != "blocked"
                    && prior["policies"]["files"] != "deny"
                    && grant["policies"]["files"] != "deny",
                "DENIED"
            );
            return self.allow(conn, Vec::new(), GrantSource::Implicit);
        }

        // Unified local boundary: "none" (禁止访问) blocks all file I/O, monitoring,
        // artifact writes, and local program/terminal launches — even in mode: "full".
        if local_access.is_none() && requires_local_access(op, group) {
            bail!("DENIED");
        }

        // Resolve the authority of every path before any policy or full-access shortcut.
        use websharp::pathref::{PathRef, PathRoot};
        let sandboxed = local_access.is_sandboxed();
        type ValidatedPath = (PathRef, Option<usize>);
        let validate_ref = |value: &V| -> Result<ValidatedPath> {
            let reference = PathRef::parse(value)?;
            let idx = match &reference.root {
                PathRoot::Host if sandboxed => bail!("SANDBOX_RESTRICTED"),
                PathRoot::Selection(id) => Some(
                    self.selections
                        .get(conn)
                        .and_then(|items| items.iter().position(|item| item.id == *id))
                        .ok_or(anyhow::anyhow!("DENIED"))?,
                ),
                _ => None,
            };
            Ok((reference, idx))
        };
        let mut move_refs: Option<(ValidatedPath, ValidatedPath)> = None;
        let file = match op {
            STORAGE_OP => {
                ensure!(
                    p.as_object().is_some_and(|obj| obj.is_empty()),
                    "INVALID_ARGUMENT"
                );
                None
            }
            "fs.move" => {
                let from = validate_ref(&p["from"])?;
                let to = validate_ref(&p["to"])?;
                move_refs = Some((from, to));
                None
            }
            "fs.readAt" | "fs.writeAt" | "fs.close" => None,
            _ if op.starts_with("fs.") => Some(validate_ref(&p["ref"])?),
            _ => None,
        };
        if let Some(launch) = jobs::Launch::plan(op, p) {
            launch.validate(p, sandboxed)?;
            for field in ["executable", "cwd"] {
                let value = &launch.params[field];
                if value.is_object() {
                    let (r, _) = validate_ref(value)?;
                    if r.is_app_owned() && sandboxed && !self.is_storage_granted(conn) {
                        bail!("DENIED");
                    }
                }
            }
        }
        if self.sessions[conn]["mode"] == "full" {
            return self.allow(conn, Vec::new(), GrantSource::Full);
        }
        ensure!(
            prior["mode"] != "blocked" && prior["policies"][group] != "deny",
            "DENIED"
        );
        if group == "monitor" {
            ensure!(
                !matches!(
                    prior["policies"]["files"].as_str(),
                    Some("deny" | "selected")
                ),
                "DENIED"
            );
        }
        if background(op, p) {
            ensure!(prior["policies"]["background"] != "deny", "DENIED");
        }
        let policies = &grant["policies"];
        if group == "tasks" && !matches!(op, "job.list" | "service.list" | "job.forget") {
            if let Some(j) = p["id"]
                .as_str()
                .and_then(|id| self.jobs.get(id))
                .filter(|j| j.app == app)
            {
                let scope = Scope::job(j, &self.sessions[conn]);
                ensure!(policies[scope.group] != "deny", "DENIED");
                if !scope.prior {
                    return self.allow(conn, Vec::new(), GrantSource::Implicit);
                }
            }
        }
        let policy = &policies[group];
        ensure!(policy != "deny", "DENIED");
        if group == "monitor" {
            ensure!(
                policies["files"] != "deny" && policies["files"] != "selected",
                "DENIED"
            );
            if file.as_ref().is_some_and(|(r, _)| r.is_app_owned())
                && !self.is_storage_granted(conn)
            {
                bail!("DENIED");
            }
        }
        if background(op, p) {
            ensure!(policies["background"] != "deny", "DENIED");
        }
        // Global content-addressed artifact already verified on disk needs zero network I/O.
        if op == "artifact.ensure" {
            if let Some(sha) = p["sha256"].as_str() {
                let lower = sha.to_ascii_lowercase();
                if websharp::artifact::is_cached(&home(), &lower) {
                    return self.allow(conn, Vec::new(), GrantSource::Implicit);
                }
            }
        }
        if matches!(op, "fs.readAt" | "fs.writeAt" | "fs.close") {
            ensure!(self.data.handles.owns(conn, s(p, "handleId")?), "DENIED");
            return self.allow(conn, Vec::new(), GrantSource::Implicit);
        }
        if group == "files" {
            if op == STORAGE_OP {
                let src = self.authorize_app_storage(conn, q)?;
                return self.allow(conn, Vec::new(), src);
            }
            if let Some(((from_ref, from_sel), (to_ref, to_sel))) = move_refs {
                if from_ref.is_read_only() || to_ref.is_read_only() {
                    bail!("ACCESS_DENIED");
                }
                if from_ref.is_app_owned() && to_ref.is_app_owned() {
                    let src = self.authorize_app_storage(conn, q)?;
                    return self.allow(conn, Vec::new(), src);
                }
                if from_ref.is_app_owned() || to_ref.is_app_owned() {
                    let _ = self.authorize_app_storage(conn, q)?;
                }
                if local_access.is_global()
                    && policy != "selected"
                    && prior["policies"]["files"] != "selected"
                {
                    return self.allow(conn, Vec::new(), GrantSource::Policy);
                }
                let mut pins = Vec::new();
                let from_covered = if from_ref.is_app_owned() {
                    true
                } else if let Some(idx) = from_sel {
                    let item = &self.selections[conn][idx];
                    let path = item.resolve_rel(&from_ref.path)?;
                    match item.cover_path("fs.move.from", p, &path)? {
                        Some(h) => {
                            pins.extend(h);
                            true
                        }
                        None => false,
                    }
                } else {
                    false
                };
                let to_covered = if to_ref.is_app_owned() {
                    true
                } else if let Some(idx) = to_sel {
                    let item = &self.selections[conn][idx];
                    let path = item.resolve_rel(&to_ref.path)?;
                    match item.cover_path("fs.move.to", p, &path)? {
                        Some(h) => {
                            pins.extend(h);
                            true
                        }
                        None => false,
                    }
                } else {
                    false
                };
                if from_covered && to_covered {
                    return self.allow(conn, pins, GrantSource::Implicit);
                }
                ensure!(
                    policy != "selected" && prior["policies"]["files"] != "selected",
                    "DENIED"
                );
            } else if let Some((reference, sel_idx)) = file {
                if reference.is_app_owned() {
                    let src = self.authorize_app_storage(conn, q)?;
                    return self.allow(conn, Vec::new(), src);
                }
                if reference.is_read_only() {
                    let writing = matches!(op, "fs.write.open" | "fs.mkdir" | "fs.remove")
                        || (op == "fs.open" && p["mode"] != "read");
                    ensure!(!writing, "ACCESS_DENIED");
                    return self.allow(conn, Vec::new(), GrantSource::Implicit);
                }
                if let Some(idx) = sel_idx {
                    let item = &self.selections[conn][idx];
                    let path = item.resolve_rel(&reference.path)?;
                    if let Some(handles) = item.cover_path(op, p, &path)? {
                        return self.allow(conn, handles, GrantSource::Implicit);
                    }
                }
                ensure!(
                    policy != "selected" && prior["policies"]["files"] != "selected",
                    "DENIED"
                );
                if local_access.is_global() {
                    return self.allow(conn, Vec::new(), GrantSource::Policy);
                }
            } else {
                ensure!(
                    policy != "selected" && prior["policies"]["files"] != "selected",
                    "DENIED"
                );
            }
        }
        let current = remembered_access(&grant, op, p)?;
        let previous = if prior.is_null() {
            None
        } else {
            remembered_access(&prior, op, p)?
        };
        let saved = if !limited {
            current
        } else if self.sessions[conn]["review"] != "fresh" {
            previous
        } else {
            None
        };
        if let Some((key, source)) = saved {
            review::require(&self.sessions[conn], &key)?;
            if background(op, p) && policies["background"] == "always" {
                review::require(&self.sessions[conn], "background")?;
            }
            return self.allow(conn, Vec::new(), source);
        }
        let decision = q["decision"].as_str().unwrap_or("");
        if decision == "once" {
            return self.allow(conn, Vec::new(), GrantSource::Once);
        }
        ensure!(
            decision == "deny" || (decision == "always" && !limited && can_remember(op)),
            "PERMISSION_REQUIRED"
        );
        self.remember_decision(conn, q)?;
        ensure!(decision == "always", "DENIED");
        self.allow(conn, Vec::new(), GrantSource::Remembered)
    }

    fn remember_decision(&mut self, conn: &str, q: &V) -> Result<()> {
        let session = &self.sessions[conn];
        let app = s(session, "app")?.to_owned();
        let mut next = self.basic_grant(&app, s(session, "grantOrigin")?)?;
        site::stamp(&mut next, &session["identity"], s(session, "origin")?);
        if q["decision"] == "always" {
            if let Some(id) = self
                .sessions
                .get_mut(conn)
                .and_then(|v| v["identity"].as_object_mut())
            {
                id.remove("contentChanged");
            }
        }
        let op = s(q, "op")?;
        let p = &q["params"];
        let mut rule =
            json!({"op":op,"category":category(op)?,"decision":q["decision"],"at":now()});
        if background(op, p) {
            rule["background"] = true.into();
        }
        if op == "network.open" || op == "artifact.ensure" {
            rule["destination"] = url::Url::parse(s(p, "url")?)?
                .origin()
                .ascii_serialization()
                .into();
            rule["method"] = if op == "artifact.ensure" {
                "GET".into()
            } else {
                p["method"].clone()
            };
        }
        next["rules"][rule_key(op, p)] = rule;
        ensure!(
            next["rules"]
                .as_object()
                .is_some_and(|rules| rules.len() <= 256),
            "RESOURCE_EXHAUSTED"
        );
        self.update_grant(&app, next, GrantChange::Prompt { participant: conn })
    }

    pub fn accept_selection(&mut self, conn: &str, q: &V, item: selection::Selection) -> Result<V> {
        // The native dialog ran without the supervisor lock. A revoke while
        // it was open must cancel delivery, including the selected path.
        self.authorize(conn, q)?;
        let path = item.path.clone();
        let selection_id = item.id.clone();
        if let Some(items) = self.selections.get(conn) {
            ensure!(
                items.len() < 64 || items.iter().any(|x| x.path == path),
                "RESOURCE_EXHAUSTED"
            );
        }
        // Picking a directory/file from "none" (禁止访问) automatically enters "sandbox"!
        if local_access_of(&self.sessions[conn]).is_none() {
            let app = s(&self.sessions[conn], "app")?.to_owned();
            let grant_origin = s(&self.sessions[conn], "grantOrigin")?.to_owned();
            let page_origin = s(&self.sessions[conn], "origin")?.to_owned();
            let identity = self.sessions[conn]["identity"].clone();
            self.sessions.get_mut(conn).unwrap()["localAccess"] =
                LocalAccess::Sandbox.as_str().into();
            if let Some(existing) = self.grants.get(&app).cloned() {
                if existing["localAccess"] == "none" {
                    let mut next = existing;
                    next["localAccess"] = LocalAccess::Sandbox.as_str().into();
                    site::stamp(&mut next, &identity, &page_origin);
                    self.update_grant(&app, next, GrantChange::Prompt { participant: conn })?;
                }
            } else {
                let _ = grant_origin;
            }
        }
        let current_access = self.sessions[conn]["localAccess"].clone();
        let items = self.selections.entry(conn.into()).or_default();
        items.retain(|x| x.path != path);
        items.push(item);
        Ok(json!({
            "displayPath": path,
            "ref": { "root": format!("selection:{selection_id}"), "path": "" },
            "localAccess": current_access
        }))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn category_changes_are_scoped_and_invalidate_old_decisions() -> Result<()> {
        let (mut st, _) = initialize(Connection::open_in_memory()?)?;
        let origin = "https://app.test";
        let open = json!({"op":"session.open","origin":origin,"doc":"one"});
        let sid = st.request("a", "test", &open)?;
        let peer = st.request("b", "test", &open)?;
        let isolated = st.request("c", "other", &open)?;
        let q = |op: &str, id: &V| json!({"op":op,"params":{},"sessionId":id});
        let change = |st: &mut State, group: &str, policy: &str| {
            st.request("ui","test",&json!({"op":"grant.policy","params":{"category":group,"policy":policy},"origin":origin}))
        };
        let mut old = q("system.snapshot", &sid);
        old["revision"] = st.sessions["a"]["revision"].clone();
        old["decision"] = "always".into();
        st.request("a", "test", &old)?;
        change(&mut st, "system", "deny")?;
        assert_eq!(
            st.request("b", "test", &q("system.snapshot", &peer))
                .unwrap_err()
                .to_string(),
            "DENIED"
        );
        assert_eq!(
            st.request("c", "other", &q("system.snapshot", &isolated))
                .unwrap_err()
                .to_string(),
            "PERMISSION_REQUIRED"
        );
        change(&mut st, "system", "ask")?;
        assert_eq!(
            st.request("a", "test", &old).unwrap_err().to_string(),
            "REVOKED"
        );
        assert_eq!(
            st.request("a", "test", &q("system.snapshot", &sid))
                .unwrap_err()
                .to_string(),
            "PERMISSION_REQUIRED"
        );
        assert!(change(&mut st, "programs", "allow").is_err());
        assert!(change(&mut st, "terminal", "metrics").is_err());
        assert!(change(&mut st, "unknown", "deny").is_err());
        let confirm = |st: &mut State, op: &str| -> Result<()> {
            assert_eq!(
                st.request("a", "test", &q(op, &sid))
                    .unwrap_err()
                    .to_string(),
                "IDENTITY_REVIEW_REQUIRED"
            );
            let revision = st.sessions["a"]["revision"].clone();
            st.review(
                "a",
                &json!({"sessionId":sid,"revision":revision,"params":{"choice":"keep"}}),
            )?;
            Ok(())
        };
        change(&mut st, "system", "metrics")?;
        confirm(&mut st, "system.snapshot")?;
        st.request("a", "test", &q("system.snapshot", &sid))?;
        assert_eq!(
            st.request("a", "test", &q("environment.inspect", &sid))
                .unwrap_err()
                .to_string(),
            "PERMISSION_REQUIRED"
        );
        change(&mut st, "tasks", "list")?;
        st.request("a", "test", &q("system.snapshot", &sid))?;
        confirm(&mut st, "job.list")?;
        st.request("a", "test", &q("job.list", &sid))?;
        assert_eq!(
            st.request("a", "test", &q("job.input.open", &sid))
                .unwrap_err()
                .to_string(),
            "PERMISSION_REQUIRED"
        );
        for (group, op) in [
            ("terminal", "process.shell"),
            ("programs", "process.spawn"),
            ("files", "fs.select"),
            ("tasks", "service.list"),
        ] {
            change(&mut st, group, "deny")?;
            let mut request = q(op, &sid);
            request["params"] = match op {
                "process.shell" => json!({"shell":"cmd","command":"echo ok"}),
                "process.spawn" => json!({"executable":"example"}),
                "fs.select" => json!({"kind":"directory","access":"readwrite"}),
                _ => json!({}),
            };
            assert_eq!(
                st.request("a", "test", &request).unwrap_err().to_string(),
                "DENIED"
            );
        }
        let request = q("system.snapshot", &peer);
        assert_eq!(
            st.request("b", "test", &request).unwrap_err().to_string(),
            "IDENTITY_REVIEW_REQUIRED"
        );
        let revision = st.sessions["b"]["revision"].clone();
        st.review(
            "b",
            &json!({"sessionId":peer,"revision":revision,"params":{"choice":"keep"}}),
        )?;
        st.request("b", "test", &request)?;
        change(&mut st, "system", "ask")?;
        change(&mut st, "system", "always")?;
        confirm(&mut st, "system.snapshot")?;
        st.request("a", "test", &q("system.snapshot", &sid))?;
        assert_eq!(st.last_grant_source["a"], GrantSource::Policy);
        change(&mut st, "system", "ask")?;
        assert_eq!(
            st.request("a", "test", &q("system.snapshot", &sid))
                .unwrap_err()
                .to_string(),
            "PERMISSION_REQUIRED"
        );
        Ok(())
    }

    #[test]
    fn category_edit_splits_site_modes_without_changing_other_categories() -> Result<()> {
        let (mut st, _) = initialize(Connection::open_in_memory()?)?;
        let origin = "https://tiers.test";
        for (mode, tier) in [("full", "always"), ("blocked", "deny")] {
            let set = json!({"op":"grant.approve","origin":origin,"params":{"mode":mode}});
            st.request("ui", "test", &set)?;
            let edit = json!({"op":"grant.policy","origin":origin,"params":{
                "category":"system","policy":"ask","fromMode":mode
            }});
            st.request("ui", "test", &edit)?;
            let grant = &st.grants["test|https://tiers.test"];
            assert_eq!(grant["mode"], "basic");
            assert_eq!(grant["policies"]["system"], "ask");
            assert_eq!(grant["policies"]["network"], tier);
            assert_eq!(grant["policies"].as_object().unwrap().len(), 8);
            assert!(st.request("ui", "test", &edit).is_err());
        }
        Ok(())
    }

    #[test]
    fn remembered_scope_preserves_the_target_and_ignores_presentation() {
        let terminal = |shell: &str, cwd: &str, cols: u32| {
            rule_key(
                "terminal.open",
                &json!({"shell":shell,"cwd":cwd,"cols":cols}),
            )
        };
        let first = terminal("powershell", "one", 80);
        assert_eq!(first, terminal("powershell", "one", 160));
        assert_ne!(first, terminal("cmd", "one", 80));
        assert_ne!(first, terminal("powershell", "two", 80));
        let list = |path: &str, cursor: &str| {
            rule_key(
                "fs.list",
                &json!({"ref":{"path":path},"cursor":cursor,"limit":100}),
            )
        };
        assert_eq!(list("a", "1"), list("a", "2"));
        assert_ne!(list("a", "1"), list("b", "1"));
    }

    #[test]
    fn popup_can_edit_a_probed_document_without_authorizing_a_replacement() -> Result<()> {
        let (mut st, _) = initialize(Connection::open_in_memory()?)?;
        let path = std::env::temp_dir().join(format!("websharp-probe-{}.html", id()));
        let location = url::Url::from_file_path(&path).unwrap().to_string();
        for first in ["deny", "always"] {
            fs::write(&path, format!("<title>{first}</title>"))?;
            let probe = st.request(
                "ui",
                "test",
                &json!({"op":"session.probe","origin":location}),
            )?;
            let origin = &probe["grantOrigin"];
            let app = format!("test|{}", origin.as_str().unwrap());
            assert!(st.sessions.is_empty() && !st.grants.contains_key(&app));
            let edit = |policy: &str| {
                json!({
                    "op":"grant.policy", "origin":origin, "probeLocation":location,
                    "params":{"category":"system","policy":policy,"fromMode":"basic"}
                })
            };
            fs::write(&path, "<title>replacement</title>")?;
            assert!(st.request("ui", "test", &edit(first)).is_err());
            assert!(!st.grants.contains_key(&app));
            fs::write(&path, format!("<title>{first}</title>"))?;
            for policy in [first, "ask", "deny", "always"] {
                st.request("ui", "test", &edit(policy))?;
                assert_eq!(st.grants[&app]["policies"]["system"], policy);
                assert_eq!(st.grants[&app]["lastOrigin"], location);
            }
        }
        fs::remove_file(path)?;
        Ok(())
    }

    #[test]
    fn unsigned_copies_share_one_grant_and_different_content_starts_fresh() -> Result<()> {
        let (mut st, _) = initialize(Connection::open_in_memory()?)?;
        let dir = std::env::temp_dir().join(format!("websharp-unsigned-{}", id()));
        fs::create_dir_all(&dir)?;
        let file_a = dir.join("app-a.html");
        let file_b = dir.join("app-b.html");
        let html_v1 = b"<!doctype html><html><body>v1</body></html>";
        fs::write(&file_a, html_v1)?;
        fs::write(&file_b, html_v1)?;
        let origin_a = url::Url::from_file_path(&file_a).unwrap().to_string();
        let origin_b = url::Url::from_file_path(&file_b).unwrap().to_string();

        // Probe is read-only and creates no grants
        let probe = st.request(
            "p1",
            "test",
            &json!({"op":"session.probe","origin":origin_a,"params":{}}),
        )?;
        assert_eq!(probe["available"], true);
        assert_eq!(probe["mode"], "basic");
        assert_eq!(probe["localAccess"], "sandbox");
        assert_eq!(probe["identity"]["mode"], "unsigned");
        assert!(st.grants.is_empty());

        // Approve full access on file_a
        st.request(
            "ui",
            "test",
            &json!({"op":"grant.approve","origin":origin_a,"params":{"mode":"full"}}),
        )?;

        // Identical files use one identity, even at different paths.
        let sid_b = st.request(
            "b1",
            "test",
            &json!({"op":"session.open","origin":origin_b,"doc":"doc-b"}),
        )?;
        let info_b = st.request(
            "b1",
            "test",
            &json!({"op":"session.info","sessionId":sid_b,"params":{}}),
        )?;
        assert_eq!(info_b["mode"], "full");
        assert!(info_b["grantOrigin"]
            .as_str()
            .unwrap()
            .starts_with("sha256:"));
        assert_eq!(st.grants.len(), 1);

        // Modifying file_a on disk downgrades full -> basic and marks contentChanged
        fs::write(
            &file_a,
            b"<!doctype html><html><body>v1-modified</body></html>",
        )?;
        let probe_changed = st.request(
            "p2",
            "test",
            &json!({"op":"session.probe","origin":origin_a,"params":{}}),
        )?;
        assert_eq!(probe_changed["mode"], "basic");
        assert_eq!(probe_changed["identity"]["contentChanged"], true);

        let sid_a = st.request(
            "a1",
            "test",
            &json!({"op":"session.open","origin":origin_a,"doc":"doc-a"}),
        )?;
        let info_a = st.request(
            "a1",
            "test",
            &json!({"op":"session.info","sessionId":sid_a,"params":{}}),
        )?;
        assert_eq!(info_a["mode"], "basic");
        assert_eq!(info_a["identity"]["contentChanged"], true);
        assert_eq!(
            st.request(
                "a1",
                "test",
                &json!({"op":"system.snapshot","sessionId":sid_a,"params":{}})
            )
            .unwrap_err()
            .to_string(),
            "PERMISSION_REQUIRED"
        );

        let _ = fs::remove_dir_all(&dir);
        Ok(())
    }

    #[test]
    fn signed_file_inherits_grants_across_paths_and_versions_and_rejects_tampering() -> Result<()> {
        let (mut st, _) = initialize(Connection::open_in_memory()?)?;
        let dir = std::env::temp_dir().join(format!("websharp-signed-{}", id()));
        fs::create_dir_all(&dir)?;
        let key_json = websharp::identity::generate_keypair_json();
        let priv_key = key_json["secretKey"].as_str().unwrap();

        let v1_path = dir.join("agent-v1.html");
        let v2_path = dir.join("agent-v2.html");
        let v1_signed = websharp::identity::sign_html_bytes(
            b"<!doctype html><html><body>Agent v1</body></html>",
            priv_key,
            "dev.websharp.agent",
        )?;
        let v2_signed = websharp::identity::sign_html_bytes(
            b"<!doctype html><html><body>Agent v2 upgraded</body></html>",
            priv_key,
            "dev.websharp.agent",
        )?;
        fs::write(&v1_path, &v1_signed)?;
        fs::write(&v2_path, &v2_signed)?;

        let origin_v1 = url::Url::from_file_path(&v1_path).unwrap().to_string();
        let origin_v2 = url::Url::from_file_path(&v2_path).unwrap().to_string();

        // Grant full access to v1
        let grant = st.request(
            "ui",
            "test",
            &json!({"op":"grant.approve","origin":origin_v1,"params":{"mode":"full"}}),
        )?;
        assert!(grant["origin"].as_str().unwrap().starts_with("signed:"));

        // Opening upgraded v2 at a different path seamlessly inherits full access
        let sid_v2 = st.request(
            "s2",
            "test",
            &json!({"op":"session.open","origin":origin_v2,"doc":"doc-v2"}),
        )?;
        let info_v2 = st.request(
            "s2",
            "test",
            &json!({"op":"session.info","sessionId":sid_v2,"params":{}}),
        )?;
        assert_eq!(info_v2["mode"], "full");
        assert_eq!(info_v2["identity"]["mode"], "signed");
        assert_eq!(info_v2["identity"]["appId"], "dev.websharp.agent");

        // Tampering with 1 byte immediately rejects session.open and flags session.probe
        let mut tampered = v2_signed.clone();
        tampered[15] ^= 0x01;
        fs::write(&v2_path, &tampered)?;
        let probe_bad = st.request(
            "p3",
            "test",
            &json!({"op":"session.probe","origin":origin_v2,"params":{}}),
        )?;
        assert_eq!(probe_bad["available"], false);
        assert_eq!(probe_bad["reason"], "SIGNATURE_INVALID");
        assert_eq!(
            st.request(
                "s3",
                "test",
                &json!({"op":"session.open","origin":origin_v2,"doc":"doc-bad"})
            )
            .unwrap_err()
            .to_string(),
            "SIGNATURE_INVALID"
        );

        let _ = fs::remove_dir_all(&dir);
        Ok(())
    }

    #[test]
    fn three_tier_local_access_workspace_storage_and_sensitive_global_request() -> Result<()> {
        let (mut st, _) = initialize(Connection::open_in_memory()?)?;
        let dir = std::env::temp_dir().join(format!("websharp-local-access-{}", id()));
        fs::create_dir_all(&dir)?;
        let file = dir.join("app.html");
        fs::write(&file, b"<!doctype html><html><body>v1</body></html>")?;
        let origin = url::Url::from_file_path(&file).unwrap().to_string();

        // 1. Default localAccess is always "sandbox"
        let probe = st.request(
            "p1",
            "test",
            &json!({"op":"session.probe","origin":origin,"params":{}}),
        )?;
        assert_eq!(probe["localAccess"], "sandbox");

        let sid = st.request(
            "s1",
            "test",
            &json!({"op":"session.open","origin":origin,"doc":"d1"}),
        )?;
        let info = st.request(
            "s1",
            "test",
            &json!({"op":"session.info","sessionId":sid,"params":{}}),
        )?;
        assert_eq!(info["localAccess"], "sandbox");

        // 2. Even default workspace (root: "app") requires explicit storage permission!
        assert!(!st.is_storage_granted("s1"));
        assert_eq!(
            st.authorize(
                "s1",
                &json!({"op":"fs.stat","sessionId":sid,"params":{"ref":{"root":"app","path":""}}})
            )
            .unwrap_err()
            .to_string(),
            "PERMISSION_REQUIRED"
        );
        assert_eq!(
            st.authorize(
                "s1",
                &json!({"op":"fs.storage.request","sessionId":sid,"params":{}})
            )
            .unwrap_err()
            .to_string(),
            "PERMISSION_REQUIRED"
        );

        // Approve storage with "once": grants app/cache for this session without persisting.
        let rev = st.sessions["s1"]["revision"].clone();
        st.authorize(
            "s1",
            &json!({"op":"fs.storage.request","sessionId":sid,"params":{},"decision":"once","revision":rev}),
        )?;
        assert!(st.is_storage_granted("s1"));
        st.authorize(
            "s1",
            &json!({"op":"fs.stat","sessionId":sid,"params":{"ref":{"root":"app","path":""}}}),
        )?;
        assert!(st.grants.is_empty());

        // 3. Explicit root: "host" is strictly blocked in sandbox mode.
        assert_eq!(
            st.request(
                "s1",
                "test",
                &json!({"op":"fs.stat","sessionId":sid,"params":{"ref":{"root":"host","path":"/etc/hosts"}}})
            )
            .unwrap_err()
            .to_string(),
            "SANDBOX_RESTRICTED"
        );

        // 4. Developer can request sensitive Global Access (access.global.request)!
        assert_eq!(
            st.authorize(
                "s1",
                &json!({"op":"access.global.request","sessionId":sid,"params":{}})
            )
            .unwrap_err()
            .to_string(),
            "PERMISSION_REQUIRED"
        );
        let rev = st.sessions["s1"]["revision"].clone();
        let upgraded = st.request(
            "s1",
            "test",
            &json!({"op":"access.global.request","sessionId":sid,"params":{},"decision":"always","revision":rev}),
        )?;
        assert_eq!(upgraded["localAccess"], "global");
        assert_eq!(st.sessions["s1"]["localAccess"], "global");

        // In global mode, host files are permitted while programs still require separate permission!
        st.authorize(
            "s1",
            &json!({"op":"fs.stat","sessionId":sid,"params":{"ref":{"root":"host","path":"/etc/hosts"}}}),
        )?;
        assert_eq!(
            st.authorize(
                "s1",
                &json!({"op":"process.shell","sessionId":sid,"params":{"shell":"sh","command":"echo hi"}})
            )
            .unwrap_err()
            .to_string(),
            "PERMISSION_REQUIRED"
        );

        // 5. Switching to "none" disconnects open sessions, revokes workspace access,
        //    and blocks both files and programs!
        st.request(
            "ui",
            "test",
            &json!({"op":"grant.localAccess","origin":origin,"params":{"localAccess":"none"}}),
        )?;
        assert!(!st.sessions.contains_key("s1"));

        let sid2 = st.request(
            "s2",
            "test",
            &json!({"op":"session.open","origin":origin,"doc":"d2"}),
        )?;
        let info2 = st.request(
            "s2",
            "test",
            &json!({"op":"session.info","sessionId":sid2,"params":{}}),
        )?;
        assert_eq!(info2["localAccess"], "none");
        assert_eq!(
            st.authorize(
                "s2",
                &json!({"op":"fs.stat","sessionId":sid2,"params":{"ref":{"root":"app","path":""}}})
            )
            .unwrap_err()
            .to_string(),
            "DENIED"
        );
        assert_eq!(
            st.authorize(
                "s2",
                &json!({"op":"process.spawn","sessionId":sid2,"params":{"executable":"sh"}})
            )
            .unwrap_err()
            .to_string(),
            "DENIED"
        );
        assert_eq!(
            st.authorize(
                "s2",
                &json!({"op":"access.global.request","sessionId":sid2,"params":{}})
            )
            .unwrap_err()
            .to_string(),
            "DENIED"
        );

        // 6. Modifying unsigned local file preserves restrictive "none", and drops elevated "global".
        fs::write(
            &file,
            b"<!doctype html><html><body>v2-changed</body></html>",
        )?;
        let probe_none = st.request(
            "p2",
            "test",
            &json!({"op":"session.probe","origin":origin,"params":{}}),
        )?;
        assert_eq!(probe_none["localAccess"], "none");
        assert_eq!(probe_none["identity"]["contentChanged"], true);
        let before: i64 = st
            .db
            .query_row("SELECT count(*) FROM grants", [], |r| r.get(0))?;
        for conn in ["changed-a", "changed-b"] {
            st.request(
                conn,
                "test",
                &json!({"op":"session.open","origin":origin,"doc":conn}),
            )?;
            assert_eq!(st.sessions[conn]["localAccess"], "none");
        }
        st.close("changed-a");
        let changed = format!("test|{}", probe_none["grantOrigin"].as_str().unwrap());
        assert_eq!(st.grants[&changed]["transient"], true);
        st.close("changed-b");
        assert!(!st.grants.contains_key(&changed));
        let after: i64 = st
            .db
            .query_row("SELECT count(*) FROM grants", [], |r| r.get(0))?;
        assert_eq!(before, after);

        // Switch v2 to global, then modify file to v3 -> automatically downgrades back to sandbox!
        st.request(
            "ui",
            "test",
            &json!({"op":"grant.localAccess","origin":origin,"params":{"localAccess":"global"}}),
        )?;
        fs::write(
            &file,
            b"<!doctype html><html><body>v3-tampered</body></html>",
        )?;
        let probe_v3 = st.request(
            "p3",
            "test",
            &json!({"op":"session.probe","origin":origin,"params":{}}),
        )?;
        assert_eq!(probe_v3["localAccess"], "sandbox");
        assert_eq!(probe_v3["identity"]["contentChanged"], true);

        let _ = fs::remove_dir_all(&dir);
        Ok(())
    }

    #[test]
    fn grant_source_distinguishes_once_remembered_policy_implicit_and_full() -> Result<()> {
        let (mut st, _) = initialize(Connection::open_in_memory()?)?;
        let origin = "https://audit.example";
        let sid = st.request(
            "c1",
            "test",
            &json!({"op":"session.open","origin":origin,"doc":"d1"}),
        )?;

        // 1. OS picker selection -> Implicit
        st.authorize(
            "c1",
            &json!({"op":"fs.select","sessionId":sid,"params":{"kind":"directory","access":"read"}}),
        )?;
        assert_eq!(st.last_grant_source.get("c1"), Some(&GrantSource::Implicit));

        // 2. One-time workspace grant -> Once, then subsequent app file op -> Implicit
        let rev = st.sessions["c1"]["revision"].clone();
        st.authorize(
            "c1",
            &json!({"op":"fs.storage.request","sessionId":sid,"params":{},"decision":"once","revision":rev}),
        )?;
        assert_eq!(st.last_grant_source.get("c1"), Some(&GrantSource::Once));
        st.authorize(
            "c1",
            &json!({"op":"fs.stat","sessionId":sid,"params":{"ref":{"root":"app","path":"a.txt"}}}),
        )?;
        assert_eq!(st.last_grant_source.get("c1"), Some(&GrantSource::Implicit));

        // 3. Remembered rule -> Remembered on first approval and on replay
        let rev = st.sessions["c1"]["revision"].clone();
        st.authorize(
            "c1",
            &json!({"op":"system.snapshot","sessionId":sid,"params":{},"decision":"always","revision":rev}),
        )?;
        assert_eq!(
            st.last_grant_source.get("c1"),
            Some(&GrantSource::Remembered)
        );
        st.authorize(
            "c1",
            &json!({"op":"system.snapshot","sessionId":sid,"params":{}}),
        )?;
        assert_eq!(
            st.last_grant_source.get("c1"),
            Some(&GrantSource::Remembered)
        );

        // 4. Category policy ("metrics") -> Policy (after HTTPS document review)
        st.request(
            "ui",
            "test",
            &json!({"op":"grant.policy","origin":origin,"params":{"category":"system","policy":"metrics"}}),
        )?;
        let rev_review = st.sessions["c1"]["revision"].clone();
        st.review(
            "c1",
            &json!({"sessionId":sid,"revision":rev_review,"params":{"choice":"keep"}}),
        )?;
        st.authorize(
            "c1",
            &json!({"op":"system.snapshot","sessionId":sid,"params":{}}),
        )?;
        assert_eq!(st.last_grant_source.get("c1"), Some(&GrantSource::Policy));

        // 5. Full mode -> Full (after HTTPS document review)
        st.request(
            "ui",
            "test",
            &json!({"op":"grant.approve","origin":origin,"params":{"mode":"full"}}),
        )?;
        let sid_full = st.request(
            "c2",
            "test",
            &json!({"op":"session.open","origin":origin,"doc":"d2"}),
        )?;
        let rev_full = st.sessions["c2"]["revision"].clone();
        st.review(
            "c2",
            &json!({"sessionId":sid_full,"revision":rev_full,"params":{"choice":"keep"}}),
        )?;
        st.authorize(
            "c2",
            &json!({"op":"system.snapshot","sessionId":sid_full,"params":{}}),
        )?;
        assert_eq!(st.last_grant_source.get("c2"), Some(&GrantSource::Full));
        Ok(())
    }

    #[test]
    fn admin_status_preserves_multi_tab_sessions_without_overwrite() -> Result<()> {
        let (mut st, _) = initialize(Connection::open_in_memory()?)?;
        let origin = "https://multitab.example";
        let sid_a = st.request(
            "tab-a",
            "test",
            &json!({"op":"session.open","origin":origin,"doc":"doc-a"}),
        )?;
        let sid_b = st.request(
            "tab-b",
            "test",
            &json!({"op":"session.open","origin":origin,"doc":"doc-b"}),
        )?;

        // Tab A gets session-only global access; Tab B stays sandboxed.
        let rev_a = st.sessions["tab-a"]["revision"].clone();
        st.request(
            "tab-a",
            "test",
            &json!({"op":"access.global.request","sessionId":sid_a,"params":{},"decision":"once","revision":rev_a}),
        )?;

        let status = st.request("ui", "test", &json!({"op":"admin.status","params":{}}))?;
        let live = status["liveSessions"].as_array().unwrap();
        assert_eq!(live.len(), 2);
        let entry_a = live.iter().find(|x| x["doc"] == "doc-a").unwrap();
        let entry_b = live.iter().find(|x| x["doc"] == "doc-b").unwrap();
        assert_eq!(entry_a["sessionId"], sid_a);
        assert_eq!(entry_a["localAccess"], "global");
        assert_eq!(entry_a["storageGranted"], true);
        assert_eq!(entry_b["sessionId"], sid_b);
        assert_eq!(entry_b["localAccess"], "sandbox");
        assert_eq!(entry_b["storageGranted"], false);

        // Site-level aggregate never lets sandbox Tab B hide global Tab A.
        let agg = &status["identities"][origin];
        assert_eq!(agg["localAccess"], "global");
        assert_eq!(agg["storageGranted"], true);
        assert_eq!(agg["sessionCount"], 2);
        assert_eq!(agg["sessionGlobalCount"], 1);
        Ok(())
    }
}
