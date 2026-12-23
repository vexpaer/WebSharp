//! A site may remember the kind of access it can request through the picker.
//! Only a native selection gives one document access to an actual item.
use super::*;
use std::path::{Component, Path};

#[cfg(windows)]
type FileIdentity = (u32, u32, u32);
#[cfg(unix)]
type FileIdentity = (u64, u64);

struct InspectedMeta {
    is_dir: bool,
    identity: FileIdentity,
    nlink: u64,
}

pub struct Selection {
    pub id: String,
    pub path: PathBuf,
    pub access: String,
    directory: bool,
    identity: FileIdentity,
}

#[cfg(windows)]
fn inspect(path: &Path) -> Result<(File, InspectedMeta)> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::*;
    let file = fs::OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)
        .open(path)?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: the file owns a valid handle and info is an initialized out buffer.
    ensure!(
        unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } != 0,
        "IO_ERROR"
    );
    ensure!(
        info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT == 0,
        "DENIED"
    );
    Ok((
        file,
        InspectedMeta {
            is_dir: info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0,
            identity: (
                info.dwVolumeSerialNumber,
                info.nFileIndexHigh,
                info.nFileIndexLow,
            ),
            nlink: info.nNumberOfLinks as u64,
        },
    ))
}

#[cfg(unix)]
fn inspect(path: &Path) -> Result<(File, InspectedMeta)> {
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
    let lmeta = fs::symlink_metadata(path)?;
    ensure!(!lmeta.file_type().is_symlink(), "DENIED");
    let file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open(path)?;
    let fmeta = file.metadata()?;
    ensure!(
        (fmeta.dev(), fmeta.ino()) == (lmeta.dev(), lmeta.ino()),
        "REVOKED"
    );
    Ok((
        file,
        InspectedMeta {
            is_dir: fmeta.is_dir(),
            identity: (fmeta.dev(), fmeta.ino()),
            nlink: fmeta.nlink(),
        },
    ))
}

// Validate before prompting. Only these two fields may become a saved scope.
pub(super) fn action(p: &V) -> Result<&'static str> {
    ensure!(
        p.as_object().is_some_and(|o| o.len() == 2),
        "INVALID_ARGUMENT"
    );
    Ok(match (s(p, "kind")?, s(p, "access")?) {
        ("directory", "readwrite") => "读取、修改和新建此文件夹及子目录中的文件",
        ("directory", "read") => "读取此文件夹及子目录中的文件",
        ("directory", "create") => "在此文件夹中新建文件",
        ("file", "readwrite") => "读取和修改此文件",
        ("file", "read") => "读取此文件",
        _ => bail!("INVALID_ARGUMENT"),
    })
}

// A folder includes individual files. Creating files alone never implies reading.
pub(super) fn includes(scope: &V, request: &V) -> bool {
    (scope["kind"] == request["kind"] || scope["kind"] == "directory")
        && (scope["access"] == request["access"] || scope["access"] == "readwrite")
}

impl Selection {
    pub fn pick(origin: &str, p: &V) -> Result<Self> {
        let action = action(p)?;
        let directory = p["kind"] == "directory";
        let access = s(p, "access")?;
        let dialog = rfd::FileDialog::new().set_title(format!("本次允许 {origin} {action}"));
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
        Ok(if norm.as_os_str().is_empty() {
            self.path.clone()
        } else {
            self.path.join(norm)
        })
    }

    // Keep directory handles alive through the operation (including write
    // commit). Never follow a junction/symlink or infer scope from a string prefix.
    pub fn cover(&self, op: &str, p: &V) -> Result<Option<Vec<File>>> {
        let Some(raw) = p["ref"]["path"].as_str() else {
            return Ok(None);
        };
        if let Some(root) = p["ref"]["root"].as_str() {
            if let Some(sel_id) = root.strip_prefix("selection:") {
                if sel_id != self.id {
                    return Ok(None);
                }
                let resolved = self.resolve_rel(raw)?;
                return self.cover_path(op, p, &resolved);
            }
            if root != "host" {
                return Ok(None);
            }
        }
        self.cover_path(op, p, Path::new(raw))
    }

    pub fn cover_path(&self, op: &str, p: &V, path: &Path) -> Result<Option<Vec<File>>> {
        let allowed = match op {
            "fs.read.open" | "fs.stat" => self.access != "create",
            "fs.list" => self.directory && self.access != "create",
            "fs.write.open" => match s(p, "mode")? {
                "create" => self.directory && self.access != "read",
                "replace" => self.access == "readwrite",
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
            let is_create = matches!(op, "fs.write.open" | "fs.open")
                && matches!(
                    p["mode"].as_str(),
                    Some("create" | "readwrite" | "truncate")
                )
                && !path.exists();
            if !is_create {
                let (handle, info) = inspect(path)?;
                if !info.is_dir {
                    ensure!(info.nlink == 1, "DENIED");
                }
                if op != "fs.write.open" {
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
    fn picker_permission_does_not_grant_paths_and_never_widens() -> Result<()> {
        let (mut st, _) = initialize(Connection::open_in_memory()?)?;
        let site = "https://first.test:8443";
        let open = |st: &mut State, conn: &str, profile: &str, origin: &str| {
            st.request(
                conn,
                profile,
                &json!({"op":"session.open","origin":origin,"doc":conn}),
            )
        };
        let sid = open(&mut st, "a", "p", site)?;
        let picker = |sid: &V, kind: &str, access: &str| json!({"op":"fs.select","sessionId":sid,"params":{"kind":kind,"access":access}});
        let read = picker(&sid, "directory", "read");
        let edit = picker(&sid, "directory", "readwrite");
        let required = |st: &mut State, conn: &str, q: &V| {
            assert_eq!(
                st.authorize(conn, q).unwrap_err().to_string(),
                "PERMISSION_REQUIRED"
            );
        };
        required(&mut st, "a", &read);
        let answer = |st: &State, mut q: V, decision: &str| {
            q["decision"] = decision.into();
            q["revision"] = st.sessions["a"]["revision"].clone();
            q
        };
        let grant = answer(&st, read.clone(), "always");
        st.authorize("a", &grant)?;
        // Cancelling the OS picker here cannot leave either kind of grant.
        assert!(st.grants.is_empty() && st.selections.is_empty());
        required(&mut st, "a", &read);
        let tmp = tempfile::tempdir()?;
        let folder = || Selection::new(tmp.path().into(), true, "read");
        st.accept_selection("a", &grant, folder()?)?;
        let saved = &st.grants[&format!("p|{site}")]["rules"];
        assert_eq!(saved.as_object().unwrap().len(), 1);
        assert_eq!(
            saved.as_object().unwrap().values().next().unwrap()["selection"],
            read["params"]
        );
        st.authorize("a", &picker(&sid, "file", "read"))?;
        required(&mut st, "a", &edit);
        required(&mut st, "a", &picker(&sid, "directory", "create"));
        let peer = open(&mut st, "b", "p", site)?;
        st.authorize("b", &picker(&peer, "directory", "read"))?;
        required(
            &mut st,
            "b",
            &json!({"op":"fs.list","sessionId":peer,"params":{"ref":{"path":tmp.path()}}}),
        );
        for (profile, origin) in [
            ("p", "https://first.test"),
            ("p", "https://another.test"),
            ("other", site),
        ] {
            let conn = id();
            let other = open(&mut st, &conn, profile, origin)?;
            required(&mut st, &conn, &picker(&other, "directory", "read"));
        }
        let refuse = answer(&st, edit.clone(), "deny");
        assert_eq!(
            st.authorize("a", &refuse).unwrap_err().to_string(),
            "DENIED"
        );
        assert_eq!(
            st.authorize("b", &picker(&peer, "directory", "readwrite"))
                .unwrap_err()
                .to_string(),
            "DENIED"
        );
        st.authorize("a", &read)?;
        let reset =
            json!({"op":"grant.policy","origin":site,"params":{"category":"files","policy":"ask"}});
        st.request("ui", "p", &reset)?;
        assert!(st.selections.is_empty());
        assert_eq!(
            st.accept_selection("a", &grant, folder()?)
                .unwrap_err()
                .to_string(),
            "REVOKED"
        );
        required(&mut st, "a", &read);
        required(&mut st, "a", &edit);
        Ok(())
    }

    #[test]
    fn project_access_follows_the_selection_and_ends_with_the_session() -> Result<()> {
        let (mut state, _listener) = initialize(Connection::open_in_memory()?)?;
        let root = tempfile::tempdir()?;
        let project = root.path().join("工作区");
        fs::create_dir_all(project.join("src"))?;
        let file = project.join("src").join("demo.txt");
        fs::write(&file, "Hello")?;
        fs::write(project.join("another"), "test")?;
        let open = json!({"op":"session.open","origin":"https://code.test","doc":"a"});
        let sid = state.request("one", "profile", &open)?;
        let mut select = json!({"op":"fs.select","sessionId":sid,"params":{"kind":"directory","access":"readwrite"}});
        assert_eq!(
            state.authorize("one", &select).unwrap_err().to_string(),
            "PERMISSION_REQUIRED"
        );
        select["revision"] = state.sessions["one"]["revision"].clone();
        select["decision"] = "once".into();
        state.authorize("one", &select)?;
        assert!(state.selections.is_empty());
        let item = Selection::new(project.clone(), true, "readwrite")?;
        state.accept_selection("one", &select, item)?;
        let request = |op: &str, path: &Path| json!({"op":op,"sessionId":sid,"params":{"ref":{"path":path},"mode":"replace"}});
        let mut list = request("fs.list", &project);
        list["params"]["limit"] = 1.into();
        let page = state.request("one", "profile", &list)?;
        assert!(page["next"].is_string());
        list["params"]["cursor"] = page["next"].clone();
        state.request("one", "profile", &list)?;
        for op in ["fs.stat", "fs.read.open", "fs.write.open", "fs.stat"] {
            state.request("one", "profile", &request(op, &file))?;
        }
        for op in [
            "fs.remove",
            "fs.move",
            "fs.watch.subscribe",
            "terminal.open",
            "process.shell",
            "environment.inspect",
        ] {
            assert_eq!(
                state
                    .request("one", "profile", &request(op, &file))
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
        let mut read = request("fs.read.open", &file);
        read["sessionId"] = state.request(
            "two",
            "profile",
            &json!({"doc":"b", "op":"session.open","origin":"https://code.test"}),
        )?;
        assert!(state.request("two", "profile", &read).is_err());
        state.close("one");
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
        let read = |name: &str| json!({"op":"fs.read.open","sessionId":sid,"params":{"ref":{"path":file(name)}}});
        let mut select =
            json!({"op":"fs.select","sessionId":sid,"params":{"kind":"file","access":"read"}});
        assert_eq!(
            st.authorize("conn", &select).unwrap_err().to_string(),
            "PERMISSION_REQUIRED"
        );
        select["revision"] = st.sessions["conn"]["revision"].clone();
        select["decision"] = "once".into();
        for name in ["first", "second"] {
            fs::write(file(name), b"ok")?;
            st.accept_selection("conn", &select, Selection::new(file(name), false, "read")?)?;
        }
        let key = st.selections["conn"][0].id.clone();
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
        assert_eq!(
            st.request("conn", "profile", &read("second"))
                .unwrap_err()
                .to_string(),
            "PERMISSION_REQUIRED"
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
        let reference = |path: &Path| json!({"ref":{"path":path},"mode":"replace"});
        assert!(folder.cover("fs.write.open", &reference(&file))?.is_none());
        assert!(single.cover("fs.read.open", &reference(&file))?.is_some());
        assert!(single
            .cover("fs.read.open", &reference(&root.join("two")))?
            .is_none());
        assert!(folder
            .cover("fs.list", &reference(&tmp.path().join("project-two")))?
            .is_none());
        assert!(export.cover("fs.read.open", &reference(&file))?.is_none());
        assert!(export
            .cover(
                "fs.write.open",
                &json!({"ref":{"path":root.join("new")},"mode":"create"})
            )?
            .is_some());
        fs::hard_link(&file, tmp.path().join("outside"))?;
        assert!(folder.cover("fs.read.open", &reference(&file)).is_err());
        fs::rename(&root, tmp.path().join("old"))?;
        fs::create_dir(&root)?;
        assert!(folder.cover("fs.list", &reference(&root)).is_err());
        Ok(())
    }
}
