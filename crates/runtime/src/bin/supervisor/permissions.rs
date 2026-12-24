//! Permission decisions for a browser profile and a verified top-level origin.
//! The extension presents decisions. Only the supervisor interprets their scope.
use super::*;

static OPERATIONS: std::sync::LazyLock<std::collections::BTreeMap<&'static str, &'static V>> =
    std::sync::LazyLock::new(|| {
        websharp::REQUEST_SCHEMA["properties"]["op"]["oneOf"]
            .as_array()
            .unwrap()
            .iter()
            .map(|op| (op["const"].as_str().unwrap(), op))
            .collect()
    });

pub fn capabilities(sandbox_mode: &str) -> impl Iterator<Item = &'static str> {
    let pty = websharp::platform::process::SANDBOX_TERMINAL || sandbox_mode == "unsandboxed";
    OPERATIONS
        .keys()
        .copied()
        .filter(move |op| pty || !matches!(*op, "terminal.open" | "terminal.resize"))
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

// A picker grant only skips the prompt. It never supplies an actual path.
// A wider request must not bypass an earlier refusal.
fn remembered_access(grant: &V, op: &str, p: &V) -> Result<Option<String>> {
    let rules = &grant["rules"];
    let key = rule_key(op, p);
    let rule = &rules[&key];
    ensure!(rule["decision"] != "deny", "DENIED");
    if op != "fs.select" {
        let group = category(op)?;
        let policy = &grant["policies"][group];
        if (policy == "metrics" && op == "system.snapshot")
            || (policy == "list" && matches!(op, "job.list" | "service.list"))
        {
            return Ok(Some(group.to_owned()));
        }
        return Ok((rule["decision"] == "always"
            && can_remember(op)
            && (!background(op, p) || flag(rule, "background")))
        .then_some(key));
    }
    selection::action(p)?;
    let mut allowed = None;
    if let Some(rules) = rules.as_object() {
        for (id, rule) in rules {
            let Some(scope) = rule.get("selection") else {
                continue;
            };
            if rule["decision"] == "deny" && selection::includes(p, scope) {
                bail!("DENIED");
            }
            if rule["decision"] == "always" && selection::includes(scope, p) {
                allowed = Some(id.clone());
            }
        }
    }
    Ok(allowed)
}

#[derive(Clone, Copy)]
enum GrantChange<'a> {
    Dashboard { group: &'a str },
    Prompt { participant: &'a str },
}

fn new_grant(origin: &str, mode: &str) -> V {
    json!({"origin":origin,"mode":mode,"createdAt":now()})
}

impl State {
    pub fn close(&mut self, conn: &str) {
        self.selections.remove(conn);
        self.session_tokens.remove(conn);
        self.data.handles.close_conn(conn);
        self.revoke_streams(conn, |_| true);
        self.cursors.retain(|_, x| x.owner != conn);
        if let Some(v) = self.sessions.remove(conn) {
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
            "grant.sandbox" | "grant.approve" => {
                ensure!(
                    p.as_object().is_some_and(|fields| fields.len() == 1),
                    "INVALID_ARGUMENT"
                );
                let mut grant = self
                    .grants
                    .get(&app)
                    .cloned()
                    .unwrap_or_else(|| new_grant(&site.key, "basic"));
                if op == "grant.sandbox" {
                    let mode = websharp::platform::SandboxMode::parse(s(p, "sandboxMode")?)?;
                    ensure!(
                        grant["mode"] != "blocked" && (!limited || mode.as_str() == "sandbox"),
                        "DENIED"
                    );
                    grant["sandboxMode"] = mode.as_str().into();
                } else {
                    let mode = s(p, "mode")?;
                    ensure!(
                        matches!(mode, "basic" | "full" | "blocked"),
                        "INVALID_ARGUMENT"
                    );
                    ensure!(!limited || mode != "full", "DENIED");
                    if mode == "blocked" {
                        grant = new_grant(&site.key, mode)
                    }
                    grant["mode"] = mode.into();
                }
                site::stamp(&mut grant, &site.identity, &site.location);
                self.save_grant(&app, grant.clone())?;
                self.disconnect_app(&app);
                return Ok(grant);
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
        if !probe {
            if let Some(g) = &carried {
                self.save_grant(&app, g.clone())?;
            }
        }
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
        let review = review::scopes(if site.identity["mode"] == "https" {
            grant
        } else {
            prior
        });
        let mode = match grant["mode"].as_str() {
            _ if prior["mode"] == "blocked" => "blocked",
            Some("blocked") => "blocked",
            Some("full") if !limited => "full",
            _ => "basic",
        };
        let sandbox_mode = if !limited && mode != "blocked" && grant["sandboxMode"] == "unsandboxed"
        {
            "unsandboxed"
        } else {
            "sandbox"
        };
        if probe {
            let mut result = json!({
                "available":true,"mode":mode,"sandboxMode":sandbox_mode,
                "protocolVersion": protocol_version(),"runtimeVersion": env!("CARGO_PKG_VERSION"),
                "platform":std::env::consts::OS,"identity":site.identity,"grantOrigin":site.key,
                "capabilities":capabilities(sandbox_mode).collect::<Vec<_>>()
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
            "mode":mode,"sandboxMode":sandbox_mode,"review":review,"prior":prior_key,"doc":q["doc"],"sessionId":session_id,"revision":id(),
        }));
        Ok(session_id.into())
    }

    fn basic_grant(&self, app: &str, origin: &str) -> Result<V> {
        if let Some(g) = self.grants.get(app) {
            ensure!(g["mode"] == "basic", "DENIED");
            return Ok(g.clone());
        }
        Ok(new_grant(origin, "basic"))
    }

    fn save_grant(&mut self, app: &str, grant: V) -> Result<()> {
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
        self.save_grant(app, grant)?;
        let mut reset = Vec::new();
        for (conn, session) in &mut self.sessions {
            if session["app"] != app && session["prior"] != app {
                continue;
            }
            match change {
                GrantChange::Prompt { participant } if participant == conn => continue,
                GrantChange::Prompt { .. } => session["revision"] = id().into(),
                GrantChange::Dashboard { group } => reset.push((conn.clone(), group)),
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
            matches!(policy, "ask" | "deny")
                || matches!(
                    (group, policy),
                    ("files", "selected") | ("system", "metrics") | ("tasks", "list")
                ),
            "INVALID_ARGUMENT"
        );
        let mut next = self.basic_grant(app, grant_origin)?;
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
        Ok(V::Null)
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
        let sandboxed = session["sandboxMode"].as_str() != Some("unsandboxed");
        if !sandboxed || session["mode"] == "full" {
            review::require(session, "broad")?;
        }

        // Resolve the authority of every path before any policy or full-access shortcut.
        use websharp::pathref::{PathRef, PathRoot};
        let validate_ref = |value: &V| -> Result<(PathRef, Option<&selection::Selection>)> {
            let reference = PathRef::parse(value)?;
            let item = match &reference.root {
                PathRoot::Host if sandboxed => bail!("SANDBOX_RESTRICTED"),
                PathRoot::Selection(id) => Some(
                    self.selections
                        .get(conn)
                        .and_then(|items| items.iter().find(|item| item.id == *id))
                        .ok_or(anyhow::anyhow!("DENIED"))?,
                ),
                _ => None,
            };
            Ok((reference, item))
        };
        let mut private_move = false;
        let file = match op {
            "fs.move" => {
                let (from, _) = validate_ref(&p["from"])?;
                let (to, _) = validate_ref(&p["to"])?;
                private_move = from.is_app_owned() && to.is_app_owned();
                None
            }
            "fs.select" | "fs.readAt" | "fs.writeAt" | "fs.close" => None,
            _ if op.starts_with("fs.") => Some(validate_ref(&p["ref"])?),
            _ => None,
        };
        if let Some(launch) = jobs::Launch::plan(op, p) {
            launch.validate(p, sandboxed)?;
            for field in ["executable", "cwd"] {
                let value = &launch.params[field];
                if value.is_object() {
                    validate_ref(value)?;
                }
            }
        }
        if session["mode"] == "full" {
            return Ok(Vec::new());
        }
        let limited = review::once_only(session);
        let app = s(session, "app")?;
        let grant = self.grants.get(app).unwrap_or(&V::Null);
        if !q["decision"].is_null() {
            ensure!(q["revision"] == session["revision"], "REVOKED");
        }
        let prior = session["prior"]
            .as_str()
            .and_then(|k| self.grants.get(k))
            .unwrap_or(&V::Null);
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
                let scope = Scope::job(j, session);
                ensure!(policies[scope.group] != "deny", "DENIED");
                if !scope.prior {
                    return Ok(Vec::new());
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
        }
        if background(op, p) {
            ensure!(policies["background"] != "deny", "DENIED");
        }
        // Global content-addressed artifact already verified on disk needs zero network I/O.
        if op == "artifact.ensure" {
            if let Some(sha) = p["sha256"].as_str() {
                let lower = sha.to_ascii_lowercase();
                if websharp::artifact::is_cached(&home(), &lower) {
                    return Ok(Vec::new());
                }
            }
        }
        if matches!(op, "fs.readAt" | "fs.writeAt" | "fs.close") {
            ensure!(self.data.handles.owns(conn, s(p, "handleId")?), "DENIED");
            return Ok(Vec::new());
        }
        if group == "files" {
            if private_move || file.as_ref().is_some_and(|(r, _)| r.is_app_owned()) {
                return Ok(Vec::new());
            }
            if file.as_ref().is_some_and(|(r, _)| r.is_read_only()) {
                let writing = matches!(op, "fs.write.open" | "fs.mkdir" | "fs.remove")
                    || (op == "fs.open" && p["mode"] != "read");
                ensure!(!writing, "ACCESS_DENIED");
                return Ok(Vec::new());
            }
        }
        let current = remembered_access(grant, op, p)?;
        let previous = if prior.is_null() {
            None
        } else {
            remembered_access(prior, op, p)?
        };
        if group == "files" && op != "fs.select" {
            if let Some((reference, Some(item))) = file {
                let path = item.resolve_rel(&reference.path)?;
                if let Some(handles) = item.cover_path(op, p, &path)? {
                    return Ok(handles);
                }
            }
            ensure!(
                policy != "selected" && prior["policies"]["files"] != "selected",
                "DENIED"
            );
        }
        let saved = if !limited {
            current
        } else if session["review"] != "fresh" {
            previous
        } else {
            None
        };
        if let Some(key) = saved {
            review::require(session, &key)?;
            return Ok(Vec::new());
        }
        let decision = q["decision"].as_str().unwrap_or("");
        if decision == "once" {
            return Ok(Vec::new());
        }
        ensure!(
            decision == "deny" || (decision == "always" && !limited && can_remember(op)),
            "PERMISSION_REQUIRED"
        );
        // Wait for a successful native selection before persisting "always".
        if op != "fs.select" || decision == "deny" {
            self.remember_decision(conn, q)?;
        }
        ensure!(decision == "always", "DENIED");
        Ok(Vec::new())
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
        if op == "fs.select" {
            rule["selection"] = p.clone();
            if q["decision"] == "always" {
                if let Some(rules) = next["rules"].as_object_mut() {
                    rules.retain(|_, r| {
                        !(r["decision"] == "always"
                            && r.get("selection")
                                .is_some_and(|scope| selection::includes(p, scope)))
                    });
                }
            }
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
        if q["decision"] == "always" && self.sessions[conn]["mode"] == "basic" {
            self.remember_decision(conn, q)?;
        }
        let items = self.selections.entry(conn.into()).or_default();
        items.retain(|x| x.path != path);
        items.push(item);
        Ok(json!({"displayPath":path,"ref":{"root":format!("selection:{selection_id}"),"path":""}}))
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
        Ok(())
    }

    #[test]
    fn picker_scopes_reuse_only_covered_access() -> Result<()> {
        let file = json!({"kind":"file","access":"read"});
        let read = json!({"kind":"directory","access":"read"});
        let create = json!({"kind":"directory","access":"create"});
        let edit = json!({"kind":"directory","access":"readwrite"});
        let saved = |scope: &V, decision: &str| json!({"rules":{"picker":{"op":"fs.select","selection":scope,"decision":decision}}});
        let allows = |scope: &V, request: &V| {
            remembered_access(&saved(scope, "always"), "fs.select", request)
                .map(|key| key.is_some())
        };
        assert!(allows(&edit, &file)? && allows(&edit, &read)? && allows(&edit, &create)?);
        assert!(!allows(&read, &edit)? && !allows(&create, &read)? && !allows(&read, &create)?);
        assert!(!allows(&file, &read)?);
        assert_eq!(
            remembered_access(&saved(&file, "deny"), "fs.select", &edit)
                .unwrap_err()
                .to_string(),
            "DENIED"
        );
        assert!(remembered_access(
            &saved(&edit, "always"),
            "fs.read.open",
            &json!({"ref":{"path":"other"}})
        )?
        .is_none());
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
    fn sandbox_mode_defaults_blocks_explicit_host_and_downgrades_on_change() -> Result<()> {
        let (mut st, _) = initialize(Connection::open_in_memory()?)?;
        let dir = std::env::temp_dir().join(format!("websharp-sandbox-{}", id()));
        fs::create_dir_all(&dir)?;
        let file = dir.join("app.html");
        fs::write(&file, b"<!doctype html><html><body>v1</body></html>")?;
        let origin = url::Url::from_file_path(&file).unwrap().to_string();

        // Default sandboxMode is always "sandbox"
        let probe = st.request(
            "p1",
            "test",
            &json!({"op":"session.probe","origin":origin,"params":{}}),
        )?;
        assert_eq!(probe["sandboxMode"], "sandbox");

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
        assert_eq!(info["sandboxMode"], "sandbox");

        // Explicit root: "host" is strictly blocked in sandbox mode
        assert_eq!(
            st.request(
                "s1",
                "test",
                &json!({"op":"fs.stat","sessionId":sid,"params":{"ref":{"root":"host","path":"C:\\Windows"}}})
            )
            .unwrap_err()
            .to_string(),
            "SANDBOX_RESTRICTED"
        );

        // Admin-only grant.sandbox toggles to unsandboxed and disconnects old session
        st.request(
            "ui",
            "test",
            &json!({"op":"grant.sandbox","origin":origin,"params":{"sandboxMode":"unsandboxed"}}),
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
        assert_eq!(info2["sandboxMode"], "unsandboxed");

        // Explicit root: "host" now reaches normal permission prompt instead of SANDBOX_RESTRICTED
        assert_eq!(
            st.request(
                "s2",
                "test",
                &json!({"op":"fs.stat","sessionId":sid2,"params":{"ref":{"root":"host","path":"C:\\Windows"}}})
            )
            .unwrap_err()
            .to_string(),
            "PERMISSION_REQUIRED"
        );

        // Modifying unsigned local file automatically forces sandboxMode back to "sandbox"
        fs::write(
            &file,
            b"<!doctype html><html><body>v2-tampered</body></html>",
        )?;
        let probe_changed = st.request(
            "p2",
            "test",
            &json!({"op":"session.probe","origin":origin,"params":{}}),
        )?;
        assert_eq!(probe_changed["sandboxMode"], "sandbox");
        assert_eq!(probe_changed["identity"]["contentChanged"], true);

        let _ = fs::remove_dir_all(&dir);
        Ok(())
    }
}
