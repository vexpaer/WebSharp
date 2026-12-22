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
        "proc.start" | "process.spawn" | "process.shell" | "terminal.open" => {
            p["lifetime"] == "persistent"
        }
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
            prior: job.access_revoked
                || (!job.shared_singleton && job.owner != session["sessionId"]),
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

struct ResolvedSite {
    grant_origin: String,
    identity: V,
    invalid_signature: bool,
}

fn parse_signed_origin(origin: &str) -> Option<(&str, &str)> {
    let rest = origin.strip_prefix("signed:")?;
    let (fp, app_id) = rest.split_once(':')?;
    if fp.len() == 16
        && fp.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
        && positron::identity::valid_app_id(app_id)
    {
        Some((fp, app_id))
    } else {
        None
    }
}

fn clean_identity(identity: &V) -> V {
    let mut out = identity.clone();
    if let Some(obj) = out.as_object_mut() {
        obj.remove("contentChanged");
        obj.remove("previousSha256");
        obj.remove("migratedFrom");
    }
    out
}

fn resolve_site(origin: &str, allow_signed_key: bool) -> Result<ResolvedSite> {
    if origin.starts_with("signed:") {
        ensure!(allow_signed_key, "DENIED");
        let (fp, app_id) = parse_signed_origin(origin).ok_or(anyhow::anyhow!("DENIED"))?;
        return Ok(ResolvedSite {
            grant_origin: origin.to_owned(),
            identity: json!({"mode":"signed","fingerprint":fp,"appId":app_id}),
            invalid_signature: false,
        });
    }
    let url = url::Url::parse(origin).map_err(|_| anyhow::anyhow!("DENIED"))?;
    match url.scheme() {
        "https" => {
            ensure!(url.origin().ascii_serialization() == origin, "DENIED");
            Ok(ResolvedSite {
                grant_origin: origin.to_owned(),
                identity: json!({"mode":"https"}),
                invalid_signature: false,
            })
        }
        "file" => {
            ensure!(
                origin == url.as_str() && windows::local_document(&url),
                "DENIED"
            );
            let path = positron::identity::file_url_to_path(&url)?;
            match positron::identity::inspect_local_file(&path) {
                Ok(id @ positron::identity::LocalIdentity::Signed { .. }) => Ok(ResolvedSite {
                    grant_origin: id.signed_grant_origin().unwrap(),
                    identity: id.to_json(),
                    invalid_signature: false,
                }),
                Ok(id @ positron::identity::LocalIdentity::Unsigned { .. }) => Ok(ResolvedSite {
                    grant_origin: origin.to_owned(),
                    identity: id.to_json(),
                    invalid_signature: false,
                }),
                Ok(id @ positron::identity::LocalIdentity::InvalidSignature { .. }) => {
                    Ok(ResolvedSite {
                        grant_origin: origin.to_owned(),
                        identity: id.to_json(),
                        invalid_signature: true,
                    })
                }
                Err(_) => Ok(ResolvedSite {
                    grant_origin: origin.to_owned(),
                    identity: json!({"mode":"unsigned"}),
                    invalid_signature: false,
                }),
            }
        }
        _ => bail!("DENIED"),
    }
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

    fn resolve_effective_grant(
        &mut self,
        prefix: &str,
        app: &str,
        origin: &str,
        site: &mut ResolvedSite,
        persist: bool,
    ) -> Result<Option<V>> {
        if site.identity["mode"] == "signed" {
            if let Some(mut g) = self.grants.get(app).cloned() {
                if persist
                    && (g["lastOrigin"] != origin
                        || g["identity"]["sha256"] != site.identity["sha256"])
                {
                    g["identity"] = clean_identity(&site.identity);
                    if origin.starts_with("file:") {
                        g["lastOrigin"] = origin.into();
                    }
                    self.save_grant(app, g.clone())?;
                }
                return Ok(Some(g));
            }
            return Ok(None);
        }
        if site.identity["mode"] == "unsigned" {
            let current_sha = site.identity["sha256"].as_str().map(str::to_owned);
            if let Some(mut g) = self.grants.get(app).cloned() {
                if let Some(cur) = current_sha {
                    match g["identity"]["sha256"].as_str().map(str::to_owned) {
                        Some(old) if old == cur => {}
                        Some(old) => {
                            site.identity["contentChanged"] = true.into();
                            site.identity["previousSha256"] = old.into();
                        }
                        None => {
                            if persist {
                                g["identity"] = clean_identity(&site.identity);
                                self.save_grant(app, g.clone())?;
                            }
                        }
                    }
                }
                return Ok(Some(g));
            }
            if let Some(cur) = current_sha {
                let matched = self
                    .grants
                    .iter()
                    .find(|(k, g)| {
                        k.starts_with(prefix)
                            && k[prefix.len()..].starts_with("file://")
                            && g["identity"]["mode"] == "unsigned"
                            && g["identity"]["sha256"].as_str() == Some(cur.as_str())
                    })
                    .map(|(_, g)| g.clone());
                if let Some(old_grant) = matched {
                    let mut migrated = old_grant.clone();
                    migrated["origin"] = origin.into();
                    migrated["identity"] = clean_identity(&site.identity);
                    migrated["migratedFrom"] = old_grant["origin"].clone();
                    site.identity["migratedFrom"] = old_grant["origin"].clone();
                    if persist {
                        self.save_grant(app, migrated.clone())?;
                    }
                    return Ok(Some(migrated));
                }
            }
            return Ok(None);
        }
        Ok(self.grants.get(app).cloned())
    }

    pub fn manage_site(&mut self, conn: &str, prefix: &str, q: &V) -> Result<V> {
        let op = s(q, "op")?;
        let p = &q["params"];
        let origin = s(q, "origin")?;
        let allow_signed_key = !matches!(op, "session.open" | "session.probe");
        let mut site = resolve_site(origin, allow_signed_key)?;
        let app = format!("{prefix}{}", site.grant_origin);
        if op == "grant.policy" {
            ensure!(!site.invalid_signature, "SIGNATURE_INVALID");
            return self.set_policy(&app, &site.grant_origin, &site.identity, origin, p);
        }
        if op == "grant.release" {
            return self.release_item(&app, p);
        }
        if op == "grant.revoke" {
            self.revoke(&app, flag(p, "stop"))?;
            return Ok(V::Null);
        }
        if op == "grant.sandbox" {
            ensure!(!site.invalid_signature, "SIGNATURE_INVALID");
            ensure!(
                p.as_object().is_some_and(|fields| fields.len() == 1),
                "INVALID_ARGUMENT"
            );
            let sandbox_mode = positron::platform::SandboxMode::parse(s(p, "sandboxMode")?)?;
            let mut grant = self
                .grants
                .get(&app)
                .cloned()
                .unwrap_or_else(|| new_grant(&site.grant_origin, "basic"));
            ensure!(grant["mode"] != "blocked", "DENIED");
            grant["sandboxMode"] = sandbox_mode.as_str().into();
            if grant["identity"].is_null() {
                grant["identity"] = clean_identity(&site.identity);
            }
            if site.identity["mode"] == "signed" && origin.starts_with("file:") {
                grant["lastOrigin"] = origin.into();
            }
            self.save_grant(&app, grant.clone())?;
            self.disconnect_app(&app);
            return Ok(grant);
        }
        if op == "grant.approve" {
            ensure!(!site.invalid_signature, "SIGNATURE_INVALID");
            let mode = s(p, "mode")?;
            ensure!(
                matches!(mode, "basic" | "full" | "blocked")
                    && p.as_object().is_some_and(|fields| fields.len() == 1),
                "INVALID_ARGUMENT"
            );
            let mut grant = new_grant(&site.grant_origin, mode);
            grant["identity"] = clean_identity(&site.identity);
            if site.identity["mode"] == "signed" && origin.starts_with("file:") {
                grant["lastOrigin"] = origin.into();
            }
            if mode != "blocked" {
                if let Some(saved) = self.grants.get(&app) {
                    let unsigned_changed = site.identity["mode"] == "unsigned"
                        && site.identity["sha256"].is_string()
                        && saved["identity"]["sha256"].is_string()
                        && saved["identity"]["sha256"] != site.identity["sha256"];
                    grant["policies"] = saved["policies"].clone();
                    if !unsigned_changed && saved["sandboxMode"].is_string() {
                        grant["sandboxMode"] = saved["sandboxMode"].clone();
                    }
                    if unsigned_changed {
                        if let Some(rules) = saved["rules"].as_object() {
                            let kept: serde_json::Map<String, V> = rules
                                .iter()
                                .filter(|(_, r)| r["decision"] == "deny")
                                .map(|(k, v)| (k.clone(), v.clone()))
                                .collect();
                            if !kept.is_empty() {
                                grant["rules"] = V::Object(kept);
                            }
                        }
                    } else {
                        grant["rules"] = saved["rules"].clone();
                    }
                    if grant["lastOrigin"].is_null() && saved["lastOrigin"].is_string() {
                        grant["lastOrigin"] = saved["lastOrigin"].clone();
                    }
                    if grant["identity"]["pubKey"].is_null()
                        && saved["identity"]["mode"] == "signed"
                    {
                        grant["identity"] = saved["identity"].clone();
                    }
                }
            }
            self.save_grant(&app, grant.clone())?;
            self.disconnect_app(&app);
            return Ok(grant);
        }
        let effective_sandbox = |grant: Option<&V>, changed: bool| -> &'static str {
            if changed {
                return "sandbox";
            }
            match grant.and_then(|g| g["sandboxMode"].as_str()) {
                Some("unsandboxed") => "unsandboxed",
                _ => "sandbox",
            }
        };
        if op == "session.probe" {
            if site.invalid_signature {
                return Ok(json!({
                    "available": false,
                    "reason": "SIGNATURE_INVALID",
                    "protocolVersion": protocol_version(),
                    "runtimeVersion": env!("CARGO_PKG_VERSION"),
                    "platform": std::env::consts::OS,
                    "sandboxMode": "sandbox",
                    "identity": site.identity,
                }));
            }
            let grant = self.resolve_effective_grant(prefix, &app, origin, &mut site, false)?;
            let raw_mode = grant
                .as_ref()
                .and_then(|g| g["mode"].as_str())
                .unwrap_or("basic");
            let changed = flag(&site.identity, "contentChanged");
            let effective_mode = if raw_mode == "full" && changed {
                "basic"
            } else {
                raw_mode
            };
            let sandbox_mode = effective_sandbox(grant.as_ref(), changed);
            let caps: Vec<_> = capabilities().collect();
            if effective_mode == "blocked" {
                return Ok(json!({
                    "available": false,
                    "reason": "DENIED",
                    "mode": "blocked",
                    "sandboxMode": "sandbox",
                    "protocolVersion": protocol_version(),
                    "runtimeVersion": env!("CARGO_PKG_VERSION"),
                    "platform": std::env::consts::OS,
                    "identity": site.identity,
                    "capabilities": caps,
                }));
            }
            return Ok(json!({
                "available": true,
                "mode": effective_mode,
                "sandboxMode": sandbox_mode,
                "protocolVersion": protocol_version(),
                "runtimeVersion": env!("CARGO_PKG_VERSION"),
                "platform": std::env::consts::OS,
                "identity": site.identity,
                "capabilities": caps,
            }));
        }
        ensure!(op == "session.open", "NOT_SUPPORTED");
        ensure!(!site.invalid_signature, "SIGNATURE_INVALID");
        let doc = s(q, "doc")?;
        ensure!(!doc.is_empty(), "DENIED");
        ensure!(!self.sessions.contains_key(conn), "CONFLICT");
        let grant = self.resolve_effective_grant(prefix, &app, origin, &mut site, true)?;
        let raw_mode = match grant.as_ref() {
            Some(g) => s(g, "mode")?,
            None => "basic",
        };
        ensure!(matches!(raw_mode, "basic" | "full"), "DENIED");
        let changed = flag(&site.identity, "contentChanged");
        let mode = if raw_mode == "full" && changed {
            "basic"
        } else {
            raw_mode
        };
        let sandbox_mode = effective_sandbox(grant.as_ref(), changed);
        let session = json!({
            "app": app,
            "origin": origin,
            "grantOrigin": site.grant_origin,
            "mode": mode,
            "sandboxMode": sandbox_mode,
            "doc": doc,
            "identity": site.identity,
            "sessionId": id(),
            "revision": id(),
        });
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
        if next["identity"].is_null() {
            next["identity"] = clean_identity(identity);
        }
        if identity["mode"] == "signed" && page_origin.starts_with("file:") {
            next["lastOrigin"] = page_origin.into();
        }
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
        let p = &q["params"];
        let sandboxed = session["sandboxMode"].as_str() != Some("unsandboxed");
        // Explicit `root: "host"` is strictly forbidden in Sandbox Mode (even under full access).
        if sandboxed && (group == "files" || group == "monitor") {
            let explicit_host = |v: &V| {
                positron::pathref::PathRef::parse(v)
                    .is_ok_and(|r| r.root == positron::pathref::PathRoot::Host && !r.legacy_host)
            };
            if explicit_host(&p["ref"]) || explicit_host(&p["from"]) || explicit_host(&p["to"]) {
                bail!("SANDBOX_RESTRICTED");
            }
        }
        if session["mode"] == "full" || group == "session" {
            return Ok(Vec::new());
        }
        let content_changed = flag(&session["identity"], "contentChanged");
        let app = s(session, "app")?;
        let grant = self.grants.get(app).unwrap_or(&V::Null);
        if !q["decision"].is_null() {
            ensure!(q["revision"] == session["revision"], "REVOKED");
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
        if op == "proc.start" && (p["io"] == "pty" || p["shell"].is_string()) {
            ensure!(policies["terminal"] != "deny", "DENIED");
        }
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
        if op == "artifact.ensure" && !content_changed {
            if let Some(sha) = p["sha256"].as_str() {
                let lower = sha.to_ascii_lowercase();
                if positron::artifact::is_cached(&home(), &lower) {
                    return Ok(Vec::new());
                }
            }
        }
        if matches!(op, "fs.readAt" | "fs.writeAt" | "fs.close") {
            if let Some(hid) = p["handleId"].as_str() {
                if self.data.handles.owns(conn, hid) {
                    return Ok(Vec::new());
                }
            }
        }
        // App-owned isolated storage (`root: "app" | "cache"`) and read-only `artifact:*`
        // are auto-authorized in basic mode unless files are denied or unsigned content changed.
        if (group == "files" || group == "monitor") && op != "fs.select" && !content_changed {
            let app_owned = if op == "fs.move" {
                positron::pathref::PathRef::parse(&p["from"]).is_ok_and(|r| r.is_app_owned())
                    && positron::pathref::PathRef::parse(&p["to"]).is_ok_and(|r| r.is_app_owned())
            } else {
                positron::pathref::PathRef::parse(&p["ref"]).is_ok_and(|r| r.is_app_owned())
            };
            if app_owned {
                return Ok(Vec::new());
            }
            if op != "fs.move" {
                if let Ok(pref) = positron::pathref::PathRef::parse(&p["ref"]) {
                    if pref.is_read_only() {
                        let writing = matches!(op, "fs.write.open" | "fs.mkdir" | "fs.remove")
                            || (op == "fs.open" && p["mode"] != "read");
                        ensure!(!writing, "ACCESS_DENIED");
                        return Ok(Vec::new());
                    }
                }
            }
        }
        // Still enforce remembered "deny" rules even when content changed; only skip silent "always" reuse.
        let remembered = remembered_access(grant, op, p)? && !content_changed;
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
        if (!content_changed
            && ((policy == "metrics" && op == "system.snapshot")
                || (policy == "list" && matches!(op, "job.list" | "service.list"))))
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
        let page_origin = s(session, "origin")?.to_owned();
        let grant_origin = session["grantOrigin"]
            .as_str()
            .unwrap_or(&page_origin)
            .to_owned();
        let session_identity = session["identity"].clone();
        let content_changed = flag(&session_identity, "contentChanged");
        let mut next = if content_changed {
            let mut g = self
                .grants
                .get(&app)
                .cloned()
                .unwrap_or_else(|| new_grant(&grant_origin, "basic"));
            ensure!(g["mode"] != "blocked", "DENIED");
            g["mode"] = "basic".into();
            g["sandboxMode"] = "sandbox".into();
            g
        } else {
            self.basic_grant(&app, &grant_origin)?
        };
        if content_changed && q["decision"] == "always" {
            // Re-trusting a modified unsigned file must never resurrect stale "always" rules.
            if let Some(rules) = next["rules"].as_object_mut() {
                rules.retain(|_, r| r["decision"] == "deny");
            }
            next["identity"] = clean_identity(&session_identity);
            if let Some(ss) = self.sessions.get_mut(conn) {
                ss["identity"] = clean_identity(&session_identity);
            }
        } else if !content_changed {
            next["identity"] = clean_identity(&session_identity);
            if session_identity["mode"] == "signed" && page_origin.starts_with("file:") {
                next["lastOrigin"] = page_origin.into();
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
        self.save_grant(&app, next)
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
        Ok(json!({"path":path,"selectionId":selection_id}))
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

    #[test]
    fn unsigned_file_identity_migrates_by_hash_and_downgrades_on_change() -> Result<()> {
        let (mut st, _) = initialize(Connection::open_in_memory()?)?;
        let dir = std::env::temp_dir().join(format!("positron-unsigned-{}", id()));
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

        // Moving the identical file to file_b silently migrates the unsigned grant by SHA-256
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
        assert_eq!(info_b["identity"]["migratedFrom"], origin_a);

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
        let dir = std::env::temp_dir().join(format!("positron-signed-{}", id()));
        fs::create_dir_all(&dir)?;
        let key_json = positron::identity::generate_keypair_json();
        let priv_key = key_json["privateKey"].as_str().unwrap();

        let v1_path = dir.join("agent-v1.html");
        let v2_path = dir.join("agent-v2.html");
        let v1_signed = positron::identity::sign_html_bytes(
            b"<!doctype html><html><body>Agent v1</body></html>",
            priv_key,
            "dev.positron.agent",
        )?;
        let v2_signed = positron::identity::sign_html_bytes(
            b"<!doctype html><html><body>Agent v2 upgraded</body></html>",
            priv_key,
            "dev.positron.agent",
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
        assert_eq!(info_v2["identity"]["appId"], "dev.positron.agent");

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
        let dir = std::env::temp_dir().join(format!("positron-sandbox-{}", id()));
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
