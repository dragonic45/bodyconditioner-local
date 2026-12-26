use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

#[cfg(windows)]
use getrandom::fill as fill_random;
#[cfg(windows)]
use sha2::{Digest, Sha256};
#[cfg(windows)]
use std::collections::HashMap;
#[cfg(windows)]
use std::ffi::OsString;
#[cfg(windows)]
use std::fs;
#[cfg(windows)]
use std::io::{BufRead, BufReader, Read, Write};
#[cfg(windows)]
use std::os::windows::ffi::{OsStrExt, OsStringExt};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
use std::path::{Path, PathBuf};
#[cfg(windows)]
use std::process::{Child, ChildStdin, Command, Stdio};
#[cfg(windows)]
use std::sync::mpsc;
#[cfg(windows)]
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex, MutexGuard,
};
#[cfg(windows)]
use std::thread;
#[cfg(windows)]
use std::time::{Duration, Instant};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
#[cfg(windows)]
const SERVICE_READY_TIMEOUT: Duration = Duration::from_secs(15);
#[cfg(windows)]
const SERVICE_RETRY_DELAY: Duration = Duration::from_secs(5);
#[cfg(windows)]
const SERVICE_MONITOR_INTERVAL: Duration = Duration::from_secs(3);
#[cfg(windows)]
const SERVICE_STOP_TIMEOUT: Duration = Duration::from_secs(3);

#[cfg(windows)]
#[derive(Clone, Debug)]
pub(crate) struct AuthorityServiceReady {
    pub(crate) app_id: String,
    pub(crate) service_instance_id: String,
    pub(crate) origin: String,
    pub(crate) store_id: String,
    pub(crate) realm_id: String,
    pub(crate) pid: u32,
}

#[cfg(windows)]
struct ManagedAuthorityService {
    child: Child,
    stdin: Option<ChildStdin>,
    stderr: mpsc::Receiver<std::io::Result<String>>,
    ready: AuthorityServiceReady,
}

#[cfg(windows)]
#[derive(Clone, Copy)]
enum ServiceLaunchStage {
    BundleVerify,
    TicketIssue,
    TicketValidate,
    DatabasePrepare,
    ProcessSpawn,
    ProcessStdio,
    ProcessBind,
    BootstrapWrite,
    ReadyWait,
    ReadyValidate,
    RegistrationVerify,
    RuntimeObserve,
}

#[cfg(windows)]
impl ServiceLaunchStage {
    fn as_str(self) -> &'static str {
        match self {
            Self::BundleVerify => "bundle-verify",
            Self::TicketIssue => "ticket-issue",
            Self::TicketValidate => "ticket-validate",
            Self::DatabasePrepare => "database-prepare",
            Self::ProcessSpawn => "process-spawn",
            Self::ProcessStdio => "process-stdio",
            Self::ProcessBind => "process-bind",
            Self::BootstrapWrite => "bootstrap-write",
            Self::ReadyWait => "ready-wait",
            Self::ReadyValidate => "ready-validate",
            Self::RegistrationVerify => "registration-verify",
            Self::RuntimeObserve => "runtime-observe",
        }
    }
}

#[cfg(windows)]
#[derive(Default)]
struct ServiceSlot {
    process: Option<ManagedAuthorityService>,
    last_error: Option<Value>,
    retry_after: Option<Instant>,
}

pub struct DesktopAuthorityServicesRuntime {
    #[cfg(windows)]
    services: Mutex<HashMap<String, ServiceSlot>>,
    #[cfg(windows)]
    shutdown_requested: AtomicBool,
}

impl DesktopAuthorityServicesRuntime {
    pub fn new() -> Self {
        Self {
            #[cfg(windows)]
            services: Mutex::new(HashMap::new()),
            #[cfg(windows)]
            shutdown_requested: AtomicBool::new(false),
        }
    }

    #[cfg(windows)]
    pub(crate) fn ensure_ready(
        &self,
        app: &AppHandle,
        app_id: &str,
    ) -> Result<AuthorityServiceReady, Value> {
        let spec = crate::desktop_addons::addon_spec(app_id)?;
        let mut services = self.lock_services_for_start()?;
        let slot = services
            .get_mut(spec.app_id)
            .ok_or_else(|| service_error("STORE_SERVICE_UNSUPPORTED_APP"))?;

        let existing_ready = if let Some(process) = slot.process.as_mut() {
            match process.child.try_wait() {
                Ok(None) => Some(process.ready.clone()),
                Ok(Some(status)) => {
                    let error = service_process_error(
                        "STORE_SERVICE_EXITED",
                        ServiceLaunchStage::RuntimeObserve,
                        receive_child_code(&process.stderr, Duration::from_millis(100)),
                        status.code(),
                    );
                    slot.process = None;
                    slot.last_error = Some(error);
                    None
                }
                Err(_) => {
                    let error = service_error("STORE_SERVICE_STATUS_FAILED");
                    slot.last_error = Some(error.clone());
                    slot.retry_after = Some(Instant::now() + SERVICE_RETRY_DELAY);
                    return Err(error);
                }
            }
        } else {
            None
        };
        if let Some(ready) = existing_ready {
            match verify_registered_service(app, &ready) {
                Ok(()) => return Ok(ready),
                Err(error) => {
                    if let Err(stop_error) = stop_managed_service_slot(&mut slot.process) {
                        slot.last_error = Some(stop_error.clone());
                        slot.retry_after = Some(Instant::now() + SERVICE_RETRY_DELAY);
                        return Err(stop_error);
                    }
                    slot.last_error = Some(error);
                }
            }
        }
        if slot
            .retry_after
            .is_some_and(|deadline| deadline > Instant::now())
        {
            return Err(slot
                .last_error
                .clone()
                .unwrap_or_else(|| service_error("STORE_SERVICE_NOT_READY")));
        }

        match start_service(app, spec) {
            Ok(process) => {
                let ready = process.ready.clone();
                slot.process = Some(process);
                slot.last_error = None;
                slot.retry_after = None;
                Ok(ready)
            }
            Err(error) => {
                slot.last_error = Some(error.clone());
                slot.retry_after = Some(Instant::now() + SERVICE_RETRY_DELAY);
                Err(error)
            }
        }
    }

    #[cfg(windows)]
    pub(crate) fn status(&self, app_id: &str) -> Value {
        let Ok(mut services) = self.services.lock() else {
            return json!({ "ready": false, "code": "STORE_SERVICE_STATE_UNAVAILABLE" });
        };
        let Some(slot) = services.get_mut(app_id) else {
            return json!({ "ready": false, "code": "STORE_SERVICE_UNSUPPORTED_APP" });
        };
        match observe_service_slot(&mut slot.process) {
            Ok(true) => {
                let process = slot
                    .process
                    .as_ref()
                    .expect("running slot must be retained");
                return json!({
                    "ready": true,
                    "appId": process.ready.app_id,
                    "serviceInstanceId": process.ready.service_instance_id,
                    "origin": process.ready.origin,
                    "storeId": process.ready.store_id,
                    "realmId": process.ready.realm_id,
                    "pid": process.ready.pid,
                });
            }
            Ok(false) => {
                slot.last_error = Some(service_error("STORE_SERVICE_EXITED"));
            }
            Err(error) => {
                slot.last_error = Some(error.clone());
                slot.retry_after = Some(Instant::now() + SERVICE_RETRY_DELAY);
                return error;
            }
        }
        slot.last_error
            .clone()
            .unwrap_or_else(|| json!({ "ready": false, "code": "STORE_SERVICE_NOT_READY" }))
    }

    #[cfg(windows)]
    pub(crate) fn shutdown_all(&self) -> Result<(), Value> {
        self.shutdown_requested.store(true, Ordering::Release);
        let mut services = match self.services.lock() {
            Ok(services) => services,
            Err(_) => {
                self.shutdown_requested.store(false, Ordering::Release);
                return Err(service_error("STORE_SERVICE_STATE_UNAVAILABLE"));
            }
        };
        let mut first_error = None;
        for slot in services.values_mut() {
            if let Err(error) = stop_managed_service_slot(&mut slot.process) {
                if first_error.is_none() {
                    first_error = Some(error);
                }
            }
            slot.retry_after = None;
        }
        if let Some(error) = first_error {
            self.shutdown_requested.store(false, Ordering::Release);
            return Err(error);
        }
        Ok(())
    }

    #[cfg(windows)]
    pub(crate) fn resume_after_cancelled_exit(&self) {
        // A failed workspace switch keeps the same source/root. Closed services
        // may start lazily again; this neither starts a process nor changes data.
        self.shutdown_requested.store(false, Ordering::Release);
    }

    #[cfg(windows)]
    fn lock_services_for_start(
        &self,
    ) -> Result<MutexGuard<'_, HashMap<String, ServiceSlot>>, Value> {
        self.lock_services_for_start_after_precheck(|| {})
    }

    #[cfg(windows)]
    fn lock_services_for_start_after_precheck<F>(
        &self,
        after_precheck: F,
    ) -> Result<MutexGuard<'_, HashMap<String, ServiceSlot>>, Value>
    where
        F: FnOnce(),
    {
        if self.shutdown_requested.load(Ordering::Acquire) {
            return Err(service_error("STORE_SERVICE_SHUTTING_DOWN"));
        }
        after_precheck();
        let services = self
            .services
            .lock()
            .map_err(|_| service_error("STORE_SERVICE_STATE_UNAVAILABLE"))?;
        if self.shutdown_requested.load(Ordering::Acquire) {
            return Err(service_error("STORE_SERVICE_SHUTTING_DOWN"));
        }
        Ok(services)
    }

    pub(crate) fn keeps_host_alive(&self) -> bool {
        #[cfg(windows)]
        return !self.shutdown_requested.load(Ordering::Acquire);
        #[cfg(not(windows))]
        return false;
    }
}

#[cfg(windows)]
impl Drop for DesktopAuthorityServicesRuntime {
    fn drop(&mut self) {
        if let Ok(mut services) = self.services.lock() {
            for slot in services.values_mut() {
                let _ = stop_managed_service_slot(&mut slot.process);
            }
        }
    }
}

#[cfg(windows)]
pub fn start_monitor(app: AppHandle) -> Result<(), String> {
    let _ = app;
    Ok(())
}

#[cfg(windows)]
fn start_service(
    app: &AppHandle,
    spec: crate::desktop_addons::AddonSpec,
) -> Result<ManagedAuthorityService, Value> {
    let runtime = app.state::<crate::paired_fold_hub_runtime::PairedFoldHubRuntime>();
    let service_instance_id = format!("{}-{}", spec.app_id, random_hex(16)?);
    let launch_nonce = random_hex(32)?;

    // The one-time launch ticket is valid for only 15 seconds. Verify the
    // immutable payload first so a cold disk or security scan cannot spend it.
    let node = crate::desktop_addons::resolve_verified_bundle_file(
        app,
        spec,
        Path::new("runtime/node.exe"),
    )
    .map_err(|error| error_at_stage(error, ServiceLaunchStage::BundleVerify))?;
    let entry_relative = PathBuf::from("app")
        .join(spec.app_id)
        .join("server")
        .join("authority-service.mjs");
    let entry = crate::desktop_addons::resolve_verified_bundle_file(app, spec, &entry_relative)
        .map_err(|error| error_at_stage(error, ServiceLaunchStage::BundleVerify))?;
    let command_node = windows_child_process_path(&node);
    let command_entry = windows_child_process_path(&entry);

    let issued = crate::desktop_paired_hub::invoke_bridge(
        &runtime,
        "authority-service-issue",
        json!({
            "contractVersion": 2,
            "appId": spec.app_id,
            "serviceInstanceId": service_instance_id,
            "launchNonce": launch_nonce,
        }),
    )
    .map_err(|error| {
        error_at_stage(map_broker_not_ready(error), ServiceLaunchStage::TicketIssue)
    })?;
    let (launch_id, launch_ticket, broker_origin, store_id, realm_id, expires_at) = (|| {
        if issued.get("contractVersion").and_then(Value::as_u64) != Some(2) {
            return Err(service_error("STORE_SERVICE_BOOTSTRAP_INVALID"));
        }
        Ok((
            strict_text(&issued, "launchId", 160)?,
            strict_secret(&issued, "launchTicket")?,
            exact_broker_origin(&issued)?,
            strict_text(&issued, "storeId", 150)?,
            strict_text(&issued, "realmId", 150)?,
            strict_text(&issued, "expiresAt", 80)?,
        ))
    })()
    .map_err(|error| error_at_stage(error, ServiceLaunchStage::TicketValidate))?;

    let database_path = authority_database_path(app, spec.app_id, &store_id)
        .map_err(|error| error_at_stage(error, ServiceLaunchStage::DatabasePrepare))?;
    if let Some(parent) = database_path.parent() {
        fs::create_dir_all(parent).map_err(|_| {
            service_error_at(
                "STORE_SERVICE_DATABASE_PATH_UNAVAILABLE",
                ServiceLaunchStage::DatabasePrepare,
            )
        })?;
    }

    let mut command = Command::new(command_node);
    crate::desktop_channel::configure_child(&mut command);
    command
        .arg("--no-warnings")
        .arg(&command_entry)
        .current_dir(
            command_entry
                .parent()
                .ok_or_else(|| service_error("STORE_SERVICE_BUNDLE_INVALID"))?,
        )
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .env_remove("BC_DESKTOP_BRIDGE_TOKEN")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW);
    let mut child = command.spawn().map_err(|_| {
        service_error_at(
            "STORE_SERVICE_START_FAILED",
            ServiceLaunchStage::ProcessSpawn,
        )
    })?;
    let pid = child.id();
    let mut stdin = match child.stdin.take() {
        Some(stdin) => stdin,
        None => {
            let _ = terminate_failed_start(&mut child);
            return Err(service_error_at(
                "STORE_SERVICE_STDIN_UNAVAILABLE",
                ServiceLaunchStage::ProcessStdio,
            ));
        }
    };
    let stdout = match child.stdout.take() {
        Some(stdout) => stdout,
        None => {
            let _ = terminate_failed_start(&mut child);
            return Err(service_error_at(
                "STORE_SERVICE_STDOUT_UNAVAILABLE",
                ServiceLaunchStage::ProcessStdio,
            ));
        }
    };
    let stderr = match child.stderr.take() {
        Some(stderr) => stderr,
        None => {
            let _ = terminate_failed_start(&mut child);
            return Err(service_error_at(
                "STORE_SERVICE_STDERR_UNAVAILABLE",
                ServiceLaunchStage::ProcessStdio,
            ));
        }
    };
    let stdout_receiver = spawn_line_reader(stdout, 16 * 1024);
    let stderr_receiver = spawn_line_reader(stderr, 96);

    let bound = crate::desktop_paired_hub::invoke_bridge(
        &runtime,
        "authority-service-bind-process",
        json!({
            "contractVersion": 2,
            "appId": spec.app_id,
            "serviceInstanceId": service_instance_id,
            "launchId": launch_id,
            "launchNonce": launch_nonce,
            "pid": pid,
        }),
    )
    .map_err(|error| error_at_stage(map_broker_not_ready(error), ServiceLaunchStage::ProcessBind));
    let bound = match bound {
        Ok(value) => value,
        Err(error) => {
            return Err(fail_started_child_from_error(
                &mut child,
                &stderr_receiver,
                error,
                ServiceLaunchStage::ProcessBind,
            ));
        }
    };
    if !bound_response_matches(&bound, spec.app_id, &service_instance_id, pid) {
        return Err(fail_started_child(
            &mut child,
            &stderr_receiver,
            "STORE_SERVICE_BIND_REJECTED",
            ServiceLaunchStage::ProcessBind,
        ));
    }

    let bootstrap = json!({
        "protocol": 2,
        "mode": "store-authority-service",
        "appId": spec.app_id,
        "serviceInstanceId": service_instance_id,
        "launchId": launch_id,
        "launchNonce": launch_nonce,
        "launchTicket": launch_ticket,
        "brokerOrigin": broker_origin,
        "realmId": realm_id,
        "storeId": store_id,
        "expiresAt": expires_at,
        "databasePath": database_path.to_string_lossy(),
    });
    let mut bootstrap_line = serde_json::to_vec(&bootstrap).map_err(|_| {
        service_error_at(
            "STORE_SERVICE_BOOTSTRAP_INVALID",
            ServiceLaunchStage::BootstrapWrite,
        )
    })?;
    bootstrap_line.push(b'\n');
    if stdin
        .write_all(&bootstrap_line)
        .and_then(|_| stdin.flush())
        .is_err()
    {
        return Err(fail_started_child(
            &mut child,
            &stderr_receiver,
            "STORE_SERVICE_BOOTSTRAP_WRITE_FAILED",
            ServiceLaunchStage::BootstrapWrite,
        ));
    }

    let ready_line = wait_for_ready_line(&mut child, &stdout_receiver, &stderr_receiver)?;
    let ready = match validate_ready(
        &ready_line,
        spec.app_id,
        &service_instance_id,
        &store_id,
        &realm_id,
        pid,
    ) {
        Ok(value) => value,
        Err(error) => {
            return Err(fail_started_child_from_error(
                &mut child,
                &stderr_receiver,
                error,
                ServiceLaunchStage::ReadyValidate,
            ));
        }
    };
    if let Err(error) = verify_registered_service(app, &ready) {
        return Err(fail_started_child_from_error(
            &mut child,
            &stderr_receiver,
            error,
            ServiceLaunchStage::RegistrationVerify,
        ));
    }
    Ok(ManagedAuthorityService {
        child,
        stdin: Some(stdin),
        stderr: stderr_receiver,
        ready,
    })
}

#[cfg(windows)]
fn verify_registered_service(app: &AppHandle, ready: &AuthorityServiceReady) -> Result<(), Value> {
    let runtime = app.state::<crate::paired_fold_hub_runtime::PairedFoldHubRuntime>();
    let status = crate::desktop_paired_hub::invoke_bridge(
        &runtime,
        "authority-service-status",
        json!({
            "contractVersion": 2,
            "appId": ready.app_id,
            "serviceInstanceId": ready.service_instance_id,
            "pid": ready.pid,
            "origin": ready.origin,
        }),
    )
    .map_err(map_broker_not_ready)?;
    if status.get("active").and_then(Value::as_bool) != Some(true) {
        return Err(service_error("STORE_SERVICE_STATUS_REJECTED"));
    }
    Ok(())
}

#[cfg(windows)]
fn validate_ready(
    line: &str,
    app_id: &str,
    service_instance_id: &str,
    store_id: &str,
    realm_id: &str,
    pid: u32,
) -> Result<AuthorityServiceReady, Value> {
    if line.len() > 16 * 1024 {
        return Err(service_error("STORE_SERVICE_READY_INVALID"));
    }
    let value: Value = serde_json::from_str(line.trim_end())
        .map_err(|_| service_error("STORE_SERVICE_READY_INVALID"))?;
    let object = value
        .as_object()
        .ok_or_else(|| service_error("STORE_SERVICE_READY_INVALID"))?;
    let allowed = [
        "event",
        "contractVersion",
        "appId",
        "origin",
        "serviceInstanceId",
    ];
    if object.len() != allowed.len()
        || object.keys().any(|key| !allowed.contains(&key.as_str()))
        || value.get("event").and_then(Value::as_str) != Some("authority-ready")
        || value.get("contractVersion").and_then(Value::as_u64) != Some(2)
        || value.get("appId").and_then(Value::as_str) != Some(app_id)
        || value.get("serviceInstanceId").and_then(Value::as_str) != Some(service_instance_id)
    {
        return Err(service_error("STORE_SERVICE_READY_INVALID"));
    }
    let origin = exact_loopback_origin(
        value
            .get("origin")
            .and_then(Value::as_str)
            .ok_or_else(|| service_error("STORE_SERVICE_READY_INVALID"))?,
    )?;
    Ok(AuthorityServiceReady {
        app_id: app_id.to_string(),
        service_instance_id: service_instance_id.to_string(),
        origin,
        store_id: store_id.to_string(),
        realm_id: realm_id.to_string(),
        pid,
    })
}

#[cfg(windows)]
fn bound_response_matches(
    value: &Value,
    app_id: &str,
    service_instance_id: &str,
    pid: u32,
) -> bool {
    value.get("contractVersion").and_then(Value::as_u64) == Some(2)
        && value.get("bound").and_then(Value::as_bool) == Some(true)
        && value.get("appId").and_then(Value::as_str) == Some(app_id)
        && value.get("serviceInstanceId").and_then(Value::as_str) == Some(service_instance_id)
        && value.get("pid").and_then(Value::as_u64) == Some(u64::from(pid))
}

#[cfg(windows)]
fn authority_database_path(
    app: &AppHandle,
    app_id: &str,
    store_id: &str,
) -> Result<PathBuf, Value> {
    let additional = app.try_state::<crate::desktop_store_workspaces::StoreWorkspaces>()
        .is_some_and(|workspaces| workspaces.is_additional());
    let dedicated_root = if additional {
        let state = app.try_state::<std::sync::Arc<crate::clinic_storage::ActiveStorage>>()
            .ok_or_else(|| service_error("STORE_SERVICE_DATABASE_PATH_UNAVAILABLE"))?;
        Some(state.data_root().map_err(|_| service_error("STORE_SERVICE_DATABASE_PATH_UNAVAILABLE"))?)
    } else if crate::desktop_channel::VALIDATION {
        Some(app.path().app_local_data_dir().map_err(|_| service_error("STORE_SERVICE_DATABASE_PATH_UNAVAILABLE"))?)
    } else { None };
    let local = app.path().local_data_dir().map_err(|_| service_error("STORE_SERVICE_DATABASE_PATH_UNAVAILABLE"))?;
    authority_database_path_from_roots(&local, dedicated_root.as_deref(), app_id, store_id)
}

#[cfg(windows)]
fn authority_database_path_from_roots(local: &Path, dedicated_root: Option<&Path>, app_id: &str, store_id: &str) -> Result<PathBuf, Value> {
    let storage = match app_id {
        "marketing" => "Marketing",
        _ => return Err(service_error("STORE_SERVICE_UNSUPPORTED_APP")),
    };
    let store_hash = format!("{:X}", Sha256::digest(store_id.as_bytes()));
    if let Some(root) = dedicated_root {
        return Ok(root.join("authority-services").join(storage).join(store_hash).join(format!("{app_id}.sqlite")));
    }
    Ok(local
        .join("BodyConditioner")
        .join(storage)
        .join("Suite")
        .join(store_hash)
        .join(format!("{app_id}.sqlite")))
}

#[cfg(windows)]
fn windows_child_process_path(path: &Path) -> PathBuf {
    const VERBATIM_PREFIX: [u16; 4] = [b'\\' as u16, b'\\' as u16, b'?' as u16, b'\\' as u16];
    const VERBATIM_UNC_PREFIX: [u16; 8] = [
        b'\\' as u16,
        b'\\' as u16,
        b'?' as u16,
        b'\\' as u16,
        b'U' as u16,
        b'N' as u16,
        b'C' as u16,
        b'\\' as u16,
    ];
    let units: Vec<u16> = path.as_os_str().encode_wide().collect();
    if units.starts_with(&VERBATIM_UNC_PREFIX) {
        let mut normalized = vec![b'\\' as u16, b'\\' as u16];
        normalized.extend_from_slice(&units[VERBATIM_UNC_PREFIX.len()..]);
        return PathBuf::from(OsString::from_wide(&normalized));
    }
    if units.starts_with(&VERBATIM_PREFIX) {
        return PathBuf::from(OsString::from_wide(&units[VERBATIM_PREFIX.len()..]));
    }
    path.to_path_buf()
}

#[cfg(windows)]
trait ServiceProcessControl {
    fn try_wait_exited(&mut self) -> std::io::Result<bool>;
    fn write_drain(&mut self) -> std::io::Result<()>;
    fn close_stdin(&mut self);
    fn kill(&mut self) -> std::io::Result<()>;
    fn wait(&mut self) -> std::io::Result<()>;
}

#[cfg(windows)]
impl ServiceProcessControl for ManagedAuthorityService {
    fn try_wait_exited(&mut self) -> std::io::Result<bool> {
        self.child.try_wait().map(|status| status.is_some())
    }

    fn write_drain(&mut self) -> std::io::Result<()> {
        let stdin = self.stdin.as_mut().ok_or_else(|| {
            std::io::Error::new(std::io::ErrorKind::BrokenPipe, "service stdin unavailable")
        })?;
        stdin
            .write_all(b"{\"contractVersion\":2,\"command\":\"drain-and-shutdown\"}\n")
            .and_then(|_| stdin.flush())
    }

    fn close_stdin(&mut self) {
        self.stdin.take();
    }

    fn kill(&mut self) -> std::io::Result<()> {
        self.child.kill()
    }

    fn wait(&mut self) -> std::io::Result<()> {
        self.child.wait().map(|_| ())
    }
}

#[cfg(windows)]
fn stop_managed_service_slot(process: &mut Option<ManagedAuthorityService>) -> Result<(), Value> {
    stop_service_slot(process, SERVICE_STOP_TIMEOUT)
}

#[cfg(windows)]
fn observe_service_slot<P: ServiceProcessControl>(process: &mut Option<P>) -> Result<bool, Value> {
    let Some(active) = process.as_mut() else {
        return Ok(false);
    };
    match active.try_wait_exited() {
        Ok(false) => Ok(true),
        Ok(true) => {
            *process = None;
            Ok(false)
        }
        Err(_) => Err(service_error("STORE_SERVICE_STATUS_FAILED")),
    }
}

#[cfg(windows)]
fn stop_service_slot<P: ServiceProcessControl>(
    process: &mut Option<P>,
    timeout: Duration,
) -> Result<(), Value> {
    let Some(active) = process.as_mut() else {
        return Ok(());
    };
    stop_service_process(active, timeout)?;
    *process = None;
    Ok(())
}

#[cfg(windows)]
fn stop_service_process<P: ServiceProcessControl>(
    process: &mut P,
    timeout: Duration,
) -> Result<(), Value> {
    match process.try_wait_exited() {
        Ok(true) => return Ok(()),
        Ok(false) => {}
        Err(_) => {
            let forced = force_stop_service(process);
            return Err(forced
                .err()
                .unwrap_or_else(|| service_error("STORE_SERVICE_STOP_STATUS_FAILED")));
        }
    }

    let drain_failed = process.write_drain().is_err();
    process.close_stdin();
    if drain_failed {
        let forced = force_stop_service(process);
        return Err(forced
            .err()
            .unwrap_or_else(|| service_error("STORE_SERVICE_DRAIN_FAILED")));
    }

    let deadline = Instant::now() + timeout;
    loop {
        match process.try_wait_exited() {
            Ok(true) => return Ok(()),
            Ok(false) if Instant::now() < deadline => thread::sleep(Duration::from_millis(50)),
            Ok(false) => break,
            Err(_) => {
                let forced = force_stop_service(process);
                return Err(forced
                    .err()
                    .unwrap_or_else(|| service_error("STORE_SERVICE_STOP_STATUS_FAILED")));
            }
        }
    }
    force_stop_service(process)
}

#[cfg(windows)]
fn force_stop_service<P: ServiceProcessControl>(process: &mut P) -> Result<(), Value> {
    if process.kill().is_err() {
        return Err(service_error("STORE_SERVICE_STOP_KILL_FAILED"));
    }
    process
        .wait()
        .map_err(|_| service_error("STORE_SERVICE_STOP_WAIT_FAILED"))
}

#[cfg(windows)]
fn exact_broker_origin(value: &Value) -> Result<String, Value> {
    let expected = crate::desktop_channel::store_bridge_origin();
    if value.get("brokerOrigin").and_then(Value::as_str) == Some(expected.as_str()) { Ok(expected) }
    else { Err(service_error("STORE_SERVICE_BOOTSTRAP_INVALID")) }
}

#[cfg(windows)]
fn exact_loopback_origin(value: &str) -> Result<String, Value> {
    let suffix = value
        .strip_prefix("http://127.0.0.1:")
        .ok_or_else(|| service_error("STORE_SERVICE_READY_INVALID"))?;
    let port_text = suffix.strip_suffix('/').unwrap_or(suffix);
    if port_text
        .chars()
        .any(|character| matches!(character, '/' | '?' | '#' | '@'))
    {
        return Err(service_error("STORE_SERVICE_READY_INVALID"));
    }
    let port = port_text
        .parse::<u16>()
        .ok()
        .filter(|port| *port >= 1024)
        .ok_or_else(|| service_error("STORE_SERVICE_READY_INVALID"))?;
    Ok(format!("http://127.0.0.1:{port}"))
}

#[cfg(windows)]
fn strict_secret(value: &Value, field: &str) -> Result<String, Value> {
    value
        .get(field)
        .and_then(Value::as_str)
        .filter(|secret| {
            secret.len() == 64
                && secret
                    .bytes()
                    .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
        })
        .map(str::to_string)
        .ok_or_else(|| service_error("STORE_SERVICE_BOOTSTRAP_INVALID"))
}

#[cfg(windows)]
fn strict_text(value: &Value, field: &str, maximum: usize) -> Result<String, Value> {
    value
        .get(field)
        .and_then(Value::as_str)
        .filter(|text| {
            !text.is_empty() && text.len() <= maximum && !text.chars().any(char::is_control)
        })
        .map(str::to_string)
        .ok_or_else(|| service_error("STORE_SERVICE_BOOTSTRAP_INVALID"))
}

#[cfg(windows)]
fn random_hex(size: usize) -> Result<String, Value> {
    let mut bytes = vec![0_u8; size];
    fill_random(&mut bytes).map_err(|_| service_error("STORE_SERVICE_RANDOM_FAILED"))?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

#[cfg(windows)]
fn map_broker_not_ready(error: Value) -> Value {
    match error.get("code").and_then(Value::as_str) {
        Some("UNKNOWN_COMMAND") | Some("DESKTOP_BRIDGE_UNSUPPORTED_ACTION") => {
            service_error("STORE_SERVICE_BROKER_NOT_READY")
        }
        _ => error,
    }
}

#[cfg(windows)]
fn spawn_line_reader<R>(reader: R, maximum: u64) -> mpsc::Receiver<std::io::Result<String>>
where
    R: Read + Send + 'static,
{
    let (sender, receiver) = mpsc::sync_channel(1);
    thread::spawn(move || {
        let mut bytes = Vec::new();
        let result = BufReader::new(reader)
            .take(maximum + 1)
            .read_until(b'\n', &mut bytes)
            .map(|count| {
                if count == 0 || bytes.len() > maximum as usize {
                    String::new()
                } else {
                    String::from_utf8(bytes).unwrap_or_default()
                }
            });
        let _ = sender.send(result);
    });
    receiver
}

#[cfg(windows)]
fn wait_for_ready_line(
    child: &mut Child,
    stdout: &mpsc::Receiver<std::io::Result<String>>,
    stderr: &mpsc::Receiver<std::io::Result<String>>,
) -> Result<String, Value> {
    let deadline = Instant::now() + SERVICE_READY_TIMEOUT;
    loop {
        if let Ok(result) = stdout.try_recv() {
            return result
                .map_err(|_| {
                    fail_started_child(
                        child,
                        stderr,
                        "STORE_SERVICE_READY_READ_FAILED",
                        ServiceLaunchStage::ReadyWait,
                    )
                })
                .and_then(|line| {
                    if line.is_empty() {
                        Err(fail_started_child(
                            child,
                            stderr,
                            "STORE_SERVICE_READY_INVALID",
                            ServiceLaunchStage::ReadyWait,
                        ))
                    } else {
                        Ok(line)
                    }
                });
        }
        if let Some(child_code) = receive_child_code(stderr, Duration::ZERO) {
            let exit_code = terminate_failed_start(child);
            return Err(service_process_error(
                "STORE_SERVICE_CHILD_REPORTED_ERROR",
                ServiceLaunchStage::ReadyWait,
                Some(child_code),
                exit_code,
            ));
        }
        match child.try_wait() {
            Ok(Some(status)) => {
                return Err(service_process_error(
                    "STORE_SERVICE_EXITED",
                    ServiceLaunchStage::ReadyWait,
                    receive_child_code(stderr, Duration::from_millis(100)),
                    status.code(),
                ));
            }
            Ok(None) => {}
            Err(_) => {
                return Err(fail_started_child(
                    child,
                    stderr,
                    "STORE_SERVICE_STATUS_FAILED",
                    ServiceLaunchStage::ReadyWait,
                ));
            }
        }
        if Instant::now() >= deadline {
            return Err(fail_started_child(
                child,
                stderr,
                "STORE_SERVICE_READY_TIMEOUT",
                ServiceLaunchStage::ReadyWait,
            ));
        }
        thread::sleep(Duration::from_millis(20));
    }
}

#[cfg(windows)]
fn fail_started_child_from_error(
    child: &mut Child,
    stderr: &mpsc::Receiver<std::io::Result<String>>,
    error: Value,
    stage: ServiceLaunchStage,
) -> Value {
    let code = public_error_code(&error).unwrap_or("STORE_SERVICE_START_FAILED");
    fail_started_child(child, stderr, code, stage)
}

#[cfg(windows)]
fn fail_started_child(
    child: &mut Child,
    stderr: &mpsc::Receiver<std::io::Result<String>>,
    code: &str,
    stage: ServiceLaunchStage,
) -> Value {
    let exit_code = terminate_failed_start(child);
    service_process_error(
        code,
        stage,
        receive_child_code(stderr, Duration::from_millis(100)),
        exit_code,
    )
}

#[cfg(windows)]
fn terminate_failed_start(child: &mut Child) -> Option<i32> {
    match child.try_wait() {
        Ok(Some(status)) => return status.code(),
        Ok(None) | Err(_) => {}
    }
    if child.kill().is_err() {
        return child
            .try_wait()
            .ok()
            .flatten()
            .and_then(|status| status.code());
    }
    child.wait().ok().and_then(|status| status.code())
}

#[cfg(windows)]
fn receive_child_code(
    receiver: &mpsc::Receiver<std::io::Result<String>>,
    timeout: Duration,
) -> Option<String> {
    let result = if timeout.is_zero() {
        receiver.try_recv().ok()
    } else {
        receiver.recv_timeout(timeout).ok()
    }?;
    sanitize_child_code(result.ok()?.trim())
}

#[cfg(windows)]
fn sanitize_child_code(value: &str) -> Option<String> {
    matches!(
        value,
        "STORE_SERVICE_APP_UNSUPPORTED"
            | "STORE_SERVICE_BINDING_CHANGED"
            | "STORE_SERVICE_BINDING_INVALID"
            | "STORE_SERVICE_BOOTSTRAP_EXPIRED"
            | "STORE_SERVICE_BOOTSTRAP_INVALID"
            | "STORE_SERVICE_BOOTSTRAP_MISSING"
            | "STORE_SERVICE_BOOTSTRAP_TIMEOUT"
            | "STORE_SERVICE_BOOTSTRAP_TOO_LARGE"
            | "STORE_SERVICE_BROKER_CONFIG_INVALID"
            | "STORE_SERVICE_BROKER_RESPONSE_INVALID"
            | "STORE_SERVICE_BROKER_RESPONSE_TOO_LARGE"
            | "STORE_SERVICE_BROKER_UNAVAILABLE"
            | "STORE_SERVICE_CLIENT_CLOSED"
            | "STORE_SERVICE_COMMAND_INVALID"
            | "STORE_SERVICE_CONTRACT_MISMATCH"
            | "STORE_SERVICE_CREDENTIAL_INVALID"
            | "STORE_SERVICE_DATABASE_PATH_INVALID"
            | "STORE_SERVICE_INSTANCE_INVALID"
            | "STORE_SERVICE_LAUNCH_CONSUMED"
            | "STORE_SERVICE_LAUNCH_EXPIRED"
            | "STORE_SERVICE_LAUNCH_INVALID"
            | "STORE_SERVICE_LAUNCH_NONCE_INVALID"
            | "STORE_SERVICE_LAUNCH_TICKET_INVALID"
            | "STORE_SERVICE_NOT_REGISTERED"
            | "STORE_SERVICE_ORIGIN_INVALID"
            | "STORE_SERVICE_PROCESS_INVALID"
            | "STORE_SERVICE_PROJECTION_INVALID"
            | "STORE_SERVICE_PROTOCOL_UNSUPPORTED"
            | "STORE_SERVICE_REGISTER_REJECTED"
            | "STORE_SERVICE_REGISTRATION_MISMATCH"
            | "STORE_SERVICE_START_FAILED"
            | "STORE_SERVICE_STDIN_FAILED"
            | "STORE_SERVICE_UI_SESSION_INVALID"
            | "STORE_SERVICE_UI_SESSION_UNAVAILABLE"
            | "STORE_SERVICE_UNAUTHORIZED"
    )
    .then(|| value.to_string())
}

#[cfg(windows)]
fn public_error_code(value: &Value) -> Option<&str> {
    let code = value.get("code").and_then(Value::as_str)?;
    matches!(
        code,
        "STORE_SERVICE_BIND_REJECTED"
            | "STORE_SERVICE_BOOTSTRAP_INVALID"
            | "STORE_SERVICE_BOOTSTRAP_WRITE_FAILED"
            | "STORE_SERVICE_BROKER_NOT_READY"
            | "STORE_SERVICE_BUNDLE_INVALID"
            | "STORE_SERVICE_CHILD_REPORTED_ERROR"
            | "STORE_SERVICE_DATABASE_PATH_UNAVAILABLE"
            | "STORE_SERVICE_DRAIN_FAILED"
            | "STORE_SERVICE_EXITED"
            | "STORE_SERVICE_NOT_READY"
            | "STORE_SERVICE_RANDOM_FAILED"
            | "STORE_SERVICE_READY_INVALID"
            | "STORE_SERVICE_READY_READ_FAILED"
            | "STORE_SERVICE_READY_TIMEOUT"
            | "STORE_SERVICE_SHUTTING_DOWN"
            | "STORE_SERVICE_START_FAILED"
            | "STORE_SERVICE_STATE_UNAVAILABLE"
            | "STORE_SERVICE_STATUS_FAILED"
            | "STORE_SERVICE_STATUS_REJECTED"
            | "STORE_SERVICE_STDERR_UNAVAILABLE"
            | "STORE_SERVICE_STDIN_UNAVAILABLE"
            | "STORE_SERVICE_STDOUT_UNAVAILABLE"
            | "STORE_SERVICE_STOP_KILL_FAILED"
            | "STORE_SERVICE_STOP_STATUS_FAILED"
            | "STORE_SERVICE_STOP_WAIT_FAILED"
            | "STORE_SERVICE_UNSUPPORTED_APP"
            | "DESKTOP_ADDON_BIND_FAILED"
            | "DESKTOP_ADDON_BOOTSTRAP_FAILED"
            | "DESKTOP_ADDON_BOOTSTRAP_INVALID"
            | "DESKTOP_ADDON_BROKER_INVALID"
            | "DESKTOP_ADDON_BUNDLE_INVALID"
            | "DESKTOP_ADDON_BUNDLE_UNAVAILABLE"
            | "DESKTOP_ADDON_LAUNCH_FAILED"
            | "DESKTOP_ADDON_NOT_INSTALLED"
            | "DESKTOP_ADDON_PATH_REJECTED"
            | "DESKTOP_ADDON_PROCESS_STATUS_FAILED"
            | "DESKTOP_ADDON_RANDOM_FAILED"
            | "DESKTOP_ADDON_STATE_FAILED"
            | "DESKTOP_ADDON_STDIN_UNAVAILABLE"
            | "DESKTOP_ADDON_STDIN_WRITE_FAILED"
            | "DESKTOP_ADDON_UNSUPPORTED_APP"
            | "DESKTOP_BRIDGE_AUTH_FAILED"
            | "DESKTOP_BRIDGE_INVALID_REQUEST"
            | "DESKTOP_BRIDGE_INVALID_RESPONSE"
            | "DESKTOP_BRIDGE_ORDER_FAILED"
            | "DESKTOP_BRIDGE_READ_FAILED"
            | "DESKTOP_BRIDGE_REDIRECT_REJECTED"
            | "DESKTOP_BRIDGE_REQUEST_FAILED"
            | "DESKTOP_BRIDGE_REQUEST_TOO_LARGE"
            | "DESKTOP_BRIDGE_RESPONSE_TOO_LARGE"
            | "DESKTOP_BRIDGE_SERIALIZATION_FAILED"
            | "DESKTOP_BRIDGE_TOKEN_UNAVAILABLE"
            | "DESKTOP_BRIDGE_UNAVAILABLE"
            | "DESKTOP_BRIDGE_WRITE_FAILED"
    )
    .then_some(code)
}

#[cfg(windows)]
fn error_at_stage(error: Value, stage: ServiceLaunchStage) -> Value {
    let code = public_error_code(&error).unwrap_or("STORE_SERVICE_START_FAILED");
    service_error_at(code, stage)
}

#[cfg(windows)]
fn service_error_at(code: &str, stage: ServiceLaunchStage) -> Value {
    service_process_error(code, stage, None, None)
}

#[cfg(windows)]
fn service_process_error(
    code: &str,
    stage: ServiceLaunchStage,
    child_code: Option<String>,
    exit_code: Option<i32>,
) -> Value {
    let mut value = service_error(code);
    let object = value
        .as_object_mut()
        .expect("service errors are always JSON objects");
    object.insert("stage".into(), Value::String(stage.as_str().to_string()));
    if let Some(child_code) = child_code.and_then(|code| sanitize_child_code(&code)) {
        object.insert("childCode".into(), Value::String(child_code));
    }
    if let Some(exit_code) = exit_code {
        object.insert("exitCode".into(), json!(exit_code));
    }
    value
}

fn service_error(code: &str) -> Value {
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
    fn workspace_database_paths_keep_the_default_and_isolate_additional_profiles() {
        let local = Path::new("C:/synthetic-local");
        let first = Path::new("E:/synthetic-workspace-one/data");
        let second = Path::new("E:/synthetic-workspace-two/data");
        let legacy = authority_database_path_from_roots(local, None, "marketing", "STORE-DEFAULT").unwrap();
        assert!(legacy.starts_with(local.join("BodyConditioner/Marketing/Suite")));
        let a = authority_database_path_from_roots(local, Some(first), "marketing", "STORE-DEFAULT").unwrap();
        let b = authority_database_path_from_roots(local, Some(second), "marketing", "STORE-DEFAULT").unwrap();
        assert!(a.starts_with(first.join("authority-services/Marketing")));
        assert!(b.starts_with(second.join("authority-services/Marketing")));
        assert_ne!(a, b); assert_ne!(a, legacy); assert_ne!(b, legacy);
        assert!(authority_database_path_from_roots(local, Some(first), "unknown", "STORE-DEFAULT").is_err());
    }

    #[test]
    fn workspace_cancelled_exit_allows_closed_services_to_start_again_without_starting_them() {
        let runtime = DesktopAuthorityServicesRuntime::new();
        runtime.shutdown_all().unwrap();
        assert!(runtime.lock_services_for_start().is_err());
        runtime.resume_after_cancelled_exit();
        assert!(runtime.lock_services_for_start().unwrap().is_empty());
        assert!(runtime.keeps_host_alive());
    }

    #[derive(Default)]
    struct FakeServiceProcess {
        exited: bool,
        status_error: bool,
        drain_error: bool,
        kill_error: bool,
        wait_error: bool,
        drain_attempted: bool,
        kill_attempted: bool,
        wait_attempted: bool,
        calls: Vec<&'static str>,
    }

    impl ServiceProcessControl for FakeServiceProcess {
        fn try_wait_exited(&mut self) -> std::io::Result<bool> {
            self.calls.push("status");
            if self.status_error {
                Err(std::io::Error::other("status fault"))
            } else {
                Ok(self.exited)
            }
        }

        fn write_drain(&mut self) -> std::io::Result<()> {
            self.calls.push("drain");
            self.drain_attempted = true;
            if self.drain_error {
                Err(std::io::Error::new(
                    std::io::ErrorKind::BrokenPipe,
                    "drain fault",
                ))
            } else {
                Ok(())
            }
        }

        fn close_stdin(&mut self) {
            self.calls.push("close-stdin");
        }

        fn kill(&mut self) -> std::io::Result<()> {
            self.calls.push("kill");
            self.kill_attempted = true;
            if self.kill_error {
                Err(std::io::Error::other("kill fault"))
            } else {
                self.exited = true;
                Ok(())
            }
        }

        fn wait(&mut self) -> std::io::Result<()> {
            self.calls.push("wait");
            self.wait_attempted = true;
            if self.wait_error {
                Err(std::io::Error::other("wait fault"))
            } else {
                self.exited = true;
                Ok(())
            }
        }
    }

    #[test]
    fn broker_ticket_cannot_target_the_other_installation_channel() {
        let exact = crate::desktop_channel::store_bridge_origin();
        assert_eq!(exact_broker_origin(&json!({"brokerOrigin":exact})).unwrap(), exact);
        let foreign = if crate::desktop_channel::VALIDATION { "http://127.0.0.1:43184" } else { "http://127.0.0.1:43284" };
        for origin in [foreign, "http://localhost:43184", "http://127.0.0.1:43184/path", "https://127.0.0.1:43184"] {
            assert_eq!(exact_broker_origin(&json!({"brokerOrigin":origin})).unwrap_err()["code"], "STORE_SERVICE_BOOTSTRAP_INVALID");
        }
    }

    #[test]
    fn ready_contract_accepts_only_exact_loopback_and_public_fields() {
        let valid = json!({
            "event": "authority-ready",
            "contractVersion": 2,
            "appId": "marketing",
            "origin": "http://127.0.0.1:49152",
            "serviceInstanceId": "marketing-instance",
        });
        let ready = validate_ready(
            &valid.to_string(),
            "marketing",
            "marketing-instance",
            "STORE-1",
            "demo-paired-fold",
            123,
        )
        .unwrap();
        assert_eq!(ready.origin, "http://127.0.0.1:49152");
        let mut invalid = valid.clone();
        invalid["serviceCredential"] = Value::String("a".repeat(64));
        assert!(validate_ready(
            &invalid.to_string(),
            "marketing",
            "marketing-instance",
            "STORE-1",
            "demo-paired-fold",
            123,
        )
        .is_err());
        assert!(exact_loopback_origin("http://0.0.0.0:49152").is_err());
        assert!(exact_loopback_origin("http://127.0.0.1:80").is_err());
    }

    #[test]
    fn verified_windows_paths_are_normalized_only_for_child_process_arguments() {
        assert_eq!(
            windows_child_process_path(Path::new(
                r"\\?\C:\Program Files\BodyConditioner\entry.mjs"
            )),
            PathBuf::from(r"C:\Program Files\BodyConditioner\entry.mjs")
        );
        assert_eq!(
            windows_child_process_path(Path::new(r"\\?\UNC\server\share\entry.mjs")),
            PathBuf::from(r"\\server\share\entry.mjs")
        );
        assert_eq!(
            windows_child_process_path(Path::new(r"C:\BodyConditioner\entry.mjs")),
            PathBuf::from(r"C:\BodyConditioner\entry.mjs")
        );
    }

    #[test]
    fn retired_authority_runtime_has_no_service_slots_or_lifetime_hold() {
        let runtime = DesktopAuthorityServicesRuntime::new();
        assert!(runtime.services.lock().unwrap().is_empty());
        assert!(runtime.keeps_host_alive());
        runtime.shutdown_all().unwrap();
        assert!(!runtime.keeps_host_alive());
    }

    #[test]
    fn unsupported_v2_broker_maps_to_stable_not_ready_code() {
        let mapped = map_broker_not_ready(json!({ "code": "UNKNOWN_COMMAND" }));
        assert_eq!(mapped["code"], "STORE_SERVICE_BROKER_NOT_READY");
    }

    #[test]
    fn child_diagnostics_keep_only_public_codes_stage_and_exit_status() {
        assert_eq!(
            sanitize_child_code("STORE_SERVICE_BOOTSTRAP_EXPIRED"),
            Some("STORE_SERVICE_BOOTSTRAP_EXPIRED".to_string())
        );
        assert_eq!(sanitize_child_code("secret=abcdef"), None);
        assert_eq!(sanitize_child_code("STORE_SERVICE_bad"), None);
        assert_eq!(sanitize_child_code("STORE_SERVICE_SECRET_VALUE"), None);

        let error = service_process_error(
            "STORE_SERVICE_EXITED",
            ServiceLaunchStage::ReadyWait,
            Some("STORE_SERVICE_BOOTSTRAP_EXPIRED".to_string()),
            Some(1),
        );
        assert_eq!(error["stage"], "ready-wait");
        assert_eq!(error["childCode"], "STORE_SERVICE_BOOTSTRAP_EXPIRED");
        assert_eq!(error["exitCode"], 1);
        assert!(!error.to_string().contains("abcdef"));
    }

    #[test]
    fn parent_diagnostics_accept_only_the_exact_public_code_list() {
        assert_eq!(
            public_error_code(&json!({ "code": "DESKTOP_BRIDGE_UNAVAILABLE" })),
            Some("DESKTOP_BRIDGE_UNAVAILABLE")
        );
        assert_eq!(
            public_error_code(&json!({ "code": "STORE_SERVICE_SECRET_VALUE" })),
            None
        );
        assert_eq!(
            public_error_code(&json!({ "code": "DESKTOP_ADDON_PRIVATE_VALUE" })),
            None
        );
        let fallback = error_at_stage(
            json!({ "code": "STORE_SERVICE_SECRET_VALUE" }),
            ServiceLaunchStage::ProcessBind,
        );
        assert_eq!(fallback["code"], "STORE_SERVICE_START_FAILED");
        assert_eq!(fallback["stage"], "process-bind");
    }

    #[test]
    fn fast_child_exit_keeps_the_allowlisted_stderr_code() {
        for attempt in 0..64 {
            let mut child = Command::new("cmd.exe")
                .args([
                    "/D",
                    "/C",
                    "echo STORE_SERVICE_REGISTER_REJECTED 1>&2 & exit /b 1",
                ])
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .expect("diagnostic child");
            let stdout = spawn_line_reader(child.stdout.take().expect("stdout"), 16 * 1024);
            let stderr = spawn_line_reader(child.stderr.take().expect("stderr"), 96);
            let error = wait_for_ready_line(&mut child, &stdout, &stderr).unwrap_err();
            assert_eq!(
                error.get("childCode").and_then(Value::as_str),
                Some("STORE_SERVICE_REGISTER_REJECTED"),
                "lost stderr code on fast child attempt {attempt}: {error}"
            );
            assert_eq!(error.get("exitCode").and_then(Value::as_i64), Some(1));
        }
    }

    #[test]
    fn bind_response_must_echo_the_exact_process_identity() {
        let valid = json!({
            "contractVersion": 2,
            "bound": true,
            "appId": "marketing",
            "serviceInstanceId": "marketing-instance",
            "pid": 4321,
        });
        assert!(bound_response_matches(
            &valid,
            "marketing",
            "marketing-instance",
            4321,
        ));
        let mut wrong_pid = valid.clone();
        wrong_pid["pid"] = json!(4322);
        assert!(!bound_response_matches(
            &wrong_pid,
            "marketing",
            "marketing-instance",
            4321,
        ));
    }

    #[test]
    fn shutdown_fence_is_rechecked_after_the_start_precheck() {
        let runtime = DesktopAuthorityServicesRuntime::new();
        let result = runtime.lock_services_for_start_after_precheck(|| {
            runtime.shutdown_requested.store(true, Ordering::Release);
        });
        let error = match result {
            Err(error) => error,
            Ok(_) => panic!("shutdown fence allowed a new service start"),
        };
        assert_eq!(error["code"], "STORE_SERVICE_SHUTTING_DOWN");
    }

    #[test]
    fn drain_and_forced_stop_faults_never_report_success() {
        let mut drain_fault = FakeServiceProcess {
            drain_error: true,
            ..Default::default()
        };
        let drain_error = stop_service_process(&mut drain_fault, Duration::ZERO).unwrap_err();
        assert_eq!(drain_error["code"], "STORE_SERVICE_DRAIN_FAILED");
        assert!(
            drain_fault.drain_attempted && drain_fault.kill_attempted && drain_fault.wait_attempted
        );

        let mut kill_fault = FakeServiceProcess {
            kill_error: true,
            ..Default::default()
        };
        let kill_error = stop_service_process(&mut kill_fault, Duration::ZERO).unwrap_err();
        assert_eq!(kill_error["code"], "STORE_SERVICE_STOP_KILL_FAILED");
        assert!(!kill_fault.wait_attempted);
        assert_eq!(
            kill_fault.calls,
            ["status", "drain", "close-stdin", "status", "kill"]
        );

        let mut wait_fault = FakeServiceProcess {
            wait_error: true,
            ..Default::default()
        };
        let wait_error = stop_service_process(&mut wait_fault, Duration::ZERO).unwrap_err();
        assert_eq!(wait_error["code"], "STORE_SERVICE_STOP_WAIT_FAILED");
        assert_eq!(
            wait_fault.calls,
            ["status", "drain", "close-stdin", "status", "kill", "wait"]
        );
    }

    #[test]
    fn uncertain_child_handle_stays_in_its_slot_and_blocks_replacement() {
        let mut slot = Some(FakeServiceProcess {
            kill_error: true,
            ..Default::default()
        });
        let error = stop_service_slot(&mut slot, Duration::ZERO).unwrap_err();
        assert_eq!(error["code"], "STORE_SERVICE_STOP_KILL_FAILED");
        assert!(
            slot.is_some(),
            "unknown child must keep the single-writer slot"
        );
        assert_eq!(
            slot.as_ref().expect("child slot").calls,
            ["status", "drain", "close-stdin", "status", "kill"]
        );
    }

    #[test]
    fn status_error_keeps_the_child_handle_in_its_single_writer_slot() {
        let mut slot = Some(FakeServiceProcess {
            status_error: true,
            ..Default::default()
        });
        let error = observe_service_slot(&mut slot).unwrap_err();
        assert_eq!(error["code"], "STORE_SERVICE_STATUS_FAILED");
        assert!(
            slot.is_some(),
            "status faults must not create an empty slot"
        );
    }
}
