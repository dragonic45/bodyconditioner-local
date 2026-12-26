// Only newly submitted changes, never a mirror of the customer database.
// DPAPI is scoped to the current Windows user; the original DAS and current
// employee must be verified again before replay/acknowledgement.
use crate::clinic_storage::{ActiveStorage, StorageResult, reject_links};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::Path;
use std::sync::{Mutex, OnceLock};

const MAX_EDIT: usize = 8 * 1024 * 1024;
const SCHEMA: &str = "BC-STAGED-EDIT-1";
static ORDER: Mutex<()> = Mutex::new(());
static SESSION: OnceLock<Mutex<Option<Actor>>> = OnceLock::new();
// Production has one current employee per app process. Tests which deliberately
// replace that employee must not impersonate/log out each other's fixture.
#[cfg(test)]
static TEST_SESSION: Mutex<()> = Mutex::new(());
#[cfg(test)]
pub(crate) struct TestSessionGuard { _guard: std::sync::MutexGuard<'static, ()> }
#[cfg(test)]
impl Drop for TestSessionGuard { fn drop(&mut self) { invalidate(); } }
#[cfg(test)]
pub(crate) fn test_session() -> TestSessionGuard {
    let guard = TEST_SESSION.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    invalidate();
    TestSessionGuard { _guard: guard }
}
#[path = "storage_edit_cleanup.rs"]
mod cleanup;
pub(crate) use cleanup::clean_customer_copies;
pub(crate) use cleanup::clean_customer_copies_with_context;
#[derive(Clone)]
struct Actor { id: String, store: String, role: String, deadline: i64 }
fn session() -> &'static Mutex<Option<Actor>> { SESSION.get_or_init(|| Mutex::new(None)) }
pub(crate) fn invalidate() { if let Ok(mut value) = session().lock() { *value = None; } }
pub(crate) fn observe(action: &str, status: &Value) {
    if !matches!(action,"app-session-status"|"suite-activity") { return; }
    let actor = (|| {
        if status["authenticated"] != true || status["state"] != "active" || status["actor"]["employmentState"] != "active" { return None; }
        let deadline = chrono::DateTime::parse_from_rfc3339(status["idleDeadline"].as_str()?).ok()?.timestamp_millis();
        Some(Actor { id: status["actor"]["staffId"].as_str()?.into(), store: status["actor"]["storeId"].as_str()?.into(),
            role: status["actor"]["role"].as_str()?.into(), deadline })
    })();
    if let Ok(mut value) = session().lock() { *value = actor; }
}
fn actor() -> StorageResult<Actor> {
    session().lock().map_err(|_| "STORAGE_BUSY")?.as_ref().filter(|a| a.deadline > chrono::Utc::now().timestamp_millis()
        && !a.id.is_empty() && !a.store.is_empty() && matches!(a.role.as_str(),"hq"|"director"|"therapist"))
        .cloned().ok_or_else(|| "STORAGE_EDIT_AUTH_REQUIRED".into())
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
pub(crate) struct Edit {
    pub id: String, pub kind: String, pub database: String, pub actor_id: String, pub store_id: String,
    pub window_id: String, pub created_at: String, pub payload: Value,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct ProtectedEdit { schema: String, workspace_id: String, ciphertext: String }
fn valid_id(id: &str) -> bool { id.len()==36 && id.bytes().enumerate().all(|(i,c)| if [8,13,18,23].contains(&i) { c==b'-' } else { c.is_ascii_hexdigit() }) }
fn check(edit: &Edit, actor: &Actor) -> StorageResult<()> {
    if edit.actor_id != actor.id || edit.store_id != actor.store { return Err("STORAGE_EDIT_AUTH_REQUIRED".into()); }
    if crate::desktop_channel::PUBLIC && (edit.kind.starts_with("benefit-") || edit.kind.starts_with("sale-")
        || matches!(edit.kind.as_str(), "appointment" | "appointment-settings" | "bundle-purchase" | "bundle-exchange" | "cash-ledger" | "customer-settlement")) {
        return Err("STORAGE_EDIT_AUTH_REQUIRED".into());
    }
    if edit.kind == "customer-delete" && !matches!(actor.role.as_str(), "director" | "hq") { return Err("STORAGE_EDIT_AUTH_REQUIRED".into()); }
    check_shape(edit)
}
fn check_shape(edit: &Edit) -> StorageResult<()> {
    if !valid_id(&edit.id) || !matches!(edit.kind.as_str(),"chart"|"intake"|"customer-basic"|"customer-regions"|"customer-delete"|"care"|"care-complete"|"benefit-use"|"chart-draft"|"edit-draft"
        |"benefit-register"|"benefit-adjust"|"benefit-reverse"|"benefit-correct"|"shared-note"|"return-cycle"|"episode-complete"
        |"return-checkin"|"sale-proposal"|"sale-record"|"sale-reverse"|"sale-correct"|"appointment"|"appointment-settings"
        |"bundle"|"bundle-purchase"|"bundle-exchange"|"program"|"program-delete"|"voice-summary"|"cash-ledger"|"customer-settlement")
        || !edit.database.starts_with("body-conditioner-") || edit.database.len()>150
        || (edit.window_id!="main" && !edit.window_id.starts_with("work-")) || edit.window_id.len()>80
        || chrono::DateTime::parse_from_rfc3339(&edit.created_at).is_err() || !edit.payload.is_object() {
        return Err("STORAGE_EDIT_INVALID".into());
    }
    Ok(())
}
#[repr(C)] struct Blob { len: u32, data: *mut u8 }
#[link(name="crypt32")]
extern "system" {
    fn CryptProtectData(input:*const Blob, description:*const u16, entropy:*const Blob, reserved:*const u8, prompt:*const u8, flags:u32, output:*mut Blob)->i32;
    fn CryptUnprotectData(input:*const Blob, description:*mut *mut u16, entropy:*const Blob, reserved:*const u8, prompt:*const u8, flags:u32, output:*mut Blob)->i32;
}
#[link(name="kernel32")] extern "system" { fn LocalFree(memory:*mut u8)->*mut u8; }
fn crypt(input:&[u8], workspace:&str, protect:bool)->StorageResult<Vec<u8>> {
    if input.is_empty() || input.len()>MAX_EDIT*2 { return Err("STORAGE_EDIT_TOO_LARGE".into()); }
    let entropy=format!("{SCHEMA}/{workspace}").into_bytes();
    let source=Blob {len:input.len() as u32,data:input.as_ptr() as *mut u8};
    let extra=Blob {len:entropy.len() as u32,data:entropy.as_ptr() as *mut u8};
    let mut output=Blob {len:0,data:std::ptr::null_mut()};
    let okay=unsafe { if protect { CryptProtectData(&source,std::ptr::null(),&extra,std::ptr::null(),std::ptr::null(),1,&mut output) }
        else { CryptUnprotectData(&source,std::ptr::null_mut(),&extra,std::ptr::null(),std::ptr::null(),1,&mut output) } };
    if okay==0 { return Err("STORAGE_EDIT_PROTECTION_FAILED".into()); }
    let value=unsafe { std::slice::from_raw_parts(output.data,output.len as usize).to_vec() };
    unsafe { std::ptr::write_bytes(output.data,0,output.len as usize); LocalFree(output.data); }
    Ok(value)
}
fn digest(edit:&Edit)->StorageResult<String> { Ok(format!("{:x}",Sha256::digest(serde_json::to_vec(edit).map_err(|_| "STORAGE_EDIT_INVALID")?))) }
fn read_protected_value(path:&Path, workspace:&str)->StorageResult<(Value,Vec<u8>)> {
    reject_links(path)?;
    let mut bytes=Vec::new();File::open(path).map_err(|_| "STORAGE_EDIT_READ_FAILED")?.take((MAX_EDIT*2+1) as u64).read_to_end(&mut bytes).map_err(|_| "STORAGE_EDIT_READ_FAILED")?;
    if bytes.len()>MAX_EDIT*2 { return Err("STORAGE_EDIT_TOO_LARGE".into()); }
    let stored:ProtectedEdit=serde_json::from_slice(&bytes).map_err(|_| "STORAGE_EDIT_INVALID")?;
    if stored.schema!=SCHEMA || stored.workspace_id!=workspace { return Err("STORAGE_EDIT_WORKSPACE_MISMATCH".into()); }
    let mut plain=crypt(&STANDARD.decode(stored.ciphertext).map_err(|_| "STORAGE_EDIT_INVALID")?,workspace,false)?;
    let edit=serde_json::from_slice(&plain).map_err(|_| "STORAGE_EDIT_INVALID");plain.fill(0);
    Ok((edit?,bytes))
}
fn read_protected(path:&Path, workspace:&str)->StorageResult<(Edit,Vec<u8>)> {
    let (value,bytes)=read_protected_value(path,workspace)?;
    if value["schema"]==cleanup::CLEANED_SCHEMA { return Err("STORAGE_EDIT_CUSTOMER_CLEANUP".into()); }
    Ok((serde_json::from_value(value).map_err(|_| "STORAGE_EDIT_INVALID")?,bytes))
}
fn write_new(path:&Path, bytes:&[u8])->StorageResult<()> {
    reject_links(path.parent().ok_or("STORAGE_PATH_INVALID")?)?;
    let temporary=path.with_extension("writing");
    let mut output=OpenOptions::new().create_new(true).write(true).open(&temporary).map_err(|_| "STORAGE_EDIT_WRITE_FAILED")?;
    output.write_all(bytes).map_err(|_| "STORAGE_EDIT_WRITE_FAILED")?;output.sync_all().map_err(|_| "STORAGE_FLUSH_FAILED")?;drop(output);
    if fs::read(&temporary).map_err(|_| "STORAGE_EDIT_READ_FAILED")?!=bytes { return Err("STORAGE_COPY_MISMATCH".into()); }
    fs::rename(temporary,path).map_err(|_| "STORAGE_EDIT_WRITE_FAILED")?;Ok(())
}
fn ensure_same(path:&Path, bytes:&[u8])->StorageResult<()> {
    if path.try_exists().map_err(|_| "STORAGE_EDIT_READ_FAILED")? {
        reject_links(path)?;
        if fs::read(path).map_err(|_| "STORAGE_EDIT_READ_FAILED")?!=bytes { return Err("STORAGE_EDIT_COLLISION".into()); }
        Ok(())
    } else { write_new(path,bytes) }
}
fn child_dir(base:&Path, name:&str, create:bool)->StorageResult<std::path::PathBuf> {
    reject_links(base)?;let path=base.join(name);
    if path.try_exists().map_err(|_|"STORAGE_PATH_UNAVAILABLE")? { reject_links(&path)?; }
    else if create { fs::create_dir(&path).map_err(|_|"STORAGE_EDIT_WRITE_FAILED")?;reject_links(&path)?; }
    Ok(path)
}
fn stage_dir(storage:&ActiveStorage, workspace:&str, create:bool)->StorageResult<std::path::PathBuf> {
    let parent=child_dir(&storage.control_root,"encrypted-edits",create)?;
    if !parent.exists() { return Ok(parent.join(workspace)); }
    child_dir(&parent,workspace,create)
}
pub(crate) fn stage(storage:&ActiveStorage, edit:Edit)->StorageResult<Value> {
    let _order=ORDER.lock().map_err(|_| "STORAGE_BUSY")?;
    let workspace=storage.edit_workspace()?;check(&edit,&actor()?)?;
    cleanup::require_unblocked(storage,&workspace,&edit.id)?;
    let digest=digest(&edit)?;let dir=stage_dir(storage,&workspace,true)?;
    let path=dir.join(format!("{}.json",edit.id));
    if path.try_exists().map_err(|_| "STORAGE_EDIT_READ_FAILED")? {
        let (old,_)=read_protected(&path,&workspace)?;
        if self::digest(&old)?!=digest { return Err("STORAGE_EDIT_COLLISION".into()); }
    } else {
        let mut plain=serde_json::to_vec(&edit).map_err(|_| "STORAGE_EDIT_INVALID")?;
        if plain.len()>MAX_EDIT { return Err("STORAGE_EDIT_TOO_LARGE".into()); }
        let encrypted=crypt(&plain,&workspace,true);plain.fill(0);
        let data=ProtectedEdit {schema:SCHEMA.into(),workspace_id:workspace.clone(),ciphertext:STANDARD.encode(encrypted?)};
        write_new(&path,&serde_json::to_vec(&data).map_err(|_| "STORAGE_EDIT_INVALID")?)?;
        if self::digest(&read_protected(&path,&workspace)?.0)?!=digest { return Err("STORAGE_COPY_MISMATCH".into()); }
    }
    Ok(json!({"id":edit.id,"digest":digest,"workspaceId":workspace,"state":"encrypted_pending"}))
}
pub(crate) fn list(storage:&ActiveStorage, database:&str)->StorageResult<Value> {
    let _order=ORDER.lock().map_err(|_| "STORAGE_BUSY")?;
    storage.guard(true)?;let identity=actor()?;let workspace=storage.edit_workspace()?;let dir=stage_dir(storage,&workspace,false)?;
    let mut values=Vec::new();
    if !dir.exists() { return Ok(json!({"items":values})); }
    for entry in fs::read_dir(&dir).map_err(|_| "STORAGE_EDIT_READ_FAILED")? {
        let path=entry.map_err(|_| "STORAGE_EDIT_READ_FAILED")?.path();
        if path.extension().and_then(|v|v.to_str())!=Some("json") { continue; }
        let copy=cleanup::read_copy("pending",&path,&workspace)?;
        let edit=&copy.edit;
        if edit.actor_id==identity.id && edit.store_id==identity.store && edit.database==database {
            check(edit,&identity)?;
            values.push(cleanup::review_item(storage,&workspace,&copy)?);
        }
        if values.len()>=200 { break; }
    }
    values.sort_by(|a,b|a["edit"]["createdAt"].as_str().cmp(&b["edit"]["createdAt"].as_str()).then_with(||a["edit"]["id"].as_str().cmp(&b["edit"]["id"].as_str())));
    Ok(json!({"items":values}))
}
// Explicit user review: retain a readable original INSIDE the verified encrypted
// DAS, not in the active clinical ledger. This is not a successful application.
pub(crate) fn retain_unapplied(storage:&ActiveStorage, receipt:Value, confirmed:bool)->StorageResult<Value> {
    if !confirmed { return Err("STORAGE_CONFIRM_REQUIRED".into()); }
    let _order=ORDER.lock().map_err(|_|"STORAGE_BUSY")?;
    storage.guard(true)?;let workspace=storage.edit_workspace()?;let identity=actor()?;
    let id=receipt["id"].as_str().filter(|v|valid_id(v)).ok_or("STORAGE_EDIT_INVALID")?;
    cleanup::require_unblocked(storage,&workspace,id)?;
    let path=stage_dir(storage,&workspace,false)?.join(format!("{id}.json"));
    let (edit,bytes)=read_protected(&path,&workspace)?;check(&edit,&identity)?;
    if receipt["workspaceId"]!=workspace || receipt["digest"]!=digest(&edit)? { return Err("STORAGE_EDIT_ACK_MISMATCH".into()); }
    let archive=child_dir(&storage.data_root()?,"retained-edits",true)?;
    let value=json!({"schema":SCHEMA,"state":"retained_not_applied","receipt":receipt,"edit":edit,
        "reviewedBy":identity.id,"storeId":identity.store});
    ensure_same(&archive.join(format!("{id}.json")),&serde_json::to_vec(&value).map_err(|_|"STORAGE_EDIT_INVALID")?)?;
    storage.guard(true)?;
    if read_protected(&path,&workspace)?.1!=bytes { return Err("STORAGE_EDIT_COLLISION".into()); }
    fs::remove_file(path).map_err(|_|"STORAGE_EDIT_CLEANUP_FAILED")?;
    Ok(json!({"state":"retained_not_applied","id":id}))
}
pub(crate) fn retained(storage:&ActiveStorage,database:&str)->StorageResult<Value> {
    let _order=ORDER.lock().map_err(|_|"STORAGE_BUSY")?;
    storage.guard(true)?;let identity=actor()?;let workspace=storage.edit_workspace()?;
    let directory=child_dir(&storage.data_root()?,"retained-edits",false)?;let mut items=Vec::new();
    if directory.exists() {
        for entry in fs::read_dir(directory).map_err(|_|"STORAGE_EDIT_READ_FAILED")? {
            let path=entry.map_err(|_|"STORAGE_EDIT_READ_FAILED")?.path();
            if path.extension().and_then(|v|v.to_str())!=Some("json") { continue; }
            let copy=cleanup::read_copy("retained",&path,&workspace)?;
            let edit=&copy.edit;
            if edit.actor_id!=identity.id || edit.store_id!=identity.store || edit.database!=database { continue; }
            check(edit,&identity)?;
            items.push(cleanup::review_item(storage,&workspace,&copy)?);
            if items.len()>=200 { break; }
        }
    }
    items.sort_by(|a,b|b["edit"]["createdAt"].as_str().cmp(&a["edit"]["createdAt"].as_str()));
    Ok(json!({"items":items}))
}
pub(crate) fn acknowledge(storage:&ActiveStorage, receipt:Value, commit:Value)->StorageResult<Value> {
    let _order=ORDER.lock().map_err(|_| "STORAGE_BUSY")?;
    storage.guard(true)?;let workspace=storage.edit_workspace()?;let identity=actor()?;
    let id=receipt["id"].as_str().filter(|v|valid_id(v)).ok_or("STORAGE_EDIT_INVALID")?;
    cleanup::require_unblocked(storage,&workspace,id)?;
    let dir=stage_dir(storage,&workspace,false)?;let path=dir.join(format!("{id}.json"));let (edit,bytes)=read_protected(&path,&workspace)?;check(&edit,&identity)?;
    if receipt["workspaceId"]!=workspace || receipt["digest"]!=digest(&edit)? || commit["id"]!=id || commit["digest"]!=receipt["digest"]
        || commit["workspaceId"]!=workspace || commit["database"]!=edit.database || commit["durability"]!="strict" {
        return Err("STORAGE_EDIT_ACK_MISMATCH".into());
    }
    // Keep the exact encrypted original on the verified DAS before deleting
    // the temporary PC copy. A late acknowledgement can never remove another
    // edit or an edit belonging to another disk, employee or database.
    let archive=child_dir(&storage.data_root()?,"recovered-edits",true)?;
    ensure_same(&archive.join(format!("{id}.json")),&bytes)?;
    let acknowledgement=json!({"schema":SCHEMA,"receipt":receipt,"commit":commit});
    ensure_same(&archive.join(format!("{id}.ack.json")),&serde_json::to_vec(&acknowledgement).map_err(|_| "STORAGE_EDIT_INVALID")?)?;
    storage.guard(true)?;
    if read_protected(&path,&workspace)?.1!=bytes { return Err("STORAGE_EDIT_COLLISION".into()); }
    fs::remove_file(&path).map_err(|_| "STORAGE_EDIT_CLEANUP_FAILED")?;
    Ok(json!({"state":"applied","originalOnDas":true,"temporaryPcCopyRemoved":true}))
}

// This inventory is read-only. A director may inspect the same store's copies
// across original authors, but no original edit is reassigned, replayed or ACKed.
// Authority must be the response obtained by the native caller from the signed
// PC service, never a receipt supplied by JavaScript.
pub(crate) fn inspect_customer_cleanup_copies(storage: &ActiveStorage, database: &str,
    expected: &Value, request: &Value, target_hash: &str, authority: &Value) -> StorageResult<Value> {
    let _order = ORDER.lock().map_err(|_| "STORAGE_BUSY")?;
    let identity = authorize_customer_cleanup(storage, database, expected, request, target_hash, authority)?;
    inspect_customer_copies(storage, database, expected, request, target_hash, &identity)
}
fn authorize_customer_cleanup(storage: &ActiveStorage, database: &str,
    expected: &Value, request: &Value, target_hash: &str, authority: &Value) -> StorageResult<Actor> {
    storage.guard(true)?;
    let identity = actor()?;
    if identity.role != "director" || expected["actorId"] != identity.id || expected["storeId"] != identity.store
        || !database.starts_with("body-conditioner-") || database.len() > 150 {
        return Err("STORAGE_EDIT_AUTH_REQUIRED".into());
    }
    let receipt = &authority["data"]["receipt"];
    if authority["ok"] != true || authority["contractVersion"] != 1
        || authority["realmId"] != expected["realmId"] || authority["storeId"] != identity.store
        || authority["syntheticDataOnly"] != true || authority["realCustomerDataAllowed"] != false
        || request["action"] != "status" || request["storeId"] != identity.store
        || authority["data"]["requestId"] != request["requestId"]
        || authority["data"]["customerId"] != request["customerId"]
        || receipt["requestId"] != request["requestId"] || receipt["storeId"] != identity.store
        || receipt["customerId"] != request["customerId"] || receipt["targetHash"] != target_hash
        || !matches!(receipt["status"].as_str(), Some("processed" | "partial"))
        || !receipt["recordRevision"].as_u64().is_some_and(|n| n > 0)
        || !receipt["serverSeq"].as_u64().is_some_and(|n| n > 0) {
        return Err("STORAGE_CUSTOMER_CLEANUP_RECEIPT_INVALID".into());
    }
    request["customerId"].as_str().filter(|v| !v.is_empty()).ok_or("STORAGE_CUSTOMER_CLEANUP_RECEIPT_INVALID")?;
    Ok(identity)
}
fn inspect_customer_copies(storage: &ActiveStorage, database: &str, expected: &Value, request: &Value,
    target_hash: &str, identity: &Actor) -> StorageResult<Value> {
    let customer_id = request["customerId"].as_str().ok_or("STORAGE_CUSTOMER_CLEANUP_RECEIPT_INVALID")?;
    let workspace = storage.edit_workspace()?;
    let root = storage.data_root()?;
    let areas = [("pending", stage_dir(storage, &workspace, false)?),
        ("recovered", child_dir(&root, "recovered-edits", false)?),
        ("retained", child_dir(&root, "retained-edits", false)?)];
    let mut items = Vec::new();
    let mut scanned = 0usize;
    let mut unresolved = 0usize;
    let mut truncated = false;
    for (area, directory) in areas {
        if !directory.try_exists().map_err(|_| "STORAGE_EDIT_READ_FAILED")? { continue; }
        reject_links(&directory)?;
        for entry in fs::read_dir(&directory).map_err(|_| "STORAGE_EDIT_READ_FAILED")? {
            let path = entry.map_err(|_| "STORAGE_EDIT_READ_FAILED")?.path();
            let filename = path.file_name().and_then(|s| s.to_str()).ok_or("STORAGE_EDIT_INVALID")?;
            if !filename.ends_with(".json") || filename.ends_with(".ack.json") { continue; }
            if scanned >= 2000 { truncated = true; break; }
            scanned += 1;
            let copy = cleanup::read_copy(area, &path, &workspace)?;
            let edit = &copy.edit;
            if filename != format!("{}.json", edit.id) { return Err("STORAGE_EDIT_INVALID".into()); }
            if edit.database != database || edit.store_id != identity.store { continue; }
            check_shape(&edit)?;
            match copy.cleanup.as_ref().and_then(|v| v["customerId"].as_str()).or_else(|| edit_customer_id(edit)) {
                Some(id) if id == customer_id => items.push(json!({"area":area,"id":edit.id,
                    "digest":copy.original_digest,"kind":edit.kind,"actorId":edit.actor_id,
                    "state":"target_review_required"})),
                Some(_) => {},
                None if matches!(edit.kind.as_str(), "program" | "program-delete" | "bundle" | "appointment-settings") => {},
                None => unresolved += 1,
            }
        }
        if truncated { break; }
    }
    storage.guard(true)?;
    let after = actor()?;
    if after.id != identity.id || after.store != identity.store || after.role != "director"
        || storage.edit_workspace()? != workspace { return Err("STORAGE_EDIT_AUTH_REQUIRED".into()); }
    items.sort_by(|a, b| a["area"].as_str().cmp(&b["area"].as_str()).then_with(|| a["id"].as_str().cmp(&b["id"].as_str())));
    Ok(json!({"enabled":true,"requestId":request["requestId"],"customerId":customer_id,
        "storeId":identity.store,"realmId":expected["realmId"],"targetHash":target_hash,
        "workspaceId":workspace,"database":database,"state":"pending",
        "inspectionComplete":!truncated,"unresolvedCount":unresolved,"items":items,
        "allCopiesCleaned":false}))
}

fn edit_customer_id(edit: &Edit) -> Option<&str> {
    match edit.kind.as_str() {
        "chart" | "care" | "care-complete" => edit.payload["args"][0].as_str(),
        "intake" => edit.payload["customerId"].as_str(),
        "voice-summary" => edit.payload["args"][0]["scope"]["customerId"].as_str(),
        "customer-basic" => edit.payload["args"][0]["customerId"].as_str().or(edit.payload["args"][0]["id"].as_str()),
        _ => edit.payload["args"][0]["customerId"].as_str(),
    }.filter(|id| !id.is_empty())
}

#[cfg(test)] mod tests {
    use super::*;
    #[test] fn windows_dpapi_round_trip_rejects_other_workspace_and_tampering() {
        let input=b"synthetic new chart text only";let encrypted=crypt(input,"synthetic-workspace",true).unwrap();
        assert_ne!(&encrypted[..input.len()],input);assert_eq!(crypt(&encrypted,"synthetic-workspace",false).unwrap(),input);
        assert!(crypt(&encrypted,"another-workspace",false).is_err());
        let mut changed=encrypted;let n=changed.len()-1;changed[n]^=1;assert!(crypt(&changed,"synthetic-workspace",false).is_err());
    }
    #[test] fn edit_identity_and_operation_scope_are_not_frontend_authority() {
        let identity=Actor {id:"staff".into(),store:"store".into(),role:"therapist".into(),deadline:i64::MAX};
        let mut edit=Edit {id:"aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee".into(),kind:"chart".into(),database:"body-conditioner-test".into(),actor_id:"staff".into(),store_id:"store".into(),window_id:"main".into(),created_at:"2026-09-26T01:00:00Z".into(),payload:json!({"draft":"synthetic"})};
        assert!(check(&edit,&identity).is_ok());edit.actor_id="another".into();assert!(check(&edit,&identity).is_err());
        edit.actor_id="staff".into();edit.kind="promote-admin".into();assert!(check(&edit,&identity).is_err());
        edit.kind="customer-basic".into();assert!(check(&edit,&identity).is_ok());
        edit.kind="customer-settlement".into();assert!(check(&edit,&identity).is_ok());
        edit.kind="customer-delete".into();assert!(check(&edit,&identity).is_err());
        let manager=Actor {id:"staff".into(),store:"store".into(),role:"director".into(),deadline:i64::MAX};
        assert!(check(&edit,&manager).is_ok());
        edit.kind="customer-settlement".into();
        edit.store_id="another-store".into();assert!(check(&edit,&identity).is_err());
    }
}
