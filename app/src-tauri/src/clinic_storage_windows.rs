use crate::clinic_storage::{ActiveStorage, StoragePlatform, StorageResult, VolumeEvidence};
use serde_json::{json, Value};
use std::fs::{File, OpenOptions};
use std::io::Read;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, WebviewWindow};

// Read-only documented Win32 volume lookup. No disk/key protector mutation.
#[link(name = "kernel32")]
extern "system" {
    fn GetVolumePathNameW(file: *const u16, path: *mut u16, length: u32) -> i32;
    fn GetVolumeNameForVolumeMountPointW(path: *const u16, name: *mut u16, length: u32) -> i32;
    fn GetDriveTypeW(path: *const u16) -> u32;
}
#[link(name = "user32")]
extern "system" { fn MessageBoxW(window: isize, text: *const u16, caption: *const u16, kind: u32) -> i32; }
pub(crate) fn confirm_readonly_probe() -> bool {
    let text:Vec<u16> = "암호화된 작업 저장장치의 상태 확인에 Windows 승인이 필요합니다.\n\n다음 Windows 승인창에서 허용하면 이 앱을 사용하는 동안 드라이브 상태만 확인합니다. 고객자료나 복구키를 읽지 않고, 암호화 설정도 변경하지 않습니다. 차팅 프로그램 전체를 관리자 권한으로 실행하지 않습니다.\n\n상태 확인을 시작할까요?".encode_utf16().chain(Some(0)).collect();
    let title:Vec<u16> = "바디컨디셔너 · 저장장치 보호 확인".encode_utf16().chain(Some(0)).collect();
    unsafe { MessageBoxW(0,text.as_ptr(),title.as_ptr(),0x4|0x20|0x10000) == 6 }
}
#[derive(Default)]
pub(crate) struct WindowsStoragePlatform {
    broker: crate::volume_probe_broker::VolumeProbeBroker,
    direct_unavailable: std::sync::atomic::AtomicBool,
}
impl StoragePlatform for WindowsStoragePlatform {
    fn volume_id(&self, path: &Path) -> StorageResult<String> { Ok(volume_identity(path)?.0) }
    fn inspect(&self, path: &Path) -> StorageResult<VolumeEvidence> {
        crate::clinic_storage::reject_links(path)?;
        let (volume, kind) = volume_identity(path)?;
        if ![2, 3].contains(&kind) { return Err("STORAGE_LOCAL_VOLUME_REQUIRED".into()); }
        if let Ok(evidence) = self.broker.evidence(&volume) { return Ok(evidence); }
        if self.direct_unavailable.load(std::sync::atomic::Ordering::Acquire) {
            return Err("STORAGE_PROBE_APPROVAL_REQUIRED".into());
        }
        // Input is an environment VALUE, never interpolated shell code. The
        // script returns status/identity only, not keys or customer data.
        let executable = std::env::var_os("SystemRoot").map(PathBuf::from).ok_or("STORAGE_PROBE_UNAVAILABLE")?
            .join("System32/WindowsPowerShell/v1.0/powershell.exe");
        let script = format!("{}\n{}",include_str!("storage_volume_query.ps1"),include_str!("storage_volume_probe.ps1"));
        let mut child = Command::new(executable)
            .args(["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", &script])
            .env("BC_STORAGE_VOLUME_ID", &volume).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null())
            .creation_flags(0x0800_0000).spawn().map_err(|_| "STORAGE_PROBE_UNAVAILABLE")?;
        let deadline = Instant::now() + Duration::from_secs(10);
        let status = loop {
            if let Some(status) = child.try_wait().map_err(|_| "STORAGE_PROBE_UNAVAILABLE")? { break status; }
            if Instant::now() >= deadline { let _ = child.kill(); let _ = child.wait(); return Err("STORAGE_PROBE_TIMEOUT".into()); }
            std::thread::sleep(Duration::from_millis(40));
        };
        if !status.success() {
            self.direct_unavailable.store(true,std::sync::atomic::Ordering::Release);
            return Err("STORAGE_PROBE_APPROVAL_REQUIRED".into());
        }
        let mut bytes = Vec::new();
        child.stdout.take().ok_or("STORAGE_PROBE_UNAVAILABLE")?.take(8193).read_to_end(&mut bytes).map_err(|_| "STORAGE_PROBE_UNAVAILABLE")?;
        if bytes.len() > 8192 { return Err("STORAGE_PROTECTION_UNVERIFIED".into()); }
        let mut evidence: VolumeEvidence = serde_json::from_slice(&bytes).map_err(|_| "STORAGE_PROTECTION_UNVERIFIED")?;
        evidence.volume_id = evidence.volume_id.to_ascii_lowercase();
        if evidence.volume_id != volume || evidence.drive_type != kind { return Err("STORAGE_WRONG_VOLUME".into()); }
        Ok(evidence)
    }
    fn open_exclusive_read(&self, path: &Path) -> StorageResult<File> {
        OpenOptions::new().read(true).share_mode(0).open(path).map_err(|_| "STORAGE_SOURCE_STILL_OPEN".into())
    }
    fn approve_readonly_probe(&self, path: &Path) -> StorageResult<()> {
        let (volume,_) = volume_identity(path)?;
        let executable = std::env::var_os("SystemRoot").map(PathBuf::from).ok_or("STORAGE_PROBE_UNAVAILABLE")?
            .join("System32/WindowsPowerShell/v1.0/powershell.exe");
        self.broker.approve(&executable,&volume)
    }
}
fn volume_identity(path: &Path) -> StorageResult<(String, u32)> {
    let text = path.to_string_lossy();
    // UNC and device namespaces do not become approved local disks merely by
    // returning a drive letter. Canonical local \\?\C:\ paths are allowed.
    if !path.is_absolute() || text.contains('\0') || (text.starts_with("\\\\") && !text.starts_with("\\\\?\\"))
        || text.to_uppercase().starts_with("\\\\?\\UNC\\") { return Err("STORAGE_LOCAL_VOLUME_REQUIRED".into()); }
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut root = [0_u16; 1024]; let mut volume = [0_u16; 1024];
    if unsafe { GetVolumePathNameW(wide.as_ptr(), root.as_mut_ptr(), root.len() as u32) } == 0 {
        return Err("STORAGE_VOLUME_UNAVAILABLE".into());
    }
    let kind = unsafe { GetDriveTypeW(root.as_ptr()) };
    if ![2, 3].contains(&kind) { return Err("STORAGE_LOCAL_VOLUME_REQUIRED".into()); }
    if unsafe { GetVolumeNameForVolumeMountPointW(root.as_ptr(), volume.as_mut_ptr(), volume.len() as u32) } == 0 {
        return Err("STORAGE_VOLUME_UNAVAILABLE".into());
    }
    let length = volume.iter().position(|v| *v == 0).ok_or("STORAGE_VOLUME_UNAVAILABLE")?;
    Ok((String::from_utf16(&volume[..length]).map_err(|_| "STORAGE_VOLUME_UNAVAILABLE")?.to_ascii_lowercase(), kind))
}
pub(crate) fn load<R: tauri::Runtime>(app: &AppHandle<R>) -> StorageResult<Arc<ActiveStorage>> {
    let local = match app.try_state::<crate::desktop_store_workspaces::StoreWorkspaces>() {
        Some(workspaces) => workspaces.active_root()?,
        None => app.path().app_local_data_dir().map_err(|_| "STORAGE_LOCAL_PATH_UNAVAILABLE")?,
    };
    Ok(Arc::new(ActiveStorage::load(local, Arc::new(WindowsStoragePlatform::default()))))
}
fn failure(code: String) -> Value { json!({"code":code,"originalsPreserved":true}) }
fn pick_folder(owner: usize) -> StorageResult<Option<String>> {
    use windows::Win32::System::Com::{CoInitializeEx,CoUninitialize,CoCreateInstance,CoTaskMemFree,COINIT_APARTMENTTHREADED,CLSCTX_INPROC_SERVER};
    use windows::Win32::UI::Shell::{IFileOpenDialog,FileOpenDialog,FOS_PICKFOLDERS,FOS_FORCEFILESYSTEM,FOS_PATHMUSTEXIST,FOS_NOCHANGEDIR,SIGDN_FILESYSPATH};
    unsafe { CoInitializeEx(None,COINIT_APARTMENTTHREADED).ok().map_err(|_|"STORAGE_PICKER_UNAVAILABLE")?; }
    struct Apartment;impl Drop for Apartment { fn drop(&mut self) { unsafe { CoUninitialize(); } } }
    let _apartment=Apartment;
    unsafe {
        let dialog:IFileOpenDialog=CoCreateInstance(&FileOpenDialog,None,CLSCTX_INPROC_SERVER).map_err(|_|"STORAGE_PICKER_UNAVAILABLE")?;
        dialog.SetOptions(FOS_PICKFOLDERS|FOS_FORCEFILESYSTEM|FOS_PATHMUSTEXIST|FOS_NOCHANGEDIR).map_err(|_|"STORAGE_PICKER_UNAVAILABLE")?;
        dialog.SetTitle(windows::core::w!("DAS의 빈 작업자료 폴더 선택")).map_err(|_|"STORAGE_PICKER_UNAVAILABLE")?;
        if let Err(error)=dialog.Show(Some(windows::Win32::Foundation::HWND(owner as *mut std::ffi::c_void))) {
            if error.code().0==0x800704c7_u32 as i32 { return Ok(None); }
            return Err("STORAGE_PICKER_UNAVAILABLE".into());
        }
        let item=dialog.GetResult().map_err(|_|"STORAGE_PICKER_UNAVAILABLE")?;
        let value=item.GetDisplayName(SIGDN_FILESYSPATH).map_err(|_|"STORAGE_PICKER_UNAVAILABLE")?;
        let selected=value.to_string().map_err(|_|"STORAGE_PATH_INVALID");CoTaskMemFree(Some(value.0.cast()));
        Ok(Some(selected?))
    }
}
fn manager(app: &AppHandle, window: &WebviewWindow) -> Result<(String, String), Value> {
    if window.label() != "main" || crate::desktop_channel::is_headquarters(&app.config().identifier) {
        return Err(failure("STORAGE_MAIN_REQUIRED".into()));
    }
    let status = crate::desktop_addons::desktop_addon_status(app.clone(), None)?;
    if status["authenticated"] != true || status["state"] != "active" || status["actor"]["employmentState"] != "active"
        || !["director", "hq"].contains(&status["actor"]["role"].as_str().unwrap_or("")) {
        return Err(failure("STORAGE_MANAGER_REQUIRED".into()));
    }
    let actor = status["actor"]["staffId"].as_str().filter(|v| !v.is_empty()).ok_or_else(|| failure("STORAGE_MANAGER_REQUIRED".into()))?;
    let store = status["actor"]["storeId"].as_str().filter(|v| !v.is_empty()).ok_or_else(|| failure("STORAGE_MANAGER_REQUIRED".into()))?;
    Ok((actor.into(), store.into()))
}
#[tauri::command]
pub async fn desktop_storage_finish_cleanup(app: AppHandle, window: WebviewWindow, confirmed: bool) -> Result<Value, Value> {
    manager(&app,&window)?;
    if !confirmed { return Err(failure("STORAGE_CONFIRM_REQUIRED".into())); }
    let runtime=app.state::<crate::desktop_work_windows::DesktopWorkWindows>();
    let _reservation=crate::desktop_work_windows::reserve_storage_change(&app,&runtime,&window)?;
    let storage=app.state::<Arc<ActiveStorage>>().inner().clone();
    tauri::async_runtime::spawn_blocking(move ||storage.finish_source_cleanup()).await.map_err(|_|failure("STORAGE_BUSY".into()))?.map_err(failure)
}
#[tauri::command]
pub async fn desktop_storage_choose_folder(app: AppHandle, window: WebviewWindow) -> Result<Value, Value> {
    manager(&app,&window)?;
    let owner=window.hwnd().map_err(|_|failure("STORAGE_PICKER_UNAVAILABLE".into()))?.0 as usize;
    // A dedicated STA thread owns the native dialog; it does not elevate or
    // launch a separate helper process, and its owner is this settings window.
    let selected=tauri::async_runtime::spawn_blocking(move || std::thread::spawn(move ||pick_folder(owner)).join()
        .map_err(|_|"STORAGE_PICKER_UNAVAILABLE".to_string())?).await
        .map_err(|_|failure("STORAGE_PICKER_UNAVAILABLE".into()))?.map_err(failure)?;
    manager(&app,&window)?;Ok(json!({"path":selected}))
}
#[tauri::command]
pub async fn desktop_storage_status(app: AppHandle, window: WebviewWindow, fresh: Option<bool>) -> Result<Value, Value> {
    if window.label() != "main" && !window.label().starts_with("work-") { return Err(failure("STORAGE_MAIN_REQUIRED".into())); }
    let Some(state) = app.try_state::<Arc<ActiveStorage>>().map(|s| s.inner().clone()) else {
        return Ok(json!({"available":false,"ready":true,"mode":"device"}));
    };
    tauri::async_runtime::spawn_blocking(move || state.status(fresh.unwrap_or(false))).await.map_err(|_| failure("STORAGE_BUSY".into()))
}
#[tauri::command]
pub async fn desktop_storage_edit(app: AppHandle, window: WebviewWindow, input: Value) -> Result<Value, Value> {
    if window.label()!="main" && !window.label().starts_with("work-") { return Err(failure("STORAGE_MAIN_REQUIRED".into())); }
    let state=app.state::<Arc<ActiveStorage>>().inner().clone();
    if !state.is_external() && !matches!(input["action"].as_str(), Some("customer-cleanup-inventory" | "customer-cleanup-managed-copies")) { return Ok(json!({"enabled":false})); }
    let label=window.label().to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let action=input["action"].as_str().ok_or_else(||failure("STORAGE_EDIT_INVALID".into()))?;
        // Replay/read/ack always require the original disk and a fresh native
        // login check. Only NEW writes during loss may use unexpired authority.
        if state.guard(false).is_ok() {
            crate::desktop_addons::desktop_addon_status(app.clone(),None)?;
        } else if action!="stage" { return Err(failure("STORAGE_VOLUME_UNAVAILABLE".into())); }
        match action {
            "customer-cleanup-inventory" | "customer-cleanup-managed-copies" => {
                let expected = &input["expected"];
                let request = &input["request"];
                if input.get("localSalesProof").is_some() { return Err(failure("STORAGE_CUSTOMER_CLEANUP_RECEIPT_INVALID".into())); }
                let database = input["database"].as_str().ok_or_else(|| failure("STORAGE_EDIT_INVALID".into()))?;
                let target_hash = input["targetHash"].as_str().ok_or_else(|| failure("STORAGE_EDIT_INVALID".into()))?;
                if request["action"] != "status" { return Err(failure("STORAGE_EDIT_INVALID".into())); }
                let payload = json!({"expected":expected,"request":request});
                let runtime = app.state::<crate::paired_fold_hub_runtime::PairedFoldHubRuntime>();
                let authority = crate::desktop_paired_hub::invoke_bridge(&runtime, "customer-data-request-exchange", payload.clone())?;
                let inventory = if !state.is_external() {
                    json!({"enabled":false,"requestId":request["requestId"],"customerId":request["customerId"],"storeId":request["storeId"],
                        "realmId":expected["realmId"],"targetHash":target_hash,"inspectionComplete":true,"unresolvedCount":0,"items":[]})
                } else if action == "customer-cleanup-managed-copies" {
                    crate::storage_edits::clean_customer_copies_with_context(&state, database, expected, request, target_hash, &authority, |edit, prior| {
                        crate::desktop_paired_hub::invoke_bridge(&runtime, "customer-data-request-edit-plan",
                            json!({"expected":expected,"request":request,"edit":edit,"localContext":prior}))
                            .map_err(|error| error["code"].as_str().unwrap_or("STORAGE_CUSTOMER_CLEANUP_RECEIPT_INVALID").to_string())
                    }).map_err(failure)?
                } else { crate::storage_edits::inspect_customer_cleanup_copies(&state, database, expected, request, target_hash, &authority).map_err(failure)? };
                // A logout or administrator change while reading makes the
                // inventory unusable; never publish it under a newer session.
                let after = crate::desktop_paired_hub::invoke_bridge(&runtime, "customer-data-request-exchange", payload)?;
                if after["data"]["receipt"] != authority["data"]["receipt"] || after["data"]["areaReceipts"] != authority["data"]["areaReceipts"] {
                    return Err(failure("STORAGE_CUSTOMER_CLEANUP_RECEIPT_INVALID".into()));
                }
                // The renderer cannot call this bridge action. Publish only
                // the result just read/committed by native storage. Durable
                // cleanup guards remain available if publication must retry.
                if !authority["data"]["receipt"].is_null() {
                    crate::desktop_paired_hub::invoke_bridge(&runtime, "customer-data-request-native-result",
                        json!({"expected":expected,"request":request,"inventory":inventory}))?;
                }
                Ok(inventory)
            },
            "stage" => {
                let edit:crate::storage_edits::Edit=serde_json::from_value(input["edit"].clone()).map_err(|_|failure("STORAGE_EDIT_INVALID".into()))?;
                if edit.window_id!=label { return Err(failure("STORAGE_EDIT_INVALID".into())); }
                crate::storage_edits::stage(&state,edit).map_err(failure)
            },
            "list" => crate::storage_edits::list(&state,input["database"].as_str().ok_or_else(||failure("STORAGE_EDIT_INVALID".into()))?).map_err(failure),
            "retained" => crate::storage_edits::retained(&state,input["database"].as_str().ok_or_else(||failure("STORAGE_EDIT_INVALID".into()))?).map_err(failure),
            "retain" => crate::storage_edits::retain_unapplied(&state,input["receipt"].clone(),input["confirmed"]==true).map_err(failure),
            "acknowledge" => crate::storage_edits::acknowledge(&state,input["receipt"].clone(),input["commit"].clone()).map_err(failure),
            _ => Err(failure("STORAGE_EDIT_INVALID".into())),
        }
    }).await.map_err(|_|failure("STORAGE_BUSY".into()))?
}
#[tauri::command]
pub async fn desktop_storage_restart(app: AppHandle, window: WebviewWindow) -> Result<Value, Value> {
    let state = app.state::<Arc<ActiveStorage>>();
    if window.label() != "main" || !state.boot_requires_restart() || crate::desktop_work_windows::has_work_windows(&app) {
        return Err(failure("STORAGE_RESTART_NOT_ALLOWED".into()));
    }
    app.request_restart();
    Ok(json!({"restartRequired":true}))
}
#[tauri::command]
pub async fn desktop_storage_approve_probe(app: AppHandle, window: WebviewWindow, destination: String) -> Result<Value, Value> {
    manager(&app,&window)?;
    let storage=app.state::<Arc<ActiveStorage>>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || storage.approve_readonly_probe(Path::new(&destination))).await
        .map_err(|_| failure("STORAGE_PROBE_UNAVAILABLE".into()))?.map_err(failure)?;
    Ok(json!({"readOnly":true,"settingsChanged":false}))
}
#[tauri::command]
pub async fn desktop_storage_prepare(app: AppHandle, window: WebviewWindow, destination: String) -> Result<Value, Value> {
    let (actor, store) = manager(&app, &window)?;
    let runtime = app.state::<crate::desktop_work_windows::DesktopWorkWindows>();
    let _reservation = crate::desktop_work_windows::reserve_storage_change(&app, &runtime, &window)?;
    let state = app.state::<Arc<ActiveStorage>>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.prepare(PathBuf::from(destination), actor, store)).await
        .map_err(|_| failure("STORAGE_BUSY".into()))?.map_err(failure)
}
#[tauri::command]
pub async fn desktop_storage_schedule(app: AppHandle, window: WebviewWindow, plan_id: String, confirmed: bool) -> Result<Value, Value> {
    let (actor, store) = manager(&app, &window)?;
    if !confirmed { return Err(failure("STORAGE_CONFIRM_REQUIRED".into())); }
    if crate::desktop_work_windows::has_work_windows(&app)
        || app.state::<crate::desktop_addons::DesktopAddonsRuntime>().has_running_processes() {
        return Err(failure("WORK_WINDOWS_STORAGE_BUSY".into()));
    }
    crate::desktop_work_windows::prepare_exit(app.clone(), format!("exit_{plan_id}")).await?;
    let result = (|| {
        let (current_actor, current_store) = manager(&app, &window)?;
        if actor != current_actor || store != current_store { return Err(failure("STORAGE_PLAN_EXPIRED".into())); }
        let state = app.state::<Arc<ActiveStorage>>();
        // No copying live WebView/SQLite files. The next cold start performs
        // the verified copy BEFORE constructing any business window/service.
        app.state::<crate::desktop_authority_services::DesktopAuthorityServicesRuntime>().shutdown_all()?;
        state.schedule(&plan_id, &actor, &store).map_err(failure)?;
        app.state::<crate::paired_fold_hub_runtime::PairedFoldHubRuntime>().stop_for_storage();
        app.exit(0);
        Ok(json!({"state":"scheduled","restartRequired":true,"originalsPreserved":true}))
    })();
    if result.is_err() { crate::desktop_work_windows::release_exit(&app); }
    result
}
