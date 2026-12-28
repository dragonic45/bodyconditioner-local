#[cfg(windows)]
use getrandom::fill as fill_random;
use serde_json::{json, Value};
#[cfg(windows)]
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
#[cfg(windows)]
use std::time::{Duration, Instant};
#[cfg(windows)]
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    Emitter,
};
use tauri::{AppHandle, Manager, State};

const CHARTING_WINDOW_LABEL: &str = "main";
#[cfg(windows)]
const SUITE_TRAY_ID: &str = "bodyconditioner-suite";
#[cfg(windows)]
const HOST_EXIT_EVENT: &str = "desktop-host-exit-requested";
#[cfg(windows)]
const HOST_EXIT_REQUEST_TTL: Duration = Duration::from_secs(60);

#[cfg(windows)]
struct PendingHostExit {
    request_id: String,
    issued_at: Instant,
    local_install: Option<LocalInstall>,
}

#[cfg(windows)]
type LocalInstall = Box<dyn FnOnce() -> Result<(), Value> + Send>;

pub struct DesktopHostExitRuntime {
    #[cfg(windows)]
    pending_request: Mutex<Option<PendingHostExit>>,
    #[cfg(windows)]
    exiting: AtomicBool,
}

impl DesktopHostExitRuntime {
    pub fn new() -> Self {
        Self {
            #[cfg(windows)]
            pending_request: Mutex::new(None),
            #[cfg(windows)]
            exiting: AtomicBool::new(false),
        }
    }
}

// No renderer command constructs this guard. A future verified-install handoff
// must keep it alive while using the same all-window freeze. Dropping/cancelling
// it restores the interrupted hub; it is not installation or saved-work approval.
#[cfg(windows)]
pub(crate) struct UpdateExitPreparation {
    app: AppHandle,
    request_id: String,
    hub_attempted: bool,
    active: bool,
    cancelled: Arc<AtomicBool>,
}

#[cfg(windows)]
impl UpdateExitPreparation {
    pub(crate) fn cancel(mut self) -> Result<(), Value> { self.restore().map(|_| ()) }

    // Only after verified installer handoff (helper COMMIT or local wizard).
    // app.exit is the ordinary Tauri exit, never a process-kill fallback.
    pub(crate) fn commit_exit(mut self) {
        self.active = false;
        let _ = self.app.remove_tray_by_id(SUITE_TRAY_ID);
        self.app.exit(0);
    }

    // The workspace selection has already been committed, and the exact old
    // hub has successfully exited after EOF. A new process can now bind its
    // ports without racing the previous workspace's helper.
    fn commit_workspace_restart(mut self) {
        self.active = false;
        let _ = self.app.remove_tray_by_id(SUITE_TRAY_ID);
        self.app.request_restart();
    }

    fn restore(&mut self) -> Result<bool, Value> {
        if !self.active { return Ok(false); }
        self.cancelled.store(true, Ordering::Release);
        let result = if self.hub_attempted {
            self.app.state::<crate::paired_fold_hub_runtime::PairedFoldHubRuntime>()
                .restore_update_exit(&self.request_id)
        } else { Ok(false) };
        crate::desktop_work_windows::release_exit_request(&self.app, &self.request_id);
        self.app.state::<DesktopHostExitRuntime>().exiting.store(false, Ordering::Release);
        self.active = false;
        result
    }
}

#[cfg(windows)]
impl Drop for UpdateExitPreparation {
    fn drop(&mut self) { let _ = self.restore(); }
}

// This is the internal update-install reason, separate from the public/tray
// full-exit request. It neither runs an installer nor exits the app. Do not expose
// it as a "preparation check" which would interrupt a working store's service.
#[cfg(windows)]
pub(crate) async fn prepare_update_exit<F>(app: AppHandle, clinic_database: u64, validate_current: F) -> Result<UpdateExitPreparation, Value>
where F: FnOnce() -> Result<(), Value> + Send + 'static {
    if app.config().identifier != "kr.co.bodyconditioner.charting.demo" {
        return Err(exit_error("DESKTOP_UPDATE_EXIT_UNAVAILABLE"));
    }
    if app.state::<crate::desktop_addons::DesktopAddonsRuntime>().has_running_processes() {
        return Err(exit_error("DESKTOP_HOST_EXIT_WORK_WINDOWS_OPEN"));
    }
    let request_id = exit_request_id()?;
    {
        let state = app.state::<DesktopHostExitRuntime>();
        let mut pending = state.pending_request.lock().map_err(|_| exit_error("DESKTOP_HOST_EXIT_STATE_UNAVAILABLE"))?;
        if pending.as_ref().is_some_and(|value| pending_request_is_current(value, &value.request_id))
            || state.exiting.swap(true, Ordering::AcqRel) {
            return Err(exit_error("DESKTOP_HOST_EXIT_IN_PROGRESS"));
        }
        *pending = None;
    }
    let mut preparation = UpdateExitPreparation {
        app: app.clone(), request_id: request_id.clone(), hub_attempted: false, active: true,
        cancelled: Arc::new(AtomicBool::new(false)),
    };
    if let Err(error) = crate::desktop_work_windows::prepare_update_exit(app.clone(), request_id.clone(), clinic_database).await {
        return Err(update_exit_failure(error, preparation.restore()));
    }
    preparation.hub_attempted = true;
    let cancelled = preparation.cancelled.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        // Recheck the exact current session and registered evidence after all
        // windows freeze, while the authenticated hub is still available.
        validate_current()?;
        app.state::<crate::paired_fold_hub_runtime::PairedFoldHubRuntime>().prepare_update_exit(&request_id, &cancelled)
    }).await.map_err(|_| exit_error("DESKTOP_UPDATE_EXIT_UNCONFIRMED")).and_then(|value| value);
    if let Err(error) = result { return Err(update_exit_failure(error, preparation.restore())); }
    Ok(preparation)
}

#[cfg(any(windows, test))]
fn update_exit_failure(mut error: Value, restoration: Result<bool, Value>) -> Value {
    if !error.is_object() { error = exit_error("DESKTOP_UPDATE_EXIT_UNCONFIRMED"); }
    error["reason"] = json!("update_install");
    error["installation"] = json!("not_started");
    error["servicesRestored"] = json!(matches!(restoration, Ok(true)));
    error["recoveryState"] = json!(match &restoration { Ok(true) => "restored", Ok(false) => "not_needed", Err(_) => "pending" });
    if let Err(restoration) = restoration {
        error["recoveryCode"] = restoration.get("code").cloned().unwrap_or(json!("HUB_UPDATE_RECOVERY_UNCONFIRMED"));
    }
    error
}

pub fn install_charting_close_policy(app: &AppHandle) {
    #[cfg(windows)]
    {
        let Some(window) = app.get_webview_window(CHARTING_WINDOW_LABEL) else {
            return;
        };
        let close_window = window.clone();
        let app = app.clone();
        window.on_window_event(move |event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let runtime = app.state::<crate::desktop_addons::DesktopAddonsRuntime>();
                let services = app
                    .state::<crate::desktop_authority_services::DesktopAuthorityServicesRuntime>(
                );
                if should_hide_charting_window(
                    runtime.has_running_processes() || crate::desktop_work_windows::has_work_windows(&app),
                    services.keeps_host_alive(),
                ) {
                    api.prevent_close();
                    let _ = close_window.hide();
                } else {
                    let _ = app.remove_tray_by_id(SUITE_TRAY_ID);
                }
            }
        });
    }
    #[cfg(not(windows))]
    let _ = app;
}

pub fn install_suite_tray(app: &AppHandle) -> tauri::Result<()> {
    #[cfg(windows)]
    {
        let show_charting =
            MenuItem::with_id(app, "show-charting", "차팅 열기", true, None::<&str>)?;
        let exit_suite = MenuItem::with_id(app, "exit-suite", "전체 종료…", true, None::<&str>)?;
        let menu = Menu::with_items(app, &[&show_charting, &exit_suite])?;
        let mut builder = TrayIconBuilder::with_id(SUITE_TRAY_ID)
            .tooltip(crate::desktop_channel::tray_tooltip())
            .menu(&menu)
            .on_menu_event(|app, event| {
                if event.id() == "show-charting" {
                    let _ = show_and_focus_charting_window(app);
                } else if event.id() == "exit-suite" {
                    let _ = begin_host_exit_request(app);
                }
            });
        if let Some(icon) = app.default_window_icon() {
            builder = builder.icon(icon.clone());
        }
        builder.build(app)?;
    }
    #[cfg(not(windows))]
    let _ = app;
    Ok(())
}

#[tauri::command]
pub fn desktop_host_exit_request(app: AppHandle, window: tauri::WebviewWindow) -> Result<(), Value> {
    #[cfg(windows)]
    {
        validate_host_exit_request_context(&app.config().identifier, window.label())?;
        begin_host_exit_request(&app)
    }
    #[cfg(not(windows))]
    {
        let _ = (app, window);
        Err(exit_error("PLATFORM_NOT_SUPPORTED"))
    }
}

#[cfg(any(windows, test))]
fn validate_host_exit_request_context(identifier: &str, label: &str) -> Result<(), Value> {
    if !crate::desktop_channel::is_store(identifier) || label != CHARTING_WINDOW_LABEL {
        return Err(exit_error("DESKTOP_HOST_EXIT_REQUEST_INVALID"));
    }
    Ok(())
}

#[tauri::command]
pub async fn desktop_host_exit_respond(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, DesktopHostExitRuntime>,
    request_id: String,
    confirmed: bool,
) -> Result<Value, Value> {
    #[cfg(windows)]
    {
        if window.label() != CHARTING_WINDOW_LABEL || !valid_exit_request_id(&request_id) {
            return Err(exit_error("DESKTOP_HOST_EXIT_REQUEST_INVALID"));
        }
        let local_install = {
        let mut pending = state
            .pending_request
            .lock()
            .map_err(|_| exit_error("DESKTOP_HOST_EXIT_STATE_UNAVAILABLE"))?;
        let valid_pending = pending
            .as_ref()
            .is_some_and(|value| pending_request_is_current(value, &request_id));
        if !valid_pending {
            *pending = None;
            crate::desktop_store_workspaces::cancel_pending(&app);
            return Err(exit_error("DESKTOP_HOST_EXIT_REQUEST_INVALID"));
        }
        if !confirmed {
            *pending = None;
            crate::desktop_store_workspaces::cancel_pending(&app);
            return Ok(json!({ "state": "cancelled", "nativeAvailable": true }));
        }

        let addons = app.state::<crate::desktop_addons::DesktopAddonsRuntime>();
        if addons.has_running_processes() {
            *pending = None;
            crate::desktop_store_workspaces::cancel_pending(&app);
            let _ = addons.request_close_all();
            let _ = show_and_focus_charting_window(&app);
            return Err(exit_error("DESKTOP_HOST_EXIT_WORK_WINDOWS_OPEN"));
        }
        if state.exiting.swap(true, Ordering::AcqRel) {
            crate::desktop_store_workspaces::cancel_pending(&app);
            return Err(exit_error("DESKTOP_HOST_EXIT_IN_PROGRESS"));
        }
        pending.take().and_then(|p| p.local_install)
        };

        let workspace_exit_request = request_id.clone();
        if let Err(error) = crate::desktop_work_windows::prepare_exit(app.clone(), request_id).await {
            state.exiting.store(false, Ordering::Release);
            crate::desktop_store_workspaces::cancel_pending(&app);
            if error["code"] == "DESKTOP_HOST_EXIT_CANCELLED" {
                return Ok(json!({ "state": "cancelled", "nativeAvailable": true }));
            }
            return Err(error);
        }

        let services =
            app.state::<crate::desktop_authority_services::DesktopAuthorityServicesRuntime>();
        if let Err(error) = services.shutdown_all() {
            state.exiting.store(false, Ordering::Release);
            crate::desktop_work_windows::release_exit(&app);
            crate::desktop_store_workspaces::cancel_pending(&app);
            return Err(error);
        }
        if let Some(install) = local_install {
            let mut preparation = UpdateExitPreparation { app: app.clone(), request_id: workspace_exit_request.clone(),
                hub_attempted: true, active: true, cancelled: Arc::new(AtomicBool::new(false)) };
            let drain_app = app.clone();
            let cancelled = preparation.cancelled.clone();
            let result = tauri::async_runtime::spawn_blocking(move || {
                if drain_app.try_state::<crate::desktop_store_workspaces::StoreWorkspaces>().is_some_and(|w| w.has_pending()) {
                    return Err(exit_error("UPDATE_BUSY"));
                }
                drain_app.state::<crate::paired_fold_hub_runtime::PairedFoldHubRuntime>()
                    .prepare_update_exit(&workspace_exit_request, &cancelled)?;
                install()
            }).await.map_err(|_| exit_error("UPDATE_INSTALL_FAILED")).and_then(|result| result);
            if let Err(error) = result {
                let restored = preparation.restore();
                services.resume_after_cancelled_exit();
                return Err(update_exit_failure(error, restored));
            }
            preparation.commit_exit();
            return Ok(json!({"state":"exiting","nativeAvailable":true}));
        }
        if app.try_state::<crate::desktop_store_workspaces::StoreWorkspaces>().is_some_and(|workspaces| workspaces.has_pending()) {
            // Reuse the installer drain guard after the ordinary all-window
            // exit probe. shutdown_all above only covers authority services;
            // the primary hub must also exit before changing roots/restarting.
            let mut preparation = UpdateExitPreparation { app: app.clone(), request_id: workspace_exit_request.clone(),
                hub_attempted: true, active: true, cancelled: Arc::new(AtomicBool::new(false)) };
            let drain_app = app.clone(); let drain_request = workspace_exit_request.clone(); let cancelled = preparation.cancelled.clone();
            let result = tauri::async_runtime::spawn_blocking(move || {
                crate::desktop_store_workspaces::require_logged_out(&drain_app)?;
                drain_app.state::<crate::paired_fold_hub_runtime::PairedFoldHubRuntime>().prepare_update_exit(&drain_request, &cancelled)
            }).await.map_err(|_| exit_error("STORE_WORKSPACE_EXIT_UNCONFIRMED")).and_then(|result| result);
            if let Err(error) = result {
                let restored = preparation.restore(); crate::desktop_store_workspaces::cancel_pending(&app);
                services.resume_after_cancelled_exit();
                return Err(workspace_exit_failure(error, restored));
            }
            let selected = app.state::<crate::desktop_store_workspaces::StoreWorkspaces>().commit_exit(&workspace_exit_request)
                .map_err(|code| json!({"code":code,"originalsPreserved":true}))
                .and_then(|committed| if committed { Ok(()) } else { Err(exit_error("STORE_WORKSPACE_CANCELLED")) });
            if let Err(error) = selected {
                let restored = preparation.restore(); crate::desktop_store_workspaces::cancel_pending(&app);
                services.resume_after_cancelled_exit();
                return Err(workspace_exit_failure(error, restored));
            }
            preparation.commit_workspace_restart();
            return Ok(json!({"state":"exiting","nativeAvailable":true}));
        }
        let _ = app.remove_tray_by_id(SUITE_TRAY_ID);
        app.exit(0);
        return Ok(json!({ "state": "exiting", "nativeAvailable": true }));
    }
    #[cfg(not(windows))]
    {
        let _ = (app, window, state, request_id, confirmed);
        Err(exit_error("PLATFORM_NOT_SUPPORTED"))
    }
}

#[tauri::command]
pub fn desktop_charting_window_show(app: AppHandle) -> Result<Value, Value> {
    #[cfg(windows)]
    {
        show_and_focus_charting_window(&app).map_err(|_| window_error())?;
        return Ok(json!({ "state": "visible", "nativeAvailable": true }));
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Err(json!({
            "code": "PLATFORM_NOT_SUPPORTED",
            "message": "PC 차팅 창은 Windows 설치 프로그램에서만 열 수 있습니다.",
            "nativeAvailable": false,
        }))
    }
}

#[cfg(windows)]
pub(crate) fn restore_charting_window_if_hidden(app: &AppHandle) {
    let Some(window) = app.get_webview_window(CHARTING_WINDOW_LABEL) else {
        return;
    };
    if matches!(window.is_visible(), Ok(false)) {
        let _ = show_and_focus_charting_window(app);
    }
}

#[cfg(windows)]
fn show_and_focus_charting_window(app: &AppHandle) -> Result<(), ()> {
    let window = app.get_webview_window(CHARTING_WINDOW_LABEL).ok_or(())?;
    window.show().map_err(|_| ())?;
    let _ = window.unminimize();
    window.set_focus().map_err(|_| ())
}

#[cfg(windows)]
fn begin_host_exit_request(app: &AppHandle) -> Result<(), Value> {
    let result = begin_host_exit_request_inner(app, None);
    if result.is_err() { crate::desktop_store_workspaces::cancel_pending(app); }
    result
}

#[cfg(windows)]
pub(crate) fn request_local_update_exit(app: &AppHandle, install: LocalInstall) -> Result<(), Value> {
    if !crate::desktop_channel::LOCAL_ONLY || !crate::desktop_channel::is_store(&app.config().identifier)
        || app.try_state::<crate::desktop_store_workspaces::StoreWorkspaces>().is_some_and(|w| w.has_pending()) {
        return Err(exit_error("UPDATE_BUSY"));
    }
    // Called on the updater's blocking worker. The sender is consumed with
    // this exact pending exit, even when consent is denied or work is blocked.
    let (sender, receiver) = std::sync::mpsc::channel();
    let callback = Box::new(move || {
        let result = install();
        let _ = sender.send(result.clone());
        result
    });
    begin_host_exit_request_inner(app, Some(callback))?;
    match receiver.recv_timeout(HOST_EXIT_REQUEST_TTL) {
        Ok(result) => result,
        Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => Err(exit_error("UPDATE_BUSY")),
        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
            // If already confirmed, the exit probe owns the callback and must
            // finish. Otherwise expire only the unconfirmed update request.
            let state = app.state::<DesktopHostExitRuntime>();
            let mut pending = state.pending_request.lock().map_err(|_| exit_error("UPDATE_BUSY"))?;
            if pending.as_ref().is_some_and(|p| p.local_install.is_some() && p.issued_at.elapsed() >= HOST_EXIT_REQUEST_TTL) {
                *pending = None;
            }
            drop(pending);
            receiver.recv().unwrap_or_else(|_| Err(exit_error("UPDATE_BUSY")))
        }
    }
}

#[cfg(windows)]
fn begin_host_exit_request_inner(app: &AppHandle, install: Option<LocalInstall>) -> Result<(), Value> {
    let updating = install.is_some();
    let exit = app.state::<DesktopHostExitRuntime>();
    if exit.exiting.load(Ordering::Acquire) {
        if updating { return Err(exit_error("UPDATE_BUSY")); }
        crate::desktop_store_workspaces::cancel_pending(app);
        return Ok(());
    }
    let addons = app.state::<crate::desktop_addons::DesktopAddonsRuntime>();
    if addons.has_running_processes() {
        if updating { return Err(exit_error("UPDATE_BUSY")); }
        crate::desktop_store_workspaces::cancel_pending(app);
        addons.request_close_all()?;
        let _ = show_and_focus_charting_window(app);
        return Ok(());
    }
    let request_id = {
        let mut pending = exit
            .pending_request
            .lock()
            .map_err(|_| exit_error("DESKTOP_HOST_EXIT_STATE_UNAVAILABLE"))?;
        if exit.exiting.load(Ordering::Acquire) { return Err(exit_error("DESKTOP_HOST_EXIT_IN_PROGRESS")); }
        if let Some(existing) = pending
            .as_ref()
            .filter(|value| pending_request_is_current(value, &value.request_id))
        {
            if updating || existing.local_install.is_some() { return Err(exit_error("DESKTOP_HOST_EXIT_IN_PROGRESS")); }
            existing.request_id.clone()
        } else {
            let next = exit_request_id()?;
            *pending = Some(PendingHostExit {
                request_id: next.clone(),
                issued_at: Instant::now(),
                local_install: install,
            });
            next
        }
    };
    if !updating {
        if let Some(workspaces) = app.try_state::<crate::desktop_store_workspaces::StoreWorkspaces>() {
            workspaces.bind_exit(&request_id).map_err(|code| json!({"code":code,"originalsPreserved":true}))?;
        }
    }
    let result = show_and_focus_charting_window(app).map_err(|_| window_error()).and_then(|_| app.emit(
        HOST_EXIT_EVENT,
        json!({ "contractVersion": 1, "requestId": request_id }),
    ).map_err(|_| exit_error("DESKTOP_HOST_EXIT_EVENT_FAILED")));
    if updating && result.is_err() {
        if let Ok(mut pending) = exit.pending_request.lock() {
            if pending.as_ref().is_some_and(|p| p.request_id == request_id) { *pending = None; }
        }
    }
    result
}

#[cfg(any(windows, test))]
fn workspace_exit_failure(mut error: Value, restoration: Result<bool, Value>) -> Value {
    if !error.is_object() { error = exit_error("STORE_WORKSPACE_EXIT_UNCONFIRMED"); }
    if let Some(fields) = error.as_object_mut() { fields.remove("installation"); }
    error["reason"] = json!("workspace_switch");
    error["workspaceChanged"] = json!(false);
    error["servicesRestored"] = json!(matches!(restoration, Ok(true)));
    error["recoveryState"] = json!(match &restoration { Ok(true) => "restored", Ok(false) => "not_needed", Err(_) => "pending" });
    if let Err(restoration) = restoration { error["recoveryCode"] = restoration.get("code").cloned().unwrap_or(json!("HUB_UPDATE_RECOVERY_UNCONFIRMED")); }
    error
}

#[cfg(windows)]
fn exit_request_id() -> Result<String, Value> {
    let mut bytes = [0_u8; 16];
    fill_random(&mut bytes).map_err(|_| exit_error("DESKTOP_HOST_EXIT_RANDOM_FAILED"))?;
    Ok(format!(
        "exit_{}",
        bytes
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>()
    ))
}

fn valid_exit_request_id(value: &str) -> bool {
    value.len() == 37
        && value.starts_with("exit_")
        && value[5..]
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
}

fn should_hide_charting_window(
    has_running_addon: bool,
    keeps_background_services_alive: bool,
) -> bool {
    has_running_addon || keeps_background_services_alive
}

#[cfg(windows)]
fn pending_request_is_current(pending: &PendingHostExit, request_id: &str) -> bool {
    pending.request_id == request_id && pending.issued_at.elapsed() <= HOST_EXIT_REQUEST_TTL
}

fn window_error() -> Value {
    json!({
        "code": "DESKTOP_CHARTING_WINDOW_UNAVAILABLE",
        "message": "차팅 창을 다시 열 수 없습니다.",
        "nativeAvailable": true,
    })
}

fn exit_error(code: &str) -> Value {
    json!({
        "code": code,
        "message": code,
        "nativeAvailable": cfg!(windows),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workspace_exit_recovery_does_not_claim_a_changed_selection_or_an_installation() {
        let restored = workspace_exit_failure(exit_error("STORE_WORKSPACE_WRITE_FAILED"), Ok(true));
        assert_eq!(restored["code"], "STORE_WORKSPACE_WRITE_FAILED");
        assert_eq!(restored["reason"], "workspace_switch");
        assert_eq!(restored["workspaceChanged"], false);
        assert_eq!(restored["servicesRestored"], true);
        assert_eq!(restored["recoveryState"], "restored");
        assert!(restored.get("installation").is_none());
        let pending = workspace_exit_failure(json!({"code":"HUB_UPDATE_DRAIN_TIMEOUT","installation":"not_started"}),
            Err(json!({"code":"HUB_UPDATE_EXIT_UNCONFIRMED"})));
        assert_eq!(pending["code"], "HUB_UPDATE_DRAIN_TIMEOUT");
        assert_eq!(pending["workspaceChanged"], false);
        assert_eq!(pending["servicesRestored"], false);
        assert_eq!(pending["recoveryState"], "pending");
        assert!(pending.get("installation").is_none());
    }

    #[test]
    fn update_exit_recovery_never_changes_a_failed_preparation_into_success() {
        let recovered = update_exit_failure(exit_error("HUB_UPDATE_DRAIN_FAILED"), Ok(true));
        assert_eq!(recovered["code"], "HUB_UPDATE_DRAIN_FAILED");
        assert_eq!(recovered["servicesRestored"], true);
        assert_eq!(recovered["reason"], "update_install");
        assert_eq!(recovered["installation"], "not_started");
        let untouched = update_exit_failure(exit_error("DESKTOP_HOST_EXIT_WORK_WINDOWS_OPEN"), Ok(false));
        assert_eq!(untouched["servicesRestored"], false);
        assert_eq!(untouched["recoveryState"], "not_needed");
        let pending = update_exit_failure(exit_error("HUB_UPDATE_DRAIN_TIMEOUT"), Err(json!({"code":"HUB_UPDATE_EXIT_UNCONFIRMED"})));
        assert_eq!(pending["code"], "HUB_UPDATE_DRAIN_TIMEOUT");
        assert_eq!(pending["recoveryCode"], "HUB_UPDATE_EXIT_UNCONFIRMED");
        assert_eq!(pending["servicesRestored"], false);
        assert_eq!(pending["installation"], "not_started");
    }

    #[test]
    fn sidebar_host_exit_is_only_available_from_the_store_main_window() {
        assert!(
            validate_host_exit_request_context(crate::desktop_channel::STORE_IDENTIFIER, "main").is_ok()
        );
        for (identifier, label) in [
            (crate::desktop_channel::HQ_IDENTIFIER, "main"),
            (crate::desktop_channel::STORE_IDENTIFIER, "work-chart"),
            (crate::desktop_channel::STORE_IDENTIFIER, ""),
        ] {
            assert_eq!(
                validate_host_exit_request_context(identifier, label).unwrap_err()["code"],
                "DESKTOP_HOST_EXIT_REQUEST_INVALID"
            );
        }
    }

    #[test]
    fn charting_close_keeps_the_existing_host_lifecycle_protection() {
        assert!(should_hide_charting_window(true, false));
        assert!(should_hide_charting_window(false, true));
        assert!(!should_hide_charting_window(false, false));
    }

    #[test]
    fn host_exit_request_ids_are_single_use_shape() {
        assert!(valid_exit_request_id(
            "exit_0123456789abcdef0123456789abcdef"
        ));
        assert!(!valid_exit_request_id(
            "exit_0123456789ABCDEF0123456789ABCDEF"
        ));
        assert!(!valid_exit_request_id("exit_short"));
    }

    #[cfg(windows)]
    #[test]
    fn stale_host_exit_request_cannot_be_confirmed() {
        let request_id = "exit_0123456789abcdef0123456789abcdef";
        let current = PendingHostExit {
            request_id: request_id.to_string(),
            issued_at: Instant::now(),
            local_install: None,
        };
        assert!(pending_request_is_current(&current, request_id));
        let stale = PendingHostExit {
            request_id: request_id.to_string(),
            issued_at: Instant::now() - HOST_EXIT_REQUEST_TTL - Duration::from_secs(1),
            local_install: None,
        };
        assert!(!pending_request_is_current(&stale, request_id));
    }
}
