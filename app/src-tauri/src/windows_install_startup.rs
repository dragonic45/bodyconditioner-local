//! Observation of one helper-launched app. It never grants installation or login authority.
use crate::embedded_client_formats::{EmbeddedClientFormats, Formats};
use crate::windows_install_helper::{
    self as helper, Input, InstallHelperError, InstallPlan, LockedPath, ParentIdentity,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    os::windows::{io::AsRawHandle, process::CommandExt},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{mpsc::Receiver, Mutex},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, WebviewWindow};
use windows::Win32::System::Threading::GetCurrentProcess;
const FLAG: &str = "--bc-install-startup-observe-v1";
const SCHEMA: &str = "BC-WINDOWS-INSTALL-STARTUP-1";
const TIMEOUT: Duration = Duration::from_secs(120);
fn error(code: &'static str) -> InstallHelperError {
    InstallHelperError(code)
}
fn failure(code: &str) -> Value {
    json!({"code":code})
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Bindings {
    profile: PathBuf,
    data_root: PathBuf,
    client_formats: Formats,
    runtime_formats: Value,
    realm_id: String,
    device_id: String,
}
fn formats_valid(value: &Value) -> bool {
    let keys = [
        "deviceSync",
        "customerWorkspace",
        "localHub",
        "security",
        "workroom",
        "benefit",
        "audio",
    ];
    value.as_object().is_some_and(|o| {
        o.len() == 7
            && keys.iter().all(|k| {
                o.get(*k)
                    .and_then(Value::as_u64)
                    .is_some_and(|n| n > 0 && n <= 9_007_199_254_740_991)
            })
    })
}
impl Bindings {
    fn valid(&self) -> bool {
        self.profile.is_absolute()
            && self.data_root.is_absolute()
            && self.profile == self.data_root
            && !self.realm_id.is_empty()
            && !self.device_id.is_empty()
            && self.realm_id.len() <= 256
            && self.device_id.len() <= 256
            && self.client_formats.clinic_database > 0
            && formats_valid(&self.runtime_formats)
            && self.runtime_formats["deviceSync"].as_u64() == Some(self.client_formats.device_sync)
            && self.runtime_formats["customerWorkspace"].as_u64()
                == Some(self.client_formats.customer_workspace)
    }
}
pub(crate) fn bindings(
    app: &AppHandle,
    prepared: &Value,
    request: &Value,
) -> Result<Bindings, Value> {
    let storage = app.state::<std::sync::Arc<crate::clinic_storage::ActiveStorage>>();
    let status = storage.status(true);
    if status["ready"] != true
        || status["restartRequired"] != false
        || !status["migrationError"].is_null()
        || status["pendingMigration"] != false
    {
        return Err(failure("INSTALL_STARTUP_STORAGE_UNAVAILABLE"));
    }
    let value = Bindings {
        profile: storage.profile_for_boot(),
        data_root: storage
            .data_root()
            .map_err(|_| failure("INSTALL_STARTUP_STORAGE_UNAVAILABLE"))?,
        client_formats: app
            .state::<EmbeddedClientFormats>()
            .formats
            .ok_or_else(|| failure("INSTALL_STARTUP_FORMATS_UNAVAILABLE"))?,
        runtime_formats: prepared["runtimeFormats"].clone(),
        realm_id: request["expected"]["realmId"].as_str().unwrap_or("").into(),
        device_id: request["expected"]["deviceId"]
            .as_str()
            .unwrap_or("")
            .into(),
    };
    if !value.valid() {
        return Err(failure("INSTALL_STARTUP_BINDING_INVALID"));
    }
    Ok(value)
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    schema: String,
    nonce: String,
    parent: ParentIdentity,
    image: PathBuf,
    plan: InstallPlan,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Ready {
    schema: String,
    nonce: String,
    preparation_id: String,
    job_id: String,
    operation_id: String,
    evidence_hash: String,
    pid: u32,
    created: u64,
}
fn ready_matches(ready: &Ready, envelope: &Envelope, pid: u32, created: u64) -> bool {
    ready.schema == SCHEMA
        && ready.nonce == envelope.nonce
        && ready.pid == pid
        && ready.created == created
        && ready.preparation_id == envelope.plan.preparation_id
        && ready.job_id == envelope.plan.job_id
        && ready.operation_id == envelope.plan.operation_id
        && ready.evidence_hash == envelope.plan.evidence_hash
}
pub(crate) struct Restart {
    child: Child,
    input: Option<ChildStdin>,
    output: Receiver<Input>,
    envelope: Envelope,
    created: u64,
}
pub(crate) fn restart(
    plan: &InstallPlan,
    image: &Path,
    root: &Path,
) -> Result<Restart, InstallHelperError> {
    if !plan.startup.as_ref().is_some_and(Bindings::valid) {
        return Err(error("INSTALL_STARTUP_BINDING_INVALID"));
    }
    let mut random = [0u8; 32];
    getrandom::fill(&mut random).map_err(|_| error("INSTALL_RANDOM_UNAVAILABLE"))?;
    let envelope = Envelope {
        schema: SCHEMA.into(),
        nonce: random.iter().map(|n| format!("{n:02x}")).collect(),
        parent: ParentIdentity {
            pid: std::process::id(),
            created: helper::creation(unsafe { GetCurrentProcess() })?,
            image: std::env::current_exe()
                .map_err(|_| error("INSTALL_STARTUP_IDENTITY_INVALID"))?,
        },
        image: image.into(),
        plan: plan.clone(),
    };
    let mut child = Command::new(image)
        .arg(FLAG)
        .current_dir(root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .creation_flags(0x08000000)
        .spawn()
        .map_err(|_| error("INSTALL_RESTART_FAILED"))?;
    let handle = windows::Win32::Foundation::HANDLE(child.as_raw_handle());
    let created = helper::creation(handle)
        .ok()
        .filter(|_| helper::image(handle).ok().as_deref() == Some(image))
        .unwrap_or(0);
    let input = child.stdin.take();
    let output = helper::lines(
        child
            .stdout
            .take()
            .ok_or(error("INSTALL_STARTUP_PIPE_LOST"))?,
        4096,
    );
    Ok(Restart {
        child,
        input,
        output,
        envelope,
        created,
    })
}
impl Restart {
    pub(crate) fn observe(&mut self) -> Result<(), InstallHelperError> {
        if self.created == 0 {
            return Err(error("INSTALL_STARTUP_IDENTITY_INVALID"));
        }
        helper::send(
            self.input
                .as_mut()
                .ok_or(error("INSTALL_STARTUP_PIPE_LOST"))?,
            &self.envelope,
        )?;
        let deadline = Instant::now() + TIMEOUT;
        loop {
            if !matches!(self.child.try_wait(), Ok(None)) {
                return Err(error("INSTALL_STARTUP_PROCESS_EXITED"));
            }
            match self.output.recv_timeout(Duration::from_millis(100)) {
                Ok(Input::Line(line)) => {
                    let ready: Ready = serde_json::from_slice(&line)
                        .map_err(|_| error("INSTALL_STARTUP_RESPONSE_INVALID"))?;
                    if !ready_matches(&ready, &self.envelope, self.child.id(), self.created)
                        || !matches!(self.child.try_wait(), Ok(None))
                    {
                        return Err(error("INSTALL_STARTUP_RESPONSE_INVALID"));
                    }
                    return Ok(());
                }
                Ok(Input::Lost) | Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                    return Err(error("INSTALL_STARTUP_PIPE_LOST"))
                }
                Err(_) if Instant::now() >= deadline => {
                    return Err(error("INSTALL_STARTUP_TIMEOUT"))
                }
                Err(_) => {}
            }
        }
    }
}
// Child is never killed, including on timeout. Dropping closes only our pipes.
struct Pending {
    envelope: Envelope,
    started: Instant,
    request_id: String,
    _files: Vec<LockedPath>,
}
pub(crate) struct Startup {
    pending: Mutex<Option<Pending>>,
    setup: std::sync::atomic::AtomicBool,
}
impl Startup {
    pub(crate) fn observe(identifier: &str) -> Self {
        let state = Self {
            pending: Mutex::new(None),
            setup: std::sync::atomic::AtomicBool::new(false),
        };
        let args: Vec<_> = std::env::args_os().skip(1).collect();
        // Ordinary startup does not read stdin or wait.
        if identifier != "kr.co.bodyconditioner.charting.demo" || args.len() != 1 || args[0] != FLAG
        {
            return state;
        }
        let pending = (|| -> Result<Pending, InstallHelperError> {
            let receiver = helper::lines(std::io::stdin(), 8 * 1024 * 1024);
            let line = match receiver.recv_timeout(Duration::from_secs(10)) {
                Ok(Input::Line(line)) => line,
                _ => return Err(error("INSTALL_STARTUP_PIPE_LOST")),
            };
            let envelope: Envelope = serde_json::from_slice(&line)
                .map_err(|_| error("INSTALL_STARTUP_RESPONSE_INVALID"))?;
            if envelope.schema != SCHEMA
                || envelope.nonce.len() != 64
                || !envelope
                    .nonce
                    .bytes()
                    .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
            {
                return Err(error("INSTALL_STARTUP_RESPONSE_INVALID"));
            }
            helper::validate(&envelope.plan)?;
            if !envelope.plan.startup.as_ref().is_some_and(Bindings::valid)
                || envelope.parent.image
                    != envelope.plan.work_directory.join("bc-update-helper.exe")
                || std::env::current_exe().ok().as_ref() != Some(&envelope.image)
                || envelope.image.file_name().and_then(|s| s.to_str())
                    != Some("bodyconditioner-charting-demo.exe")
            {
                return Err(error("INSTALL_STARTUP_IDENTITY_INVALID"));
            }
            let _parent = helper::parent_handle(&envelope.parent)?;
            let files = helper::verify_installed(
                envelope
                    .image
                    .parent()
                    .ok_or(error("INSTALL_STARTUP_IDENTITY_INVALID"))?,
                &envelope.plan.installed_files,
            )?;
            if !envelope
                .plan
                .installed_files
                .iter()
                .any(|f| f.path == "bodyconditioner-charting-demo.exe")
            {
                return Err(error("INSTALL_STARTUP_IDENTITY_INVALID"));
            }
            let request_id = format!("startup_{}", &envelope.nonce[..32]);
            Ok(Pending {
                envelope,
                started: Instant::now(),
                request_id,
                _files: files,
            })
        })();
        if let Ok(pending) = pending {
            *state.pending.lock().unwrap() = Some(pending);
        }
        state
    }
    pub(crate) fn setup_complete(&self, app: &AppHandle) {
        self.setup.store(true, std::sync::atomic::Ordering::Release);
        if self.pending.lock().is_ok_and(|s| s.is_some()) {
            let app = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(TIMEOUT);
                if let Ok(mut slot) = app.state::<Startup>().pending.lock() {
                    slot.take();
                }
            });
        }
    }
}
fn allowed(app: &AppHandle, window: &WebviewWindow) -> bool {
    app.config().identifier == "kr.co.bodyconditioner.charting.demo" && window.label() == "main"
}
#[tauri::command]
pub(crate) fn windows_install_startup_probe(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<Value, Value> {
    if !allowed(&app, &window) {
        return Err(failure("INSTALL_STARTUP_WINDOW_REQUIRED"));
    }
    let state = app.state::<Startup>();
    let mut slot = state
        .pending
        .lock()
        .map_err(|_| failure("INSTALL_STARTUP_UNAVAILABLE"))?;
    if slot
        .as_ref()
        .is_some_and(|p| p.started.elapsed() >= TIMEOUT)
    {
        slot.take();
    }
    Ok(match slot.as_ref() {
        Some(p) => json!({"active":true,"requestId":p.request_id}),
        None => json!({"active":false}),
    })
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Response {
    request_id: String,
    clinic_database_version: Option<u64>,
}
fn compatible(binding: &Bindings, embedded: Option<Formats>, db: Option<u64>, hub: &Value) -> bool {
    embedded == Some(binding.client_formats)
        && db == Some(binding.client_formats.clinic_database)
        && hub.as_object().is_some_and(|o| o.len() == 4)
        && hub["schema"] == "BC-WINDOWS-STARTUP-HUB-1"
        && hub["realmId"] == binding.realm_id
        && hub["deviceId"] == binding.device_id
        && hub["runtimeFormats"] == binding.runtime_formats
        && formats_valid(&hub["runtimeFormats"])
}
#[tauri::command]
pub(crate) async fn windows_install_startup_respond(
    app: AppHandle,
    window: WebviewWindow,
    payload: Response,
) -> Result<Value, Value> {
    if !allowed(&app, &window) {
        return Err(failure("INSTALL_STARTUP_WINDOW_REQUIRED"));
    }
    tauri::async_runtime::spawn_blocking(move || respond(&app, payload))
        .await
        .map_err(|_| failure("INSTALL_STARTUP_UNAVAILABLE"))?
}
fn respond(app: &AppHandle, response: Response) -> Result<Value, Value> {
    let state = app.state::<Startup>();
    let mut slot = state
        .pending
        .lock()
        .map_err(|_| failure("INSTALL_STARTUP_UNAVAILABLE"))?;
    let Some(p) = slot.as_ref() else {
        return Ok(json!({"state":"inactive"}));
    };
    if p.started.elapsed() >= TIMEOUT {
        slot.take();
        return Ok(json!({"state":"inactive"}));
    }
    if response.request_id != p.request_id {
        return Err(failure("INSTALL_STARTUP_REQUEST_INVALID"));
    }
    if !state.setup.load(std::sync::atomic::Ordering::Acquire) {
        return Ok(json!({"state":"pending"}));
    }
    let binding = p.envelope.plan.startup.as_ref().unwrap();
    let storage = app.state::<std::sync::Arc<crate::clinic_storage::ActiveStorage>>();
    let status = storage.status(true);
    if status["ready"] != true
        || status["restartRequired"] != false
        || !status["migrationError"].is_null()
        || status["pendingMigration"] != false
        || storage.profile_for_boot() != binding.profile
        || storage.data_root().ok().as_ref() != Some(&binding.data_root)
    {
        return Err(failure("INSTALL_STARTUP_STORAGE_CHANGED"));
    }
    let runtime = app.state::<crate::paired_fold_hub_runtime::PairedFoldHubRuntime>();
    let hub = match crate::desktop_paired_hub::observe_startup(&runtime) {
        Ok(hub) => hub,
        Err(_) => return Ok(json!({"state":"pending"})),
    };
    if !compatible(
        binding,
        app.state::<EmbeddedClientFormats>().formats,
        response.clinic_database_version,
        &hub,
    ) {
        return Err(failure("INSTALL_STARTUP_OBSERVATION_MISMATCH"));
    }
    let after = storage.status(true);
    if after["ready"] != true
        || after["restartRequired"] != false
        || !after["migrationError"].is_null()
        || after["pendingMigration"] != false
        || storage.profile_for_boot() != binding.profile
        || storage.data_root().ok().as_ref() != Some(&binding.data_root)
    {
        return Err(failure("INSTALL_STARTUP_STORAGE_CHANGED"));
    }
    let _parent = helper::parent_handle(&p.envelope.parent)
        .map_err(|_| failure("INSTALL_STARTUP_PARENT_LOST"))?;
    let ready = Ready {
        schema: SCHEMA.into(),
        nonce: p.envelope.nonce.clone(),
        preparation_id: p.envelope.plan.preparation_id.clone(),
        job_id: p.envelope.plan.job_id.clone(),
        operation_id: p.envelope.plan.operation_id.clone(),
        evidence_hash: p.envelope.plan.evidence_hash.clone(),
        pid: std::process::id(),
        created: helper::creation(unsafe { GetCurrentProcess() })
            .map_err(|_| failure("INSTALL_STARTUP_UNAVAILABLE"))?,
    };
    helper::send(&mut std::io::stdout(), &ready)
        .map_err(|_| failure("INSTALL_STARTUP_PIPE_LOST"))?;
    slot.take();
    Ok(json!({"state":"reported"}))
}
#[cfg(test)]
mod tests {
    use super::*;
    fn binding() -> Bindings {
        Bindings {
            profile: PathBuf::from(r"C:\profile"),
            data_root: PathBuf::from(r"C:\profile"),
            client_formats: Formats {
                clinic_database: 1,
                device_sync: 2,
                customer_workspace: 3,
            },
            runtime_formats: json!({"deviceSync":2,"customerWorkspace":3,"localHub":1,"security":1,"workroom":1,"benefit":1,"audio":1}),
            realm_id: "realm".into(),
            device_id: "device".into(),
        }
    }
    #[test]
    fn exact_formats_device_and_open_connection_are_required() {
        let b = binding();
        assert!(b.valid());
        let mut hub = json!({"schema":"BC-WINDOWS-STARTUP-HUB-1","realmId":"realm","deviceId":"device","runtimeFormats":b.runtime_formats});
        assert!(compatible(&b, Some(b.client_formats), Some(1), &hub));
        assert!(!compatible(&b, Some(b.client_formats), None, &hub));
        assert!(!compatible(&b, None, Some(1), &hub));
        hub["deviceId"] = json!("other");
        assert!(!compatible(&b, Some(b.client_formats), Some(1), &hub));
        hub["deviceId"] = json!("device");
        hub["runtimeFormats"]["audio"] = json!(2);
        assert!(!compatible(&b, Some(b.client_formats), Some(1), &hub));
        let mut changed = b.clone();
        changed.profile = PathBuf::from(r"C:\other");
        assert!(!changed.valid());
    }
    #[test]
    fn acknowledgement_binds_nonce_attempt_and_exact_child() {
        let plan:InstallPlan=serde_json::from_value(json!({"preparationId":"a".repeat(64),"jobId":"b".repeat(64),"operationId":"op","evidenceHash":"c".repeat(64),"workDirectory":r"C:\transfer\installation-a","installerPath":r"C:\transfer\b.exe","expectedBytes":1,"expectedSha256":"d".repeat(64),"expectedSignerSha256":"e".repeat(64),"installedFiles":[],"version":"0.3.0","controlledUpdateProtocol":"BC-WINDOWS-CONTROLLED-UPDATE-1"})).unwrap();
        let envelope = Envelope {
            schema: SCHEMA.into(),
            nonce: "f".repeat(64),
            parent: ParentIdentity {
                pid: 1,
                created: 2,
                image: PathBuf::from("helper"),
            },
            image: PathBuf::from("app"),
            plan,
        };
        let mut ready = Ready {
            schema: SCHEMA.into(),
            nonce: envelope.nonce.clone(),
            preparation_id: envelope.plan.preparation_id.clone(),
            job_id: envelope.plan.job_id.clone(),
            operation_id: envelope.plan.operation_id.clone(),
            evidence_hash: envelope.plan.evidence_hash.clone(),
            pid: 42,
            created: 100,
        };
        assert!(ready_matches(&ready, &envelope, 42, 100));
        assert!(!ready_matches(&ready, &envelope, 43, 100));
        assert!(!ready_matches(&ready, &envelope, 42, 101));
        ready.operation_id = "other".into();
        assert!(!ready_matches(&ready, &envelope, 42, 100));
        ready.operation_id = "op".into();
        ready.nonce = "0".repeat(64);
        assert!(!ready_matches(&ready, &envelope, 42, 100));
    }
    #[test]
    fn renderer_cannot_supply_paths_or_boot_scope() {
        assert!(serde_json::from_value::<Response>(
            json!({"requestId":"startup_a","clinicDatabaseVersion":1,"profile":"other"})
        )
        .is_err());
        assert!(serde_json::from_value::<Response>(
            json!({"requestId":"startup_a","clinicDatabaseVersion":null})
        )
        .is_ok());
    }
}
