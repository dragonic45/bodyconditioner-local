// A cleaned copy is evidence plus a projection, never the original replay.
// Only the native caller may obtain a plan from the authenticated PC service.
use super::*;
use std::os::windows::ffi::OsStrExt;
#[path = "storage_edit_cleanup_projection.rs"]
mod projection;

pub(super) const CLEANED_SCHEMA: &str = "BC-CLEANED-EDIT-1";
const GUARD_SCHEMA: &str = "BC-EDIT-CLEANUP-GUARD-1";

pub(super) struct Copy {
    pub edit: Edit,
    pub bytes: Vec<u8>,
    pub original_digest: String,
    pub cleanup: Option<Value>,
    retained: Option<Value>,
}
fn read_bounded(path: &Path) -> StorageResult<Vec<u8>> {
    reject_links(path)?;
    let mut bytes = Vec::new();
    File::open(path).map_err(|_| "STORAGE_EDIT_READ_FAILED")?.take((MAX_EDIT * 2 + 1) as u64)
        .read_to_end(&mut bytes).map_err(|_| "STORAGE_EDIT_READ_FAILED")?;
    if bytes.len() > MAX_EDIT * 2 { return Err("STORAGE_EDIT_TOO_LARGE".into()); }
    Ok(bytes)
}
pub(super) fn read_copy(area: &str, path: &Path, workspace: &str) -> StorageResult<Copy> {
    let (value, bytes) = if area == "retained" {
        let bytes = read_bounded(path)?;
        (serde_json::from_slice::<Value>(&bytes).map_err(|_| "STORAGE_EDIT_INVALID")?, bytes)
    } else { read_protected_value(path, workspace)? };
    let cleaned = value["schema"] == CLEANED_SCHEMA;
    let raw = if cleaned { &value["projection"] } else if area == "retained" { &value["edit"] } else { &value };
    let edit: Edit = serde_json::from_value(raw.clone()).map_err(|_| "STORAGE_EDIT_INVALID")?;
    check_shape(&edit)?;
    if path.file_name().and_then(|s| s.to_str()) != Some(&format!("{}.json", edit.id)) {
        return Err("STORAGE_EDIT_INVALID".into());
    }
    let projection_digest = digest(&edit)?;
    let (original_digest, mark) = if cleaned {
        let mark = &value["cleanup"];
        if mark["schema"] != GUARD_SCHEMA || mark["workspaceId"] != workspace || mark["id"] != edit.id
            || mark["actorId"] != edit.actor_id || mark["storeId"] != edit.store_id || mark["database"] != edit.database
            || mark["projectionDigest"] != projection_digest
            || !mark["digest"].as_str().is_some_and(|s| s.len() == 64 && s.bytes().all(|c| c.is_ascii_hexdigit())) {
            return Err("STORAGE_EDIT_ACK_MISMATCH".into());
        }
        (mark["digest"].as_str().unwrap().to_owned(), Some(mark.clone()))
    } else { (projection_digest, None) };
    let retained = if area != "retained" { None } else if cleaned { Some(value["retainedMetadata"].clone()) }
        else {
            if value["schema"] != SCHEMA || value["receipt"]["id"] != edit.id
                || value["receipt"]["workspaceId"] != workspace || value["receipt"]["digest"] != original_digest {
                return Err("STORAGE_EDIT_ACK_MISMATCH".into());
            }
            let mut metadata = value.clone(); metadata.as_object_mut().unwrap().remove("edit"); Some(metadata)
        };
    Ok(Copy { edit, bytes, original_digest, cleanup: mark, retained })
}
fn guard_path(storage: &ActiveStorage, workspace: &str, id: &str, create: bool) -> StorageResult<std::path::PathBuf> {
    let base = stage_dir(storage, workspace, create)?;
    if !base.try_exists().map_err(|_| "STORAGE_EDIT_READ_FAILED")? { return Ok(base.join("cleanup-guards").join(format!("{id}.json"))); }
    Ok(child_dir(&base, "cleanup-guards", create)?.join(format!("{id}.json")))
}
fn guard(storage: &ActiveStorage, workspace: &str, id: &str) -> StorageResult<Option<Value>> {
    let path = guard_path(storage, workspace, id, false)?;
    if !path.try_exists().map_err(|_| "STORAGE_EDIT_READ_FAILED")? { return Ok(None); }
    let value: Value = serde_json::from_slice(&read_bounded(&path)?).map_err(|_| "STORAGE_EDIT_INVALID")?;
    if value["schema"] != GUARD_SCHEMA || value["id"] != id || value["workspaceId"] != workspace {
        return Err("STORAGE_EDIT_ACK_MISMATCH".into());
    }
    Ok(Some(value))
}
fn marks(value: &Value) -> StorageResult<Vec<Value>> {
    let mut history = match value.get("history") {
        None => Vec::new(), Some(Value::Array(items)) if items.len() < 128 => items.clone(),
        _ => return Err("STORAGE_EDIT_ACK_MISMATCH".into()),
    };
    let mut current = value.clone(); current.as_object_mut().ok_or("STORAGE_EDIT_ACK_MISMATCH")?.remove("history");
    history.push(current);
    for (index, item) in history.iter().enumerate() {
        if ["schema","id","digest","workspaceId","database","actorId","storeId","realmId","customerId"].iter()
            .any(|key| item[key] != value[key]) || item.get("history").is_some()
            || (index > 0 && item["baseProjectionDigest"] != history[index-1]["projectionDigest"]) {
            return Err("STORAGE_EDIT_ACK_MISMATCH".into());
        }
    }
    Ok(history)
}
fn extends(latest: &Value, previous: &Value) -> StorageResult<bool> {
    let all = marks(latest)?; let before = marks(previous)?;
    Ok(all.len() >= before.len() && all[..before.len()] == before)
}
fn store_guard(path: &Path, value: &Value) -> StorageResult<()> {
    let bytes = serde_json::to_vec(value).map_err(|_| "STORAGE_EDIT_INVALID")?;
    let previous = if path.try_exists().map_err(|_| "STORAGE_EDIT_READ_FAILED")? {
        let old = read_bounded(path)?;
        if old == bytes { return Ok(()); }
        let parsed: Value = serde_json::from_slice(&old).map_err(|_| "STORAGE_EDIT_INVALID")?;
        // An older one-pass guard can gain body-free replay metadata only
        // after a fresh plan reproduced every original guard field exactly.
        let upgrade = parsed["schema"] == GUARD_SCHEMA && parsed.get("history").is_none()
            && value["history"].as_array().is_some_and(Vec::is_empty)
            && parsed.as_object().is_some_and(|fields| fields.iter().all(|(key, old)| value.get(key) == Some(old)));
        if !upgrade && !extends(value, &parsed)? { return Err("STORAGE_EDIT_ACK_MISMATCH".into()); }
        Some(old)
    } else { None };
    reject_links(path.parent().ok_or("STORAGE_PATH_INVALID")?)?;
    let temporary = path.with_extension("writing");
    if temporary.try_exists().map_err(|_| "STORAGE_EDIT_READ_FAILED")? { reject_links(&temporary)?; }
    // A prior interrupted metadata write may be incomplete. Rebuild only this
    // unpublished temporary from the newly checked authority; no edit is lost.
    let mut file = OpenOptions::new().write(true).create(true).truncate(true).open(&temporary).map_err(|_| "STORAGE_EDIT_WRITE_FAILED")?;
    file.write_all(&bytes).map_err(|_| "STORAGE_EDIT_WRITE_FAILED")?;
    file.sync_all().map_err(|_| "STORAGE_FLUSH_FAILED")?; drop(file);
    if read_bounded(&temporary)? != bytes { return Err("STORAGE_COPY_MISMATCH".into()); }
    if let Some(old) = &previous { if read_bounded(path)? != *old { return Err("STORAGE_EDIT_COLLISION".into()); } }
    move_written(&temporary, path, previous.is_some())?;
    if read_bounded(path)? != bytes {
        return Err("STORAGE_COPY_MISMATCH".into());
    }
    Ok(())
}
pub(super) fn require_unblocked(storage: &ActiveStorage, workspace: &str, id: &str) -> StorageResult<()> {
    if guard(storage, workspace, id)?.is_some() { return Err("STORAGE_EDIT_CUSTOMER_CLEANUP".into()); }
    Ok(())
}
pub(super) fn review_item(storage: &ActiveStorage, workspace: &str, copy: &Copy) -> StorageResult<Value> {
    let mark = guard(storage, workspace, &copy.edit.id)?;
    if let Some(prior) = &copy.cleanup {
        if !mark.as_ref().map(|latest| extends(latest, prior)).transpose()?.unwrap_or(false) { return Err("STORAGE_EDIT_ACK_MISMATCH".into()); }
    }
    let mut item = copy.retained.clone().unwrap_or_else(|| json!({}));
    item["edit"] = serde_json::to_value(&copy.edit).map_err(|_| "STORAGE_EDIT_INVALID")?;
    item["receipt"] = json!({"id":copy.edit.id,"digest":copy.original_digest,"workspaceId":workspace});
    if mark.is_some() {
        item["customerDataRequestCleanup"] = json!({"state":if copy.cleanup == mark && mark.as_ref().unwrap()["incomplete"] != true {"applied"} else {"pending"},
            "requestId":mark.as_ref().unwrap()["requestId"],"originalDigest":copy.original_digest});
    }
    Ok(item)
}

#[link(name = "kernel32")]
extern "system" { fn MoveFileExW(from: *const u16, to: *const u16, flags: u32) -> i32; }
fn move_written(from: &Path, to: &Path, replace: bool) -> StorageResult<()> {
    let from: Vec<u16> = from.as_os_str().encode_wide().chain(Some(0)).collect();
    let to: Vec<u16> = to.as_os_str().encode_wide().chain(Some(0)).collect();
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), if replace { 1 | 8 } else { 8 }) } == 0 {
        return Err("STORAGE_EDIT_WRITE_FAILED".into());
    }
    Ok(())
}
// The temporary file contains only the sanitized representation. A crash before
// replacement preserves the original; a crash after it is recognized on retry.
fn replace_copy(path: &Path, expected: &[u8], next: &[u8], before_commit: impl FnOnce() -> StorageResult<()>) -> StorageResult<()> {
    let temporary = path.with_extension("cleanup-writing");
    reject_links(path.parent().ok_or("STORAGE_PATH_INVALID")?)?;
    if temporary.try_exists().map_err(|_| "STORAGE_EDIT_READ_FAILED")? { reject_links(&temporary)?; }
    let mut file = OpenOptions::new().write(true).create(true).truncate(true).open(&temporary).map_err(|_| "STORAGE_EDIT_WRITE_FAILED")?;
    file.write_all(next).map_err(|_| "STORAGE_EDIT_WRITE_FAILED")?;
    file.sync_all().map_err(|_| "STORAGE_FLUSH_FAILED")?; drop(file);
    if read_bounded(&temporary)? != next { return Err("STORAGE_COPY_MISMATCH".into()); }
    before_commit()?;
    if read_bounded(path)? != expected { return Err("STORAGE_EDIT_COLLISION".into()); }
    move_written(&temporary, path, true)?;
    if read_bounded(path)? != next { return Err("STORAGE_COPY_MISMATCH".into()); }
    Ok(())
}
fn encode_copy(area: &str, value: &Value, workspace: &str) -> StorageResult<Vec<u8>> {
    let mut plain = serde_json::to_vec(value).map_err(|_| "STORAGE_EDIT_INVALID")?;
    if area == "retained" { return Ok(plain); }
    let encrypted = crypt(&plain, workspace, true); plain.fill(0);
    serde_json::to_vec(&ProtectedEdit { schema: SCHEMA.into(), workspace_id: workspace.into(),
        ciphertext: STANDARD.encode(encrypted?) }).map_err(|_| "STORAGE_EDIT_INVALID".into())
}
fn same_session(storage: &ActiveStorage, workspace: &str, identity: &Actor) -> StorageResult<()> {
    storage.guard(true)?;
    let after = actor()?;
    if after.id != identity.id || after.store != identity.store || after.role != "director" || storage.edit_workspace()? != workspace {
        return Err("STORAGE_EDIT_AUTH_REQUIRED".into());
    }
    Ok(())
}

pub(crate) fn clean_customer_copies(storage: &ActiveStorage, database: &str, expected: &Value, request: &Value,
    target_hash: &str, authority: &Value, mut plan_for: impl FnMut(&Edit) -> StorageResult<Value>) -> StorageResult<Value> {
    clean_customer_copies_with_context(storage, database, expected, request, target_hash, authority, |edit, _| plan_for(edit))
}

pub(crate) fn clean_customer_copies_with_context(storage: &ActiveStorage, database: &str, expected: &Value, request: &Value,
    target_hash: &str, authority: &Value, mut plan_for: impl FnMut(&Edit, &Value) -> StorageResult<Value>) -> StorageResult<Value> {
    let _order = ORDER.lock().map_err(|_| "STORAGE_BUSY")?;
    let identity = authorize_customer_cleanup(storage, database, expected, request, target_hash, authority)?;
    let workspace = storage.edit_workspace()?;
    let root = storage.data_root()?;
    let areas = [("pending", stage_dir(storage, &workspace, false)?),
        ("recovered", child_dir(&root, "recovered-edits", false)?), ("retained", child_dir(&root, "retained-edits", false)?)];
    let mut items = Vec::new(); let mut scanned = 0; let mut unresolved = 0; let mut truncated = false;
    for (area, directory) in areas {
        if !directory.try_exists().map_err(|_| "STORAGE_EDIT_READ_FAILED")? { continue; }
        reject_links(&directory)?;
        for entry in fs::read_dir(directory).map_err(|_| "STORAGE_EDIT_READ_FAILED")? {
            let path = entry.map_err(|_| "STORAGE_EDIT_READ_FAILED")?.path();
            let name = path.file_name().and_then(|s| s.to_str()).ok_or("STORAGE_EDIT_INVALID")?;
            if !name.ends_with(".json") || name.ends_with(".ack.json") { continue; }
            if scanned >= 2000 { truncated = true; break; } scanned += 1;
            let copy = read_copy(area, &path, &workspace)?;
            let edit = &copy.edit;
            if edit.database != database || edit.store_id != identity.store { continue; }
            let known_customer = copy.cleanup.as_ref().and_then(|v| v["customerId"].as_str()).or_else(|| edit_customer_id(edit));
            if known_customer.is_some_and(|id| Some(id) != request["customerId"].as_str()) { continue; }
            if known_customer.is_none() && edit.kind != "bundle-exchange" {
                if !matches!(edit.kind.as_str(), "program" | "program-delete" | "bundle" | "appointment-settings") { unresolved += 1; }
                continue;
            }
            let saved_guard = guard(storage, &workspace, &edit.id)?;
            if copy.cleanup.is_some() && saved_guard.is_none() { return Err("STORAGE_EDIT_ACK_MISMATCH".into()); }
            if let Some(mark) = &saved_guard {
                if mark["digest"] != copy.original_digest || mark["database"] != database || mark["actorId"] != edit.actor_id
                    || mark["storeId"] != identity.store || mark["realmId"] != expected["realmId"] || mark["customerId"] != request["customerId"] {
                    return Err("STORAGE_EDIT_ACK_MISMATCH".into());
                }
                // A published guard blocks replay immediately. An interrupted
                // copy still needs the same request's fresh PC plan below;
                // metadata alone never authorizes deleting its remaining text.
                let history = marks(mark)?;
                let start = if let Some(prior) = &copy.cleanup {
                    if !extends(mark, prior)? { return Err("STORAGE_EDIT_ACK_MISMATCH".into()); }
                    marks(prior)?.len()
                } else { 0 };
                if start < history.len() && (history.len() != start + 1 || history[start]["requestId"] != request["requestId"]
                    || history[start]["targetHash"] != target_hash) {
                    items.push(json!({"area":area,"id":edit.id,"digest":copy.original_digest,"kind":edit.kind,"actorId":edit.actor_id,
                        "state":"target_review_required","cleanupState":"pending"}));
                    continue;
                }
            }
            let edit = &copy.edit;
            let mut state = "pending";
            let completed = copy.cleanup.as_ref().map(marks).transpose()?.unwrap_or_default().into_iter()
                .rfind(|mark| mark["requestId"] == request["requestId"]);
            if let Some(mark) = &completed {
                if mark["targetHash"] != target_hash { return Err("STORAGE_EDIT_ACK_MISMATCH".into()); }
                state = if mark["incomplete"] == true { "pending" } else { "applied" };
            }
            if state != "applied" && copy.cleanup.as_ref().map(marks).transpose()?.unwrap_or_default().len() < 128
                && serde_json::to_vec(edit).map_err(|_| "STORAGE_EDIT_INVALID")?.len() <= 512 * 1024 {
                same_session(storage, &workspace, &identity)?;
                let planned = plan_for(edit, &json!({"priorCleanup":copy.cleanup,"originalDigest":copy.original_digest,"workspaceId":workspace}))?;
                authorize_customer_cleanup(storage, database, expected, request, target_hash, &planned)?;
                if planned["data"]["receipt"] != authority["data"]["receipt"]
                    || planned["data"]["areaReceipts"] != authority["data"]["areaReceipts"] {
                    return Err("STORAGE_CUSTOMER_CLEANUP_RECEIPT_INVALID".into());
                }
                let plan = &planned["managedEditPlan"];
                if plan["state"] == "projected" && !(plan["alreadyCleaned"] == true && plan["incomplete"] == true) {
                    if plan["alreadyCleaned"] == true && copy.cleanup.is_none() { return Err("STORAGE_CUSTOMER_CLEANUP_RECEIPT_INVALID".into()); }
                    projection::checked_manifest_scope(edit, plan, request, target_hash)?;
                    let projected = projection::checked_projection(edit, plan)?;
                    let history = copy.cleanup.as_ref().map(marks).transpose()?.unwrap_or_default();
                    if history.len() >= 128 { return Err("STORAGE_EDIT_TOO_LARGE".into()); }
                    let mut changes = copy.cleanup.as_ref().and_then(|value| value["changes"].as_array()).cloned().unwrap_or_default();
                    let mut pass_changes = plan["changes"].as_array().cloned().unwrap_or_default();
                    if edit.kind == "bundle-exchange" && pass_changes.is_empty() { pass_changes.push(json!({"path":["payload","args",0,"reason"]})); }
                    changes.extend(pass_changes.clone());
                    let mut mark = json!({"schema":GUARD_SCHEMA,"id":edit.id,"digest":copy.original_digest,"workspaceId":workspace,
                        "database":database,"actorId":edit.actor_id,"storeId":identity.store,"realmId":expected["realmId"],
                        "customerId":request["customerId"],"requestId":request["requestId"],"targetHash":target_hash,
                        "projectionDigest":digest(&projected)?,"baseProjectionDigest":digest(edit)?,"selections":plan["selections"],
                        "history":history,"changes":changes,"passChanges":pass_changes,"inputBasis":plan["inputBasis"],
                        "incomplete":plan["incomplete"] == true});
                    if plan["evidenceSource"] == "pc-request-manifest" { mark["evidenceSource"] = plan["evidenceSource"].clone(); }
                    let mut next = json!({"schema":CLEANED_SCHEMA,"projection":projected,"cleanup":mark});
                    if let Some(metadata) = &copy.retained { next["retainedMetadata"] = metadata.clone(); }
                    same_session(storage, &workspace, &identity)?;
                    if read_bounded(&path)? != copy.bytes { return Err("STORAGE_EDIT_COLLISION".into()); }
                    let guard_path = guard_path(storage, &workspace, &edit.id, true)?;
                    // Block late stages/ACKs first. On failure the original is
                    // still available for this exact cleanup retry, not replay.
                    store_guard(&guard_path, &mark)?;
                    let bytes = encode_copy(area, &next, &workspace)?;
                    replace_copy(&path, &copy.bytes, &bytes, || same_session(storage, &workspace, &identity))?;
                    let after = read_copy(area, &path, &workspace)?;
                    if after.cleanup.as_ref() != Some(&mark) { return Err("STORAGE_COPY_MISMATCH".into()); }
                    state = if plan["incomplete"] == true { "pending" } else { "applied" };
                } else if plan["state"] == "unaffected" { continue; }
            }
            items.push(json!({"area":area,"id":edit.id,"digest":copy.original_digest,"kind":edit.kind,"actorId":edit.actor_id,
                "state":"target_review_required","cleanupState":state}));
        }
        if truncated { break; }
    }
    same_session(storage, &workspace, &identity)?;
    items.sort_by(|a,b| a["area"].as_str().cmp(&b["area"].as_str()).then(a["id"].as_str().cmp(&b["id"].as_str())));
    Ok(json!({"enabled":true,"requestId":request["requestId"],"customerId":request["customerId"],"storeId":identity.store,
        "realmId":expected["realmId"],"targetHash":target_hash,"database":database,"workspaceId":workspace,"state":"pending",
        "inspectionComplete":!truncated,"unresolvedCount":unresolved,"items":items,"allCopiesCleaned":false}))
}

#[cfg(test)] mod tests {
    use super::*;
    #[test] fn customer_cleanup_atomic_replacement_keeps_original_on_failure_and_resumes() {
        let dir = std::env::temp_dir().join(format!("bc-edit-cleanup-{}-{}", std::process::id(), chrono::Utc::now().timestamp_nanos_opt().unwrap()));
        fs::create_dir(&dir).unwrap();
        let path = dir.join("synthetic.json");
        fs::write(&path, b"synthetic original").unwrap();
        assert!(replace_copy(&path, b"synthetic original", b"sanitized", || Err("STORAGE_EDIT_AUTH_REQUIRED".into())).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"synthetic original");
        assert!(replace_copy(&path, b"stale", b"sanitized", || Ok(())).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"synthetic original");
        replace_copy(&path, b"synthetic original", b"sanitized", || Ok(())).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"sanitized");
        assert!(!path.with_extension("cleanup-writing").exists());
        let guard = dir.join("guard.json"); let value = json!({"synthetic":"guard"});
        fs::write(guard.with_extension("writing"), b"{interrupted metadata").unwrap();
        store_guard(&guard, &value).unwrap(); store_guard(&guard, &value).unwrap();
        assert!(store_guard(&guard, &json!({"synthetic":"different"})).is_err());
        fs::remove_file(&path).unwrap(); fs::remove_file(&guard).unwrap(); fs::remove_dir(&dir).unwrap();
    }
}
