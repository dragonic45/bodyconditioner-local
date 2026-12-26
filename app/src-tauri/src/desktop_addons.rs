use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

#[cfg(windows)]
use getrandom::fill as fill_random;
#[cfg(windows)]
use sha2::{Digest, Sha256};
#[cfg(windows)]
use std::collections::HashMap;
#[cfg(windows)]
use std::fs;
#[cfg(windows)]
use std::io::{Read, Write};
#[cfg(windows)]
use std::path::{Component, Path, PathBuf};
#[cfg(windows)]
use std::process::{Child, ChildStdin, Command, Stdio};
#[cfg(windows)]
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(windows)]
use std::sync::Mutex;
#[cfg(windows)]
use std::time::Duration;

const SUITE_LAUNCH_ARGUMENT: &str = "--suite-launch";

#[cfg(windows)]
struct ManagedAddon {
    child: Child,
    stdin: ChildStdin,
}

pub struct DesktopAddonsRuntime {
    #[cfg(windows)]
    processes: Mutex<HashMap<String, ManagedAddon>>,
    #[cfg(windows)]
    monitor_started: AtomicBool,
}

impl DesktopAddonsRuntime {
    pub fn new() -> Self {
        Self {
            #[cfg(windows)]
            processes: Mutex::new(HashMap::new()),
            #[cfg(windows)]
            monitor_started: AtomicBool::new(false),
        }
    }
}

#[cfg(windows)]
impl Drop for DesktopAddonsRuntime {
    fn drop(&mut self) {
        if let Ok(mut processes) = self.processes.lock() {
            // Dropping only the anonymous stdin handles signals EOF. The independent
            // apps stay open and must lock their authority-backed session in memory.
            processes.clear();
        }
    }
}

#[cfg(windows)]
#[derive(Clone, Copy)]
pub(crate) struct AddonSpec {
    pub(crate) app_id: &'static str,
    pub(crate) bundle_directory: &'static str,
    pub(crate) executable_name: &'static str,
    pub(crate) product: &'static str,
    pub(crate) version: &'static str,
}

#[cfg(windows)]
const ADDON_SPECS: [AddonSpec; 0] = [];

#[cfg(windows)]
struct PendingBootstrap {
    app_id: String,
    authority_service_instance_id: String,
    launch_id: String,
    process_nonce: String,
    launch_ticket: String,
    broker_origin: String,
}

#[cfg(windows)]
impl PendingBootstrap {
    fn stdin_line(&self) -> Result<Vec<u8>, Value> {
        let mut bytes = serde_json::to_vec(&json!({
            "protocol": 1,
            "appId": self.app_id,
            "authorityServiceInstanceId": self.authority_service_instance_id,
            "launchId": self.launch_id,
            "processNonce": self.process_nonce,
            "launchTicket": self.launch_ticket,
            "brokerOrigin": self.broker_origin,
        }))
        .map_err(|_| addon_error("DESKTOP_ADDON_BOOTSTRAP_FAILED"))?;
        bytes.push(b'\n');
        Ok(bytes)
    }
}

#[tauri::command]
pub fn desktop_addon_launch(_app: AppHandle, app_id: String) -> Result<Value, Value> {
    let _ = app_id;
    Err(addon_error("DESKTOP_ADDON_UNSUPPORTED_APP"))
}

#[tauri::command]
pub fn desktop_addon_status(app: AppHandle, app_id: Option<String>) -> Result<Value, Value> {
    if app_id.is_some() {
        return Err(addon_error("DESKTOP_ADDON_UNSUPPORTED_APP"));
    }
    #[cfg(windows)]
    {
        let runtime = app.state::<crate::paired_fold_hub_runtime::PairedFoldHubRuntime>();
        let mut status = crate::desktop_paired_hub::invoke_bridge(
            &runtime,
            "app-session-status",
            json!({ "appId": Value::Null }),
        )?;
        if let Some(object) = status.as_object_mut() {
            object.insert("nativeAvailable".into(), Value::Bool(true));
            object.insert("desktopSuiteAvailable".into(), Value::Bool(false));
            object.insert("processRunning".into(), Value::Bool(false));
        }
        return Ok(status);
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Ok(retired_addon_status())
    }
}

#[tauri::command]
pub fn desktop_suite_activity(
    app: AppHandle,
    idle_lock_minutes: Option<f64>,
    central_session_hours: Option<f64>,
) -> Result<Value, Value> {
    #[cfg(windows)]
    {
        let runtime = app.state::<crate::paired_fold_hub_runtime::PairedFoldHubRuntime>();
        return crate::desktop_paired_hub::invoke_bridge(
            &runtime,
            "suite-activity",
            json!({ "idleLockMinutes": idle_lock_minutes, "centralSessionHours": central_session_hours.unwrap_or(8.0) }),
        );
    }
    #[cfg(not(windows))]
    {
        let _ = (app, idle_lock_minutes, central_session_hours);
        Err(addon_error("PLATFORM_NOT_SUPPORTED"))
    }
}

fn retired_addon_status() -> Value {
    json!({
        "nativeAvailable": false,
        "desktopSuiteAvailable": false,
        "authenticated": false,
        "state": "retired",
        "activeApps": [],
        "processRunning": false,
        "authorityService": {
            "ready": false,
            "code": "STORE_SERVICE_UNSUPPORTED_APP"
        }
    })
}

#[cfg(windows)]
fn launch_windows_addon(
    app: &AppHandle,
    hub_runtime: &crate::paired_fold_hub_runtime::PairedFoldHubRuntime,
    addon_runtime: &DesktopAddonsRuntime,
    requested_app_id: &str,
) -> Result<Value, Value> {
    let spec = addon_spec(requested_app_id)?;
    let services =
        app.state::<crate::desktop_authority_services::DesktopAuthorityServicesRuntime>();
    let authority_service = services.ensure_ready(app, spec.app_id)?;
    let mut processes = addon_runtime
        .processes
        .lock()
        .map_err(|_| addon_error("DESKTOP_ADDON_STATE_FAILED"))?;

    if let Some(managed) = processes.get_mut(spec.app_id) {
        match managed.child.try_wait() {
            Ok(None) => {
                let pid = managed.child.id();
                let pending = issue_and_bind(
                    hub_runtime,
                    spec.app_id,
                    &authority_service.service_instance_id,
                    pid,
                )?;
                if let Err(error) = write_bootstrap(&mut managed.stdin, &pending) {
                    revoke_pending(hub_runtime, &pending);
                    return Err(error);
                }
                return Ok(safe_launch_result(spec.app_id, pid, true));
            }
            Ok(Some(_)) => {
                processes.remove(spec.app_id);
            }
            Err(_) => return Err(addon_error("DESKTOP_ADDON_PROCESS_STATUS_FAILED")),
        }
    }

    let executable = resolve_exact_executable(app, spec)?;
    let pending = issue_ticket(
        hub_runtime,
        spec.app_id,
        &authority_service.service_instance_id,
    )?;
    let mut command = Command::new(&executable);
    crate::desktop_channel::configure_child(&mut command);
    let mut child = match command
        .arg(SUITE_LAUNCH_ARGUMENT)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    {
        Ok(child) => child,
        Err(_) => {
            revoke_pending(hub_runtime, &pending);
            return Err(addon_error("DESKTOP_ADDON_LAUNCH_FAILED"));
        }
    };
    let pid = child.id();
    let mut stdin = match child.stdin.take() {
        Some(stdin) => stdin,
        None => {
            revoke_pending(hub_runtime, &pending);
            let _ = child.kill();
            let _ = child.wait();
            return Err(addon_error("DESKTOP_ADDON_STDIN_UNAVAILABLE"));
        }
    };
    if let Err(error) = bind_pending(hub_runtime, &pending, pid) {
        revoke_pending(hub_runtime, &pending);
        let _ = child.kill();
        let _ = child.wait();
        return Err(error);
    }
    if let Err(error) = write_bootstrap(&mut stdin, &pending) {
        revoke_pending(hub_runtime, &pending);
        let _ = child.kill();
        let _ = child.wait();
        return Err(error);
    }
    processes.insert(spec.app_id.to_string(), ManagedAddon { child, stdin });
    ensure_process_monitor(app, addon_runtime);
    Ok(safe_launch_result(spec.app_id, pid, false))
}

#[cfg(windows)]
fn ensure_process_monitor(app: &AppHandle, runtime: &DesktopAddonsRuntime) {
    if runtime.monitor_started.swap(true, Ordering::AcqRel) {
        return;
    }
    let app = app.clone();
    let _ = std::thread::Builder::new()
        .name("bc-desktop-suite-monitor".into())
        .spawn(move || {
            let mut had_active_addon = false;
            loop {
                std::thread::sleep(Duration::from_millis(500));
                let runtime = app.state::<DesktopAddonsRuntime>();
                let active = runtime.prune_and_count_running().unwrap_or(0);
                if had_active_addon && active == 0 {
                    crate::desktop_suite_windows::restore_charting_window_if_hidden(&app);
                }
                had_active_addon = active > 0;
            }
        });
}

#[cfg(windows)]
impl DesktopAddonsRuntime {
    fn prune_and_count_running(&self) -> Result<usize, Value> {
        let mut processes = self
            .processes
            .lock()
            .map_err(|_| addon_error("DESKTOP_ADDON_STATE_FAILED"))?;
        processes.retain(|_, managed| matches!(managed.child.try_wait(), Ok(None)));
        Ok(processes.len())
    }

    pub(crate) fn has_running_processes(&self) -> bool {
        self.prune_and_count_running().unwrap_or(0) > 0
    }

    pub(crate) fn request_close_all(&self) -> Result<usize, Value> {
        let mut processes = self
            .processes
            .lock()
            .map_err(|_| addon_error("DESKTOP_ADDON_STATE_FAILED"))?;
        processes.retain(|_, managed| matches!(managed.child.try_wait(), Ok(None)));
        let line = close_request_line()?;
        for managed in processes.values_mut() {
            managed
                .stdin
                .write_all(&line)
                .and_then(|_| managed.stdin.flush())
                .map_err(|_| addon_error("DESKTOP_ADDON_STDIN_WRITE_FAILED"))?;
        }
        Ok(processes.len())
    }
}

#[cfg(windows)]
fn close_request_line() -> Result<Vec<u8>, Value> {
    let mut bytes = serde_json::to_vec(&json!({
        "protocol": 1,
        "action": "request-close",
    }))
    .map_err(|_| addon_error("DESKTOP_ADDON_CLOSE_REQUEST_FAILED"))?;
    bytes.push(b'\n');
    Ok(bytes)
}

#[cfg(windows)]
fn issue_and_bind(
    runtime: &crate::paired_fold_hub_runtime::PairedFoldHubRuntime,
    app_id: &str,
    authority_service_instance_id: &str,
    pid: u32,
) -> Result<PendingBootstrap, Value> {
    let pending = issue_ticket(runtime, app_id, authority_service_instance_id)?;
    if let Err(error) = bind_pending(runtime, &pending, pid) {
        revoke_pending(runtime, &pending);
        return Err(error);
    }
    Ok(pending)
}

#[cfg(windows)]
fn issue_ticket(
    runtime: &crate::paired_fold_hub_runtime::PairedFoldHubRuntime,
    app_id: &str,
    authority_service_instance_id: &str,
) -> Result<PendingBootstrap, Value> {
    let launch_id = format!("launch_{}", random_hex(16)?);
    let process_nonce = random_hex(32)?;
    let issued = crate::desktop_paired_hub::invoke_bridge(
        runtime,
        "app-session-issue",
        json!({
            "appId": app_id,
            "launchId": launch_id,
            "processNonce": process_nonce,
        }),
    )?;
    let launch_ticket = strict_secret_field(&issued, "launchTicket")?;
    let broker_origin = issued
        .get("brokerOrigin")
        .and_then(Value::as_str)
        .filter(|value| *value == crate::desktop_channel::store_bridge_origin())
        .ok_or_else(|| addon_error("DESKTOP_ADDON_BROKER_INVALID"))?
        .to_string();
    Ok(PendingBootstrap {
        app_id: app_id.to_string(),
        authority_service_instance_id: authority_service_instance_id.to_string(),
        launch_id,
        process_nonce,
        launch_ticket,
        broker_origin,
    })
}

#[cfg(windows)]
fn bind_pending(
    runtime: &crate::paired_fold_hub_runtime::PairedFoldHubRuntime,
    pending: &PendingBootstrap,
    pid: u32,
) -> Result<(), Value> {
    let result = crate::desktop_paired_hub::invoke_bridge(
        runtime,
        "app-session-bind-process",
        json!({
            "appId": pending.app_id,
            "launchId": pending.launch_id,
            "processNonce": pending.process_nonce,
            "pid": pid,
        }),
    )?;
    if result.get("bound").and_then(Value::as_bool) != Some(true) {
        return Err(addon_error("DESKTOP_ADDON_BIND_FAILED"));
    }
    Ok(())
}

#[cfg(windows)]
fn revoke_pending(
    runtime: &crate::paired_fold_hub_runtime::PairedFoldHubRuntime,
    pending: &PendingBootstrap,
) {
    let _ = crate::desktop_paired_hub::invoke_bridge(
        runtime,
        "app-session-revoke",
        json!({
            "appId": pending.app_id,
            "launchId": pending.launch_id,
            "processNonce": pending.process_nonce,
            "reason": "launch_failed",
        }),
    );
}

#[cfg(windows)]
fn write_bootstrap(stdin: &mut ChildStdin, pending: &PendingBootstrap) -> Result<(), Value> {
    let line = pending.stdin_line()?;
    stdin
        .write_all(&line)
        .and_then(|_| stdin.flush())
        .map_err(|_| addon_error("DESKTOP_ADDON_STDIN_WRITE_FAILED"))
}

#[cfg(windows)]
fn is_managed_process_running(runtime: &DesktopAddonsRuntime, app_id: &str) -> Result<bool, Value> {
    let mut processes = runtime
        .processes
        .lock()
        .map_err(|_| addon_error("DESKTOP_ADDON_STATE_FAILED"))?;
    let Some(managed) = processes.get_mut(app_id) else {
        return Ok(false);
    };
    match managed.child.try_wait() {
        Ok(None) => Ok(true),
        Ok(Some(_)) => {
            processes.remove(app_id);
            Ok(false)
        }
        Err(_) => Err(addon_error("DESKTOP_ADDON_PROCESS_STATUS_FAILED")),
    }
}

#[cfg(windows)]
pub(crate) fn addon_spec(app_id: &str) -> Result<AddonSpec, Value> {
    ADDON_SPECS
        .iter()
        .copied()
        .find(|spec| spec.app_id == app_id)
        .ok_or_else(|| addon_error("DESKTOP_ADDON_UNSUPPORTED_APP"))
}

#[cfg(windows)]
fn resolve_exact_executable(app: &AppHandle, spec: AddonSpec) -> Result<PathBuf, Value> {
    resolve_verified_bundle_file(app, spec, Path::new(spec.executable_name))
}

#[cfg(windows)]
pub(crate) fn resolve_verified_bundle_file(
    app: &AppHandle,
    spec: AddonSpec,
    relative_path: &Path,
) -> Result<PathBuf, Value> {
    if relative_path.is_absolute()
        || relative_path
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err(addon_error("DESKTOP_ADDON_PATH_REJECTED"));
    }
    let resource_dir = app
        .path()
        .resource_dir()
        .map_err(|_| addon_error("DESKTOP_ADDON_BUNDLE_UNAVAILABLE"))?;
    let bundle_root = resource_dir
        .join("suite-addons")
        .join(spec.bundle_directory);
    let manifest: Value = serde_json::from_slice(
        &fs::read(bundle_root.join("package-manifest.json"))
            .map_err(|_| addon_error("DESKTOP_ADDON_BUNDLE_INVALID"))?,
    )
    .map_err(|_| addon_error("DESKTOP_ADDON_BUNDLE_INVALID"))?;
    let expected = bundle_root.join(relative_path);
    let metadata =
        fs::symlink_metadata(&expected).map_err(|_| addon_error("DESKTOP_ADDON_NOT_INSTALLED"))?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err(addon_error("DESKTOP_ADDON_NOT_INSTALLED"));
    }
    let manifest_path = relative_path.to_string_lossy().replace('\\', "/");
    if !package_manifest_accepts_file(&manifest, spec, &manifest_path, metadata.len()) {
        return Err(addon_error("DESKTOP_ADDON_BUNDLE_INVALID"));
    }
    verify_file_hash(&expected, &manifest, &manifest_path)?;
    let canonical_resource =
        fs::canonicalize(&resource_dir).map_err(|_| addon_error("DESKTOP_ADDON_BUNDLE_INVALID"))?;
    let canonical_bundle =
        fs::canonicalize(&bundle_root).map_err(|_| addon_error("DESKTOP_ADDON_BUNDLE_INVALID"))?;
    let canonical =
        fs::canonicalize(&expected).map_err(|_| addon_error("DESKTOP_ADDON_NOT_INSTALLED"))?;
    if !path_is_within(&canonical_bundle, &canonical_resource)
        || !path_is_within(&canonical, &canonical_bundle)
        || !same_windows_path(&canonical, &expected)
    {
        return Err(addon_error("DESKTOP_ADDON_PATH_REJECTED"));
    }
    Ok(expected)
}

#[cfg(windows)]
fn package_manifest_accepts(manifest: &Value, spec: AddonSpec, executable_bytes: u64) -> bool {
    package_manifest_accepts_file(manifest, spec, spec.executable_name, executable_bytes)
}

#[cfg(windows)]
fn package_manifest_accepts_file(
    manifest: &Value,
    spec: AddonSpec,
    relative_path: &str,
    expected_bytes: u64,
) -> bool {
    if manifest.get("product").and_then(Value::as_str) != Some(spec.product)
        || manifest.get("version").and_then(Value::as_str) != Some(spec.version)
        || manifest.get("scope").and_then(Value::as_str) != Some("synthetic-desktop-suite")
    {
        return false;
    }
    manifest
        .get("files")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .any(|file| {
            file.get("path").and_then(Value::as_str) == Some(relative_path)
                && file.get("bytes").and_then(Value::as_u64) == Some(expected_bytes)
        })
}

#[cfg(windows)]
fn verify_file_hash(path: &Path, manifest: &Value, relative_path: &str) -> Result<(), Value> {
    let expected = manifest
        .get("files")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .find(|file| file.get("path").and_then(Value::as_str) == Some(relative_path))
        .and_then(|file| file.get("sha256"))
        .and_then(Value::as_str)
        .filter(|value| value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .ok_or_else(|| addon_error("DESKTOP_ADDON_BUNDLE_INVALID"))?;
    let mut file = fs::File::open(path).map_err(|_| addon_error("DESKTOP_ADDON_BUNDLE_INVALID"))?;
    let mut hasher = Sha256::new();
    let mut buffer = [0_u8; 64 * 1024];
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|_| addon_error("DESKTOP_ADDON_BUNDLE_INVALID"))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    let actual = format!("{:X}", hasher.finalize());
    if actual != expected.to_ascii_uppercase() {
        return Err(addon_error("DESKTOP_ADDON_BUNDLE_INVALID"));
    }
    Ok(())
}

#[cfg(windows)]
fn path_is_within(path: &Path, parent: &Path) -> bool {
    normalize_windows_path(path).starts_with(&(normalize_windows_path(parent) + "\\"))
}

#[cfg(windows)]
fn same_windows_path(left: &Path, right: &Path) -> bool {
    normalize_windows_path(left) == normalize_windows_path(right)
}

#[cfg(windows)]
fn normalize_windows_path(path: &Path) -> String {
    path.to_string_lossy()
        .trim_start_matches(r"\\?\")
        .replace('/', "\\")
        .to_ascii_lowercase()
}

#[cfg(windows)]
fn random_hex(size: usize) -> Result<String, Value> {
    let mut bytes = vec![0_u8; size];
    fill_random(&mut bytes).map_err(|_| addon_error("DESKTOP_ADDON_RANDOM_FAILED"))?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

#[cfg(windows)]
fn strict_secret_field(value: &Value, field: &str) -> Result<String, Value> {
    let secret = value
        .get(field)
        .and_then(Value::as_str)
        .filter(|secret| {
            secret.len() == 64
                && secret
                    .as_bytes()
                    .iter()
                    .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
        })
        .ok_or_else(|| addon_error("DESKTOP_ADDON_BOOTSTRAP_INVALID"))?;
    Ok(secret.to_string())
}

#[cfg(windows)]
fn safe_launch_result(app_id: &str, pid: u32, reused: bool) -> Value {
    json!({
        "appId": app_id,
        "state": if reused { "re_authenticated" } else { "launched" },
        "processRunning": true,
        "processReused": reused,
        "pid": pid,
        "nativeAvailable": true,
    })
}

fn addon_error(code: &str) -> Value {
    json!({
        "code": code,
        "message": code,
        "managedByDesktopApp": true,
        "syntheticDataOnly": true,
        "realCustomerDataAllowed": false,
    })
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn retired_addons_have_no_native_allowlist_entry() {
        assert!(ADDON_SPECS.is_empty());
        assert!(addon_spec("marketing").is_err());
        assert!(addon_spec("reservation").is_err());
        assert!(addon_spec("cmd.exe").is_err());
        assert!(addon_spec("../marketing").is_err());
    }

    #[test]
    fn retired_status_never_advertises_a_desktop_suite() {
        let status = retired_addon_status();
        assert_eq!(status["desktopSuiteAvailable"], false);
        assert_eq!(status["processRunning"], false);
        assert_eq!(status["activeApps"], json!([]));
        assert_eq!(status["authorityService"]["ready"], false);
    }
}
