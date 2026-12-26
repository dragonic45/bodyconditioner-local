// Active store storage. The PC control directory contains routing metadata only;
// it is never a fallback customer database. Missing/invalid routing fails closed.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const SELECTION: &str = "active-storage.json";
const MARKER: &str = "bc-workspace.json";
const PENDING: &str = "pending-migration.json";
const SCHEMA: &str = "BC-ACTIVE-STORAGE-1";
const MAX_METADATA: u64 = 65_536;

pub(crate) type StorageResult<T> = Result<T, String>;
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct VolumeEvidence {
    pub volume_id: String,
    pub persistent_id: String,
    pub file_system: String,
    pub drive_type: u32,
    pub conversion: u32,
    pub protection: u32,
    pub locked: bool,
}
impl VolumeEvidence {
    pub fn require_protected(&self) -> StorageResult<()> {
        if self.volume_id.is_empty() || self.persistent_id.is_empty()
            || ![2, 3].contains(&self.drive_type) || self.file_system != "NTFS" {
            return Err("STORAGE_LOCAL_VOLUME_REQUIRED".into());
        }
        if self.locked { return Err("STORAGE_VOLUME_LOCKED".into()); }
        if self.conversion != 1 || self.protection != 1 { return Err("STORAGE_PROTECTION_REQUIRED".into()); }
        Ok(())
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct StorageSelection {
    schema: String,
    pub workspace_id: String,
    pub root: PathBuf,
    pub volume: VolumeEvidence,
}
impl StorageSelection {
    pub fn data_root(&self) -> PathBuf { self.root.join("data") }
    fn validate(&self) -> StorageResult<()> {
        if self.schema != SCHEMA || !hex_id(&self.workspace_id, 32) || !safe_absolute(&self.root) {
            return Err("STORAGE_SELECTION_INVALID".into());
        }
        self.volume.require_protected()
    }
    fn verify(&self, probe: &dyn StoragePlatform) -> StorageResult<()> {
        self.validate()?;
        reject_links(&self.root)?;
        // Compare both the OS volume identity and the workspace marker. Drive
        // letters, folder labels and SSIDs are not durable storage identity.
        let volume = probe.inspect(&self.root)?;
        volume.require_protected()?;
        if volume.volume_id != self.volume.volume_id || volume.persistent_id != self.volume.persistent_id {
            return Err("STORAGE_WRONG_VOLUME".into());
        }
        self.verify_marker()
    }
    fn verify_marker(&self) -> StorageResult<()> {
        let marker: WorkspaceMarker = read_json(&self.root.join(MARKER))?;
        if marker.schema != SCHEMA || marker.workspace_id != self.workspace_id
            || marker.volume != self.volume || !hex_id(&marker.manifest_digest, 64) {
            return Err("STORAGE_WORKSPACE_MISMATCH".into());
        }
        for relative in &marker.required {
            validate_relative(relative)?;
            let path = self.data_root().join(relative);
            reject_links(&path)?;
            if !path.is_file() { return Err("STORAGE_WORKSPACE_INCOMPLETE".into()); }
        }
        if marker.required.is_empty() { return Err("STORAGE_WORKSPACE_INCOMPLETE".into()); }
        Ok(())
    }
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WorkspaceMarker {
    schema: String,
    workspace_id: String,
    volume: VolumeEvidence,
    manifest_digest: String,
    required: Vec<PathBuf>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct MigrationPlan {
    schema: String,
    id: String,
    source: PathBuf,
    selection: StorageSelection,
    prepared_files: u64,
    prepared_bytes: u64,
    actor_id: String,
    store_id: String,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CopiedFile { path: PathBuf, bytes: u64, digest: String }

pub(crate) trait StoragePlatform: Send + Sync {
    fn inspect(&self, path: &Path) -> StorageResult<VolumeEvidence>;
    // This cheap check runs before hub operations, even within the protection
    // evidence cache interval. A different volume never inherits a cached pass.
    fn volume_id(&self, path: &Path) -> StorageResult<String>;
    fn open_exclusive_read(&self, path: &Path) -> StorageResult<File>;
    fn approve_readonly_probe(&self, _path: &Path) -> StorageResult<()> { Err("STORAGE_PROBE_APPROVAL_REQUIRED".into()) }
}
struct Checked { at: Instant, result: StorageResult<()> }
pub(crate) struct ActiveStorage {
    pub local_root: PathBuf,
    pub control_root: PathBuf,
    selection: Option<StorageSelection>,
    boot_error: Option<String>,
    platform: Arc<dyn StoragePlatform>,
    checked: Mutex<Option<Checked>>,
    proposal: Mutex<Option<MigrationPlan>>,
    migration_error: Mutex<Option<String>>,
    shutting_down: std::sync::atomic::AtomicBool,
    boot_blocked: std::sync::atomic::AtomicBool,
}
impl ActiveStorage {
    pub fn reload(&self) -> Self { Self::load(self.local_root.clone(), self.platform.clone()) }
    pub fn load(local_root: PathBuf, platform: Arc<dyn StoragePlatform>) -> Self {
        let control_root = local_root.with_file_name(format!("{}.storage-control", local_root.file_name().unwrap_or_default().to_string_lossy()));
        let loaded = (|| {
            // A selected external workspace is never silently replaced by a
            // newly seeded local one, including on corrupt selection metadata.
            if !control_root.join(SELECTION).try_exists().map_err(|_| "STORAGE_SELECTION_UNREADABLE")? { return Ok(None); }
            reject_links(&control_root)?;
            let selection: StorageSelection = read_json(&control_root.join(SELECTION))?;
            selection.validate()?;
            Ok(Some(selection))
        })();
        let (selection, boot_error) = match loaded { Ok(v) => (v, None), Err(e) => (None, Some(e)) };
        Self { local_root, control_root, selection, boot_error, platform, checked: Mutex::new(None),
            proposal: Mutex::new(None), migration_error: Mutex::new(None), shutting_down: std::sync::atomic::AtomicBool::new(false),
            boot_blocked: std::sync::atomic::AtomicBool::new(false) }
    }
    pub fn record_migration_error(&self, error: String) { if let Ok(mut current) = self.migration_error.lock() { *current = Some(error); } }
    pub fn approve_readonly_probe(&self, path: &Path) -> StorageResult<()> {
        reject_links(path)?;
        self.platform.approve_readonly_probe(path)?;
        *self.checked.lock().map_err(|_| "STORAGE_BUSY")? = None;
        Ok(())
    }
    pub fn prepare_boot_probe(&self, mut confirm: impl FnMut() -> bool) -> StorageResult<()> {
        let mut targets = self.selection.as_ref().map(|s| vec![s.root.clone()]).unwrap_or_default();
        if self.control_root.join(PENDING).is_file() {
            let plan: MigrationPlan = read_json(&self.control_root.join(PENDING))?;
            plan.selection.validate()?; if !targets.contains(&plan.selection.root) { targets.push(plan.selection.root); }
        }
        for path in targets {
            match self.platform.inspect(&path) {
                Err(code) if code == "STORAGE_PROBE_APPROVAL_REQUIRED" => {
                    if !confirm() { return Err("STORAGE_PROBE_APPROVAL_CANCELLED".into()); }
                    self.approve_readonly_probe(&path)?;
                }
                Err(error) => return Err(error),
                Ok(_) => {},
            }
        }
        Ok(())
    }
    pub fn is_external(&self) -> bool { self.selection.is_some() || self.boot_error.is_some() }
    pub fn edit_workspace(&self) -> StorageResult<String> {
        if self.boot_requires_restart() || self.shutting_down.load(std::sync::atomic::Ordering::Acquire) { return Err("STORAGE_EDIT_RESTART_REQUIRED".into()); }
        if let Some(error)=&self.boot_error { return Err(error.clone()); }
        self.selection.as_ref().map(|s| s.workspace_id.clone()).ok_or_else(|| "STORAGE_EDIT_NOT_EXTERNAL".into())
    }
    pub fn guard(&self, fresh: bool) -> StorageResult<()> {
        if self.shutting_down.load(std::sync::atomic::Ordering::Acquire) { return Err("STORAGE_TRANSITION_PENDING".into()); }
        if let Some(error) = &self.boot_error { return Err(error.clone()); }
        let Some(selection) = &self.selection else { return Ok(()); };
        if self.platform.volume_id(&selection.root)? != selection.volume.volume_id { return Err("STORAGE_WRONG_VOLUME".into()); }
        selection.verify_marker()?;
        let mut checked = self.checked.lock().map_err(|_| "STORAGE_BUSY")?;
        if !fresh {
            if let Some(previous) = checked.as_ref().filter(|v| v.at.elapsed() < Duration::from_secs(30)) {
                return previous.result.clone();
            }
        }
        let result = selection.verify(self.platform.as_ref());
        *checked = Some(Checked { at: Instant::now(), result: result.clone() });
        result
    }
    pub fn data_root(&self) -> StorageResult<PathBuf> {
        self.guard(false)?;
        Ok(self.selection.as_ref().map(StorageSelection::data_root).unwrap_or_else(|| self.local_root.clone()))
    }
    pub fn profile_for_boot(&self) -> PathBuf {
        self.data_root().unwrap_or_else(|_| {
            self.boot_blocked.store(true, std::sync::atomic::Ordering::Release);
            self.control_root.join("blocked-webview")
        })
    }
    pub fn boot_requires_restart(&self) -> bool { self.boot_blocked.load(std::sync::atomic::Ordering::Acquire) }
    pub fn status(&self, fresh: bool) -> Value {
        let result = self.guard(fresh);
        json!({ "available": true, "mode": if self.is_external() {"das"} else {"pc"},
            "ready": result.is_ok(), "code": result.err(),
            "path": self.selection.as_ref().map(|s| s.root.clone()).unwrap_or_else(|| self.local_root.clone()),
            "workspaceId": self.selection.as_ref().map(|s| &s.workspace_id),
            "protection": if self.is_external() {"bitlocker"} else {"not_verified"},
            "migrationError": self.migration_error.lock().ok().and_then(|v| v.clone()),
            "restartRequired": self.boot_requires_restart(),
            "sourcePreserved": self.source_cleanup_pending(),
            "pendingMigration": self.control_root.join(PENDING).is_file() })
    }
    pub fn prepare(&self, destination: PathBuf, actor_id: String, store_id: String) -> StorageResult<Value> {
        self.guard(true)?;
        let source = self.data_root()?;
        reject_links(&source)?;
        reject_links(&destination)?;
        let destination = fs::canonicalize(destination).map_err(|_| "STORAGE_FOLDER_REQUIRED")?;
        let source = fs::canonicalize(source).map_err(|_| "STORAGE_SOURCE_UNAVAILABLE")?;
        if source.starts_with(&destination) || destination.starts_with(&source)
            || destination.starts_with(&self.control_root) || destination.parent().is_none() {
            return Err("STORAGE_DESTINATION_INVALID".into());
        }
        if fs::read_dir(&destination).map_err(|_| "STORAGE_FOLDER_REQUIRED")?.next().is_some() {
            return Err("STORAGE_EMPTY_FOLDER_REQUIRED".into());
        }
        let volume = self.platform.inspect(&destination)?;
        volume.require_protected()?;
        let mut bytes = 0_u64;
        let files = list_files(&source)?;
        for path in &files { bytes = bytes.checked_add(fs::metadata(source.join(path)).map_err(|_| "STORAGE_READ_FAILED")?.len()).ok_or("STORAGE_TOO_LARGE")?; }
        if files.is_empty() { return Err("STORAGE_SOURCE_EMPTY".into()); }
        let id = random_id()?;
        let plan = MigrationPlan { schema: SCHEMA.into(), id: id.clone(), source,
            selection: StorageSelection { schema: SCHEMA.into(), workspace_id: random_id()?, root: destination, volume },
            prepared_files: files.len() as u64, prepared_bytes: bytes, actor_id, store_id };
        let result = json!({ "planId": id, "source": plan.source, "destination": plan.selection.root,
            "files": plan.prepared_files, "bytes": bytes, "sourcePreserved": true, "restartRequired": true });
        *self.proposal.lock().map_err(|_| "STORAGE_BUSY")? = Some(plan);
        Ok(result)
    }
    fn source_cleanup_pending(&self) -> bool {
        let path=self.control_root.join("migration-receipt.json");
        if !path.exists() { return false; }
        read_json::<Value>(&path).map(|v|v["cleanupRequired"]!=false).unwrap_or(true)
    }
    // Explicit manager action after the new workspace has been opened and
    // checked. Never recursively delete an app root or trust a caller path.
    pub fn finish_source_cleanup(&self) -> StorageResult<Value> {
        self.guard(true)?;
        let selection=self.selection.as_ref().ok_or("STORAGE_NOT_MIGRATED")?;
        let receipt_path=self.control_root.join("migration-receipt.json");
        let mut receipt:Value=read_json(&receipt_path)?;
        if receipt["workspaceId"]!=selection.workspace_id || !receipt["planId"].as_str().is_some_and(|s|hex_id(s,32)) {
            return Err("STORAGE_CLEANUP_INVALID".into());
        }
        if receipt["cleanupRequired"]==false { return Ok(receipt); }
        let source=PathBuf::from(receipt["source"].as_str().ok_or("STORAGE_CLEANUP_INVALID")?);
        reject_links(&source)?;
        if fs::canonicalize(&source).map_err(|_|"STORAGE_SOURCE_UNAVAILABLE")? != fs::canonicalize(&self.local_root).map_err(|_|"STORAGE_SOURCE_UNAVAILABLE")?
            || source==selection.data_root() { return Err("STORAGE_CLEANUP_INVALID".into()); }
        let backup=selection.root.join(format!("previous-pc-{}",receipt["planId"].as_str().unwrap()));
        if !backup.try_exists().map_err(|_|"STORAGE_PATH_UNAVAILABLE")? {
            // Parent identity/protection was verified above. No caller-supplied
            // directory is used, and the protected backup is outside live data.
            fs::create_dir(&backup).map_err(|_|"STORAGE_WRITE_FAILED")?;
            let plan=MigrationPlan {schema:SCHEMA.into(),id:random_id()?,source:source.clone(),
                selection:StorageSelection {schema:SCHEMA.into(),workspace_id:random_id()?,root:backup.clone(),volume:selection.volume.clone()},
                prepared_files:0,prepared_bytes:0,actor_id:"source-cleanup".into(),store_id:"same-workspace".into()};
            copy_workspace(&plan,self.platform.as_ref())?;
        }
        reject_links(&backup)?;
        let marker:WorkspaceMarker=read_json(&backup.join(MARKER))?;
        if marker.schema!=SCHEMA || marker.volume!=selection.volume { return Err("STORAGE_CLEANUP_INVALID".into()); }
        if receipt["manifestDigest"]!=marker.manifest_digest { return Err("STORAGE_SOURCE_CHANGED".into()); }
        let manifest_file=backup.join("migration-manifest.json");reject_links(&manifest_file)?;
        let mut manifest_bytes=Vec::new();File::open(&manifest_file).map_err(|_|"STORAGE_READ_FAILED")?.take(64*1024*1024+1).read_to_end(&mut manifest_bytes).map_err(|_|"STORAGE_READ_FAILED")?;
        if manifest_bytes.len()>64*1024*1024 || format!("{:x}",Sha256::digest(&manifest_bytes))!=marker.manifest_digest { return Err("STORAGE_CLEANUP_INVALID".into()); }
        let manifest:Vec<CopiedFile>=serde_json::from_slice(&manifest_bytes).map_err(|_|"STORAGE_CLEANUP_INVALID")?;
        let expected:std::collections::BTreeMap<_,_>=manifest.iter().map(|f|(f.path.clone(),f)).collect();
        if manifest.is_empty() || expected.len()!=manifest.len() { return Err("STORAGE_CLEANUP_INVALID".into()); }
        // Verify the whole protected copy before removing even one old file.
        for file in &manifest {
            validate_relative(&file.path)?;
            let copy=backup.join("data").join(&file.path);reject_links(&copy)?;
            if file_hash(&copy)?!=file.digest { return Err("STORAGE_COPY_MISMATCH".into()); }
        }
        let remaining=list_files(&source)?;let mut handles=Vec::new();
        for path in &remaining {
            let file=expected.get(path).ok_or("STORAGE_SOURCE_CHANGED")?;
            let mut handle=self.platform.open_exclusive_read(&source.join(path))?;
            if hash_reader(&mut handle)?!=file.digest { return Err("STORAGE_SOURCE_CHANGED".into()); }
            handles.push(handle);
        }
        self.guard(true)?;drop(handles);
        for relative in remaining {
            self.guard(false)?;
            let path=source.join(&relative);reject_links(&path)?;
            if file_hash(&path)?!=expected[&relative].digest { return Err("STORAGE_SOURCE_CHANGED".into()); }
            fs::remove_file(&path).map_err(|_|"STORAGE_SOURCE_CLEANUP_FAILED")?;
        }
        if !list_files(&source)?.is_empty() { return Err("STORAGE_SOURCE_CHANGED".into()); }
        receipt["sourcePreserved"]=json!(false);receipt["cleanupRequired"]=json!(false);receipt["protectedSourceBackup"]=json!(backup);
        atomic_json(&receipt_path,&receipt)?;Ok(receipt)
    }
    pub fn schedule(&self, id: &str, actor_id: &str, store_id: &str) -> StorageResult<()> {
        self.guard(true)?;
        let mut proposal = self.proposal.lock().map_err(|_| "STORAGE_BUSY")?;
        let plan = proposal.as_ref().filter(|p| p.id == id && p.actor_id == actor_id && p.store_id == store_id)
            .ok_or("STORAGE_PLAN_EXPIRED")?;
        if self.control_root.join(PENDING).exists() { return Err("STORAGE_TRANSITION_PENDING".into()); }
        ensure_control(&self.control_root)?;
        atomic_json(&self.control_root.join(PENDING), plan)?;
        self.shutting_down.store(true, std::sync::atomic::Ordering::Release);
        *proposal = None;
        Ok(())
    }
    // Called before ANY customer webview or database is opened. The single-
    // instance plugin has already acquired ownership of this application.
    pub fn apply_pending(&self) -> StorageResult<bool> {
        let path = self.control_root.join(PENDING);
        if !path.try_exists().map_err(|_| "STORAGE_READ_FAILED")? { return Ok(false); }
        let plan: MigrationPlan = read_json(&path)?;
        plan.selection.validate()?;
        // Power loss after pointer publication but before pending-file rename
        // must not copy again or roll back to the old PC workspace.
        if self.selection.as_ref() == Some(&plan.selection) {
            self.guard(true)?;
            fs::rename(path, self.control_root.join(format!("migration-{}.done.json", plan.id))).map_err(|_| "STORAGE_FINALIZE_FAILED")?;
            return Ok(true);
        }
        let expected_source = self.selection.as_ref().map(StorageSelection::data_root).unwrap_or_else(|| self.local_root.clone());
        if plan.schema != SCHEMA || !hex_id(&plan.id, 32) || plan.actor_id.is_empty() || plan.store_id.is_empty()
            || fs::canonicalize(&plan.source).ok() != fs::canonicalize(expected_source).ok() {
            return Err("STORAGE_PLAN_INVALID".into());
        }
        self.guard(true)?;
        // If an earlier attempt failed, require a new explicit manager plan.
        // Never overwrite a possibly useful partial copy on startup retries.
        let result = copy_workspace(&plan, self.platform.as_ref());
        match result {
            Ok(receipt) => {
                atomic_json(&self.control_root.join("migration-receipt.json"), &receipt)?;
                atomic_json(&self.control_root.join(SELECTION), &plan.selection)?;
                fs::rename(path, self.control_root.join(format!("migration-{}.done.json", plan.id))).map_err(|_| "STORAGE_FINALIZE_FAILED")?;
                Ok(true)
            }
            Err(code) => {
                atomic_json(&self.control_root.join("migration-error.json"), &json!({"code":code,"planId":plan.id,"sourcePreserved":true}))?;
                fs::rename(path, self.control_root.join(format!("migration-{}.failed.json", plan.id))).map_err(|_| "STORAGE_FINALIZE_FAILED")?;
                Err(code)
            }
        }
    }
}

fn copy_workspace(plan: &MigrationPlan, platform: &dyn StoragePlatform) -> StorageResult<Value> {
    let selection = &plan.selection;
    reject_links(&plan.source)?;
    reject_links(&selection.root)?;
    let volume = platform.inspect(&selection.root)?;
    volume.require_protected()?;
    if volume != selection.volume { return Err("STORAGE_WRONG_VOLUME".into()); }
    if fs::read_dir(&selection.root).map_err(|_| "STORAGE_FOLDER_REQUIRED")?.next().is_some() { return Err("STORAGE_EMPTY_FOLDER_REQUIRED".into()); }
    let paths = list_files(&plan.source)?;
    if paths.is_empty() { return Err("STORAGE_SOURCE_EMPTY".into()); }
    // Keep exclusive handles for the whole cutover, not one file at a time.
    // An old webview/helper retaining a file aborts before publishing selection.
    let mut inputs = Vec::new();
    for path in &paths { inputs.push((path.clone(), platform.open_exclusive_read(&plan.source.join(path))?)); }
    let data = selection.data_root();
    fs::create_dir(&data).map_err(|_| "STORAGE_WRITE_FAILED")?;
    let mut manifest = Vec::new();
    let mut buffer = vec![0_u8; 1024 * 1024];
    for (relative, input) in &mut inputs {
        if platform.volume_id(&selection.root)? != volume.volume_id { return Err("STORAGE_WRONG_VOLUME".into()); }
        let destination = data.join(&relative);
        if let Some(parent) = destination.parent() { fs::create_dir_all(parent).map_err(|_| "STORAGE_WRITE_FAILED")?; }
        reject_links(destination.parent().ok_or("STORAGE_PATH_INVALID")?)?;
        let mut output = OpenOptions::new().create_new(true).write(true).open(&destination).map_err(|_| "STORAGE_WRITE_FAILED")?;
        let mut digest = Sha256::new(); let mut bytes = 0_u64;
        loop {
            let size = input.read(&mut buffer).map_err(|_| "STORAGE_READ_FAILED")?;
            if size == 0 { break; }
            output.write_all(&buffer[..size]).map_err(|_| "STORAGE_WRITE_FAILED")?;
            digest.update(&buffer[..size]); bytes += size as u64;
        }
        output.sync_all().map_err(|_| "STORAGE_FLUSH_FAILED")?;
        drop(output);
        let digest = format!("{:x}", digest.finalize());
        if file_hash(&destination)? != digest { return Err("STORAGE_COPY_MISMATCH".into()); }
        manifest.push(CopiedFile { path: relative.clone(), bytes, digest });
    }
    // Detect late directory changes as well as byte changes before publishing.
    if list_files(&plan.source)? != paths { return Err("STORAGE_SOURCE_CHANGED".into()); }
    for ((_, input), file) in inputs.iter_mut().zip(&manifest) {
        input.rewind().map_err(|_| "STORAGE_READ_FAILED")?;
        if hash_reader(input)? != file.digest { return Err("STORAGE_SOURCE_CHANGED".into()); }
    }
    if platform.inspect(&selection.root)? != volume { return Err("STORAGE_PROTECTION_CHANGED".into()); }
    let manifest_bytes = serde_json::to_vec(&manifest).map_err(|_| "STORAGE_METADATA_INVALID")?;
    let manifest_digest = format!("{:x}", Sha256::digest(&manifest_bytes));
    atomic_json(&selection.root.join("migration-manifest.json"), &manifest)?;
    // Stable store identities are required after migration. Preserve every
    // profile/helper file; this list is only a startup completeness sentinel.
    let required = manifest.iter().filter(|f| {
        let path = f.path.to_string_lossy();
        (path.starts_with("paired-fold-helper") && (path.ends_with(".sqlite") || path.ends_with(".desktop-device.json")
            || path.ends_with("security-pepper.bin") || path.ends_with("paired-hub-stable-key.pem")))
            || (path.contains("IndexedDB") && path.ends_with("CURRENT"))
        })
        .map(|f| f.path.clone()).collect::<Vec<_>>();
    if required.len() < 2 { return Err("STORAGE_SOURCE_INCOMPLETE".into()); }
    atomic_json(&selection.root.join(MARKER), &WorkspaceMarker { schema: SCHEMA.into(), workspace_id: selection.workspace_id.clone(),
        volume, manifest_digest: manifest_digest.clone(), required })?;
    selection.verify(platform)?;
    Ok(json!({"schema":SCHEMA,"planId":plan.id,"workspaceId":selection.workspace_id,
        "files":manifest.len(),"bytes":manifest.iter().map(|f| f.bytes).sum::<u64>(),
        "manifestDigest":manifest_digest,"sourcePreserved":true,"source":plan.source,
        "destination":selection.root,"cleanupRequired":true}))
}

fn safe_absolute(path: &Path) -> bool {
    path.is_absolute() && path.parent().is_some() && !path.components().any(|c| matches!(c, Component::ParentDir))
}
fn validate_relative(path: &Path) -> StorageResult<()> {
    if path.as_os_str().is_empty() || !path.components().all(|c| matches!(c, Component::Normal(_))) { return Err("STORAGE_PATH_INVALID".into()); }
    Ok(())
}
pub(crate) fn reject_links(path: &Path) -> StorageResult<()> {
    if !safe_absolute(path) { return Err("STORAGE_PATH_INVALID".into()); }
    for ancestor in path.ancestors() {
        let metadata = fs::symlink_metadata(ancestor).map_err(|_| "STORAGE_PATH_UNAVAILABLE")?;
        #[cfg(windows)]
        { use std::os::windows::fs::MetadataExt; if metadata.file_attributes() & 0x400 != 0 { return Err("STORAGE_LINK_NOT_ALLOWED".into()); } }
        if metadata.file_type().is_symlink() { return Err("STORAGE_LINK_NOT_ALLOWED".into()); }
    }
    Ok(())
}
fn list_files(root: &Path) -> StorageResult<Vec<PathBuf>> {
    fn visit(root: &Path, dir: &Path, files: &mut Vec<PathBuf>) -> StorageResult<()> {
        reject_links(dir)?;
        for item in fs::read_dir(dir).map_err(|_| "STORAGE_READ_FAILED")? {
            let path = item.map_err(|_| "STORAGE_READ_FAILED")?.path();
            reject_links(&path)?;
            if path.is_dir() { visit(root, &path, files)?; }
            else if path.is_file() { files.push(path.strip_prefix(root).map_err(|_| "STORAGE_PATH_INVALID")?.to_path_buf()); }
            else { return Err("STORAGE_FILE_TYPE_INVALID".into()); }
        }
        Ok(())
    }
    let mut result = Vec::new(); visit(root, root, &mut result)?; result.sort(); Ok(result)
}
fn hex_id(id: &str, size: usize) -> bool { id.len() == size && id.bytes().all(|v| v.is_ascii_hexdigit() && !v.is_ascii_uppercase()) }
fn random_id() -> StorageResult<String> {
    let mut bytes = [0_u8; 16]; getrandom::fill(&mut bytes).map_err(|_| "STORAGE_RANDOM_FAILED")?;
    Ok(bytes.iter().map(|v| format!("{v:02x}")).collect())
}
fn read_json<T: for<'de> Deserialize<'de>>(path: &Path) -> StorageResult<T> {
    reject_links(path)?;
    let file = File::open(path).map_err(|_| "STORAGE_METADATA_UNREADABLE")?;
    if file.metadata().map_err(|_| "STORAGE_READ_FAILED")?.len() > MAX_METADATA { return Err("STORAGE_METADATA_INVALID".into()); }
    serde_json::from_reader(file.take(MAX_METADATA)).map_err(|_| "STORAGE_METADATA_INVALID".into())
}
fn ensure_control(root: &Path) -> StorageResult<()> {
    if !root.exists() { fs::create_dir(root).map_err(|_| "STORAGE_WRITE_FAILED")?; }
    reject_links(root)
}
fn atomic_json<T: Serialize>(path: &Path, value: &T) -> StorageResult<()> {
    let parent = path.parent().ok_or("STORAGE_PATH_INVALID")?;
    reject_links(parent)?;
    let temporary = parent.join(format!(".bc-{}.tmp", random_id()?));
    let mut file = OpenOptions::new().create_new(true).write(true).open(&temporary).map_err(|_| "STORAGE_WRITE_FAILED")?;
    file.write_all(&serde_json::to_vec(value).map_err(|_| "STORAGE_METADATA_INVALID")?).map_err(|_| "STORAGE_WRITE_FAILED")?;
    file.sync_all().map_err(|_| "STORAGE_FLUSH_FAILED")?;
    drop(file);
    fs::rename(&temporary, path).map_err(|_| "STORAGE_WRITE_FAILED".into())
}
fn file_hash(path: &Path) -> StorageResult<String> {
    let mut file = File::open(path).map_err(|_| "STORAGE_READ_FAILED")?;
    hash_reader(&mut file)
}
fn hash_reader(file: &mut File) -> StorageResult<String> {
    let mut digest = Sha256::new(); let mut buffer = vec![0_u8; 1024 * 1024];
    loop { let read = file.read(&mut buffer).map_err(|_| "STORAGE_READ_FAILED")?; if read == 0 { break; } digest.update(&buffer[..read]); }
    Ok(format!("{:x}", digest.finalize()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};
    include!("storage_edit_customer_cleanup_tests.rs");
    struct FakePlatform { evidence: Mutex<VolumeEvidence>, unavailable: AtomicBool, open: AtomicBool }
    impl FakePlatform {
        fn new() -> Self { Self { evidence: Mutex::new(VolumeEvidence { volume_id:"test-volume-a".into(), persistent_id:"test-bitlocker-a".into(),
            file_system:"NTFS".into(), drive_type:3, conversion:1, protection:1, locked:false }), unavailable:AtomicBool::new(false), open:AtomicBool::new(false) } }
    }
    impl StoragePlatform for FakePlatform {
        fn inspect(&self, _: &Path) -> StorageResult<VolumeEvidence> {
            if self.unavailable.load(Ordering::Acquire) { return Err("STORAGE_PROTECTION_UNVERIFIED".into()); }
            Ok(self.evidence.lock().unwrap().clone())
        }
        fn volume_id(&self, path: &Path) -> StorageResult<String> { Ok(self.inspect(path)?.volume_id) }
        fn open_exclusive_read(&self, path: &Path) -> StorageResult<File> {
            if self.open.load(Ordering::Acquire) { return Err("STORAGE_SOURCE_STILL_OPEN".into()); }
            File::open(path).map_err(|_| "STORAGE_READ_FAILED".into())
        }
    }
    struct Fixture { root:PathBuf, local:PathBuf, destination:PathBuf, platform:Arc<FakePlatform> }
    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("bc-active-storage-test-{}", random_id().unwrap()));
            let local = root.join("pc"); let destination = root.join("das");
            fs::create_dir_all(local.join("paired-fold-helper/db")).unwrap();
            fs::create_dir_all(local.join("paired-fold-helper/secrets")).unwrap();
            fs::create_dir_all(local.join("EBWebView/Default/IndexedDB")).unwrap();
            fs::create_dir(&destination).unwrap();
            for (relative, bytes) in [("paired-fold-helper/db/paired-fold-security.sqlite", "fake-db"),
                ("paired-fold-helper/db/paired-fold-security.sqlite-wal","newer-wal"),
                ("paired-fold-helper/secrets/security-pepper.bin","fake-pepper"),
                ("EBWebView/Default/IndexedDB/chart.ldb","synthetic-chart") ] {
                fs::write(local.join(relative), bytes).unwrap();
            }
            Self { root,local,destination,platform:Arc::new(FakePlatform::new()) }
        }
        fn load(&self) -> ActiveStorage { ActiveStorage::load(self.local.clone(), self.platform.clone()) }
        fn schedule(&self) -> ActiveStorage {
            let storage = self.load();
            let plan = storage.prepare(self.destination.clone(),"manager".into(),"shop".into()).unwrap();
            storage.schedule(plan["planId"].as_str().unwrap(),"manager","shop").unwrap();
            self.load()
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            assert_eq!(self.root.parent(),Some(std::env::temp_dir().as_path()));
            assert!(self.root.file_name().unwrap().to_string_lossy().starts_with("bc-active-storage-test-"));
            fs::remove_dir_all(&self.root).unwrap();
        }
    }
    #[test]
    fn source_cleanup_keeps_verified_protected_recovery_copy_and_is_idempotent() {
        let f=Fixture::new();f.schedule().apply_pending().unwrap();let state=f.load();
        let before=fs::read(f.local.join("EBWebView/Default/IndexedDB/chart.ldb")).unwrap();
        assert!(state.source_cleanup_pending());let result=state.finish_source_cleanup().unwrap();
        assert!(!state.source_cleanup_pending());assert!(list_files(&f.local).unwrap().is_empty());
        let backup=PathBuf::from(result["protectedSourceBackup"].as_str().unwrap());
        assert_eq!(fs::read(backup.join("data/EBWebView/Default/IndexedDB/chart.ldb")).unwrap(),before);
        assert_eq!(fs::read(state.data_root().unwrap().join("EBWebView/Default/IndexedDB/chart.ldb")).unwrap(),before);
        assert_eq!(state.finish_source_cleanup().unwrap(),result);
    }
    #[test]
    fn changed_pc_copy_is_never_deleted_by_source_cleanup() {
        let f=Fixture::new();f.schedule().apply_pending().unwrap();let state=f.load();
        let path=f.local.join("EBWebView/Default/IndexedDB/chart.ldb");fs::write(&path,"unexpected newer original").unwrap();
        assert_eq!(state.finish_source_cleanup().unwrap_err(),"STORAGE_SOURCE_CHANGED");
        assert_eq!(fs::read_to_string(path).unwrap(),"unexpected newer original");assert!(state.source_cleanup_pending());
    }
    #[test]
    fn new_edit_is_encrypted_and_only_removed_after_exact_original_das_acknowledgement() {
        use crate::storage_edits::{self, Edit};
        let _session = storage_edits::test_session();
        let f=Fixture::new();f.schedule().apply_pending().unwrap();let state=f.load();
        storage_edits::observe("app-session-status",&json!({"authenticated":true,"state":"active",
            "actor":{"staffId":"worker","storeId":"shop","role":"therapist","employmentState":"active"},
            "idleDeadline":(chrono::Utc::now()+chrono::Duration::minutes(10)).to_rfc3339()}));
        let edit=Edit { id:"11111111-2222-3333-4444-555555555555".into(),kind:"chart".into(),database:"body-conditioner-test".into(),
            actor_id:"worker".into(),store_id:"shop".into(),window_id:"main".into(),created_at:chrono::Utc::now().to_rfc3339(),
            payload:json!({"newText":"SYNTHETIC-NEW-EDIT-ONLY"}) };
        f.platform.unavailable.store(true,Ordering::Release);
        let receipt=storage_edits::stage(&state,edit.clone()).unwrap();
        let workspace=state.edit_workspace().unwrap();let path=state.control_root.join("encrypted-edits").join(&workspace).join(format!("{}.json",edit.id));
        assert!(!String::from_utf8_lossy(&fs::read(&path).unwrap()).contains("SYNTHETIC-NEW-EDIT-ONLY"));
        assert!(storage_edits::list(&state,&edit.database).is_err());
        let commit=json!({"id":edit.id,"digest":receipt["digest"],"workspaceId":workspace,"database":edit.database,"durability":"strict"});
        assert!(storage_edits::acknowledge(&state,receipt.clone(),commit.clone()).is_err());assert!(path.is_file());
        f.platform.unavailable.store(false,Ordering::Release);
        let mut wrong=commit.clone();wrong["digest"]=json!("0".repeat(64));
        assert!(storage_edits::acknowledge(&state,receipt.clone(),wrong).is_err());assert!(path.is_file());
        assert_eq!(storage_edits::stage(&state,edit.clone()).unwrap(),receipt);
        let mut changed=edit.clone();changed.payload=json!({"newText":"different"});assert!(storage_edits::stage(&state,changed).is_err());
        assert_eq!(storage_edits::list(&state,&edit.database).unwrap()["items"].as_array().unwrap().len(),1);
        assert_eq!(storage_edits::acknowledge(&state,receipt,commit).unwrap()["temporaryPcCopyRemoved"],true);
        assert!(!path.exists());assert!(state.data_root().unwrap().join("recovered-edits").join(format!("{}.json",edit.id)).is_file());
        let mut retained=edit.clone();retained.id="22222222-2222-3333-4444-555555555555".into();
        let retained_receipt=storage_edits::stage(&state,retained.clone()).unwrap();
        assert!(storage_edits::retain_unapplied(&state,retained_receipt.clone(),false).is_err());
        f.platform.unavailable.store(true,Ordering::Release);
        assert!(storage_edits::retain_unapplied(&state,retained_receipt.clone(),true).is_err());
        f.platform.unavailable.store(false,Ordering::Release);
        assert_eq!(storage_edits::retain_unapplied(&state,retained_receipt,true).unwrap()["state"],"retained_not_applied");
        assert_eq!(storage_edits::list(&state,&edit.database).unwrap()["items"].as_array().unwrap().len(),0);
        assert_eq!(storage_edits::retained(&state,&edit.database).unwrap()["items"][0]["edit"]["id"],retained.id);
        storage_edits::invalidate();assert!(storage_edits::retained(&state,&edit.database).is_err());assert!(storage_edits::stage(&state,edit).is_err());
    }
    #[test]
    fn customer_cleanup_inventory_requires_pc_proof_and_preserves_managed_originals() {
        use crate::storage_edits::{self, Edit};
        let _session = storage_edits::test_session();
        let f=Fixture::new(); f.schedule().apply_pending().unwrap(); let state=f.load();
        let login=|id: &str, store: &str, role: &str| storage_edits::observe("app-session-status", &json!({
            "authenticated":true,"state":"active","actor":{"staffId":id,"storeId":store,"role":role,"employmentState":"active"},
            "idleDeadline":(chrono::Utc::now()+chrono::Duration::minutes(10)).to_rfc3339()}));
        login("worker", "shop", "therapist");
        let mut original=Edit { id:"11111111-1111-4111-8111-111111111111".into(), kind:"chart".into(),
            database:"body-conditioner-test".into(), actor_id:"worker".into(), store_id:"shop".into(), window_id:"main".into(),
            created_at:chrono::Utc::now().to_rfc3339(), payload:json!({"args":["customer",{"recordId":"chart-1","text":"SYNTHETIC-INVENTORY-PRIVATE-TEXT"}]}) };
        let recovered=storage_edits::stage(&state,original.clone()).unwrap();
        storage_edits::acknowledge(&state,recovered.clone(),json!({"id":original.id,"digest":recovered["digest"],
            "workspaceId":recovered["workspaceId"],"database":original.database,"durability":"strict"})).unwrap();
        original.id="22222222-2222-4222-8222-222222222222".into();
        let retained=storage_edits::stage(&state,original.clone()).unwrap();
        storage_edits::retain_unapplied(&state,retained,true).unwrap();
        original.id="33333333-3333-4333-8333-333333333333".into();
        storage_edits::stage(&state,original.clone()).unwrap();
        original.id="44444444-4444-4444-8444-444444444444".into();
        original.payload["args"][0]=json!("other-family-member");
        storage_edits::stage(&state,original.clone()).unwrap();
        original.id="55555555-5555-4555-8555-555555555555".into(); original.kind="bundle-exchange".into();
        original.payload=json!({"args":[{"purchaseId":"needs-canonical-customer-lookup"}]});
        storage_edits::stage(&state,original.clone()).unwrap();
        login("other-worker", "other-shop", "therapist");
        original.id="66666666-6666-4666-8666-666666666666".into(); original.actor_id="other-worker".into(); original.store_id="other-shop".into();
        original.kind="chart".into(); original.payload=json!({"args":["customer",{"text":"OTHER-STORE-PRIVATE"}]});
        storage_edits::stage(&state,original.clone()).unwrap();
        let workspace=state.edit_workspace().unwrap();
        let pending=state.control_root.join("encrypted-edits").join(&workspace).join("33333333-3333-4333-8333-333333333333.json");
        let recovered_path=state.data_root().unwrap().join("recovered-edits/11111111-1111-4111-8111-111111111111.json");
        let retained_path=state.data_root().unwrap().join("retained-edits/22222222-2222-4222-8222-222222222222.json");
        let before=[fs::read(&pending).unwrap(),fs::read(&recovered_path).unwrap(),fs::read(&retained_path).unwrap()];
        let expected=json!({"actorId":"manager","storeId":"shop","realmId":"demo-cleanup"});
        let request=json!({"action":"status","requestId":"cleanup","storeId":"shop","customerId":"customer"});
        let target_hash=format!("sha256:{}","a".repeat(43));
        let authority=json!({"ok":true,"contractVersion":1,"realmId":"demo-cleanup","storeId":"shop", "syntheticDataOnly":true,"realCustomerDataAllowed":false,
            "data":{"requestId":"cleanup","customerId":"customer","receipt":{"requestId":"cleanup","storeId":"shop","customerId":"customer",
                "targetHash":target_hash,"status":"processed","recordRevision":2,"serverSeq":3}}});
        assert!(storage_edits::inspect_customer_cleanup_copies(&state,"body-conditioner-test",&expected,&request,&target_hash,&authority).is_err());
        login("manager", "shop", "director");
        let report=storage_edits::inspect_customer_cleanup_copies(&state,"body-conditioner-test",&expected,&request,&target_hash,&authority).unwrap();
        assert_eq!(report["items"].as_array().unwrap().len(),3); assert_eq!(report["unresolvedCount"],1);
        assert_eq!(report["state"],"pending"); assert_eq!(report["allCopiesCleaned"],false); assert_eq!(report["inspectionComplete"],true);
        assert!(!report.to_string().contains("PRIVATE")); assert!(!report.to_string().contains("other-worker"));
        assert!(report["items"].as_array().unwrap().iter().all(|item| item["actorId"]=="worker"));
        let mut wrong=authority.clone(); wrong["data"]["receipt"]["targetHash"]=json!("wrong");
        assert!(storage_edits::inspect_customer_cleanup_copies(&state,"body-conditioner-test",&expected,&request,&target_hash,&wrong).is_err());
        f.platform.unavailable.store(true,Ordering::Release);
        assert!(storage_edits::inspect_customer_cleanup_copies(&state,"body-conditioner-test",&expected,&request,&target_hash,&authority).is_err());
        f.platform.unavailable.store(false,Ordering::Release);
        assert_eq!(before,[fs::read(&pending).unwrap(),fs::read(&recovered_path).unwrap(),fs::read(&retained_path).unwrap()]);
        storage_edits::invalidate();
    }
    #[test]
    fn customer_cleanup_managed_bundle_copies_preserve_identity_and_block_replay() {
        use crate::storage_edits::{self, Edit};
        let _session = storage_edits::test_session();
        let f=Fixture::new(); f.schedule().apply_pending().unwrap(); let state=f.load();
        let login=|id: &str, role: &str| storage_edits::observe("app-session-status", &json!({
            "authenticated":true,"state":"active","actor":{"staffId":id,"storeId":"shop","role":role,"employmentState":"active"},
            "idleDeadline":(chrono::Utc::now()+chrono::Duration::minutes(10)).to_rfc3339()}));
        login("original-manager", "director");
        let mut edit=Edit { id:"11111111-1111-4111-8111-111111111111".into(),kind:"bundle-exchange".into(),
            database:"body-conditioner-test".into(),actor_id:"original-manager".into(),store_id:"shop".into(),window_id:"main".into(),
            created_at:chrono::Utc::now().to_rfc3339(),payload:json!({"args":[{"intentId":"same-known-intent","purchaseId":"prior",
                "reason":"SYNTHETIC-PRIVATE-REASON","priceDifference":12345,"lines":[{"quantity":3,"programId":"exercise"}]}],
                "deviceId":"original-pc","businessWorkEntitlementProof":{"version":1}}) };
        let archived=storage_edits::stage(&state,edit.clone()).unwrap();
        storage_edits::acknowledge(&state,archived.clone(),json!({"id":edit.id,"digest":archived["digest"],
            "workspaceId":archived["workspaceId"],"database":edit.database,"durability":"strict"})).unwrap();
        edit.id="22222222-2222-4222-8222-222222222222".into();
        let kept=storage_edits::stage(&state,edit.clone()).unwrap(); storage_edits::retain_unapplied(&state,kept,true).unwrap();
        edit.id="33333333-3333-4333-8333-333333333333".into();
        let receipt=storage_edits::stage(&state,edit.clone()).unwrap(); let original=edit.clone();
        edit.id="44444444-4444-4444-8444-444444444444".into(); edit.payload["args"][0]["intentId"]=json!("not-yet-received");
        storage_edits::stage(&state,edit.clone()).unwrap();
        let expected=json!({"actorId":"current-manager","storeId":"shop","realmId":"demo-cleanup"});
        let request=json!({"action":"status","requestId":"cleanup","storeId":"shop","customerId":"customer"});
        let target_hash=format!("sha256:{}","a".repeat(43));
        let authority=json!({"ok":true,"contractVersion":1,"realmId":"demo-cleanup","storeId":"shop","syntheticDataOnly":true,"realCustomerDataAllowed":false,
            "data":{"requestId":"cleanup","customerId":"customer","receipt":{"requestId":"cleanup","storeId":"shop","customerId":"customer",
                "targetHash":target_hash,"status":"partial","recordRevision":2,"serverSeq":3},"areaReceipts":{"benefitLedger":{"state":"processed"}}}});
        let plan=|edit: &Edit| { let mut result=authority.clone(); let mut projection=serde_json::to_value(edit).unwrap();
            projection["payload"]["args"][0]["reason"]=Value::Null;
            result["managedEditPlan"]=if edit.payload["args"][0]["intentId"]=="same-known-intent" {
                json!({"state":"projected","projection":projection,"selections":[{"recordId":"bundle-known","field":"exchange.reason"}]})
            } else {json!({"state":"pending"})}; Ok(result) };
        login("current-manager", "director");
        assert!(storage_edits::clean_customer_copies(&state,&edit.database,&expected,&request,&target_hash,&authority,|edit| {
            let mut result=plan(edit)?; if result["managedEditPlan"]["state"]=="projected" {
                result["managedEditPlan"]["projection"]["payload"]["args"][0]["priceDifference"]=json!(0);
            } Ok(result)
        }).is_err());
        let pending_path=state.control_root.join("encrypted-edits").join(state.edit_workspace().unwrap()).join(format!("{}.json",original.id));
        let before=fs::read(&pending_path).unwrap();
        let mut permissions=fs::metadata(&pending_path).unwrap().permissions(); permissions.set_readonly(true); fs::set_permissions(&pending_path,permissions).unwrap();
        assert!(storage_edits::clean_customer_copies(&state,&edit.database,&expected,&request,&target_hash,&authority,plan).is_err());
        assert_eq!(fs::read(&pending_path).unwrap(),before);
        let mut permissions=fs::metadata(&pending_path).unwrap().permissions(); permissions.set_readonly(false); fs::set_permissions(&pending_path,permissions).unwrap();
        login("original-manager", "director");
        let waiting=storage_edits::list(&state,&edit.database).unwrap();
        assert_eq!(waiting["items"].as_array().unwrap().iter().find(|i| i["edit"]["id"]==original.id).unwrap()["customerDataRequestCleanup"]["state"],"pending");
        assert!(storage_edits::stage(&state,original.clone()).is_err());
        login("current-manager", "director");
        let report=storage_edits::clean_customer_copies(&state,&edit.database,&expected,&request,&target_hash,&authority,plan).unwrap();
        assert_eq!(report["items"].as_array().unwrap().iter().filter(|i| i["cleanupState"]=="applied").count(),3);
        assert_eq!(report["items"].as_array().unwrap().iter().filter(|i| i["cleanupState"]=="pending").count(),1);
        assert_eq!(report["allCopiesCleaned"],false); assert!(!report.to_string().contains("PRIVATE"));
        let repeated=storage_edits::clean_customer_copies(&state,&edit.database,&expected,&request,&target_hash,&authority,plan).unwrap();
        assert_eq!(report,repeated);
        let inventory=storage_edits::inspect_customer_cleanup_copies(&state,&edit.database,&expected,&request,&target_hash,&authority).unwrap();
        assert_eq!(inventory["items"].as_array().unwrap().len(),3); assert_eq!(inventory["unresolvedCount"],1);
        login("original-manager", "director");
        let pending=storage_edits::list(&state,&edit.database).unwrap();
        let cleaned=pending["items"].as_array().unwrap().iter().find(|i| i["edit"]["id"]==original.id).unwrap();
        let mut wanted=serde_json::to_value(&original).unwrap(); wanted["payload"]["args"][0]["reason"]=Value::Null;
        assert_eq!(cleaned["edit"],wanted); assert_eq!(cleaned["receipt"]["digest"],receipt["digest"]);
        assert_eq!(cleaned["customerDataRequestCleanup"]["state"],"applied");
        let retained=storage_edits::retained(&state,&edit.database).unwrap();
        assert_eq!(retained["items"][0]["edit"]["payload"]["args"][0]["priceDifference"],12345);
        assert_eq!(retained["items"][0]["reviewedBy"],"original-manager"); assert!(!retained.to_string().contains("PRIVATE"));
        assert!(storage_edits::acknowledge(&state,receipt.clone(),json!({"id":original.id,"digest":receipt["digest"],
            "workspaceId":receipt["workspaceId"],"database":original.database,"durability":"strict"})).is_err());
        assert!(storage_edits::retain_unapplied(&state,receipt,true).is_err());
        f.platform.unavailable.store(true,Ordering::Release);
        assert_eq!(storage_edits::stage(&state,original).unwrap_err(),"STORAGE_EDIT_CUSTOMER_CLEANUP");
        f.platform.unavailable.store(false,Ordering::Release);
        storage_edits::invalidate();
    }
    #[test]
    fn legacy_storage_is_untouched_until_explicit_confirmed_plan() {
        let f=Fixture::new(); let s=f.load(); assert_eq!(s.data_root().unwrap(),f.local);
        let plan=s.prepare(f.destination.clone(),"manager".into(),"shop".into()).unwrap();
        assert!(!s.control_root.exists()); assert_eq!(fs::read_dir(&f.destination).unwrap().count(),0);
        assert!(s.schedule(plan["planId"].as_str().unwrap(),"other","shop").is_err());
        assert!(s.schedule(plan["planId"].as_str().unwrap(),"manager","other").is_err());
        assert!(!s.control_root.exists());
    }
    #[test]
    fn cold_cutover_preserves_wal_browser_and_original_bytes() {
        let f=Fixture::new(); let s=f.schedule(); assert!(s.apply_pending().unwrap());
        let migrated=f.load(); let target=migrated.data_root().unwrap();
        for path in list_files(&f.local).unwrap() { assert_eq!(file_hash(&f.local.join(&path)).unwrap(),file_hash(&target.join(&path)).unwrap()); }
        assert_eq!(migrated.status(false)["mode"],"das");
        assert_eq!(migrated.status(false)["sourcePreserved"],true);
        assert!(!migrated.apply_pending().unwrap());
    }
    #[test]
    fn unknown_or_incomplete_encryption_never_prepares_a_move() {
        let f=Fixture::new(); let s=f.load();
        f.platform.unavailable.store(true,Ordering::Release);
        assert!(s.prepare(f.destination.clone(),"manager".into(),"shop".into()).is_err());
        f.platform.unavailable.store(false,Ordering::Release);
        for (conversion,protection,locked) in [(2,1,false),(1,0,false),(1,1,true)] {
            { let mut v=f.platform.evidence.lock().unwrap(); v.conversion=conversion;v.protection=protection;v.locked=locked; }
            assert!(s.prepare(f.destination.clone(),"manager".into(),"shop".into()).is_err());
        }
        assert!(!s.control_root.exists());
    }
    #[test]
    fn live_source_or_nonempty_target_retains_original_selection() {
        let f=Fixture::new(); let s=f.schedule(); f.platform.open.store(true,Ordering::Release);
        assert_eq!(s.apply_pending().unwrap_err(),"STORAGE_SOURCE_STILL_OPEN");
        assert_eq!(f.load().data_root().unwrap(),f.local);
        assert_eq!(fs::read_dir(&f.destination).unwrap().count(),0);
        assert!(f.local.join("paired-fold-helper/db/paired-fold-security.sqlite-wal").is_file());
        fs::write(f.destination.join("unrelated"),"keep").unwrap();
        assert_eq!(f.load().prepare(f.destination.clone(),"manager".into(),"shop".into()).unwrap_err(),"STORAGE_EMPTY_FOLDER_REQUIRED");
        assert_eq!(fs::read(f.destination.join("unrelated")).unwrap(),b"keep");
    }
    #[test]
    fn replaced_volume_or_missing_marker_never_creates_empty_fallback() {
        let f=Fixture::new(); assert!(f.schedule().apply_pending().unwrap());
        let s=f.load(); s.guard(true).unwrap();
        f.platform.evidence.lock().unwrap().volume_id="another-volume".into();
        assert_eq!(s.guard(false).unwrap_err(),"STORAGE_WRONG_VOLUME"); // even inside TTL
        f.platform.evidence.lock().unwrap().volume_id="test-volume-a".into();
        fs::remove_file(f.destination.join(MARKER)).unwrap();
        assert!(f.load().data_root().is_err());
        assert!(f.load().profile_for_boot().ends_with("blocked-webview"));
    }
    #[test]
    fn corrupt_selection_is_not_treated_as_first_install() {
        let f=Fixture::new(); let s=f.load(); fs::create_dir(&s.control_root).unwrap();
        fs::write(s.control_root.join(SELECTION),"broken").unwrap();
        let blocked=f.load(); assert!(blocked.is_external()); assert!(blocked.data_root().is_err());
        assert!(!blocked.profile_for_boot().starts_with(&f.local));
    }
    #[test]
    fn committed_cutover_can_finish_after_interrupted_pending_rename() {
        let f=Fixture::new(); let s=f.schedule(); let pending=fs::read(s.control_root.join(PENDING)).unwrap();
        s.apply_pending().unwrap(); fs::write(s.control_root.join(PENDING),pending).unwrap();
        let selected=f.load(); assert!(selected.apply_pending().unwrap()); assert_eq!(selected.status(true)["ready"],true);
    }
}
