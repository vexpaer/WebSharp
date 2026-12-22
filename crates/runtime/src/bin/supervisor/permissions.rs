//! Permission decisions for a browser profile and a verified top-level origin.
//! The extension presents decisions. Only the supervisor interprets their scope.
use super::*;

static OPERATIONS: std::sync::LazyLock<std::collections::BTreeMap<&'static str, &'static V>> =
    std::sync::LazyLock::new(|| {
        positron::REQUEST_SCHEMA["properties"]["op"]["oneOf"]
            .as_array()
            .unwrap()
            .iter()
            .map(|op| (op["const"].as_str().unwrap(), op))
            .collect()
    });

pub fn capabilities() -> impl Iterator<Item = &'static str> {
    OPERATIONS.keys().copied()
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
    match op {
        "process.spawn" | "process.shell" | "terminal.open" => p["lifetime"] == "persistent",
        "service.launch" => p["process"]["lifetime"] == "persistent",
        _ => false,
    }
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
    fn launch_group(job: &jobs::Job) -> &'static str {
        if flag(&job.info, "terminal") || job.info["shell"].is_string() {
            "terminal"
        } else {
            "programs"
        }
    }
    pub fn job(job: &jobs::Job, session: &V) -> Self {
        Self {
            group: Self::launch_group(job),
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
fn remembered_access(grant: &V, op: &str, p: &V) -> Result<bool> {
    let rules = &grant["rules"];
    let rule = &rules[rule_key(op, p)];
    let decision = &rule["decision"];
    ensure!(decision != "deny", "DENIED");
    if op != "fs.select" {
        return Ok(decision == "always"
            && can_remember(op)
            && (!background(op, p) || flag(rule, "background")));
    }
    selection::action(p)?;
    let mut allowed = false;
    if let Some(rules) = rules.as_object() {
        for rule in rules.values() {
            let Some(scope) = rule.get("selection") else {
                continue;
            };
            if rule["decision"] == "deny" && selection::includes(p, scope) {
                bail!("DENIED");
            }
            allowed |= rule["decision"] == "always" && selection::includes(scope, p);
        }
    }
    Ok(allowed)
}

fn new_grant(origin: &str, mode: &str) -> V {
    json!({"origin":origin,"mode":mode,"createdAt":now()})
}

impl State {
    pub fn close(&mut self, conn: &str) {
        self.selections.remove(conn);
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
            .filter(|(_, v)| v["app"] == app)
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

    pub fn manage_site(&mut self, conn: &str, prefix: &str, q: &V) -> Result<V> {
        let op = s(q, "op")?;
        let p = &q["params"];
        let origin = s(q, "origin")?;
        let url = url::Url::parse(origin)?;
        ensure!(
            match url.scheme() {
                "file" => origin == url.as_str() && windows::local_document(&url),
                "https" => url.origin().ascii_serialization() == origin,
                _ => false,
            },
            "DENIED"
        );
        let app = format!("{prefix}{origin}");
        if op == "grant.policy" {
            return self.set_policy(&app, origin, p);
        }
        if op == "grant.release" {
            return self.release_item(&app, p);
        }
        if op == "grant.revoke" {
            self.revoke(&app, flag(p, "stop"))?;
            return Ok(V::Null);
        }
        if op == "grant.approve" {
            let mode = s(p, "mode")?;
            ensure!(
                matches!(mode, "basic" | "full" | "blocked")
                    && p.as_object().is_some_and(|fields| fields.len() == 1),
                "INVALID_ARGUMENT"
            );
            let mut grant = new_grant(origin, mode);
            if mode != "blocked" {
                if let Some(saved) = self.grants.get(&app) {
                    grant["rules"] = saved["rules"].clone();
                    grant["policies"] = saved["policies"].clone();
                }
            }
            self.save_grant(&app, grant.clone())?;
            self.disconnect_app(&app);
            return Ok(grant);
        }
        ensure!(op == "session.open", "NOT_SUPPORTED");
        let doc = s(q, "doc")?;
        ensure!(!doc.is_empty(), "DENIED");
        ensure!(!self.sessions.contains_key(conn), "CONFLICT");
        let mode = match self.grants.get(&app) {
            Some(g) => s(g, "mode")?,
            None => "basic",
        };
        ensure!(matches!(mode, "basic" | "full"), "DENIED");
        let session = json!({"app":app,"origin":origin,"mode":mode,"doc":doc,
                "sessionId":id(),"revision":id()});
        self.sessions.insert(conn.into(), session.clone());
        Ok(session["sessionId"].clone())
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

    pub fn set_policy(&mut self, app: &str, origin: &str, p: &V) -> Result<V> {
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
        let mut next = self.basic_grant(app, origin)?;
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
        self.save_grant(app, next)?;
        if policy == "deny" && matches!(group, "programs" | "terminal") {
            for job in self
                .jobs
                .values_mut()
                .filter(|j| j.app == app && Scope::launch_group(j) == group)
            {
                // Keep the owner for session lifetime cleanup. Re-enabling the
                // switch cannot silently restore control over a running job.
                job.access_revoked = true;
            }
        }
        let peers: Vec<_> = self
            .sessions
            .iter()
            .filter(|(_, v)| v["app"] == app)
            .map(|(k, _)| k.clone())
            .collect();
        for conn in peers {
            if group == "files" {
                self.selections.remove(&conn);
            }
            self.invalidate(&conn, group);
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
        if session["mode"] == "full" || group == "session" {
            return Ok(Vec::new());
        }
        let app = s(session, "app")?;
        let grant = self.grants.get(app).unwrap_or(&V::Null);
        if !q["decision"].is_null() {
            ensure!(q["revision"] == session["revision"], "REVOKED");
        }
        let p = &q["params"];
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
        let remembered = remembered_access(grant, op, p)?;
        if group == "files" && op != "fs.select" {
            if let Some(items) = self.selections.get(conn) {
                for item in items {
                    if let Some(handles) = item.cover(op, p)? {
                        return Ok(handles);
                    }
                }
            }
            ensure!(policy != "selected", "DENIED");
        }
        if (policy == "metrics" && op == "system.snapshot")
            || (policy == "list" && matches!(op, "job.list" | "service.list"))
            || remembered
        {
            return Ok(Vec::new());
        }
        let decision = q["decision"].as_str().unwrap_or("");
        if decision == "once" {
            return Ok(Vec::new());
        }
        ensure!(
            decision == "deny" || (decision == "always" && can_remember(op)),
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
        let mut next = self.basic_grant(&app, s(session, "origin")?)?;
        let op = s(q, "op")?;
        let p = &q["params"];
        let mut rule =
            json!({"op":op,"category":category(op)?,"decision":q["decision"],"at":now()});
        if background(op, p) {
            rule["background"] = true.into();
        }
        if op == "network.open" {
            rule["destination"] = url::Url::parse(s(p, "url")?)?
                .origin()
                .ascii_serialization()
                .into();
            rule["method"] = p["method"].clone();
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
        self.save_grant(&app, next)
    }

    pub fn accept_selection(&mut self, conn: &str, q: &V, item: selection::Selection) -> Result<V> {
        // The native dialog ran without the supervisor lock. A revoke while
        // it was open must cancel delivery, including the selected path.
        self.authorize(conn, q)?;
        let path = item.path.clone();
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
        Ok(json!({"path":path}))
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
        change(&mut st, "system", "metrics")?;
        st.request("a", "test", &q("system.snapshot", &sid))?;
        assert_eq!(
            st.request("a", "test", &q("environment.inspect", &sid))
                .unwrap_err()
                .to_string(),
            "PERMISSION_REQUIRED"
        );
        change(&mut st, "tasks", "list")?;
        st.request("a", "test", &q("job.list", &sid))?;
        assert_eq!(
            st.request("a", "test", &q("job.input.open", &sid))
                .unwrap_err()
                .to_string(),
            "PERMISSION_REQUIRED"
        );
        for (group, op) in [
            ("terminal", "terminal.open"),
            ("programs", "process.spawn"),
            ("files", "fs.select"),
            ("tasks", "service.list"),
        ] {
            change(&mut st, group, "deny")?;
            assert_eq!(
                st.request("a", "test", &q(op, &sid))
                    .unwrap_err()
                    .to_string(),
                "DENIED"
            );
        }
        st.request("b", "test", &q("system.snapshot", &peer))?;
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
        assert!(!remembered_access(
            &saved(&edit, "always"),
            "fs.read.open",
            &json!({"ref":{"path":"other"}})
        )?);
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
}
