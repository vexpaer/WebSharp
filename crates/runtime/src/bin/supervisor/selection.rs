//! Native directory/file selection is implicit authorization for one document.
//! Choosing a folder grants sandboxed management inside it (or reports its path in global mode).
use super::*;
use std::path::{Component, Path};

use os::{inspect, FileIdentity};

pub struct Selection {
    pub id: String,
    pub path: PathBuf,
    pub access: String,
    directory: bool,
    identity: FileIdentity,
}

// Validate picker fields before launching the native OS dialog.
pub(super) fn action(p: &V) -> Result<&'static str> {
    ensure!(
        p.as_object().is_some_and(|o| o.len() == 2),
        "INVALID_ARGUMENT"
    );
    Ok(match (s(p, "kind")?, s(p, "access")?) {
        ("directory", "readwrite") => "读取、修改和管理此文件夹及子目录中的文件",
        ("directory", "read") => "读取此文件夹及子目录中的文件",
        ("directory", "create") => "在此文件夹中新建文件",
        ("file", "readwrite") => "读取和修改此文件",
        ("file", "read") => "读取此文件",
        _ => bail!("INVALID_ARGUMENT"),
    })
}

impl Selection {
    pub fn pick(origin: &str, p: &V, from_none: bool) -> Result<Self> {
        let action = action(p)?;
        let directory = p["kind"] == "directory";
        let access = s(p, "access")?;
        let title = if from_none {
            format!("为 {origin} 选择工作目录（进入沙箱访问）· {action}")
        } else {
            format!("本次允许 {origin} {action}")
        };
        let dialog = rfd::FileDialog::new().set_title(title);
        let path = if directory {
            dialog.pick_folder()
        } else {
            dialog.pick_file()
        }
        .ok_or(anyhow::anyhow!("CANCELLED"))?;
        Self::new(path, directory, access)
    }

    pub fn new(path: PathBuf, directory: bool, access: &str) -> Result<Self> {
        #[cfg(windows)]
        ensure!(
            matches!(path.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), std::path::Prefix::Disk(_))),
            "DENIED"
        );
        ensure!(path.is_absolute() && path.parent().is_some(), "DENIED");
        let (_, info) = inspect(&path)?;
        ensure!(directory == info.is_dir, "DENIED");
        let anchor = if directory {
            path.as_path()
        } else {
            path.parent().unwrap()
        };
        let identity = inspect(anchor)?.1.identity;
        Ok(Self {
            id: id(),
            path,
            access: access.into(),
            directory,
            identity,
        })
    }

    pub fn resolve_rel(&self, rel: &str) -> Result<PathBuf> {
        let norm = websharp::pathref::normalize_rel_path(rel)?;
        if !self.directory {
            ensure!(norm.as_os_str().is_empty(), "DENIED");
            return Ok(self.path.clone());
        }
        websharp::pathref::resolve_contained(&self.path, &norm)
    }

    // Keep directory handles alive through the operation (including write
    // commit). Never follow a junction/symlink or infer scope from a string prefix.
    pub fn cover_path(&self, op: &str, p: &V, path: &Path) -> Result<Option<Vec<File>>> {
        let allowed = match op {
            "fs.read.open" | "fs.stat" => self.access != "create",
            "fs.list" => self.directory && self.access != "create",
            "fs.mkdir" | "fs.remove" | "fs.move.from" | "fs.move.to" => {
                self.directory && self.access == "readwrite"
            }
            "fs.write.open" => match s(p, "mode")? {
                "create" => self.directory && self.access != "read",
                "replace" | "append" => self.access == "readwrite",
                _ => false,
            },
            "fs.open" => match s(p, "mode")? {
                "read" => self.access != "create",
                "create" => self.directory && self.access != "read",
                "readwrite" | "truncate" => self.access == "readwrite",
                _ => false,
            },
            _ => false,
        };
        if !allowed {
            return Ok(None);
        }
        if !path.starts_with(&self.path) || (!self.directory && path != self.path) {
            return Ok(None);
        }
        let anchor = if self.directory {
            self.path.as_path()
        } else {
            self.path.parent().unwrap()
        };
        if self.access == "create" && path.parent() != Some(anchor) {
            return Ok(None);
        }
        let raw = path.to_string_lossy();
        ensure!(!raw.contains('\0'), "DENIED");
        #[cfg(windows)]
        ensure!(raw.len() < 2 || !raw[2..].contains(':'), "DENIED");
        let mut held = Vec::new();
        let mut found = false;
        for part in path.components() {
            match part {
                Component::Prefix(_) | Component::RootDir => continue,
                Component::Normal(name) => {
                    #[cfg(windows)]
                    {
                        let name = name.to_string_lossy();
                        ensure!(!name.ends_with(['.', ' ']), "DENIED");
                    }
                    #[cfg(not(windows))]
                    let _ = name;
                }
                _ => bail!("DENIED"),
            }
        }
        let allow_missing_ancestors = op == "fs.mkdir" && flag(p, "recursive");
        for dir in path
            .ancestors()
            .skip(1)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
        {
            if dir.parent().is_none() && dir != anchor {
                continue;
            }
            // On Unix (e.g., macOS /var -> /private/var), system prefixes above
            // the selected anchor may be OS-managed symlinks; anchor itself and
            // every directory beneath it are strictly verified with O_NOFOLLOW.
            #[cfg(unix)]
            if !dir.starts_with(anchor) {
                continue;
            }
            if allow_missing_ancestors && found && !dir.exists() {
                continue;
            }
            let (handle, info) = inspect(dir)?;
            ensure!(info.is_dir, "DENIED");
            if dir == anchor {
                ensure!(info.identity == self.identity, "REVOKED");
                found = true;
            }
            held.push(handle);
        }
        if path == anchor {
            ensure!(op == "fs.list" || op == "fs.stat", "DENIED");
            let (handle, info) = inspect(path)?;
            ensure!(info.identity == self.identity, "REVOKED");
            held.push(handle);
        } else {
            ensure!(found, "DENIED");
            let may_not_exist = matches!(op, "fs.mkdir" | "fs.move.to")
                || (matches!(op, "fs.write.open" | "fs.open")
                    && matches!(
                        p["mode"].as_str(),
                        Some("create" | "readwrite" | "truncate" | "append")
                    ));
            if !(may_not_exist && !path.exists()) {
                let (handle, info) = inspect(path)?;
                if !info.is_dir {
                    ensure!(info.nlink == 1, "DENIED");
                }
                if !matches!(
                    op,
                    "fs.write.open" | "fs.remove" | "fs.move.from" | "fs.move.to"
                ) {
                    held.push(handle);
                }
            }
        }
        Ok(Some(held))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picker_is_implicit_and_selecting_from_none_enters_sandbox() -> Result<()> {
        let (mut st, _) = initialize(Connection::open_in_memory()?)?;
        let site = "https://first.test:8443";
        let open = |st: &mut State, conn: &str, profile: &str, origin: &str| {
            st.request(
                conn,
                profile,
                &json!({"op":"session.open","origin":origin,"doc":conn}),
            )
        };
        // Set localAccess to "none" first.
        st.request(
            "ui",
            "p",
            &json!({"op":"grant.localAccess","origin":site,"params":{"localAccess":"none"}}),
        )?;
        let sid = open(&mut st, "a", "p", site)?;
        assert_eq!(st.sessions["a"]["localAccess"], "none");

        // In "none" mode, direct app storage & processes are denied.
        assert_eq!(
            st.authorize(
                "a",
                &json!({"op":"fs.storage.request","sessionId":sid,"params":{}})
            )
            .unwrap_err()
            .to_string(),
            "DENIED"
        );
        assert_eq!(
            st.authorize(
                "a",
                &json!({"op":"process.shell","sessionId":sid,"params":{"shell":"sh","command":"echo hi"}})
            )
            .unwrap_err()
            .to_string(),
            "DENIED"
        );

        // fs.select requires no pre-prompt ("目录选择即授权").
        let select = json!({"op":"fs.select","sessionId":sid,"params":{"kind":"directory","access":"readwrite"}});
        st.authorize("a", &select)?;
        // Cancelling the OS picker leaves localAccess at "none" and adds no selection.
        assert_eq!(st.sessions["a"]["localAccess"], "none");
        assert!(st.selections.is_empty());

        // Completing selection directly enters "sandbox" mode!
        let tmp = tempfile::tempdir()?;
        let selected = st.accept_selection(
            "a",
            &select,
            Selection::new(tmp.path().into(), true, "readwrite")?,
        )?;
        assert_eq!(selected["localAccess"], "sandbox");
        assert_eq!(st.sessions["a"]["localAccess"], "sandbox");
        assert_eq!(st.grants[&format!("p|{site}")]["localAccess"], "sandbox");

        // Selection is bound to the active document; another tab cannot use it.
        let peer = open(&mut st, "b", "p", site)?;
        let selected_root = selected["ref"]["root"].as_str().unwrap();
        assert_eq!(
            st.authorize(
                "b",
                &json!({"op":"fs.list","sessionId":peer,"params":{"ref":{"root":selected_root,"path":""}}})
            )
            .unwrap_err()
            .to_string(),
            "DENIED"
        );

        // Explicitly blocking the files category still denies fs.select.
        st.request(
            "ui",
            "p",
            &json!({"op":"grant.policy","origin":site,"params":{"category":"files","policy":"deny"}}),
        )?;
        assert!(st.selections.is_empty());
        assert_eq!(
            st.authorize("a", &select).unwrap_err().to_string(),
            "DENIED"
        );
        Ok(())
    }

    #[test]
    fn project_access_covers_workspace_management_and_ends_with_session() -> Result<()> {
        let (mut state, _listener) = initialize(Connection::open_in_memory()?)?;
        let root = tempfile::tempdir()?;
        let project = root.path().join("工作区");
        fs::create_dir_all(project.join("src"))?;
        let file = project.join("src").join("demo.txt");
        fs::write(&file, "Hello")?;
        fs::write(project.join("another"), "test")?;
        let open = json!({"op":"session.open","origin":"https://code.test","doc":"a"});
        let sid = state.request("one", "profile", &open)?;
        let select = json!({"op":"fs.select","sessionId":sid,"params":{"kind":"directory","access":"readwrite"}});
        // Implicit consent: authorize succeeds without a separate browser popup.
        state.authorize("one", &select)?;
        assert!(state.selections.is_empty());
        let item = Selection::new(project.clone(), true, "readwrite")?;
        let selected = state.accept_selection("one", &select, item)?;
        assert_eq!(selected["displayPath"], project.to_str().unwrap());
        let rel = |path: &Path| {
            json!({
                "root": selected["ref"]["root"],
                "path": path.strip_prefix(&project).unwrap_or(path).to_string_lossy().replace('\\', "/")
            })
        };
        let request = |op: &str, path: &Path| {
            let r = rel(path);
            let params = match op {
                "process.shell" => json!({"shell":"cmd","command":"echo ok"}),
                "terminal.open" => json!({"shell":"cmd"}),
                "fs.move" => json!({"from":r,"to":rel(&project.join("src/moved.txt"))}),
                _ => json!({"ref":r,"mode":"replace"}),
            };
            json!({"op":op,"sessionId":sid,"params":params})
        };
        let artifacts = json!({"op":"artifact.list","sessionId":sid,"params":{}});
        assert_eq!(
            state.authorize("one", &artifacts).unwrap_err().to_string(),
            "PERMISSION_REQUIRED"
        );
        let mut list = request("fs.list", &project);
        list["params"]["limit"] = 1.into();
        // Simulate a revoke between the directory read and publication.
        let work = state.directory("one", &list)?.unwrap();
        let pending = work.execute("one", &list["params"])?.unwrap();
        state.revoke_streams("one", |scope| scope.affected("files"));
        assert_eq!(
            state.publish_page("one", pending).unwrap_err().to_string(),
            "REVOKED"
        );
        assert!(state.cursors.is_empty());
        let page = state.request("one", "profile", &list)?;
        assert!(page["next"].is_string());
        list["params"]["cursor"] = page["next"].clone();
        state.request("one", "profile", &list)?;

        // Workspace management (stat, read, write, mkdir, move, remove inside dir) is covered!
        for op in ["fs.stat", "fs.read.open", "fs.write.open", "fs.stat"] {
            state.request("one", "profile", &request(op, &file))?;
        }
        state.request(
            "one",
            "profile",
            &json!({"op":"fs.mkdir","sessionId":sid,"params":{"ref":rel(&project.join("nested/sub")),"recursive":true}}),
        )?;
        assert!(project.join("nested/sub").is_dir());
        state.request("one", "profile", &request("fs.move", &file))?;
        assert!(project.join("src/moved.txt").is_file());
        // Cannot delete or move the selected workspace root itself!
        assert_eq!(
            state
                .request(
                    "one",
                    "profile",
                    &json!({"op":"fs.remove","sessionId":sid,"params":{"ref":rel(&project),"recursive":true}})
                )
                .unwrap_err()
                .to_string(),
            "DENIED"
        );

        // Monitoring, terminal, shell, and system info remain independent permissions!
        for op in [
            "fs.watch.subscribe",
            #[cfg(windows)]
            "terminal.open",
            "process.shell",
            "environment.inspect",
        ] {
            assert_eq!(
                state
                    .request(
                        "one",
                        "profile",
                        &request(op, &project.join("src/moved.txt"))
                    )
                    .unwrap_err()
                    .to_string(),
                "PERMISSION_REQUIRED"
            );
        }
        assert!(state
            .request("one", "profile", &request("fs.list", root.path()))
            .is_err());
        assert!(state
            .request(
                "one",
                "profile",
                &request("fs.read.open", &project.join("..").join("other"))
            )
            .is_err());
        assert!(state.grants.is_empty());
        let status = state.request("ui", "profile", &json!({"op":"admin.status"}))?;
        assert_eq!(status["selections"].as_array().unwrap().len(), 1);
        let mut read = request("fs.read.open", &project.join("src/moved.txt"));
        read["sessionId"] = state.request(
            "two",
            "profile",
            &json!({"doc":"b", "op":"session.open","origin":"https://code.test"}),
        )?;
        assert!(state.request("two", "profile", &read).is_err());
        // Removal prepared before disconnect is aborted at commit point.
        let remove = json!({"op":"fs.remove","sessionId":sid,"params":{"ref":rel(&project.join("src/moved.txt"))}});
        let pending = state.directory("one", &remove)?.unwrap();
        state.close("one");
        assert_eq!(
            pending
                .execute("one", &remove["params"])
                .err()
                .unwrap()
                .to_string(),
            "REVOKED"
        );
        assert_eq!(fs::read(project.join("src/moved.txt"))?, b"Hello");
        assert!(state.selections.is_empty() && state.data.tickets.lock().unwrap().is_empty());
        let late = Selection::new(project, true, "readwrite")?;
        assert!(state.accept_selection("one", &select, late).is_err());
        Ok(())
    }

    #[test]
    fn selected_only_and_removal_limit_access_without_disconnecting() -> Result<()> {
        let (mut st, _) = initialize(Connection::open_in_memory()?)?;
        let origin = "https://code.test";
        let sid = st.request(
            "conn",
            "profile",
            &json!({"op":"session.open","origin":origin,"doc":"page"}),
        )?;
        let policy = |st: &mut State, policy: &str| {
            st.request("ui","profile",&json!({"op":"grant.policy","origin":origin,"params":{"category":"files","policy":policy}}))
        };
        policy(&mut st, "selected")?;
        let root = tempfile::tempdir()?;
        let file = |name: &str| root.path().join(name);
        let select =
            json!({"op":"fs.select","sessionId":sid,"params":{"kind":"file","access":"read"}});
        // Under "selected" policy, fs.select still works implicitly, while app storage is denied.
        st.authorize("conn", &select)?;
        assert_eq!(
            st.authorize(
                "conn",
                &json!({"op":"fs.storage.request","sessionId":sid,"params":{}})
            )
            .unwrap_err()
            .to_string(),
            "DENIED"
        );
        for name in ["first", "second"] {
            fs::write(file(name), b"ok")?;
            st.accept_selection("conn", &select, Selection::new(file(name), false, "read")?)?;
        }
        let key = st.selections["conn"][0].id.clone();
        let second = st.selections["conn"][1].id.clone();
        let read = |name: &str| json!({"op":"fs.read.open","sessionId":sid,"params":{"ref":{"root":format!("selection:{}",if name=="first"{&key}else{&second}),"path":""}}});
        let release = json!({"op":"grant.release","origin":origin,"params":{"id":key}});
        assert!(st.request("ui", "other", &release).is_err());
        st.request("conn", "profile", &read("first"))?;
        assert_eq!(st.data.tickets.lock().unwrap().len(), 1);
        st.request("ui", "profile", &release)?;
        assert!(st.data.tickets.lock().unwrap().is_empty());
        assert_eq!(
            st.request("conn", "profile", &read("first"))
                .unwrap_err()
                .to_string(),
            "DENIED"
        );
        st.request("conn", "profile", &read("second"))?;
        policy(&mut st, "deny")?;
        assert!(st.selections.is_empty() && st.data.tickets.lock().unwrap().is_empty());
        assert_eq!(
            st.request("conn", "profile", &read("second"))
                .unwrap_err()
                .to_string(),
            "DENIED"
        );
        policy(&mut st, "ask")?;
        // Revoking a selection invalidates its reference permanently.
        assert_eq!(
            st.request("conn", "profile", &read("second"))
                .unwrap_err()
                .to_string(),
            "DENIED"
        );
        Ok(())
    }

    #[test]
    fn selected_items_do_not_cover_siblings_links_or_replacements() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path().join("project");
        fs::create_dir(&root)?;
        let file = root.join("one");
        fs::write(&file, "one")?;
        let folder = Selection::new(root.clone(), true, "read")?;
        let single = Selection::new(file.clone(), false, "readwrite")?;
        let export = Selection::new(root.clone(), true, "create")?;
        let replace = json!({"mode":"replace"});
        assert!(folder
            .cover_path("fs.write.open", &replace, &file)?
            .is_none());
        assert!(folder.cover_path("fs.remove", &replace, &file)?.is_none());
        assert!(single
            .cover_path("fs.read.open", &replace, &file)?
            .is_some());
        assert!(single.cover_path("fs.remove", &replace, &file)?.is_none());
        assert!(single.resolve_rel("two").is_err());
        assert!(folder.resolve_rel("../project-two").is_err());
        assert!(export
            .cover_path("fs.read.open", &replace, &file)?
            .is_none());
        assert!(export
            .cover_path(
                "fs.write.open",
                &json!({"mode":"create"}),
                &root.join("new")
            )?
            .is_some());
        fs::hard_link(&file, tmp.path().join("outside"))?;
        assert!(folder.cover_path("fs.read.open", &replace, &file).is_err());
        fs::rename(&root, tmp.path().join("old"))?;
        fs::create_dir(&root)?;
        assert!(folder.cover_path("fs.list", &replace, &root).is_err());
        Ok(())
    }
}
