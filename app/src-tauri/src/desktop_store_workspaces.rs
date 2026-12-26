//! One store workspace per running process. Selecting another workspace never
//! copies customer records, credentials, WebView storage or paired-phone keys.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, WebviewWindow};

const SCHEMA: &str = "BC-DESKTOP-STORE-WORKSPACES-1";
const DEFAULT_ID: &str = "default";
const MAX_METADATA: u64 = 65536;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    id: String,
    label: String,
    #[serde(default, rename = "centralStoreId", skip_serializing_if = "Option::is_none")]
    central_store_id: Option<String>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Selection { schema: String, active_id: String, entries: Vec<Entry> }
struct Pending { entry: Entry, create: bool, exit_request: Option<String> }

pub(crate) struct StoreWorkspaces {
    default_root: PathBuf,
    control: PathBuf,
    selection: Selection,
    pending: Mutex<Option<Pending>>,
}

fn failure(code: &str) -> Value { json!({"code":code,"originalsPreserved":true}) }
fn id_valid(id: &str) -> bool { id == DEFAULT_ID || id.len() == 32 && id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) }
fn label_valid(label: &str) -> bool { !label.trim().is_empty() && label == label.trim() && label.chars().count() <= 80 && !label.chars().any(char::is_control) }
fn store_id_valid(id: &str) -> bool {
    !id.is_empty() && id.len() <= 160 && id.as_bytes()[0].is_ascii_alphanumeric()
        && id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b':' | b'-'))
}
fn reject_links(path: &Path) -> Result<(), String> {
    for ancestor in path.ancestors() {
        let metadata = match fs::symlink_metadata(ancestor) {
            Ok(value) => value,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(_) => return Err("STORE_WORKSPACE_UNREADABLE".into()),
        };
        #[cfg(windows)]
        { use std::os::windows::fs::MetadataExt;
          if metadata.file_attributes() & 0x400 != 0 { return Err("STORE_WORKSPACE_LINK_NOT_ALLOWED".into()); } }
        if metadata.file_type().is_symlink() { return Err("STORE_WORKSPACE_LINK_NOT_ALLOWED".into()); }
    }
    Ok(())
}
fn initial() -> Selection { Selection { schema: SCHEMA.into(), active_id: DEFAULT_ID.into(), entries: vec![] } }
fn read_selection(path: &Path) -> Result<Selection, String> {
    reject_links(path)?;
    let file = match File::open(path) {
        Ok(value) => value,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(initial()),
        Err(_) => return Err("STORE_WORKSPACE_UNREADABLE".into()),
    };
    if file.metadata().map_err(|_| "STORE_WORKSPACE_UNREADABLE")?.len() > MAX_METADATA { return Err("STORE_WORKSPACE_INVALID".into()); }
    let selection: Selection = serde_json::from_reader(file.take(MAX_METADATA)).map_err(|_| "STORE_WORKSPACE_INVALID")?;
    let mut ids = std::collections::HashSet::new();
    let mut stores = std::collections::HashSet::new();
    if selection.schema != SCHEMA || !id_valid(&selection.active_id)
        || selection.entries.iter().any(|entry| entry.id == DEFAULT_ID || !id_valid(&entry.id) || !label_valid(&entry.label) || !ids.insert(&entry.id)
            || entry.central_store_id.as_ref().is_some_and(|id| !store_id_valid(id) || !stores.insert(id)))
        || selection.active_id != DEFAULT_ID && !selection.entries.iter().any(|entry| entry.id == selection.active_id) {
        return Err("STORE_WORKSPACE_INVALID".into());
    }
    Ok(selection)
}
fn random_id() -> Result<String, String> {
    let mut bytes = [0_u8; 16];
    getrandom::fill(&mut bytes).map_err(|_| "STORE_WORKSPACE_RANDOM_FAILED")?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}
fn atomic_selection(path: &Path, selection: &Selection) -> Result<(), String> {
    reject_links(path)?;
    let parent = path.parent().ok_or("STORE_WORKSPACE_INVALID")?;
    let temporary = parent.join(format!(".selection-{}.tmp", random_id()?));
    let encoded = serde_json::to_vec(selection).map_err(|_| "STORE_WORKSPACE_INVALID")?;
    if encoded.len() as u64 > MAX_METADATA { return Err("STORE_WORKSPACE_INVALID".into()); }
    let mut file = OpenOptions::new().create_new(true).write(true).open(&temporary).map_err(|_| "STORE_WORKSPACE_WRITE_FAILED")?;
    file.write_all(&encoded).map_err(|_| "STORE_WORKSPACE_WRITE_FAILED")?;
    file.sync_all().map_err(|_| "STORE_WORKSPACE_WRITE_FAILED")?;
    drop(file);
    // std::fs::rename replaces an existing destination atomically on Windows.
    fs::rename(temporary, path).map_err(|_| "STORE_WORKSPACE_WRITE_FAILED".into())
}

impl StoreWorkspaces {
    pub(crate) fn load(default_root: PathBuf) -> Result<Self, String> {
        let name = default_root.file_name().and_then(|name| name.to_str()).ok_or("STORE_WORKSPACE_INVALID")?;
        let control = default_root.with_file_name(format!("{name}.workspaces"));
        let selection = read_selection(&control.join("selection.json"))?;
        let state = Self { default_root, control, selection, pending: Mutex::new(None) };
        state.active_root()?;
        Ok(state)
    }
    fn root(&self, id: &str) -> Result<PathBuf, String> {
        if !id_valid(id) { return Err("STORE_WORKSPACE_INVALID".into()); }
        Ok(if id == DEFAULT_ID { self.default_root.clone() } else { self.control.join("profiles").join(id) })
    }
    pub(crate) fn active_root(&self) -> Result<PathBuf, String> {
        let path = self.root(&self.selection.active_id)?;
        reject_links(&path)?;
        if self.selection.active_id != DEFAULT_ID && !path.is_dir() { return Err("STORE_WORKSPACE_MISSING".into()); }
        Ok(path)
    }
    pub(crate) fn is_additional(&self) -> bool { self.selection.active_id != DEFAULT_ID }
    fn assert_current(&self) -> Result<(), String> {
        if read_selection(&self.control.join("selection.json"))? != self.selection { return Err("STORE_WORKSPACE_CHANGED".into()); }
        self.active_root()?;
        Ok(())
    }
    fn status(&self) -> Result<Value, String> {
        self.assert_current()?;
        let mut entries = vec![json!({"id":DEFAULT_ID,"label":"기존 매장 업무 공간","current":self.selection.active_id == DEFAULT_ID})];
        entries.extend(self.selection.entries.iter().map(|entry| json!({"id":entry.id,"label":entry.label,"current":self.selection.active_id == entry.id,
            "centralStoreId":entry.central_store_id})));
        let pending = self.pending.lock().map_err(|_| "STORE_WORKSPACE_BUSY")?;
        Ok(json!({"available":true,"activeId":self.selection.active_id,"entries":entries,
            "pending":pending.as_ref().map(|value| json!({"id":value.entry.id,"label":value.entry.label}))}))
    }
    fn prepare(&self, label: Option<&str>, id: Option<&str>) -> Result<Value, String> {
        self.assert_current()?;
        let entry = match (label, id) {
            (Some(label), None) if label_valid(label) => Entry { id: random_id()?, label: label.into(), central_store_id: None },
            (None, Some(DEFAULT_ID)) => Entry { id: DEFAULT_ID.into(), label: "기존 매장 업무 공간".into(), central_store_id: None },
            (None, Some(id)) => self.selection.entries.iter().find(|entry| entry.id == id).cloned().ok_or("STORE_WORKSPACE_NOT_FOUND")?,
            _ => return Err("STORE_WORKSPACE_INPUT_INVALID".into()),
        };
        if entry.id == self.selection.active_id { return Err("STORE_WORKSPACE_ALREADY_ACTIVE".into()); }
        let path = self.root(&entry.id)?;
        reject_links(&path)?;
        if label.is_some() && path.exists() { return Err("STORE_WORKSPACE_CHANGED".into()); }
        if label.is_none() && entry.id != DEFAULT_ID && !path.is_dir() { return Err("STORE_WORKSPACE_MISSING".into()); }
        let mut pending = self.pending.lock().map_err(|_| "STORE_WORKSPACE_BUSY")?;
        if pending.is_some() { return Err("STORE_WORKSPACE_IN_PROGRESS".into()); }
        *pending = Some(Pending { entry, create: label.is_some(), exit_request: None });
        drop(pending);
        self.status()
    }
    fn prepare_store(&self, store_id: &str, label: &str) -> Result<Value, String> {
        self.assert_current()?;
        if !store_id_valid(store_id) || !label_valid(label) { return Err("STORE_WORKSPACE_INPUT_INVALID".into()); }
        if let Some(entry) = self.selection.entries.iter().find(|entry| entry.central_store_id.as_deref() == Some(store_id)) {
            return self.prepare(None, Some(&entry.id));
        }
        let entry = Entry { id: random_id()?, label: label.into(), central_store_id: Some(store_id.into()) };
        let path = self.root(&entry.id)?;
        reject_links(&path)?;
        if path.exists() { return Err("STORE_WORKSPACE_CHANGED".into()); }
        let mut pending = self.pending.lock().map_err(|_| "STORE_WORKSPACE_BUSY")?;
        if pending.is_some() { return Err("STORE_WORKSPACE_IN_PROGRESS".into()); }
        *pending = Some(Pending { entry, create: true, exit_request: None });
        drop(pending);
        self.status()
    }
    fn prepare_reopen(&self) -> Result<Value, String> {
        self.assert_current()?;
        let entry = if self.selection.active_id == DEFAULT_ID {
            Entry { id: DEFAULT_ID.into(), label: "기존 매장 업무 공간".into(), central_store_id: None }
        } else {
            self.selection.entries.iter().find(|entry| entry.id == self.selection.active_id).cloned().ok_or("STORE_WORKSPACE_INVALID")?
        };
        let mut pending = self.pending.lock().map_err(|_| "STORE_WORKSPACE_BUSY")?;
        if pending.is_some() { return Err("STORE_WORKSPACE_IN_PROGRESS".into()); }
        *pending = Some(Pending { entry, create: false, exit_request: None });
        drop(pending);
        self.status()
    }
    pub(crate) fn cancel(&self) {
        if let Ok(mut pending) = self.pending.lock() { *pending = None; }
    }
    pub(crate) fn bind_exit(&self, request_id: &str) -> Result<(), String> {
        let mut pending = self.pending.lock().map_err(|_| "STORE_WORKSPACE_BUSY")?;
        if let Some(value) = pending.as_mut() {
            if value.exit_request.as_ref().is_some_and(|old| old != request_id) { *pending = None; return Err("STORE_WORKSPACE_EXIT_CHANGED".into()); }
            value.exit_request = Some(request_id.into());
        }
        Ok(())
    }
    pub(crate) fn has_pending(&self) -> bool { self.pending.lock().map(|pending| pending.is_some()).unwrap_or(false) }
    pub(crate) fn commit_exit(&self, request_id: &str) -> Result<bool, String> {
        self.assert_current()?;
        let mut slot = self.pending.lock().map_err(|_| "STORE_WORKSPACE_BUSY")?;
        let Some(pending) = slot.take() else { return Ok(false); };
        if pending.exit_request.as_deref() != Some(request_id) { return Err("STORE_WORKSPACE_EXIT_CHANGED".into()); }
        // A completed first connection needs a cold start of this same root.
        // This changes neither the current selection nor its metadata file.
        if !pending.create && pending.entry.id == self.selection.active_id { return Ok(true); }
        let mut next = self.selection.clone();
        let root = self.root(&pending.entry.id)?;
        reject_links(&root)?;
        if pending.create {
            // A prepared switch has not written anything. Only the completed
            // ordinary exit creates this empty workspace and selects it.
            if root.exists() { return Err("STORE_WORKSPACE_CHANGED".into()); }
            fs::create_dir_all(root.parent().ok_or("STORE_WORKSPACE_INVALID")?).map_err(|_| "STORE_WORKSPACE_WRITE_FAILED")?;
            reject_links(root.parent().ok_or("STORE_WORKSPACE_INVALID")?)?;
            fs::create_dir(&root).map_err(|_| "STORE_WORKSPACE_WRITE_FAILED")?;
            next.entries.push(pending.entry.clone());
        } else if pending.entry.id != DEFAULT_ID && !root.is_dir() { return Err("STORE_WORKSPACE_MISSING".into()); }
        next.active_id = pending.entry.id;
        fs::create_dir_all(&self.control).map_err(|_| "STORE_WORKSPACE_WRITE_FAILED")?;
        atomic_selection(&self.control.join("selection.json"), &next)?;
        Ok(true)
    }
}

pub(crate) fn require_logged_out(app: &AppHandle) -> Result<(), Value> {
    let status = crate::desktop_addons::desktop_addon_status(app.clone(), None)?;
    if status["authenticated"] != false { return Err(failure("STORE_WORKSPACE_LOGOUT_REQUIRED")); }
    Ok(())
}
pub(crate) fn cancel_pending(app: &AppHandle) {
    if let Some(state) = app.try_state::<StoreWorkspaces>() { state.cancel(); }
    use tauri::Emitter;
    let _ = app.emit("desktop-store-workspace-changed", json!({}));
}

#[tauri::command]
pub async fn desktop_store_workspace(app: AppHandle, window: WebviewWindow, input: Value) -> Result<Value, Value> {
    if window.label() != "main" || !crate::desktop_channel::is_store(&app.config().identifier) { return Err(failure("STORE_WORKSPACE_MAIN_REQUIRED")); }
    let state = app.try_state::<StoreWorkspaces>().ok_or_else(|| failure("STORE_WORKSPACE_UNAVAILABLE"))?;
    let action = input["action"].as_str().unwrap_or("");
    if crate::desktop_channel::LOCAL_ONLY && action != "status" { return Err(failure("EDITION_ACTION_UNAVAILABLE")); }
    let fields = input.as_object().ok_or_else(|| failure("STORE_WORKSPACE_INPUT_INVALID"))?;
    match action {
        "status" if fields.len() == 1 => state.status().map_err(|code| failure(&code)),
        "cancel" if fields.len() == 1 => { state.cancel(); state.status().map_err(|code| failure(&code)) },
        "prepare-reopen" if fields.len() == 1 => {
            require_logged_out(&app)?;
            state.prepare_reopen().map_err(|code| failure(&code))
        },
        "prepare-create" if fields.len() == 2 && fields.contains_key("label") => {
            require_logged_out(&app)?;
            state.prepare(input["label"].as_str(), None).map_err(|code| failure(&code))
        },
        "prepare-store" if fields.len() == 3 && fields.contains_key("storeId") && fields.contains_key("label") => {
            require_logged_out(&app)?;
            state.prepare_store(input["storeId"].as_str().unwrap_or(""), input["label"].as_str().unwrap_or(""))
                .map_err(|code| failure(&code))
        },
        "prepare-select" if fields.len() == 2 && fields.contains_key("workspaceId") => {
            require_logged_out(&app)?;
            state.prepare(None, input["workspaceId"].as_str()).map_err(|code| failure(&code))
        },
        _ => Err(failure("STORE_WORKSPACE_INPUT_INVALID")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self { let path = std::env::temp_dir().join(format!("bc-workspace-test-{}", random_id().unwrap())); fs::create_dir(&path).unwrap(); Self(path) }
        fn state(&self) -> StoreWorkspaces { StoreWorkspaces::load(self.0.join("existing-app")).unwrap() }
    }
    impl Drop for Fixture { fn drop(&mut self) { assert!(self.0.file_name().unwrap().to_string_lossy().starts_with("bc-workspace-test-")); let _ = fs::remove_dir_all(&self.0); } }
    #[test]
    fn membership_selection_reuses_exact_store_identity_and_never_copies_the_old_workspace() {
        let f = Fixture::new(); let state = f.state();
        fs::create_dir(&state.default_root).unwrap();
        fs::write(state.default_root.join("customer.sqlite"), b"original-records").unwrap();
        let proposed = state.prepare_store("CENTRAL-STORE-A", "가상 매장").unwrap();
        let id = proposed["pending"]["id"].as_str().unwrap().to_owned();
        assert!(!state.root(&id).unwrap().exists());
        state.bind_exit("membership").unwrap(); state.commit_exit("membership").unwrap();
        let selected = f.state();
        assert_eq!(selected.selection.entries[0].central_store_id.as_deref(), Some("CENTRAL-STORE-A"));
        assert!(!selected.active_root().unwrap().join("customer.sqlite").exists());
        selected.prepare(None, Some(DEFAULT_ID)).unwrap(); selected.bind_exit("back").unwrap(); selected.commit_exit("back").unwrap();
        let original = f.state();
        let again = original.prepare_store("CENTRAL-STORE-A", "새 표시 이름").unwrap();
        assert_eq!(again["pending"]["id"], id);
        original.cancel();
        let other = original.prepare_store("CENTRAL-STORE-B", "가상 매장").unwrap();
        assert_ne!(other["pending"]["id"], id);
        original.cancel();
        assert_eq!(fs::read(original.default_root.join("customer.sqlite")).unwrap(), b"original-records");
        for bad in ["../store", "C:/data", "", "store/path"] { assert!(original.prepare_store(bad, "가상 매장").is_err()); }
    }
    #[test]
    fn default_profile_and_das_control_are_preserved_through_selection_and_return() {
        let f = Fixture::new(); let state = f.state();
        fs::create_dir(&state.default_root).unwrap(); fs::write(state.default_root.join("customer.sqlite"), b"existing-data").unwrap();
        let das_control = state.default_root.with_file_name("existing-app.storage-control");
        fs::create_dir(&das_control).unwrap(); fs::write(das_control.join("selection.json"), b"existing-das-route").unwrap();
        let prepared = state.prepare(Some("가상 원장 매장"), None).unwrap();
        let id = prepared["pending"]["id"].as_str().unwrap();
        assert!(!state.root(id).unwrap().exists()); assert_eq!(f.state().active_root().unwrap(), state.default_root);
        state.bind_exit("exit-one").unwrap(); assert!(state.commit_exit("exit-one").unwrap());
        let second = f.state(); let second_root = second.active_root().unwrap();
        assert_ne!(second_root, state.default_root); assert!(!second_root.join("customer.sqlite").exists());
        fs::write(second_root.join("customer.sqlite"), b"separate-data").unwrap();
        assert_eq!(fs::read(state.default_root.join("customer.sqlite")).unwrap(), b"existing-data");
        assert_eq!(fs::read(das_control.join("selection.json")).unwrap(), b"existing-das-route");
        second.prepare(None, Some(DEFAULT_ID)).unwrap(); second.bind_exit("exit-two").unwrap(); second.commit_exit("exit-two").unwrap();
        assert_eq!(f.state().active_root().unwrap(), state.default_root);
        assert_eq!(fs::read(second_root.join("customer.sqlite")).unwrap(), b"separate-data");
    }
    #[test]
    fn cancellation_or_wrong_exit_never_selects_or_creates_a_workspace() {
        let f=Fixture::new(); let state=f.state(); state.prepare(Some("다른 매장"),None).unwrap();
        state.bind_exit("exit-one").unwrap(); state.cancel(); assert!(!state.commit_exit("exit-one").unwrap());
        assert!(!state.control.exists()); state.prepare(Some("다른 매장"),None).unwrap(); state.bind_exit("exit-two").unwrap();
        assert_eq!(state.commit_exit("wrong").unwrap_err(), "STORE_WORKSPACE_EXIT_CHANGED");
        assert!(!state.control.exists()); assert_eq!(f.state().selection,initial());
    }
    #[test]
    fn renderer_paths_unknown_selection_and_external_manifest_change_are_rejected() {
        let f=Fixture::new(); let state=f.state();
        for id in ["../existing-app", "C:/another", "ffffffffffffffffffffffffffffffff"] { assert!(state.prepare(None,Some(id)).is_err()); }
        assert!(state.prepare(Some("\nwrong"),None).is_err()); state.prepare(Some("새 공간"),None).unwrap(); state.bind_exit("exit-one").unwrap();
        fs::create_dir(&state.control).unwrap(); fs::write(state.control.join("selection.json"),b"invalid").unwrap();
        assert!(state.commit_exit("exit-one").is_err()); assert!(StoreWorkspaces::load(state.default_root).is_err());
    }
    #[test]
    fn reopen_uses_ordinary_exit_without_creating_or_rewriting_workspace_selection() {
        let f = Fixture::new(); let state = f.state();
        state.prepare_reopen().unwrap(); state.bind_exit("exit-reopen").unwrap();
        assert!(state.commit_exit("exit-reopen").unwrap()); assert!(!state.control.exists());
        state.prepare(Some("기존 계정 매장"), None).unwrap(); state.bind_exit("exit-create").unwrap(); state.commit_exit("exit-create").unwrap();
        let selected = f.state(); let path = selected.control.join("selection.json"); let before = fs::read(&path).unwrap();
        selected.prepare_reopen().unwrap(); selected.bind_exit("exit-again").unwrap(); assert!(selected.commit_exit("exit-again").unwrap());
        assert_eq!(fs::read(path).unwrap(), before); assert_eq!(f.state().active_root().unwrap(), selected.active_root().unwrap());
    }
}
