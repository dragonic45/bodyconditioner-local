use serde::Serialize;

#[cfg(windows)]
use crate::store_hotspot_settings::{
    apply_hotspot_settings, valid_hotspot_passphrase, valid_hotspot_ssid, AppliedHotspotSettings,
    HotspotSettingsAdapter, HotspotSettingsError, HotspotSettingsState, HotspotSettingsValues,
    StoreHotspotSettingsSnapshot,
};

#[cfg(windows)]
use std::collections::BTreeSet;
#[cfg(windows)]
use std::net::{IpAddr, Ipv4Addr, SocketAddr, UdpSocket};
#[cfg(windows)]
use std::sync::{
    atomic::{AtomicBool, AtomicU8, Ordering},
    mpsc, Arc, Mutex, OnceLock,
};
#[cfg(windows)]
use std::thread;
#[cfg(windows)]
use std::time::Duration;

#[cfg(windows)]
const STORE_HOTSPOT_SSID: &str = "BodyConditioner-Store";
#[cfg(windows)]
const HOTSPOT_MONITOR_INTERVAL: Duration = Duration::from_secs(15);
#[cfg(windows)]
const HOTSPOT_ADDRESS_WAIT: Duration = Duration::from_secs(5);
#[cfg(windows)]
const HOTSPOT_WORKER_READY_TIMEOUT: Duration = Duration::from_secs(3);
#[cfg(windows)]
const HOTSPOT_PROBE_TIMEOUT: Duration = Duration::from_secs(8);
#[cfg(windows)]
const HOTSPOT_PREPARE_TIMEOUT: Duration = Duration::from_secs(15);
#[cfg(windows)]
const HOTSPOT_CREDENTIAL_TIMEOUT: Duration = Duration::from_secs(8);
#[cfg(windows)]
const HOTSPOT_ENSURE_TIMEOUT: Duration = Duration::from_secs(20);
#[cfg(windows)]
const HOTSPOT_ADDRESS_TIMEOUT: Duration = Duration::from_secs(8);
#[cfg(windows)]
const HOTSPOT_SETTINGS_UPDATE_TIMEOUT: Duration = Duration::from_secs(40);
#[cfg(windows)]
static SETTINGS_MUTATION_IN_FLIGHT: AtomicBool = AtomicBool::new(false);
#[cfg(windows)]
static SETTINGS_OUTCOME_UNCONFIRMED: AtomicBool = AtomicBool::new(false);
#[cfg(windows)]
const SETTINGS_QUEUED: u8 = 0;
#[cfg(windows)]
const SETTINGS_RUNNING: u8 = 1;
#[cfg(windows)]
const SETTINGS_FINISHED: u8 = 2;
#[cfg(windows)]
const SETTINGS_CANCELLED: u8 = 3;

#[cfg(windows)]
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct StoreHotspotCredentials {
    pub ssid: String,
    pub passphrase: String,
}

#[cfg(windows)]
#[derive(Debug)]
pub(crate) struct StoreHotspotCredentialError {
    pub code: String,
    pub operator_message: &'static str,
}

#[cfg(windows)]
impl StoreHotspotCredentialError {
    fn new(code: impl Into<String>, operator_message: &'static str) -> Self {
        Self {
            code: code.into(),
            operator_message,
        }
    }
}

#[cfg(windows)]
enum StoreHotspotWorkerRequest {
    Probe(mpsc::Sender<StoreHotspotCapabilitySnapshot>),
    Prepare(mpsc::Sender<StoreHotspotCapabilitySnapshot>),
    Read(mpsc::Sender<Result<StoreHotspotCredentials, StoreHotspotCredentialError>>),
    Ensure(mpsc::Sender<Result<StoreHotspotCredentials, StoreHotspotCapabilitySnapshot>>),
    DetectAddress(mpsc::Sender<Option<Ipv4Addr>>),
    ReadSettings(mpsc::Sender<Result<StoreHotspotSettingsSnapshot, HotspotSettingsError>>),
    UpdateSettings {
        desired: HotspotSettingsValues,
        expected_revision: String,
        state: Arc<AtomicU8>,
        response: mpsc::Sender<Result<AppliedHotspotSettings, HotspotSettingsError>>,
    },
    #[cfg(test)]
    TestEcho(mpsc::Sender<u64>),
    #[cfg(test)]
    TestPanicOnce {
        should_panic: std::sync::Arc<std::sync::atomic::AtomicBool>,
        response: mpsc::Sender<u64>,
    },
    #[cfg(test)]
    TestHangOnce {
        should_hang: std::sync::Arc<std::sync::atomic::AtomicBool>,
        delay: Duration,
        response: mpsc::Sender<u64>,
    },
}

#[cfg(windows)]
#[derive(Clone)]
struct StoreHotspotWorkerLease {
    generation: u64,
    sender: mpsc::Sender<StoreHotspotWorkerRequest>,
}

#[cfg(windows)]
#[derive(Default)]
struct StoreHotspotWorkerSupervisor {
    next_generation: u64,
    active: Option<StoreHotspotWorkerLease>,
}

#[cfg(windows)]
static STORE_HOTSPOT_WORKER: OnceLock<Mutex<StoreHotspotWorkerSupervisor>> = OnceLock::new();
#[cfg(windows)]
static HOTSPOT_OS_SETTINGS: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreHotspotCapabilitySnapshot {
    pub platform: &'static str,
    pub available: bool,
    pub ready: bool,
    pub capability: &'static str,
    pub operational_state: &'static str,
    pub connected_clients: Option<u32>,
    pub maximum_clients: Option<u32>,
    pub existing_configuration: bool,
    pub hotspot_address_ready: bool,
    pub auto_recovery: bool,
    pub diagnostic_code: Option<String>,
    pub operator_message: &'static str,
}

#[tauri::command]
pub fn store_hotspot_capability() -> StoreHotspotCapabilitySnapshot {
    #[cfg(windows)]
    {
        if crate::desktop_channel::VALIDATION {
            return StoreHotspotCapabilitySnapshot::failure("EDITION_ACTION_UNAVAILABLE", "검수판은 PC 내부 연결만 제공합니다.");
        }
        return probe_store_hotspot();
    }

    #[cfg(not(windows))]
    StoreHotspotCapabilitySnapshot {
        platform: "unsupported",
        available: false,
        ready: false,
        capability: "unsupportedPlatform",
        operational_state: "unknown",
        connected_clients: None,
        maximum_clients: None,
        existing_configuration: false,
        hotspot_address_ready: false,
        auto_recovery: false,
        diagnostic_code: Some("WINDOWS_ONLY".to_string()),
        operator_message: "매장 전용망 준비 기능은 Windows PC 앱에서만 사용할 수 있습니다.",
    }
}

impl StoreHotspotCapabilitySnapshot {
    #[cfg(windows)]
    fn failure(code: impl Into<String>, operator_message: &'static str) -> Self {
        Self {
            platform: "windows",
            available: false,
            ready: false,
            capability: "probeFailed",
            operational_state: "unknown",
            connected_clients: None,
            maximum_clients: None,
            existing_configuration: false,
            hotspot_address_ready: false,
            auto_recovery: true,
            diagnostic_code: Some(code.into()),
            operator_message,
        }
    }
}

#[cfg(windows)]
fn store_hotspot_worker_supervisor() -> &'static Mutex<StoreHotspotWorkerSupervisor> {
    STORE_HOTSPOT_WORKER.get_or_init(|| Mutex::new(StoreHotspotWorkerSupervisor::default()))
}

#[cfg(windows)]
fn store_hotspot_worker() -> Result<StoreHotspotWorkerLease, String> {
    let mut supervisor = store_hotspot_worker_supervisor()
        .lock()
        .map_err(|_| "HOTSPOT_WORKER_SUPERVISOR_POISONED".to_string())?;
    if let Some(active) = supervisor.active.as_ref() {
        return Ok(active.clone());
    }
    supervisor.next_generation = supervisor.next_generation.saturating_add(1).max(1);
    let generation = supervisor.next_generation;
    let sender = start_store_hotspot_worker(generation)?;
    let lease = StoreHotspotWorkerLease { generation, sender };
    supervisor.active = Some(lease.clone());
    Ok(lease)
}

#[cfg(windows)]
fn invalidate_store_hotspot_worker(generation: u64) {
    // A settings write must never be duplicated on a replacement MTA worker. Keep the
    // current worker until the in-flight OS call returns, even if a probe times out.
    if SETTINGS_MUTATION_IN_FLIGHT.load(Ordering::SeqCst) {
        return;
    }
    if let Ok(mut supervisor) = store_hotspot_worker_supervisor().lock() {
        if SETTINGS_MUTATION_IN_FLIGHT.load(Ordering::SeqCst) {
            return;
        }
        if supervisor
            .active
            .as_ref()
            .is_some_and(|active| active.generation == generation)
        {
            supervisor.active = None;
        }
    }
}

#[cfg(windows)]
fn execute_store_hotspot_request<T, F>(
    operation: &str,
    timeout: Duration,
    request: F,
) -> Result<T, String>
where
    F: Fn(mpsc::Sender<T>) -> StoreHotspotWorkerRequest,
{
    if SETTINGS_MUTATION_IN_FLIGHT.load(Ordering::SeqCst) {
        return Err("HOTSPOT_SETTINGS_BUSY".to_string());
    }
    let mut last_error = format!("{operation}_WORKER_UNAVAILABLE");
    for attempt in 0..=1 {
        if SETTINGS_MUTATION_IN_FLIGHT.load(Ordering::SeqCst) {
            return Err("HOTSPOT_SETTINGS_BUSY".to_string());
        }
        let worker = match store_hotspot_worker() {
            Ok(worker) => worker,
            Err(error) => {
                last_error = format!("{operation}_WORKER_START_FAILED:{error}");
                if attempt == 0 {
                    continue;
                }
                return Err(last_error);
            }
        };
        let (response_tx, response_rx) = mpsc::channel();
        if let Err(error) = worker.sender.send(request(response_tx)) {
            last_error = format!("{operation}_WORKER_DISCONNECTED:{error}");
            invalidate_store_hotspot_worker(worker.generation);
            if attempt == 0 {
                continue;
            }
            return Err(last_error);
        }
        match response_rx.recv_timeout(timeout) {
            Ok(response) => return Ok(response),
            Err(mpsc::RecvTimeoutError::Timeout) => {
                last_error = format!("{operation}_WORKER_TIMEOUT");
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                last_error = format!("{operation}_WORKER_DISCONNECTED");
            }
        }
        invalidate_store_hotspot_worker(worker.generation);
        if attempt == 1 {
            return Err(last_error);
        }
    }
    Err(last_error)
}

#[cfg(windows)]
fn start_store_hotspot_worker(
    generation: u64,
) -> Result<mpsc::Sender<StoreHotspotWorkerRequest>, String> {
    use windows::Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED};

    let (request_tx, request_rx) = mpsc::channel::<StoreHotspotWorkerRequest>();
    let (ready_tx, ready_rx) = mpsc::sync_channel::<Result<(), String>>(1);
    thread::Builder::new()
        .name("bodyconditioner-store-hotspot-mta".to_string())
        .spawn(move || {
            struct WinRtApartment;
            impl Drop for WinRtApartment {
                fn drop(&mut self) {
                    unsafe { RoUninitialize() };
                }
            }

            let _apartment = match unsafe { RoInitialize(RO_INIT_MULTITHREADED) } {
                Ok(()) => {
                    let _ = ready_tx.send(Ok(()));
                    WinRtApartment
                }
                Err(error) => {
                    let _ = ready_tx.send(Err(diagnostic_code("WINRT_INIT", error.code().0)));
                    return;
                }
            };

            while let Ok(request) = request_rx.recv() {
                match request {
                    StoreHotspotWorkerRequest::Probe(response) => {
                        let _ = response.send(probe_store_hotspot_inner());
                    }
                    StoreHotspotWorkerRequest::Prepare(response) => {
                        let result = if let Ok(_os_settings) = HOTSPOT_OS_SETTINGS.try_lock() {
                            if SETTINGS_OUTCOME_UNCONFIRMED.load(Ordering::SeqCst) {
                                StoreHotspotCapabilitySnapshot::failure(
                                    "HOTSPOT_SETTINGS_OUTCOME_UNKNOWN",
                                    "전용 Wi-Fi 설정에서 현재 저장 상태를 확인해 주세요.",
                                )
                            } else {
                                prepare_store_hotspot_inner()
                            }
                        } else {
                            StoreHotspotCapabilitySnapshot::failure(
                                "HOTSPOT_SETTINGS_BUSY",
                                "Windows가 전용 Wi-Fi 설정을 적용하고 있습니다.",
                            )
                        };
                        let _ = response.send(result);
                    }
                    StoreHotspotWorkerRequest::Read(response) => {
                        let _ = response.send(read_store_hotspot_credentials_inner());
                    }
                    StoreHotspotWorkerRequest::Ensure(response) => {
                        let result = if let Ok(_os_settings) = HOTSPOT_OS_SETTINGS.try_lock() {
                            ensure_store_hotspot_credentials_inner()
                        } else {
                            Err(StoreHotspotCapabilitySnapshot::failure(
                                "HOTSPOT_SETTINGS_BUSY",
                                "Windows가 전용 Wi-Fi 설정을 적용하고 있습니다.",
                            ))
                        };
                        let _ = response.send(result);
                    }
                    StoreHotspotWorkerRequest::DetectAddress(response) => {
                        let _ = response.send(detect_store_hotspot_ipv4_inner());
                    }
                    StoreHotspotWorkerRequest::ReadSettings(response) => {
                        let result = if let Ok(_os_settings) = HOTSPOT_OS_SETTINGS.try_lock() {
                            read_store_hotspot_settings_inner()
                        } else {
                            Err(HotspotSettingsError::new("HOTSPOT_SETTINGS_BUSY"))
                        };
                        let _ = response.send(result);
                    }
                    StoreHotspotWorkerRequest::UpdateSettings {
                        desired,
                        expected_revision,
                        state,
                        response,
                    } => {
                        if state
                            .compare_exchange(
                                SETTINGS_QUEUED,
                                SETTINGS_RUNNING,
                                Ordering::SeqCst,
                                Ordering::SeqCst,
                            )
                            .is_err()
                        {
                            // A timed-out request that was still queued was cancelled before
                            // any network change. It must never run later behind a stalled read.
                            let _ = response.send(Err(HotspotSettingsError::unknown()));
                            continue;
                        }
                        struct MutationCompletion(Arc<AtomicU8>);
                        impl Drop for MutationCompletion {
                            fn drop(&mut self) {
                                self.0.store(SETTINGS_FINISHED, Ordering::SeqCst);
                                SETTINGS_MUTATION_IN_FLIGHT.store(false, Ordering::SeqCst);
                            }
                        }
                        let completion = MutationCompletion(state);
                        // A retired generation may still be finishing an old WinRT call.
                        // This process-wide boundary prevents that call and a new settings
                        // transaction from writing the hotspot at the same time.
                        let result = if let Ok(_os_settings) = HOTSPOT_OS_SETTINGS.try_lock() {
                            WindowsHotspotSettingsAdapter::new().and_then(|mut adapter| {
                                apply_hotspot_settings(&mut adapter, &desired, &expected_revision)
                            })
                        } else {
                            Err(HotspotSettingsError::new("HOTSPOT_SETTINGS_BUSY"))
                        };
                        if result
                            .as_ref()
                            .err()
                            .is_some_and(|error| error.outcome_unknown)
                        {
                            SETTINGS_OUTCOME_UNCONFIRMED.store(true, Ordering::SeqCst);
                        }
                        drop(completion);
                        let _ = response.send(result);
                    }
                    #[cfg(test)]
                    StoreHotspotWorkerRequest::TestEcho(response) => {
                        let _ = response.send(generation);
                    }
                    #[cfg(test)]
                    StoreHotspotWorkerRequest::TestPanicOnce {
                        should_panic,
                        response,
                    } => {
                        if should_panic.swap(false, std::sync::atomic::Ordering::SeqCst) {
                            panic!("injected store hotspot worker panic");
                        }
                        let _ = response.send(generation);
                    }
                    #[cfg(test)]
                    StoreHotspotWorkerRequest::TestHangOnce {
                        should_hang,
                        delay,
                        response,
                    } => {
                        if should_hang.swap(false, std::sync::atomic::Ordering::SeqCst) {
                            thread::sleep(delay);
                        }
                        let _ = response.send(generation);
                    }
                }
            }
        })
        .map_err(|error| format!("HOTSPOT_WORKER_START_FAILED:{error}"))?;

    ready_rx
        .recv_timeout(HOTSPOT_WORKER_READY_TIMEOUT)
        .map_err(|error| format!("HOTSPOT_WORKER_READY_TIMEOUT:{error}"))??;
    Ok(request_tx)
}

#[cfg(windows)]
pub fn probe_store_hotspot() -> StoreHotspotCapabilitySnapshot {
    execute_store_hotspot_request("PROBE", HOTSPOT_PROBE_TIMEOUT, |response| {
        StoreHotspotWorkerRequest::Probe(response)
    })
    .unwrap_or_else(|error| {
        StoreHotspotCapabilitySnapshot::failure(
            error,
            "매장 전용망 진단이 지연되어 작업자를 한 번 교체했지만 완료하지 못했습니다.",
        )
    })
}

#[cfg(windows)]
fn probe_store_hotspot_inner() -> StoreHotspotCapabilitySnapshot {
    use windows::Networking::Connectivity::NetworkInformation;
    use windows::Networking::NetworkOperators::{
        NetworkOperatorTetheringManager, TetheringCapability,
    };

    let profile = match NetworkInformation::GetInternetConnectionProfile() {
        Ok(profile) => profile,
        Err(error) => {
            return StoreHotspotCapabilitySnapshot::failure(
                diagnostic_code("NO_INTERNET_PROFILE", error.code().0),
                "PC의 인터넷 연결을 확인한 뒤 다시 시도해 주세요.",
            );
        }
    };

    let capability =
        match NetworkOperatorTetheringManager::GetTetheringCapabilityFromConnectionProfile(&profile)
        {
            Ok(capability) => capability,
            Err(error) => {
                return StoreHotspotCapabilitySnapshot::failure(
                    diagnostic_code("CAPABILITY_READ_FAILED", error.code().0),
                    "이 Windows 설치형 프로그램에서 매장 전용망 권한을 확인하지 못했습니다.",
                );
            }
        };

    let capability_name = capability_name(capability);
    if capability != TetheringCapability::Enabled {
        return StoreHotspotCapabilitySnapshot {
            platform: "windows",
            available: false,
            ready: false,
            capability: capability_name,
            operational_state: "off",
            connected_clients: None,
            maximum_clients: None,
            existing_configuration: false,
            hotspot_address_ready: false,
            auto_recovery: true,
            diagnostic_code: None,
            operator_message: capability_operator_message(capability),
        };
    }

    let manager = match NetworkOperatorTetheringManager::CreateFromConnectionProfile(&profile) {
        Ok(manager) => manager,
        Err(error) => {
            return StoreHotspotCapabilitySnapshot::failure(
                diagnostic_code("MANAGER_CREATE_FAILED", error.code().0),
                "매장 전용망 관리 기능을 열지 못했습니다.",
            );
        }
    };

    let operational_state = manager
        .TetheringOperationalState()
        .map(operational_state_name)
        .unwrap_or("unknown");
    let connected_clients = manager.ClientCount().ok();
    let maximum_clients = manager.MaxClientCount().ok();
    let existing_configuration = manager
        .GetCurrentAccessPointConfiguration()
        .and_then(|configuration| configuration.Ssid())
        .map(|ssid| !ssid.is_empty())
        .unwrap_or(false);
    let hotspot_address_ready = detect_store_hotspot_ipv4_inner().is_some();
    let ready = operational_state == "on" && hotspot_address_ready;

    StoreHotspotCapabilitySnapshot {
        platform: "windows",
        available: true,
        ready,
        capability: capability_name,
        operational_state,
        connected_clients,
        maximum_clients,
        existing_configuration,
        hotspot_address_ready,
        auto_recovery: true,
        diagnostic_code: None,
        operator_message: if ready {
            "PC의 매장 전용망과 폴더폰 연결 경로가 준비되었습니다."
        } else if operational_state == "on" {
            "매장 전용망 주소를 확인하고 있습니다. 잠시 후 자동으로 다시 확인합니다."
        } else {
            "이 PC는 프로그램에서 매장 전용망을 준비할 수 있습니다."
        },
    }
}

#[cfg(windows)]
#[tauri::command]
pub async fn store_hotspot_prepare() -> StoreHotspotCapabilitySnapshot {
    tauri::async_runtime::spawn_blocking(prepare_store_hotspot)
        .await
        .unwrap_or_else(|_| {
            StoreHotspotCapabilitySnapshot::failure(
                "PREPARE_THREAD_FAILED",
                "매장 전용망 준비 작업을 완료하지 못했습니다.",
            )
        })
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn store_hotspot_prepare() -> StoreHotspotCapabilitySnapshot {
    store_hotspot_capability()
}

#[cfg(windows)]
pub fn start_store_hotspot_monitor() -> Result<(), String> {
    thread::Builder::new()
        .name("bodyconditioner-store-hotspot-monitor".to_string())
        .spawn(|| loop {
            // Observation only: opening the PC app must not turn its Wi-Fi
            // card into a hotspot or displace an existing router connection.
            let _ = detect_store_hotspot_ipv4();
            thread::sleep(HOTSPOT_MONITOR_INTERVAL);
        })
        .map(|_| ())
        .map_err(|error| format!("매장 전용망 자동 감시를 시작하지 못했습니다: {error}"))
}

#[cfg(windows)]
pub fn prepare_store_hotspot() -> StoreHotspotCapabilitySnapshot {
    if crate::desktop_channel::VALIDATION {
        return StoreHotspotCapabilitySnapshot::failure("EDITION_ACTION_UNAVAILABLE", "검수판은 PC 내부 연결만 제공합니다.");
    }
    if SETTINGS_MUTATION_IN_FLIGHT.load(Ordering::SeqCst)
        || SETTINGS_OUTCOME_UNCONFIRMED.load(Ordering::SeqCst)
    {
        return StoreHotspotCapabilitySnapshot::failure(
            "HOTSPOT_SETTINGS_BUSY",
            "전용 Wi-Fi 설정 변경 결과를 확인하고 있습니다.",
        );
    }
    execute_store_hotspot_request("PREPARE", HOTSPOT_PREPARE_TIMEOUT, |response| {
        StoreHotspotWorkerRequest::Prepare(response)
    })
    .unwrap_or_else(|error| {
        StoreHotspotCapabilitySnapshot::failure(
            error,
            "매장 전용망 준비가 지연되어 작업자를 한 번 교체했지만 완료하지 못했습니다.",
        )
    })
}

#[cfg(windows)]
fn prepare_store_hotspot_inner() -> StoreHotspotCapabilitySnapshot {
    use getrandom::fill as fill_random;
    use windows::core::HSTRING;
    use windows::Networking::Connectivity::NetworkInformation;
    use windows::Networking::NetworkOperators::{
        NetworkOperatorTetheringManager, TetheringCapability, TetheringOperationStatus,
        TetheringOperationalState, TetheringWiFiAuthenticationKind,
    };

    let before_addresses = private_ipv4_addresses();
    let profile = match NetworkInformation::GetInternetConnectionProfile() {
        Ok(profile) => profile,
        Err(error) => {
            return StoreHotspotCapabilitySnapshot::failure(
                diagnostic_code("NO_INTERNET_PROFILE", error.code().0),
                "PC 인터넷을 확인하는 동안에도 기기 저장은 유지됩니다. 인터넷 연결 후 자동으로 다시 준비합니다.",
            );
        }
    };
    let capability =
        match NetworkOperatorTetheringManager::GetTetheringCapabilityFromConnectionProfile(&profile)
        {
            Ok(capability) => capability,
            Err(error) => {
                return StoreHotspotCapabilitySnapshot::failure(
                    diagnostic_code("CAPABILITY_READ_FAILED", error.code().0),
                    "Windows의 매장 전용망 권한을 확인하지 못했습니다.",
                );
            }
        };
    if capability != TetheringCapability::Enabled {
        return StoreHotspotCapabilitySnapshot {
            platform: "windows",
            available: false,
            ready: false,
            capability: capability_name(capability),
            operational_state: "off",
            connected_clients: None,
            maximum_clients: None,
            existing_configuration: false,
            hotspot_address_ready: false,
            auto_recovery: true,
            diagnostic_code: None,
            operator_message: capability_operator_message(capability),
        };
    }
    let manager = match NetworkOperatorTetheringManager::CreateFromConnectionProfile(&profile) {
        Ok(manager) => manager,
        Err(error) => {
            return StoreHotspotCapabilitySnapshot::failure(
                diagnostic_code("MANAGER_CREATE_FAILED", error.code().0),
                "매장 전용망 관리 기능을 열지 못했습니다.",
            );
        }
    };

    let configuration = match manager.GetCurrentAccessPointConfiguration() {
        Ok(configuration) => configuration,
        Err(error) => {
            return StoreHotspotCapabilitySnapshot::failure(
                diagnostic_code("CONFIGURATION_READ_FAILED", error.code().0),
                "매장 전용망 설정을 읽지 못했습니다.",
            );
        }
    };
    let current_ssid = configuration
        .Ssid()
        .map(|value| value.to_string())
        .unwrap_or_default();
    let current_passphrase = configuration
        .Passphrase()
        .map(|value| value.to_string())
        .unwrap_or_default();
    let current_authentication = configuration.AuthenticationKind().ok();
    let wpa2_supported = configuration
        .IsAuthenticationKindSupported(TetheringWiFiAuthenticationKind::Wpa2)
        .unwrap_or(false);
    if !wpa2_supported {
        return StoreHotspotCapabilitySnapshot::failure(
            "HOTSPOT_WPA2_UNSUPPORTED",
            "이 PC의 모바일 핫스팟이 폴더폰 자동 연결에 필요한 WPA2를 지원하지 않습니다.",
        );
    }
    if !current_ssid.is_empty() && !valid_hotspot_ssid(&current_ssid) {
        return StoreHotspotCapabilitySnapshot::failure(
            "HOTSPOT_SETTINGS_INVALID_SSID",
            "Windows 모바일 핫스팟 이름을 설정에서 확인해 주세요.",
        );
    }
    let target_ssid = if current_ssid.is_empty() {
        STORE_HOTSPOT_SSID
    } else {
        &current_ssid
    };
    let current_passphrase_valid = valid_hotspot_passphrase(&current_passphrase);
    let needs_brand_configuration = current_ssid.is_empty()
        || !current_passphrase_valid
        || current_authentication != Some(TetheringWiFiAuthenticationKind::Wpa2);

    if needs_brand_configuration {
        if manager.TetheringOperationalState().ok() == Some(TetheringOperationalState::On) {
            match manager
                .StopTetheringAsync()
                .and_then(|operation| operation.get())
            {
                Ok(result) if matches!(result.Status(), Ok(TetheringOperationStatus::Success)) => {}
                Ok(_) | Err(_) => {
                    return StoreHotspotCapabilitySnapshot::failure(
                        "HOTSPOT_STOP_FAILED",
                        "기존 Windows 모바일 핫스팟을 안전하게 전환하지 못했습니다.",
                    );
                }
            }
        }
        let passphrase = if current_passphrase_valid {
            current_passphrase.clone()
        } else {
            let mut random = [0_u8; 12];
            if let Err(error) = fill_random(&mut random) {
                return StoreHotspotCapabilitySnapshot::failure(
                    format!("PASSPHRASE_RANDOM_FAILED:{error}"),
                    "매장 전용망 보안값을 만들지 못했습니다.",
                );
            }
            const PASSPHRASE_ALPHABET: &[u8] =
                b"ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
            random
                .iter()
                .map(|byte| PASSPHRASE_ALPHABET[*byte as usize % PASSPHRASE_ALPHABET.len()] as char)
                .collect::<String>()
        };
        if configuration
            .SetSsid(&HSTRING::from(target_ssid))
            .and_then(|_| configuration.SetPassphrase(&HSTRING::from(passphrase)))
            .and_then(|_| {
                configuration.SetAuthenticationKind(TetheringWiFiAuthenticationKind::Wpa2)
            })
            .is_err()
        {
            return StoreHotspotCapabilitySnapshot::failure(
                "HOTSPOT_CONFIGURATION_INVALID",
                "매장 전용망 이름과 보안 설정을 적용하지 못했습니다.",
            );
        }
        if let Err(error) = manager
            .ConfigureAccessPointAsync(&configuration)
            .and_then(|action| action.get())
        {
            return StoreHotspotCapabilitySnapshot::failure(
                diagnostic_code("HOTSPOT_CONFIGURE_FAILED", error.code().0),
                "Windows에서 매장 전용망 설정을 저장하지 못했습니다.",
            );
        }
    }

    if manager.TetheringOperationalState().ok() != Some(TetheringOperationalState::On) {
        match manager
            .StartTetheringAsync()
            .and_then(|operation| operation.get())
        {
            Ok(result) => match result.Status() {
                Ok(TetheringOperationStatus::Success | TetheringOperationStatus::AlreadyOn) => {}
                Ok(status) => {
                    return StoreHotspotCapabilitySnapshot::failure(
                        format!("HOTSPOT_START_STATUS:{}", status.0),
                        tethering_status_operator_message(status),
                    );
                }
                Err(error) => {
                    return StoreHotspotCapabilitySnapshot::failure(
                        diagnostic_code("HOTSPOT_START_RESULT_FAILED", error.code().0),
                        "Windows의 매장 전용망 시작 결과를 확인하지 못했습니다.",
                    );
                }
            },
            Err(error) => {
                return StoreHotspotCapabilitySnapshot::failure(
                    diagnostic_code("HOTSPOT_START_FAILED", error.code().0),
                    "Windows에서 매장 전용망을 시작하지 못했습니다.",
                );
            }
        }
    }

    let _ = NetworkOperatorTetheringManager::DisableNoConnectionsTimeoutAsync()
        .and_then(|action| action.get());

    let address = wait_for_hotspot_address(&before_addresses);
    if let Some(address) = address {
        set_cached_store_hotspot_ip(address);
    }
    let connected_clients = manager.ClientCount().ok();
    let maximum_clients = manager.MaxClientCount().ok();
    let operational_state = manager
        .TetheringOperationalState()
        .map(operational_state_name)
        .unwrap_or("unknown");
    let ready = operational_state == "on" && address.is_some();

    StoreHotspotCapabilitySnapshot {
        platform: "windows",
        available: true,
        ready,
        capability: "enabled",
        operational_state,
        connected_clients,
        maximum_clients,
        existing_configuration: true,
        hotspot_address_ready: address.is_some(),
        auto_recovery: true,
        diagnostic_code: None,
        operator_message: if ready {
            "매장 전용망이 준비되었습니다. 폴더폰은 한 번 연결한 뒤 자동으로 다시 찾습니다."
        } else {
            "Windows 모바일 핫스팟은 켜졌고 전용망 주소를 확인하고 있습니다."
        },
    }
}

#[cfg(windows)]
fn cached_store_hotspot_ip() -> &'static Mutex<Option<Ipv4Addr>> {
    static ADDRESS: OnceLock<Mutex<Option<Ipv4Addr>>> = OnceLock::new();
    ADDRESS.get_or_init(|| Mutex::new(None))
}

#[cfg(windows)]
fn set_cached_store_hotspot_ip(address: Ipv4Addr) {
    if let Ok(mut cached) = cached_store_hotspot_ip().lock() {
        *cached = Some(address);
    }
}

#[cfg(windows)]
pub(crate) fn detect_store_hotspot_ipv4() -> Option<Ipv4Addr> {
    execute_store_hotspot_request("ADDRESS", HOTSPOT_ADDRESS_TIMEOUT, |response| {
        StoreHotspotWorkerRequest::DetectAddress(response)
    })
    .ok()
    .flatten()
}

#[cfg(windows)]
fn detect_store_hotspot_ipv4_inner() -> Option<Ipv4Addr> {
    if let Some(address) = cached_store_hotspot_ip()
        .lock()
        .ok()
        .and_then(|value| *value)
    {
        if private_ipv4_addresses().contains(&address) {
            return Some(address);
        }
    }
    let addresses = private_ipv4_addresses();
    let address =
        select_store_hotspot_address(&addresses, &BTreeSet::new(), primary_route_private_ipv4());
    if let Some(address) = address {
        set_cached_store_hotspot_ip(address);
    }
    address
}

#[cfg(windows)]
pub(crate) fn read_store_hotspot_credentials(
) -> Result<StoreHotspotCredentials, StoreHotspotCredentialError> {
    execute_store_hotspot_request("CREDENTIAL", HOTSPOT_CREDENTIAL_TIMEOUT, |response| {
        StoreHotspotWorkerRequest::Read(response)
    })
    .map_err(|error| {
        StoreHotspotCredentialError::new(
            error,
            "Windows 매장 전용망 보안 설정 확인이 지연되어 자동 복구했지만 완료하지 못했습니다.",
        )
    })?
}

#[cfg(windows)]
fn read_store_hotspot_credentials_inner(
) -> Result<StoreHotspotCredentials, StoreHotspotCredentialError> {
    use windows::Networking::Connectivity::NetworkInformation;
    use windows::Networking::NetworkOperators::{
        NetworkOperatorTetheringManager, TetheringWiFiAuthenticationKind,
    };
    let profile = NetworkInformation::GetInternetConnectionProfile().map_err(|error| {
        StoreHotspotCredentialError::new(
            diagnostic_code("CREDENTIAL_NO_INTERNET_PROFILE", error.code().0),
            "PC의 인터넷 연결 정보를 읽지 못했습니다.",
        )
    })?;
    let manager = NetworkOperatorTetheringManager::CreateFromConnectionProfile(&profile).map_err(
        |error| {
            StoreHotspotCredentialError::new(
                diagnostic_code("CREDENTIAL_MANAGER_CREATE_FAILED", error.code().0),
                "Windows 매장 전용망 관리 기능을 열지 못했습니다.",
            )
        },
    )?;
    let configuration = manager
        .GetCurrentAccessPointConfiguration()
        .map_err(|error| {
            StoreHotspotCredentialError::new(
                diagnostic_code("CREDENTIAL_CONFIGURATION_READ_FAILED", error.code().0),
                "Windows 매장 전용망 설정을 읽지 못했습니다.",
            )
        })?;
    let ssid = configuration
        .Ssid()
        .map_err(|error| {
            StoreHotspotCredentialError::new(
                diagnostic_code("CREDENTIAL_SSID_READ_FAILED", error.code().0),
                "Windows 매장 전용망 이름을 읽지 못했습니다.",
            )
        })?
        .to_string();
    let passphrase = configuration
        .Passphrase()
        .map_err(|error| {
            StoreHotspotCredentialError::new(
                diagnostic_code("CREDENTIAL_PASSPHRASE_READ_FAILED", error.code().0),
                "Windows 매장 전용망 보안값을 읽지 못했습니다.",
            )
        })?
        .to_string();
    if !valid_hotspot_ssid(&ssid) || !valid_hotspot_passphrase(&passphrase) {
        return Err(StoreHotspotCredentialError::new(
            "CREDENTIAL_CONFIGURATION_INVALID",
            "Windows 매장 전용망 이름 또는 보안 설정이 올바르지 않습니다.",
        ));
    }
    let authentication = configuration.AuthenticationKind().map_err(|error| {
        StoreHotspotCredentialError::new(
            diagnostic_code("CREDENTIAL_AUTH_READ_FAILED", error.code().0),
            "Windows 매장 전용망 암호화 방식을 확인하지 못했습니다.",
        )
    })?;
    if authentication != TetheringWiFiAuthenticationKind::Wpa2 {
        return Err(StoreHotspotCredentialError::new(
            "CREDENTIAL_WPA2_REQUIRED",
            "Windows 매장 전용망이 WPA2로 준비되지 않았습니다.",
        ));
    }
    Ok(StoreHotspotCredentials { ssid, passphrase })
}

#[cfg(windows)]
pub(crate) fn ensure_store_hotspot_credentials(
) -> Result<StoreHotspotCredentials, StoreHotspotCapabilitySnapshot> {
    execute_store_hotspot_request("ENSURE", HOTSPOT_ENSURE_TIMEOUT, |response| {
        StoreHotspotWorkerRequest::Ensure(response)
    })
    .map_err(|error| {
        StoreHotspotCapabilitySnapshot::failure(
            error,
            "Windows 매장 전용망 연결 준비가 지연되어 자동 복구했지만 완료하지 못했습니다.",
        )
    })?
}

#[cfg(windows)]
fn ensure_store_hotspot_credentials_inner(
) -> Result<StoreHotspotCredentials, StoreHotspotCapabilitySnapshot> {
    let mut status = probe_store_hotspot_inner();
    let mut last_credential_error = None;
    if status.ready {
        match read_store_hotspot_credentials_inner() {
            Ok(credentials) => return Ok(credentials),
            Err(error) => last_credential_error = Some(error),
        }
    }

    if SETTINGS_OUTCOME_UNCONFIRMED.load(Ordering::SeqCst) {
        return Err(StoreHotspotCapabilitySnapshot::failure(
            "HOTSPOT_SETTINGS_OUTCOME_UNKNOWN",
            "전용 Wi-Fi 설정에서 현재 저장 상태를 확인해 주세요.",
        ));
    }
    status = prepare_store_hotspot_inner();
    for _ in 0..10 {
        if status.ready {
            match read_store_hotspot_credentials_inner() {
                Ok(credentials) => return Ok(credentials),
                Err(error) => last_credential_error = Some(error),
            }
        }
        thread::sleep(Duration::from_millis(350));
        status = probe_store_hotspot_inner();
    }

    if status.ready {
        if let Some(error) = last_credential_error {
            Err(StoreHotspotCapabilitySnapshot::failure(
                error.code,
                error.operator_message,
            ))
        } else {
            Err(StoreHotspotCapabilitySnapshot::failure(
                "CREDENTIALS_UNAVAILABLE",
                "Windows 매장 전용망은 켜졌지만 보안 설정을 읽지 못했습니다.",
            ))
        }
    } else {
        Err(status)
    }
}

#[cfg(windows)]
pub(crate) fn read_store_hotspot_settings(
) -> Result<StoreHotspotSettingsSnapshot, HotspotSettingsError> {
    if SETTINGS_MUTATION_IN_FLIGHT.load(Ordering::SeqCst) {
        return Err(HotspotSettingsError::unknown());
    }
    let settings = execute_store_hotspot_request(
        "SETTINGS_READ",
        HOTSPOT_CREDENTIAL_TIMEOUT,
        StoreHotspotWorkerRequest::ReadSettings,
    )
    .map_err(|_| HotspotSettingsError::new("HOTSPOT_SETTINGS_READ_FAILED"))??;
    // Only an explicit, completed OS read clears an uncertain-write boundary.
    SETTINGS_OUTCOME_UNCONFIRMED.store(false, Ordering::SeqCst);
    Ok(settings)
}

#[cfg(windows)]
fn read_store_hotspot_settings_inner() -> Result<StoreHotspotSettingsSnapshot, HotspotSettingsError>
{
    WindowsHotspotSettingsAdapter::new()?
        .read()
        .map(HotspotSettingsState::snapshot)
}

#[cfg(windows)]
pub(crate) fn update_store_hotspot_settings(
    desired: HotspotSettingsValues,
    expected_revision: String,
) -> Result<AppliedHotspotSettings, HotspotSettingsError> {
    crate::store_hotspot_settings::validate_hotspot_settings(&desired)?;
    if SETTINGS_OUTCOME_UNCONFIRMED.load(Ordering::SeqCst) {
        return Err(HotspotSettingsError::unknown());
    }
    if SETTINGS_MUTATION_IN_FLIGHT
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err(HotspotSettingsError::new("HOTSPOT_SETTINGS_BUSY"));
    }
    let worker = match store_hotspot_worker() {
        Ok(worker) => worker,
        Err(_) => {
            SETTINGS_MUTATION_IN_FLIGHT.store(false, Ordering::SeqCst);
            return Err(HotspotSettingsError::new("HOTSPOT_SETTINGS_READ_FAILED"));
        }
    };
    let state = Arc::new(AtomicU8::new(SETTINGS_QUEUED));
    let (response, receiver) = mpsc::channel();
    if worker
        .sender
        .send(StoreHotspotWorkerRequest::UpdateSettings {
            desired,
            expected_revision,
            state: Arc::clone(&state),
            response,
        })
        .is_err()
    {
        SETTINGS_MUTATION_IN_FLIGHT.store(false, Ordering::SeqCst);
        invalidate_store_hotspot_worker(worker.generation);
        return Err(HotspotSettingsError::new("HOTSPOT_SETTINGS_READ_FAILED"));
    }
    // Never use the retrying generic worker path for an explicit credential change.
    match wait_for_settings_update_once(&receiver, &state, HOTSPOT_SETTINGS_UPDATE_TIMEOUT) {
        Ok(result) => result,
        Err(failure) => {
            SETTINGS_OUTCOME_UNCONFIRMED.store(true, Ordering::SeqCst);
            if failure.cancelled_before_start || failure.disconnected {
                // A queued write can be cancelled; an executing OS write cannot be
                // replayed or replaced and keeps the worker boundary until it returns.
                SETTINGS_MUTATION_IN_FLIGHT.store(false, Ordering::SeqCst);
            }
            Err(HotspotSettingsError::unknown())
        }
    }
}

#[cfg(windows)]
#[derive(Debug)]
struct SettingsMutationWaitFailure {
    cancelled_before_start: bool,
    disconnected: bool,
}

#[cfg(windows)]
fn wait_for_settings_update_once<T>(
    receiver: &mpsc::Receiver<T>,
    state: &AtomicU8,
    timeout: Duration,
) -> Result<T, SettingsMutationWaitFailure> {
    receiver
        .recv_timeout(timeout)
        .map_err(|error| SettingsMutationWaitFailure {
            cancelled_before_start: state
                .compare_exchange(
                    SETTINGS_QUEUED,
                    SETTINGS_CANCELLED,
                    Ordering::SeqCst,
                    Ordering::SeqCst,
                )
                .is_ok(),
            disconnected: matches!(error, mpsc::RecvTimeoutError::Disconnected),
        })
}

#[cfg(windows)]
#[derive(Default)]
struct HotspotSettingsRevision {
    previous: Option<(HotspotSettingsValues, bool)>,
    revision: String,
}

#[cfg(windows)]
fn settings_revision(
    values: &HotspotSettingsValues,
    wpa2: bool,
) -> Result<String, HotspotSettingsError> {
    static REVISION: OnceLock<Mutex<HotspotSettingsRevision>> = OnceLock::new();
    let mut state = REVISION
        .get_or_init(|| Mutex::new(HotspotSettingsRevision::default()))
        .lock()
        .map_err(|_| HotspotSettingsError::new("HOTSPOT_SETTINGS_READ_FAILED"))?;
    let current = (values.clone(), wpa2);
    if state.previous.as_ref() != Some(&current) {
        let mut random = [0_u8; 16];
        getrandom::fill(&mut random)
            .map_err(|_| HotspotSettingsError::new("HOTSPOT_SETTINGS_READ_FAILED"))?;
        // Opaque random revision, not a password digest or an additional disk copy.
        state.revision = random.iter().map(|byte| format!("{byte:02x}")).collect();
        state.previous = Some(current);
    }
    Ok(state.revision.clone())
}

#[cfg(windows)]
struct WindowsHotspotSettingsAdapter {
    manager: windows::Networking::NetworkOperators::NetworkOperatorTetheringManager,
    original: Option<
        windows::Networking::NetworkOperators::NetworkOperatorTetheringAccessPointConfiguration,
    >,
    before_addresses: BTreeSet<Ipv4Addr>,
}

#[cfg(windows)]
impl WindowsHotspotSettingsAdapter {
    fn new() -> Result<Self, HotspotSettingsError> {
        use windows::Networking::Connectivity::NetworkInformation;
        use windows::Networking::NetworkOperators::NetworkOperatorTetheringManager;
        let profile = NetworkInformation::GetInternetConnectionProfile()
            .map_err(|_| HotspotSettingsError::new("HOTSPOT_SETTINGS_READ_FAILED"))?;
        let manager = NetworkOperatorTetheringManager::CreateFromConnectionProfile(&profile)
            .map_err(|_| HotspotSettingsError::new("HOTSPOT_SETTINGS_READ_FAILED"))?;
        Ok(Self {
            manager,
            original: None,
            before_addresses: BTreeSet::new(),
        })
    }
}

#[cfg(windows)]
impl HotspotSettingsAdapter for WindowsHotspotSettingsAdapter {
    fn read(&mut self) -> Result<HotspotSettingsState, HotspotSettingsError> {
        use windows::Networking::NetworkOperators::{
            TetheringOperationalState, TetheringWiFiAuthenticationKind,
        };
        let failed = |_| HotspotSettingsError::new("HOTSPOT_SETTINGS_READ_FAILED");
        let configuration = self
            .manager
            .GetCurrentAccessPointConfiguration()
            .map_err(failed)?;
        let values = HotspotSettingsValues {
            ssid: configuration.Ssid().map_err(failed)?.to_string(),
            passphrase: configuration.Passphrase().map_err(failed)?.to_string(),
        };
        let wpa2 = configuration.AuthenticationKind().map_err(failed)?
            == TetheringWiFiAuthenticationKind::Wpa2;
        let operational = self.manager.TetheringOperationalState().map_err(failed)?;
        if operational == TetheringOperationalState::InTransition
            || operational == TetheringOperationalState::Unknown
        {
            return Err(HotspotSettingsError::new("HOTSPOT_SETTINGS_BUSY"));
        }
        let running = operational == TetheringOperationalState::On;
        if self.original.is_none() {
            self.original = Some(configuration);
        }
        let revision = settings_revision(&values, wpa2)?;
        Ok(HotspotSettingsState {
            values,
            revision,
            running,
            wpa2,
            ready: running && detect_store_hotspot_ipv4_inner().is_some(),
            connected_clients: self.manager.ClientCount().ok(),
        })
    }

    fn before_change(&mut self) -> Result<(), HotspotSettingsError> {
        // Stop an already advertised bootstrap before rotating the Wi-Fi password.
        // The shared QR/BLE connection-session gate is held by the public command.
        let _ = crate::ble_pairing_windows::ble_nearby_stop();
        self.before_addresses = private_ipv4_addresses();
        Ok(())
    }

    fn stop(&mut self) -> Result<(), HotspotSettingsError> {
        use windows::Networking::NetworkOperators::TetheringOperationalState;
        if self.manager.TetheringOperationalState().ok() == Some(TetheringOperationalState::Off) {
            return Ok(());
        }
        self.manager
            .StopTetheringAsync()
            .and_then(|operation| operation.get())
            .map_err(|_| HotspotSettingsError::new("HOTSPOT_SETTINGS_STOP_FAILED"))?;
        if self.manager.TetheringOperationalState().ok() != Some(TetheringOperationalState::Off) {
            return Err(HotspotSettingsError::new("HOTSPOT_SETTINGS_STOP_FAILED"));
        }
        Ok(())
    }

    fn configure(&mut self, values: &HotspotSettingsValues) -> Result<(), HotspotSettingsError> {
        use windows::core::HSTRING;
        use windows::Networking::NetworkOperators::{
            NetworkOperatorTetheringAccessPointConfiguration, TetheringWiFiAuthenticationKind,
        };
        let failed = |_| HotspotSettingsError::new("HOTSPOT_SETTINGS_CONFIGURE_FAILED");
        let configuration =
            NetworkOperatorTetheringAccessPointConfiguration::new().map_err(failed)?;
        if !configuration
            .IsAuthenticationKindSupported(TetheringWiFiAuthenticationKind::Wpa2)
            .unwrap_or(false)
        {
            return Err(HotspotSettingsError::new(
                "HOTSPOT_SETTINGS_WPA2_UNSUPPORTED",
            ));
        }
        configuration
            .SetSsid(&HSTRING::from(&values.ssid))
            .map_err(failed)?;
        configuration
            .SetPassphrase(&HSTRING::from(&values.passphrase))
            .map_err(failed)?;
        configuration
            .SetAuthenticationKind(TetheringWiFiAuthenticationKind::Wpa2)
            .map_err(failed)?;
        if let Some(original) = self.original.as_ref() {
            configuration
                .SetBand(original.Band().map_err(failed)?)
                .map_err(failed)?;
        }
        self.manager
            .ConfigureAccessPointAsync(&configuration)
            .and_then(|action| action.get())
            .map_err(failed)?;
        Ok(())
    }

    fn restore_original(&mut self) -> Result<(), HotspotSettingsError> {
        let previous = self
            .original
            .as_ref()
            .ok_or_else(|| HotspotSettingsError::new("HOTSPOT_SETTINGS_ROLLBACK_FAILED"))?;
        self.manager
            .ConfigureAccessPointAsync(previous)
            .and_then(|action| action.get())
            .map_err(|_| HotspotSettingsError::new("HOTSPOT_SETTINGS_ROLLBACK_FAILED"))?;
        Ok(())
    }

    fn start(&mut self) -> Result<(), HotspotSettingsError> {
        use windows::Networking::NetworkOperators::{
            NetworkOperatorTetheringManager, TetheringOperationStatus, TetheringOperationalState,
        };
        let failed = |_| HotspotSettingsError::new("HOTSPOT_SETTINGS_START_FAILED");
        let result = self
            .manager
            .StartTetheringAsync()
            .and_then(|operation| operation.get())
            .map_err(failed)?;
        if !matches!(
            result.Status().map_err(failed)?,
            TetheringOperationStatus::Success | TetheringOperationStatus::AlreadyOn
        ) || self.manager.TetheringOperationalState().map_err(failed)?
            != TetheringOperationalState::On
        {
            return Err(HotspotSettingsError::new("HOTSPOT_SETTINGS_START_FAILED"));
        }
        let _ = NetworkOperatorTetheringManager::DisableNoConnectionsTimeoutAsync()
            .and_then(|action| action.get());
        if let Some(address) = wait_for_hotspot_address(&self.before_addresses) {
            set_cached_store_hotspot_ip(address);
        }
        Ok(())
    }
}

#[cfg(windows)]
fn wait_for_hotspot_address(before: &BTreeSet<Ipv4Addr>) -> Option<Ipv4Addr> {
    let deadline = std::time::Instant::now() + HOTSPOT_ADDRESS_WAIT;
    let route_address = primary_route_private_ipv4();
    loop {
        let addresses = private_ipv4_addresses();
        if let Some(address) = select_store_hotspot_address(&addresses, before, route_address) {
            return Some(address);
        }
        if std::time::Instant::now() >= deadline {
            return None;
        }
        thread::sleep(Duration::from_millis(200));
    }
}

#[cfg(windows)]
fn select_store_hotspot_address(
    addresses: &BTreeSet<Ipv4Addr>,
    before: &BTreeSet<Ipv4Addr>,
    route_address: Option<Ipv4Addr>,
) -> Option<Ipv4Addr> {
    let default = Ipv4Addr::new(192, 168, 137, 1);
    if addresses.contains(&default) {
        return Some(default);
    }

    let is_candidate = |address: &&Ipv4Addr| {
        Some(**address) != route_address
            && address.is_private()
            && !address.is_loopback()
            && !address.is_link_local()
    };
    let priority = |address: &Ipv4Addr| {
        let octets = address.octets();
        let newly_seen = if before.contains(address) { 1_u8 } else { 0_u8 };
        let family = if octets[0] == 192 && octets[1] == 168 {
            0_u8
        } else if octets[0] == 172 {
            1_u8
        } else {
            2_u8
        };
        (newly_seen, family, *address)
    };

    if let Some(address) = addresses
        .iter()
        .filter(is_candidate)
        .filter(|address| address.octets()[3] == 1)
        .min_by_key(|address| priority(address))
    {
        return Some(*address);
    }

    if let Some(address) = addresses
        .difference(before)
        .filter(is_candidate)
        .min_by_key(|address| priority(address))
    {
        return Some(*address);
    }

    let remaining = addresses
        .iter()
        .filter(is_candidate)
        .copied()
        .collect::<Vec<_>>();
    (remaining.len() == 1).then(|| remaining[0])
}

#[cfg(windows)]
fn primary_route_private_ipv4() -> Option<Ipv4Addr> {
    let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok()?;
    socket
        .connect(SocketAddr::new(IpAddr::V4(Ipv4Addr::new(1, 1, 1, 1)), 53))
        .ok()?;
    let SocketAddr::V4(local) = socket.local_addr().ok()? else {
        return None;
    };
    let address = *local.ip();
    (address.is_private() && !address.is_loopback() && !address.is_unspecified()).then_some(address)
}

#[cfg(windows)]
fn private_ipv4_addresses() -> BTreeSet<Ipv4Addr> {
    use windows::Networking::{Connectivity::NetworkInformation, HostNameType};

    let mut addresses = BTreeSet::new();
    let Ok(hostnames) = NetworkInformation::GetHostNames() else {
        return addresses;
    };
    let Ok(size) = hostnames.Size() else {
        return addresses;
    };
    for index in 0..size {
        let Ok(hostname) = hostnames.GetAt(index) else {
            continue;
        };
        if hostname.Type().ok() != Some(HostNameType::Ipv4) {
            continue;
        }
        let Ok(value) = hostname.CanonicalName() else {
            continue;
        };
        let Ok(address) = value.to_string().parse::<Ipv4Addr>() else {
            continue;
        };
        if address.is_private() && !address.is_loopback() && !address.is_link_local() {
            addresses.insert(address);
        }
    }
    addresses
}

#[cfg(windows)]
fn tethering_status_operator_message(
    status: windows::Networking::NetworkOperators::TetheringOperationStatus,
) -> &'static str {
    use windows::Networking::NetworkOperators::TetheringOperationStatus;

    match status {
        TetheringOperationStatus::WiFiDeviceOff => {
            "PC의 Wi-Fi가 꺼져 있습니다. 프로그램이 다음 감시 주기에 다시 준비합니다."
        }
        TetheringOperationStatus::OperationInProgress => {
            "Windows가 이미 모바일 핫스팟 상태를 바꾸고 있습니다. 잠시 후 자동으로 다시 확인합니다."
        }
        TetheringOperationStatus::NetworkLimitedConnectivity => {
            "PC 인터넷 연결이 제한되어 매장 전용망을 준비하지 못했습니다."
        }
        TetheringOperationStatus::RadioRestriction => {
            "Windows 무선 장치 제한으로 매장 전용망을 시작하지 못했습니다."
        }
        TetheringOperationStatus::BandInterference => {
            "주변 무선 간섭으로 매장 전용망을 시작하지 못했습니다. 잠시 후 자동으로 재시도합니다."
        }
        _ => "Windows에서 매장 전용망을 시작하지 못했습니다. 프로그램이 자동으로 다시 시도합니다.",
    }
}

#[cfg(windows)]
fn capability_name(
    capability: windows::Networking::NetworkOperators::TetheringCapability,
) -> &'static str {
    use windows::Networking::NetworkOperators::TetheringCapability;

    match capability {
        TetheringCapability::Enabled => "enabled",
        TetheringCapability::DisabledByGroupPolicy => "disabledByGroupPolicy",
        TetheringCapability::DisabledByHardwareLimitation => "disabledByHardwareLimitation",
        TetheringCapability::DisabledByOperator => "disabledByOperator",
        TetheringCapability::DisabledBySku => "disabledBySku",
        TetheringCapability::DisabledByRequiredAppNotInstalled => {
            "disabledByRequiredAppNotInstalled"
        }
        TetheringCapability::DisabledBySystemCapability => "disabledBySystemCapability",
        _ => "disabledDueToUnknownCause",
    }
}

#[cfg(windows)]
fn capability_operator_message(
    capability: windows::Networking::NetworkOperators::TetheringCapability,
) -> &'static str {
    use windows::Networking::NetworkOperators::TetheringCapability;

    match capability {
        TetheringCapability::DisabledByGroupPolicy => {
            "Windows 조직 정책에서 모바일 핫스팟 사용을 막고 있습니다."
        }
        TetheringCapability::DisabledByHardwareLimitation => {
            "이 PC의 Wi-Fi 장치가 모바일 핫스팟을 지원하지 않습니다."
        }
        TetheringCapability::DisabledByOperator => {
            "현재 인터넷 연결에서 모바일 핫스팟을 허용하지 않습니다."
        }
        TetheringCapability::DisabledBySku => {
            "현재 Windows 버전에서 모바일 핫스팟을 사용할 수 없습니다."
        }
        TetheringCapability::DisabledByRequiredAppNotInstalled => {
            "Windows 모바일 핫스팟에 필요한 구성 요소가 없습니다."
        }
        TetheringCapability::DisabledBySystemCapability => {
            "이 프로그램의 Windows 권한으로 모바일 핫스팟을 제어할 수 없습니다."
        }
        _ => "Windows에서 모바일 핫스팟을 사용할 수 없는 상태입니다.",
    }
}

#[cfg(windows)]
fn operational_state_name(
    state: windows::Networking::NetworkOperators::TetheringOperationalState,
) -> &'static str {
    use windows::Networking::NetworkOperators::TetheringOperationalState;

    match state {
        TetheringOperationalState::On => "on",
        TetheringOperationalState::Off => "off",
        TetheringOperationalState::InTransition => "inTransition",
        _ => "unknown",
    }
}

#[cfg(windows)]
fn diagnostic_code(prefix: &str, hresult: i32) -> String {
    format!("{prefix}:0x{:08X}", hresult as u32)
}

#[cfg(test)]
mod tests {
    #[cfg(windows)]
    use super::{
        capability_name, diagnostic_code, ensure_store_hotspot_credentials,
        execute_store_hotspot_request, operational_state_name, select_store_hotspot_address,
        valid_hotspot_passphrase, valid_hotspot_ssid, StoreHotspotWorkerRequest,
    };
    #[cfg(windows)]
    use std::collections::BTreeSet;
    #[cfg(windows)]
    use std::net::Ipv4Addr;
    #[cfg(windows)]
    use std::sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    };
    #[cfg(windows)]
    use std::time::Duration;

    #[cfg(windows)]
    #[test]
    fn maps_windows_hotspot_states_without_exposing_network_values() {
        use windows::Networking::NetworkOperators::{
            TetheringCapability, TetheringOperationalState,
        };

        assert_eq!(capability_name(TetheringCapability::Enabled), "enabled");
        assert_eq!(
            capability_name(TetheringCapability::DisabledByHardwareLimitation),
            "disabledByHardwareLimitation"
        );
        assert_eq!(operational_state_name(TetheringOperationalState::On), "on");
        assert_eq!(
            operational_state_name(TetheringOperationalState::InTransition),
            "inTransition"
        );
        assert_eq!(diagnostic_code("PROBE", -2), "PROBE:0xFFFFFFFE");
    }

    #[cfg(windows)]
    #[test]
    fn discovers_an_existing_nonstandard_hotspot_gateway_without_selecting_the_lan_route() {
        let addresses = BTreeSet::from([
            Ipv4Addr::new(192, 168, 0, 23),
            Ipv4Addr::new(172, 24, 96, 1),
        ]);
        let selected = select_store_hotspot_address(
            &addresses,
            &addresses,
            Some(Ipv4Addr::new(192, 168, 0, 23)),
        );
        assert_eq!(selected, Some(Ipv4Addr::new(172, 24, 96, 1)));

        let with_default = BTreeSet::from([
            Ipv4Addr::new(10, 0, 0, 8),
            Ipv4Addr::new(172, 24, 96, 1),
            Ipv4Addr::new(192, 168, 137, 1),
        ]);
        assert_eq!(
            select_store_hotspot_address(
                &with_default,
                &BTreeSet::new(),
                Some(Ipv4Addr::new(10, 0, 0, 8)),
            ),
            Some(Ipv4Addr::new(192, 168, 137, 1)),
        );
    }

    #[cfg(windows)]
    #[test]
    fn worker_supervisor_recovers_once_after_disconnect_and_timeout() {
        let baseline = execute_store_hotspot_request(
            "TEST_ECHO",
            Duration::from_secs(1),
            StoreHotspotWorkerRequest::TestEcho,
        )
        .expect("baseline worker generation");

        let should_panic = Arc::new(AtomicBool::new(true));
        let recovered_after_panic =
            execute_store_hotspot_request("TEST_PANIC", Duration::from_secs(1), |response| {
                StoreHotspotWorkerRequest::TestPanicOnce {
                    should_panic: Arc::clone(&should_panic),
                    response,
                }
            })
            .expect("supervisor should replace a disconnected worker once");
        assert!(!should_panic.load(Ordering::SeqCst));
        assert!(recovered_after_panic > baseline);

        let should_hang = Arc::new(AtomicBool::new(true));
        let recovered_after_timeout =
            execute_store_hotspot_request("TEST_HANG", Duration::from_millis(250), |response| {
                StoreHotspotWorkerRequest::TestHangOnce {
                    should_hang: Arc::clone(&should_hang),
                    delay: Duration::from_secs(1),
                    response,
                }
            })
            .expect("supervisor should replace a stalled worker once");
        assert!(!should_hang.load(Ordering::SeqCst));
        assert!(recovered_after_timeout > recovered_after_panic);
    }

    #[cfg(windows)]
    #[test]
    fn timed_out_queued_settings_write_cannot_execute_later() {
        use super::{
            wait_for_settings_update_once, AtomicU8, SETTINGS_CANCELLED, SETTINGS_QUEUED,
            SETTINGS_RUNNING,
        };
        let (sender, receiver) = std::sync::mpsc::channel::<()>();
        let state = AtomicU8::new(SETTINGS_QUEUED);
        let failure =
            wait_for_settings_update_once(&receiver, &state, Duration::from_millis(5)).unwrap_err();
        assert!(failure.cancelled_before_start && !failure.disconnected);
        assert_eq!(state.load(Ordering::SeqCst), SETTINGS_CANCELLED);
        assert!(state
            .compare_exchange(
                SETTINGS_QUEUED,
                SETTINGS_RUNNING,
                Ordering::SeqCst,
                Ordering::SeqCst
            )
            .is_err());
        drop(sender);
    }

    #[cfg(windows)]
    #[test]
    fn timed_out_running_settings_write_keeps_its_os_boundary_until_completion() {
        use super::{wait_for_settings_update_once, AtomicU8, SETTINGS_FINISHED, SETTINGS_RUNNING};
        let (sender, receiver) = std::sync::mpsc::channel();
        let state = AtomicU8::new(SETTINGS_RUNNING);
        let failure =
            wait_for_settings_update_once(&receiver, &state, Duration::from_millis(5)).unwrap_err();
        assert!(!failure.cancelled_before_start && !failure.disconnected);
        assert_eq!(state.load(Ordering::SeqCst), SETTINGS_RUNNING);
        // The single original request may still complete; a timeout has not enqueued
        // another configure call or allowed a second worker to apply the password.
        state.store(SETTINGS_FINISHED, Ordering::SeqCst);
        sender.send(1_u8).unwrap();
        assert_eq!(receiver.recv().unwrap(), 1);
        assert!(receiver.try_recv().is_err());
    }

    #[cfg(windows)]
    #[test]
    fn settings_revision_is_opaque_stable_for_same_values_and_rotates_on_change() {
        use super::{settings_revision, HotspotSettingsValues};
        let values = HotspotSettingsValues {
            ssid: "Revision Test".into(),
            passphrase: "Unit Test Secret".into(),
        };
        let first = settings_revision(&values, true).unwrap();
        assert_eq!(first, settings_revision(&values, true).unwrap());
        assert_eq!(first.len(), 32);
        let changed = HotspotSettingsValues {
            ssid: values.ssid,
            passphrase: "Next Unit Secret".into(),
        };
        assert_ne!(first, settings_revision(&changed, true).unwrap());
        assert!(!first.contains("Secret"));
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "requires a Windows PC with mobile hotspot hardware"]
    fn prepares_wpa2_store_network_and_reads_credentials_on_an_mta_worker() {
        let credentials = ensure_store_hotspot_credentials()
            .expect("Windows store hotspot should prepare with readable WPA2 credentials");
        assert!(valid_hotspot_ssid(&credentials.ssid));
        assert!(valid_hotspot_passphrase(&credentials.passphrase));
    }
}
