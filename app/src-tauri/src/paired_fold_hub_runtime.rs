use base64::Engine as _;
use getrandom::fill as fill_random;
use rcgen::{
    CertificateParams, DistinguishedName, DnType, KeyPair, PublicKeyData, SanType, PKCS_ECDSA_P256_SHA256,
};
use serde::Serialize;
use serde_json::{json, Value};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::mem::size_of;
use std::net::{IpAddr, Ipv4Addr};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant, SystemTime};
use tauri::{AppHandle, Manager, Runtime};
use windows::Win32::Foundation::{ERROR_BUFFER_OVERFLOW, NO_ERROR};
use windows::Win32::NetworkManagement::IpHelper::{
    GetAdaptersAddresses, GetIfEntry2, GAA_FLAG_INCLUDE_GATEWAYS, GAA_FLAG_SKIP_ANYCAST,
    GAA_FLAG_SKIP_DNS_SERVER, GAA_FLAG_SKIP_MULTICAST, IF_TYPE_ETHERNET_CSMACD, IF_TYPE_IEEE80211,
    IP_ADAPTER_ADDRESSES_LH, MIB_IF_ROW2,
};
use windows::Win32::NetworkManagement::Ndis::IfOperStatusUp;
use windows::Win32::Networking::WinSock::{
    IpDadStatePreferred, AF_INET, SOCKADDR_IN, SOCKET_ADDRESS,
};
use windows::Win32::Security::Cryptography::{
    CertCreateCertificateContext, CertFreeCertificateContext, CryptEncodeObject,
    X509_ASN_ENCODING, X509_PUBLIC_KEY_INFO,
};

pub(crate) const HUB_PORT: u16 = crate::desktop_channel::HUB_PORT;
const REALM_ID: &str = crate::desktop_channel::PAIRED_REALM;
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const CERTIFICATE_RENEW_AFTER: Duration = Duration::from_secs(25 * 24 * 60 * 60);
const NETWORK_MONITOR_INTERVAL: Duration = Duration::from_secs(5);
const HELPER_READINESS_TIMEOUT: Duration = Duration::from_secs(6);
const HELPER_READINESS_POLL_INTERVAL: Duration = Duration::from_millis(150);
const UPDATE_STOP_TIMEOUT: Duration = Duration::from_secs(10);

struct UpdateExitSnapshot {
    request_id: String,
    store_network: Option<crate::store_hotspot::StoreHotspotCredentials>,
    bridge_token: String,
    recovering: bool,
}

struct HubProcessState {
    child: Option<Child>,
    network_hosts: Vec<Ipv4Addr>,
    network_identity: String,
    store_network: Option<crate::store_hotspot::StoreHotspotCredentials>,
    desktop_bridge_token: Option<String>,
    last_error: Option<String>,
    update_exit: Option<UpdateExitSnapshot>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct PhysicalLanCandidate {
    host: Ipv4Addr,
    interface_luid: u64,
    interface_type: u32,
    operational_up: bool,
    hardware_interface: bool,
    has_ipv4_gateway: bool,
    ipv4_metric: u32,
    display_name: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HubNetworkTopology {
    pub lan_host: Option<Ipv4Addr>,
    pub lan_hosts: Vec<Ipv4Addr>,
    pub lan_interface_luid: Option<String>,
    pub store_hotspot_host: Option<Ipv4Addr>,
    pub ordered_hosts: Vec<Ipv4Addr>,
    pub listener_identity: String,
    pub primary_path: &'static str,
    pub fallback_available: bool,
    pub exact_host_tls_only: bool,
    pub plain_http_allowed: bool,
    pub synthetic_data_only: bool,
}

pub struct PairedFoldHubRuntime {
    resource_dir: PathBuf,
    state_dir: PathBuf,
    headquarters: bool,
    recovery: Option<crate::clinic_recovery::RecoveryBoot>,
    storage: Option<std::sync::Arc<crate::clinic_storage::ActiveStorage>>,
    process: Mutex<HubProcessState>,
    update_exit_requested: AtomicBool,
    update_recovery: Mutex<()>,
}

impl Drop for PairedFoldHubRuntime {
    fn drop(&mut self) {
        if let Ok(mut process) = self.process.lock() {
            stop_child(&mut process);
        }
    }
}

impl PairedFoldHubRuntime {
    // The setup tool may only prepare this installation's fixed helper. Never
    // accept an executable path, port, or network destination from the WebView.
    pub(crate) fn connection_preparation_program(&self) -> Result<PathBuf, Value> {
        if crate::desktop_channel::VALIDATION || crate::desktop_channel::PUBLIC || self.headquarters || self.recovery.as_ref().is_some_and(|r| !r.trial_id.is_empty()) {
            return Err(json!({"code":"CONNECTION_PREPARATION_UNAVAILABLE"}));
        }
        Ok(self.resource_dir.join("bodyconditioner-paired-hub.exe"))
    }

    pub fn new<R: Runtime>(app: &AppHandle<R>) -> Result<Self, String> {
        let headquarters = crate::desktop_channel::is_headquarters(&app.config().identifier);
        let resource_dir = normalize_windows_path(
            app.path()
                .resource_dir()
                .map_err(|error| format!("설치 리소스 경로를 확인하지 못했습니다: {error}"))?,
        )
        .join(if headquarters { "resources/headquarters" } else { "paired-hub" });
        let storage = app.try_state::<std::sync::Arc<crate::clinic_storage::ActiveStorage>>().map(|s| s.inner().clone());
        let base_dir = if let Some(storage) = &storage {
            // A blocked boot may construct the runtime, but ensure_running
            // cannot touch any database until the exact workspace is healthy.
            storage.data_root().unwrap_or_else(|_| storage.control_root.join("unavailable"))
        } else if headquarters {
            app.try_state::<crate::desktop_headquarters_profile::HeadquartersProfile>()
                .map(|profile| profile.0.clone())
                .ok_or_else(|| "본사 자료 위치가 확정되지 않았습니다. 기존 자료를 지우지 말고 앱을 다시 시작해 주세요.".to_string())?
        } else { app.path().app_local_data_dir().map_err(|error| {
                format!("연결 도우미 저장 경로를 확인하지 못했습니다: {error}")
            })? };
        let state_dir = normalize_windows_path(base_dir)
            .join(if headquarters { "headquarters-helper" } else { "paired-fold-helper" });
        if storage.as_ref().is_some_and(|s| s.guard(false).is_err()) {
            let mut runtime = Self::from_paths(resource_dir, state_dir);
            runtime.storage = storage;
            return Ok(runtime);
        }
        let recovery = crate::clinic_recovery::RecoveryBoot::load(state_dir, headquarters)?;
        let mut runtime = Self::from_paths(resource_dir, recovery.selected_dir.clone());
        runtime.recovery = Some(recovery);
        runtime.headquarters = headquarters;
        runtime.storage = storage;
        Ok(runtime)
    }

    fn from_paths(resource_dir: PathBuf, state_dir: PathBuf) -> Self {
        Self {
            resource_dir,
            state_dir,
            headquarters: false,
            recovery: None,
            storage: None,
            process: Mutex::new(HubProcessState {
                child: None,
                network_hosts: Vec::new(),
                network_identity: String::new(),
                store_network: None,
                desktop_bridge_token: None,
                last_error: None,
                update_exit: None,
            }),
            update_exit_requested: AtomicBool::new(false),
            update_recovery: Mutex::new(()),
        }
    }

    #[cfg(test)]
    pub(crate) fn new_for_test(resource_dir: PathBuf, state_dir: PathBuf) -> Self {
        Self::from_paths(resource_dir, state_dir)
    }

    pub fn ensure_running(&self, force_restart: bool) -> Result<(), Value> {
        // Ordinary LAN startup/login/install must not depend on tethering APIs.
        // Credentials are supplied only by the explicit fallback preparation.
        self.ensure_running_inner(force_restart, None)
    }
    pub(crate) fn stop_for_storage(&self) {
        if let Ok(mut process) = self.process.lock() {
            if !self.update_exit_requested.load(Ordering::Acquire) { stop_child(&mut process); }
        }
    }

    // Native-only preparation. The caller must already own the all-window exit
    // probe; this is neither an installer command nor a durable installation grant.
    pub(crate) fn prepare_update_exit(&self, request_id: &str, cancelled: &AtomicBool) -> Result<(), Value> {
        if self.headquarters || self.recovery_trial() {
            return Err(update_exit_error("HUB_UPDATE_EXIT_UNAVAILABLE"));
        }
        if let Some(storage) = &self.storage {
            storage.guard(false).map_err(|code| update_exit_error(&code))?;
        }
        let _recovery = self.update_recovery.lock()
            .map_err(|_| update_exit_error("HUB_UPDATE_RECOVERY_UNAVAILABLE"))?;
        if cancelled.load(Ordering::Acquire) { return Err(update_exit_error("HUB_UPDATE_EXIT_CANCELLED")); }
        self.update_exit_requested.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map_err(|_| update_exit_error("HUB_UPDATE_EXIT_IN_PROGRESS"))?;
        let result = (|| {
            let mut process = self.process.lock().map_err(|_| update_exit_error("HUB_STATE_UNAVAILABLE"))?;
            if process.update_exit.is_some() { return Err(update_exit_error("HUB_UPDATE_EXIT_IN_PROGRESS")); }
            let running = process.child.as_mut().ok_or_else(|| update_exit_error("HUB_UPDATE_NOT_READY"))?
                .try_wait().map_err(|_| update_exit_error("HUB_UPDATE_EXIT_UNCONFIRMED"))?.is_none();
            let token = process.desktop_bridge_token.clone().filter(|value| !value.is_empty())
                .ok_or_else(|| update_exit_error("HUB_UPDATE_NOT_READY"))?;
            if !running || !probe_running_helper_readiness(
                process.network_hosts.is_empty(),
                crate::desktop_pairing_qr::loopback_pairing_helper_ready,
                || crate::desktop_paired_hub::loopback_bridge_ready(Some(&token), self.bridge_port()),
            ) {
                return Err(update_exit_error("HUB_UPDATE_NOT_READY"));
            }
            process.update_exit = Some(UpdateExitSnapshot {
                request_id: request_id.into(), store_network: process.store_network.clone(),
                bridge_token: token, recovering: false,
            });
            stop_update_child(&mut process.child, UPDATE_STOP_TIMEOUT)?;
            clear_child_identity(&mut process);
            Ok(())
        })();
        if result.is_err() {
            // Before any drain request there is nothing to restore. Once EOF was
            // requested, retain the fence until the exact child is confirmed gone.
            if self.process.lock().is_ok_and(|process| process.update_exit.is_none()) {
                self.update_exit_requested.store(false, Ordering::Release);
            }
        }
        result
    }

    pub(crate) fn restore_update_exit(&self, request_id: &str) -> Result<bool, Value> {
        let _recovery = self.update_recovery.lock()
            .map_err(|_| update_exit_error("HUB_UPDATE_RECOVERY_UNAVAILABLE"))?;
        let store_network = {
            let mut process = self.process.lock().map_err(|_| update_exit_error("HUB_STATE_UNAVAILABLE"))?;
            let Some(snapshot) = process.update_exit.as_mut() else {
                return if self.update_exit_requested.load(Ordering::Acquire) {
                    Err(update_exit_error("HUB_UPDATE_RECOVERY_UNAVAILABLE"))
                } else { Ok(false) };
            };
            if snapshot.request_id != request_id { return Err(update_exit_error("HUB_UPDATE_EXIT_STALE")); }
            snapshot.recovering = true;
            let store_network = snapshot.store_network.clone();
            // A timeout or failed status read keeps the original child in its
            // single-writer slot. No replacement or forced stop is allowed.
            release_exited_update_child(&mut process.child, UPDATE_STOP_TIMEOUT)?;
            clear_child_identity(&mut process);
            store_network
        };
        self.ensure_running_inner_mode(false, store_network, Some(request_id), true)?;
        let mut process = self.process.lock().map_err(|_| update_exit_error("HUB_STATE_UNAVAILABLE"))?;
        let snapshot = process.update_exit.as_ref().filter(|snapshot| snapshot.request_id == request_id)
            .ok_or_else(|| update_exit_error("HUB_UPDATE_EXIT_STALE"))?;
        let old_token = snapshot.bridge_token.clone();
        let bridge_ready = crate::desktop_paired_hub::loopback_bridge_ready(process.desktop_bridge_token.as_deref(), self.bridge_port());
        let pairing_ready = process.network_hosts.is_empty() || crate::desktop_pairing_qr::loopback_pairing_helper_ready();
        let child_alive = matches!(process.child.as_mut().map(Child::try_wait), Some(Ok(None)));
        if let Err(error) = confirm_update_recovery(&old_token, process.desktop_bridge_token.as_deref(), child_alive, bridge_ready, pairing_ready) {
            if let Some(child) = process.child.as_mut() { drop(child.stdin.take()); }
            return Err(error);
        }
        process.update_exit = None;
        self.update_exit_requested.store(false, Ordering::Release);
        Ok(true)
    }

    fn recover_pending_update_exit(&self) -> Result<(), Value> {
        let request = self.process.lock().map_err(|_| update_exit_error("HUB_STATE_UNAVAILABLE"))?
            .update_exit.as_ref().filter(|snapshot| snapshot.recovering).map(|snapshot| snapshot.request_id.clone());
        match request { Some(request) => self.restore_update_exit(&request).map(|_| ()), None => Ok(()) }
    }

    pub fn ensure_running_for_store_network(
        &self,
        force_restart: bool,
        store_network: crate::store_hotspot::StoreHotspotCredentials,
    ) -> Result<(), Value> {
        if crate::desktop_channel::VALIDATION || crate::desktop_channel::PUBLIC || self.headquarters { return Err(hub_error("EDITION_ACTION_UNAVAILABLE", "이 설치판에서는 매장 Wi-Fi를 만들지 않습니다.")); }
        self.ensure_running_inner(force_restart, Some(store_network))
    }

    pub(crate) fn is_headquarters(&self) -> bool { self.headquarters }
    pub(crate) fn recovery_boot(&self) -> Result<&crate::clinic_recovery::RecoveryBoot, String> {
        self.recovery.as_ref().ok_or_else(|| "복구 실행 정보가 없습니다.".to_string())
    }
    fn recovery_trial(&self) -> bool { self.recovery.as_ref().is_some_and(|boot| !boot.trial_id.is_empty()) }

    pub(crate) fn bridge_port(&self) -> u16 {
        if self.headquarters { crate::desktop_channel::HQ_BRIDGE_PORT } else { crate::desktop_channel::STORE_BRIDGE_PORT }
    }

    fn ensure_running_inner(
        &self,
        force_restart: bool,
        store_network: Option<crate::store_hotspot::StoreHotspotCredentials>,
    ) -> Result<(), Value> {
        self.ensure_running_inner_mode(force_restart, store_network, None, true)
    }

    pub(crate) fn ensure_running_for_request(&self) -> Result<(), Value> {
        // The request itself checks the authenticated local bridge. Do not put
        // a second health request (including the phone pairing listener) in
        // front of an ordinary PC request. Startup and the network monitor
        // still check both services; storage, process and network checks stay.
        self.ensure_running_inner_mode(false, None, None, false)
    }

    fn ensure_running_inner_mode(
        &self,
        force_restart: bool,
        store_network: Option<crate::store_hotspot::StoreHotspotCredentials>,
        update_recovery: Option<&str>,
        verify_readiness: bool,
    ) -> Result<(), Value> {
        if self.update_exit_requested.load(Ordering::Acquire) && update_recovery.is_none() {
            return Err(update_exit_error("HUB_UPDATE_EXIT_IN_PROGRESS"));
        }
        if let Some(storage) = &self.storage {
            if let Err(code) = storage.guard(false) {
                if update_recovery.is_none() { self.stop_for_storage(); }
                return Err(hub_error(&code, "작업 저장장치를 확인해주세요. 다른 위치에 빈 자료를 만들지 않습니다."));
            }
            if self.recovery.is_none() { return Err(hub_error("STORAGE_RESTART_REQUIRED", "저장장치를 다시 연결한 뒤 프로그램을 완전히 종료하고 다시 열어주세요.")); }
        }
        if let Some(boot) = &self.recovery { boot.check_required_files().map_err(|message| hub_error("ARCHIVE_RECOVERY_NOT_READY", &message))?; }
        let topology = if !self.phone_lan_allowed() || self.recovery_trial() { None } else {
            detect_optional_private_ipv4_topology()
                .map_err(|message| hub_error("HUB_NETWORK_UNAVAILABLE", &message))?
        };
        // Local PIN, charts and outbound HQ access must not depend on a phone LAN.
        // No eligible LAN means no inbound listener, not a public/virtual fallback.
        let loopback_only = topology.is_none();
        let network_hosts = topology.as_ref().map(|value| value.ordered_hosts.clone()).unwrap_or_default();
        let network_identity = topology.as_ref().map(|value| value.listener_identity.clone()).unwrap_or_else(|| {
            if self.headquarters { "headquarters-loopback" } else { "store-desktop-only" }.to_string()
        });
        let mut process = self.process.lock().map_err(|_| {
            hub_error(
                "HUB_STATE_UNAVAILABLE",
                "PC 연결 도우미 상태를 확인하지 못했습니다.",
            )
        })?;

        // A monitor/login which passed the first check before the update fence
        // must not replace a draining process after acquiring its single-writer slot.
        let recovering = update_recovery.is_some_and(|id| process.update_exit.as_ref()
            .is_some_and(|snapshot| snapshot.request_id == id && snapshot.recovering));
        if self.update_exit_requested.load(Ordering::Acquire) && !recovering
            || update_recovery.is_some() && !recovering {
            return Err(update_exit_error("HUB_UPDATE_EXIT_IN_PROGRESS"));
        }
        if recovering && process.child.is_some() {
            return Err(update_exit_error("HUB_UPDATE_EXIT_UNCONFIRMED"));
        }

        let child_alive = match process.child.as_mut() {
            Some(child) => match observed_helper_child_alive(child.try_wait(), force_restart) {
                Ok(alive) => alive,
                Err(code) => {
                    let message = "PC 연결 도우미의 실행 상태를 확인하지 못했습니다. 진행 중인 작업과 연결은 유지됩니다. 잠시 뒤 다시 확인해주세요.";
                    process.last_error = Some(message.to_string());
                    return Err(hub_error(code, message));
                }
            },
            None => false,
        };

        let store_network_matches =
            store_network.is_none() || process.store_network == store_network;
        if should_refresh_helper_network(child_alive, force_restart, store_network_matches,
            process.network_hosts == network_hosts && process.network_identity == network_identity)
        {
            // A changed interface is not a changed authority/runtime. Keep the
            // bridge, token and current employee session in the same process.
            let refresh = (|| -> Result<(), String> {
                let paths = prepare_runtime_files_mode(&self.resource_dir, &self.state_dir,
                    &network_hosts, self.headquarters, self.recovery_trial())?;
                let request_id = generate_desktop_bridge_token()?;
                let message = network_refresh_message(&request_id, topology.as_ref(), &paths.certificate);
                let child = process.child.as_mut().ok_or("PC 연결 도우미가 없습니다.")?;
                send_network_refresh(child, &message)?;
                wait_for_network_refresh(child, &paths.log_path, &request_id)
            })();
            if let Err(detail) = refresh {
                return finish_failed_network_refresh(&mut process, detail, |token| {
                    crate::desktop_paired_hub::loopback_bridge_ready(token, self.bridge_port())
                });
            }
            process.network_hosts = network_hosts;
            process.network_identity = network_identity;
            process.last_error = None;
            return Ok(());
        }
        let helper_ready = child_alive
            && !force_restart
            && process.network_hosts == network_hosts
            && process.network_identity == network_identity
            && store_network_matches
            && request_readiness(verify_readiness, || probe_running_helper_readiness(
                loopback_only,
                crate::desktop_pairing_qr::loopback_pairing_helper_ready,
                || crate::desktop_paired_hub::loopback_bridge_ready(
                    process.desktop_bridge_token.as_deref(),
                    self.bridge_port(),
                ),
            ));
        if can_reuse_running_helper(
            child_alive,
            force_restart,
            process.network_hosts == network_hosts && process.network_identity == network_identity,
            store_network_matches,
            helper_ready,
        ) {
            return Ok(());
        }
        if child_alive
            && !force_restart
            && process.network_hosts == network_hosts
            && process.network_identity == network_identity
            && store_network_matches
            && !helper_ready
        {
            // A busy helper can miss the short pairing probe while protecting
            // enrollment files. Missing a reply is not proof that it stopped.
            // Preserve its session, pending operations and token; never replay
            // an uncertain operation against an automatically replaced helper.
            match process.child.as_mut().map(Child::try_wait) {
                Some(Ok(Some(_))) => {}, // A confirmed exit still recovers below.
                _ => {
                    let message = "PC 연결 도우미의 응답을 아직 확인하지 못했습니다. 진행 중인 작업과 연결은 유지됩니다. 잠시 뒤 같은 작업을 다시 확인해주세요.";
                    process.last_error = Some(message.to_string());
                    return Err(hub_error("HUB_RESPONSE_UNCONFIRMED", message));
                },
            }
        }
        if !recovering { stop_child(&mut process); }

        let paths = prepare_runtime_files_mode(&self.resource_dir, &self.state_dir, &network_hosts, self.headquarters, self.recovery_trial())
            .map_err(|message| hub_error("HUB_PREPARATION_FAILED", &message))?;
        let log = File::create(&paths.log_path).map_err(|error| {
            hub_error(
                "HUB_LOG_UNAVAILABLE",
                &format!("연결 도우미 로그를 준비하지 못했습니다: {error}"),
            )
        })?;
        let log_error = log.try_clone().map_err(|error| {
            hub_error(
                "HUB_LOG_UNAVAILABLE",
                &format!("연결 도우미 로그를 준비하지 못했습니다: {error}"),
            )
        })?;

        let desktop_bridge_token = generate_desktop_bridge_token().map_err(|message| {
            hub_error(
                "HUB_BRIDGE_TOKEN_UNAVAILABLE",
                &format!("PC 내부 연결 토큰을 만들지 못했습니다: {message}"),
            )
        })?;
        let mut command = Command::new(&paths.node_executable);
        crate::desktop_channel::configure_child(&mut command);
        command.arg(if self.recovery_trial() { self.resource_dir.join("scripts/start-clinic-recovery.mjs") } else { paths.entry_script.clone() });
        if let Some(boot) = &self.recovery {
            command.env("BC_RECOVERY_ROOT", &boot.root).env("BC_RECOVERY_SET", &boot.set_id)
                .env("BC_RECOVERY_TRIAL", &boot.trial_id).env("BC_RECOVERY_EDITION", if self.headquarters { "headquarters" } else { "store" });
        }
        if let Some(topology) = topology.as_ref() {
            for host in &topology.lan_hosts {
                command.args(["--host", &host.to_string()]);
            }
            if let Some(host) = topology.store_hotspot_host {
                command.args(["--hotspot-host", &host.to_string()]);
            }
            command.args(["--port", &HUB_PORT.to_string()]).args(["--realm", REALM_ID])
                .arg("--cert").arg(&paths.certificate).arg("--key").arg(&paths.private_key);
        } else if !self.headquarters && !self.recovery_trial() {
            command.arg("--desktop-only").args(["--realm", REALM_ID])
                .arg("--cert").arg(&paths.certificate).arg("--key").arg(&paths.private_key);
        }
        command
            .arg("--db")
            .arg(&paths.hub_database)
            .arg("--security-db")
            .arg(&paths.security_database)
            .arg("--pepper-file")
            .arg(&paths.pepper_file)
            .args(["--parent-pid", &std::process::id().to_string()])
            .current_dir(&self.resource_dir)
            .env_remove("NODE_OPTIONS")
            .env_remove("NODE_PATH")
            .env_remove("BC_PAIRING_PIN")
            .env_remove("BC_STORE_WIFI_SSID")
            .env_remove("BC_STORE_WIFI_PASSPHRASE")
            .env("BC_DESKTOP_BRIDGE_TOKEN", &desktop_bridge_token)
            .stdin(Stdio::piped())
            .stdout(Stdio::from(log))
            .stderr(Stdio::from(log_error))
            .creation_flags(CREATE_NO_WINDOW);

        if let Some(credentials) = store_network.as_ref() {
            command
                .env("BC_STORE_WIFI_SSID", &credentials.ssid)
                .env("BC_STORE_WIFI_PASSPHRASE", &credentials.passphrase);
        }

        let child = command.spawn().map_err(|error| {
            hub_error(
                "HUB_START_FAILED",
                &format!("설치된 PC 연결 도우미를 시작하지 못했습니다: {error}"),
            )
        })?;
        process.child = Some(child);
        process.network_hosts = network_hosts;
        process.network_identity = network_identity;
        process.store_network = store_network;
        process.desktop_bridge_token = Some(desktop_bridge_token);
        process.last_error = None;
        if let Err(message) = wait_for_loopback_helper_readiness(&mut process, loopback_only, self.bridge_port()) {
            process.last_error = Some(message.clone());
            finish_failed_helper_readiness(&mut process, recovering);
            return Err(hub_error("HUB_READINESS_TIMEOUT", &message));
        }
        Ok(())
    }

    pub fn last_error_message(&self) -> Option<String> {
        self.process
            .lock()
            .ok()
            .and_then(|process| process.last_error.clone())
    }

    fn phone_lan_allowed(&self) -> bool {
        !self.headquarters && !crate::desktop_channel::PUBLIC
            && (!crate::desktop_channel::VALIDATION || crate::desktop_channel::FIELD_VISIT_DEVELOPMENT)
    }

    pub(crate) fn network_topology(&self) -> Result<HubNetworkTopology, Value> {
        if !self.phone_lan_allowed() { return Err(hub_error("EDITION_ACTION_UNAVAILABLE", "이 설치판은 휴대폰 연결 서비스를 제공하지 않습니다.")); }
        detect_private_ipv4_topology()
            .map_err(|message| hub_error("HUB_NETWORK_UNAVAILABLE", &message))
    }

    pub(crate) fn primary_endpoint(&self) -> Result<String, Value> {
        let topology = self.network_topology()?;
        self.require_current_network(&topology)?;
        let host = topology.ordered_hosts.first().ok_or_else(|| {
            hub_error(
                "HUB_NETWORK_UNAVAILABLE",
                "PC의 안전한 사설 연결 주소를 찾지 못했습니다.",
            )
        })?;
        Ok(format!("https://{host}:{HUB_PORT}"))
    }

    fn require_current_network(&self, topology: &HubNetworkTopology) -> Result<(), Value> {
        let process = self.process.lock().map_err(|_| hub_error("HUB_STATE_UNAVAILABLE", "PC 연결 도우미 상태를 확인하지 못했습니다."))?;
        if process.network_identity != topology.listener_identity || process.network_hosts != topology.ordered_hosts {
            return Err(hub_error("HUB_NETWORK_UNAVAILABLE", "휴대폰 연결 주소를 갱신하고 있습니다. PC 업무는 계속할 수 있습니다."));
        }
        Ok(())
    }

    // Observation only; never start/restart/drain a service for this request.
    pub(crate) fn startup_bridge_token(&self) -> Result<String, Value> {
        if self.headquarters || self.recovery_trial() { return Err(update_exit_error("INSTALL_STARTUP_HUB_UNAVAILABLE")); }
        let mut process = self.process.lock().map_err(|_| update_exit_error("HUB_STATE_UNAVAILABLE"))?;
        if !matches!(process.child.as_mut().map(Child::try_wait), Some(Ok(None))) || process.update_exit.is_some() {
            return Err(update_exit_error("INSTALL_STARTUP_HUB_UNAVAILABLE"));
        }
        process.desktop_bridge_token.clone().filter(|t| !t.is_empty()).ok_or_else(|| update_exit_error("INSTALL_STARTUP_HUB_UNAVAILABLE"))
    }

    pub(crate) fn desktop_bridge_token(&self) -> Result<String, Value> {
        self.process
            .lock()
            .ok()
            .and_then(|process| process.desktop_bridge_token.clone())
            .filter(|token| {
                token.len() == 64 && token.as_bytes().iter().all(|byte| byte.is_ascii_hexdigit())
            })
            .ok_or_else(|| {
                hub_error(
                    "HUB_BRIDGE_TOKEN_UNAVAILABLE",
                    "PC 내부 연결 토큰이 준비되지 않았습니다.",
                )
            })
    }
}

fn observed_helper_child_alive(
    observed: std::io::Result<Option<std::process::ExitStatus>>,
    force_restart: bool,
) -> Result<bool, &'static str> {
    match observed {
        Ok(None) => Ok(true),
        Ok(Some(_)) => Ok(false),
        Err(_) if force_restart => Ok(false),
        Err(_) => Err("HUB_RESPONSE_UNCONFIRMED"),
    }
}

fn request_readiness(verify_readiness: bool, probe: impl FnOnce() -> bool) -> bool {
    !verify_readiness || probe()
}

fn finish_failed_network_refresh(process: &mut HubProcessState, detail: String,
    authenticated_bridge_probe: impl FnOnce(Option<&str>) -> bool) -> Result<(), Value> {
    // A failed/timed-out rebind may have removed old listeners. Even a return
    // to the old address must retry. This is a LAN fault, not an auth failure.
    process.network_identity.clear();
    process.last_error = Some(detail);
    if matches!(process.child.as_mut().map(Child::try_wait), Some(Ok(None)))
        && authenticated_bridge_probe(process.desktop_bridge_token.as_deref()) {
        return Ok(());
    }
    Err(hub_error("HUB_RESPONSE_UNCONFIRMED",
        "PC 연결 도우미의 응답을 아직 확인하지 못했습니다. 진행 중인 작업과 연결은 유지됩니다. 잠시 뒤 같은 작업을 다시 확인해주세요."))
}

fn should_refresh_helper_network(alive: bool, force_restart: bool,
    store_network_matches: bool, network_matches: bool) -> bool {
    alive && !force_restart && store_network_matches && !network_matches
}

fn network_refresh_message(request_id: &str, topology: Option<&HubNetworkTopology>, certificate: &Path) -> Value {
    json!({
        "type": "update-network", "requestId": request_id,
        "hosts": topology.map(|value| value.lan_hosts.iter().map(Ipv4Addr::to_string).collect::<Vec<_>>()).unwrap_or_default(),
        "hotspotHost": topology.and_then(|value| value.store_hotspot_host).map(|host| host.to_string()),
        "port": HUB_PORT, "certificatePath": certificate,
    })
}

fn send_network_refresh(child: &mut Child, message: &Value) -> Result<(), String> {
    let input = child.stdin.as_mut().ok_or("PC 연결 도우미의 내부 연결이 없습니다.")?;
    writeln!(input, "{message}").and_then(|_| input.flush())
        .map_err(|error| format!("네트워크 갱신을 전달하지 못했습니다: {error}"))
}

fn network_refresh_result(log: &str, request_id: &str) -> Option<bool> {
    log.lines().filter_map(|line| line.strip_prefix("NETWORK_UPDATED "))
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .find(|message| message["requestId"].as_str() == Some(request_id))
        .and_then(|message| message["ok"].as_bool())
}

fn wait_for_network_refresh(child: &mut Child, log_path: &Path, request_id: &str) -> Result<(), String> {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        // The existing private log is the acknowledgement channel. Read only
        // its tail; no network management listener or session snapshot is added.
        if let Ok(mut log) = File::open(log_path) {
            let length = log.metadata().map(|value| value.len()).unwrap_or_default();
            let _ = log.seek(SeekFrom::Start(length.saturating_sub(65_536)));
            let mut bytes = Vec::new();
            if log.read_to_end(&mut bytes).is_ok() {
                if let Some(ok) = network_refresh_result(&String::from_utf8_lossy(&bytes), request_id) {
                    return if ok { Ok(()) } else { Err("네트워크 리스너 갱신을 완료하지 못했습니다.".into()) };
                }
            }
        }
        match child.try_wait() {
            Ok(None) => {},
            _ => return Err("네트워크 갱신 중 도우미의 실행 상태를 확인하지 못했습니다.".into()),
        }
        if Instant::now() >= deadline { return Err("네트워크 갱신 응답을 아직 확인하지 못했습니다.".into()); }
        thread::sleep(Duration::from_millis(50));
    }
}

fn can_reuse_running_helper(
    child_alive: bool,
    force_restart: bool,
    host_matches: bool,
    store_network_matches: bool,
    loopback_ready: bool,
) -> bool {
    child_alive && !force_restart && host_matches && store_network_matches && loopback_ready
}

fn probe_running_helper_readiness(
    loopback_only: bool,
    mut pairing_probe: impl FnMut() -> bool,
    mut authenticated_bridge_probe: impl FnMut() -> bool,
) -> bool {
    let pairing_ready = loopback_only || pairing_probe();
    // Always check the authenticated bridge even if the 350 ms QR probe missed
    // a busy event loop. Its existing deadline is unchanged. When it responds,
    // verify the pairing listener once more before reporting readiness.
    let bridge_ready = authenticated_bridge_probe();
    bridge_ready && (pairing_ready || pairing_probe())
}

fn finish_failed_helper_readiness(process: &mut HubProcessState, recovering: bool) {
    if recovering {
        // An unsuccessful update recovery must drain, while retaining its
        // handle and fence until a later observation proves that it exited.
        if let Some(child) = process.child.as_mut() { drop(child.stdin.take()); }
    } else if matches!(process.child.as_mut().map(Child::try_wait), Some(Ok(Some(_)))) {
        process.child = None;
        clear_child_identity(process);
    }
    // A readiness deadline is not proof of exit. Keep a live or unconfirmed
    // startup process, its stdin and token so it can finish initialization.
    // The next authenticated request/monitor probes that same instance.
}

fn wait_for_loopback_helper_readiness(process: &mut HubProcessState, headquarters: bool, port: u16) -> Result<(), String> {
    let deadline = Instant::now() + HELPER_READINESS_TIMEOUT;
    loop {
        if (headquarters || crate::desktop_pairing_qr::loopback_pairing_helper_ready())
            && crate::desktop_paired_hub::loopback_bridge_ready(
                process.desktop_bridge_token.as_deref(),
                port,
            )
        {
            return Ok(());
        }
        if let Some(child) = process.child.as_mut() {
            match child.try_wait() {
                Ok(Some(status)) => {
                    return Err(format!(
                        "PC 연결 도우미가 준비되기 전에 종료되었습니다: {status}"
                    ));
                }
                Err(error) => {
                    return Err(format!(
                        "PC 연결 도우미 준비 상태를 확인하지 못했습니다: {error}"
                    ));
                }
                Ok(None) => {}
            }
        } else {
            return Err("PC 연결 도우미 프로세스가 시작되지 않았습니다.".to_string());
        }
        if Instant::now() >= deadline {
            return Err(
                "PC 연결 도우미의 준비가 지연되고 있습니다. 실행 중인 도우미와 연결은 유지됩니다. 잠시 뒤 다시 확인해주세요.".to_string(),
            );
        }
        thread::sleep(HELPER_READINESS_POLL_INTERVAL);
    }
}

fn generate_desktop_bridge_token() -> Result<String, String> {
    let mut bytes = [0_u8; 32];
    fill_random(&mut bytes).map_err(|error| error.to_string())?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

pub fn start_network_monitor<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    thread::Builder::new()
        .name("bodyconditioner-paired-hub-monitor".to_string())
        .spawn(move || loop {
            let runtime = app.state::<PairedFoldHubRuntime>();
            // Recovery belongs only to an already failed/cancelled update attempt.
            // It never asks a healthy service to drain or creates a new attempt.
            let _ = runtime.recover_pending_update_exit();
            let _ = runtime.ensure_running(false);
            thread::sleep(NETWORK_MONITOR_INTERVAL);
        })
        .map(|_| ())
        .map_err(|error| format!("PC 연결 도우미 자동 감시를 시작하지 못했습니다: {error}"))
}

struct RuntimePaths {
    node_executable: PathBuf,
    entry_script: PathBuf,
    hub_database: PathBuf,
    security_database: PathBuf,
    pepper_file: PathBuf,
    certificate: PathBuf,
    private_key: PathBuf,
    log_path: PathBuf,
}

fn prepare_runtime_files(
    resource_dir: &Path,
    state_dir: &Path,
    network_hosts: &[Ipv4Addr],
) -> Result<RuntimePaths, String> {
    prepare_runtime_files_for_edition(resource_dir, state_dir, network_hosts, false)
}

fn prepare_runtime_files_for_edition(resource_dir: &Path, state_dir: &Path, network_hosts: &[Ipv4Addr], headquarters: bool) -> Result<RuntimePaths, String> {
    prepare_runtime_files_mode(resource_dir, state_dir, network_hosts, headquarters, false)
}
fn prepare_runtime_files_mode(resource_dir: &Path, state_dir: &Path, network_hosts: &[Ipv4Addr], headquarters: bool, recovery_trial: bool) -> Result<RuntimePaths, String> {
    let node_executable = resource_dir.join(if headquarters { "bodyconditioner-headquarters-service.exe" } else { "bodyconditioner-paired-hub.exe" });
    let entry_script = resource_dir
        .join("scripts")
        .join(if headquarters { "start-headquarters-desktop.mjs" } else { "start-paired-synthetic-hub.mjs" });
    let package_manifest = resource_dir.join("runtime-manifest.json");
    for required in [&node_executable, &entry_script, &package_manifest] {
        if !required.is_file() {
            return Err(format!(
                "설치 파일에서 Fold 연결 도우미를 찾지 못했습니다. 앱을 다시 설치해 주세요: {}",
                required.display()
            ));
        }
    }

    let db_dir = state_dir.join("db");
    let secret_dir = state_dir.join("secrets");
    let certificate_dir = state_dir.join("certificates");
    let log_dir = state_dir.join("logs");
    for directory in [&db_dir, &secret_dir, &certificate_dir, &log_dir] {
        fs::create_dir_all(directory)
            .map_err(|error| format!("연결 도우미 폴더를 만들지 못했습니다: {error}"))?;
    }

    let pepper_file = secret_dir.join("security-pepper.bin");
    ensure_pepper(&pepper_file)?;
    // Keep the existing key and a valid certificate in store recovery archives,
    // even when there is no LAN listener. A certificate does not open a socket.
    let certificate_hosts = if network_hosts.is_empty() { vec![Ipv4Addr::LOCALHOST] } else { network_hosts.to_vec() };
    let host_key = certificate_hosts
        .iter()
        .map(Ipv4Addr::to_string)
        .collect::<Vec<_>>()
        .join("_");
    let certificate = certificate_dir.join(format!("paired-hub-stable-{host_key}.pem"));
    let private_key = certificate_dir.join("paired-hub-stable-key.pem");
    if !headquarters && !recovery_trial {
        ensure_certificate(&certificate, &private_key, &certificate_hosts)?;
    }

    Ok(RuntimePaths {
        node_executable,
        entry_script,
        hub_database: db_dir.join("paired-fold-hub.sqlite"),
        security_database: db_dir.join("paired-fold-security.sqlite"),
        pepper_file,
        certificate,
        private_key,
        log_path: log_dir.join("paired-fold-helper.log"),
    })
}

fn normalize_windows_path(path: PathBuf) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(network) = text.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{network}"));
    }
    if let Some(local) = text.strip_prefix(r"\\?\") {
        return PathBuf::from(local);
    }
    path
}

fn ensure_pepper(path: &Path) -> Result<(), String> {
    if path.is_file() {
        let length = fs::metadata(path)
            .map_err(|error| format!("연결 보안 파일을 확인하지 못했습니다: {error}"))?
            .len();
        if length >= 32 {
            return Ok(());
        }
        return Err("기존 연결 보안 파일이 손상되어 자동으로 덮어쓰지 않았습니다.".to_string());
    }
    let mut pepper = [0_u8; 32];
    fill_random(&mut pepper)
        .map_err(|error| format!("연결 보안 난수를 만들지 못했습니다: {error}"))?;
    fs::write(path, pepper)
        .map_err(|error| format!("연결 보안 파일을 저장하지 못했습니다: {error}"))
}

fn ensure_certificate(
    cert_path: &Path,
    key_path: &Path,
    network_hosts: &[Ipv4Addr],
) -> Result<(), String> {
    if cert_path.is_file() && !key_path.is_file() {
        return Err(
            "고정 연결 개인키 없이 인증서만 남아 있어 자동으로 덮어쓰지 않았습니다.".to_string(),
        );
    }

    let key_pair = load_or_create_stable_key(key_path)?;
    let existing_certificate = if cert_path.is_file() {
        Some(fs::read_to_string(cert_path).map_err(|error| format!("연결 인증서를 읽지 못했습니다: {error}"))?)
    } else { None };
    let key_matches = existing_certificate.as_ref()
        .map(|pem| certificate_matches_key(pem, &key_pair)).transpose()?.unwrap_or(false);
    if key_matches && !certificate_needs_renewal(cert_path)? {
        return Ok(());
    }

    let mut params = CertificateParams::new(Vec::<String>::new())
        .map_err(|error| format!("연결 인증서 설정을 만들지 못했습니다: {error}"))?;
    let mut distinguished_name = DistinguishedName::new();
    distinguished_name.push(DnType::CommonName, "BodyConditioner Synthetic Paired Hub");
    params.distinguished_name = distinguished_name;
    if network_hosts.is_empty() {
        return Err("연결 인증서에 넣을 사설 주소가 없습니다.".to_string());
    }
    for host in network_hosts {
        params
            .subject_alt_names
            .push(SanType::IpAddress(IpAddr::V4(*host)));
    }
    let certificate = params
        .self_signed(&key_pair)
        .map_err(|error| format!("연결 인증서를 만들지 못했습니다: {error}"))?;
    // An IP-specific certificate can outlive a copied/restored certificate set.
    // The existing stable private key remains authoritative: never replace it
    // or erase phone registrations to repair an unrelated certificate.
    let nonce = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH)
        .unwrap_or_default().as_nanos();
    if let Some(previous) = existing_certificate.as_ref().filter(|_| !key_matches) {
        let backup = cert_path.with_extension(format!("mismatch-{nonce}.pem"));
        let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&backup)
            .map_err(|error| format!("이전 연결 인증서를 보관하지 못했습니다: {error}"))?;
        use std::io::Write;
        file.write_all(previous.as_bytes()).and_then(|_| file.sync_all())
            .map_err(|error| format!("이전 연결 인증서를 보관하지 못했습니다: {error}"))?;
    }
    let replacement = cert_path.with_extension(format!("replacement-{nonce}.tmp"));
    let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&replacement)
        .map_err(|error| format!("연결 인증서를 저장하지 못했습니다: {error}"))?;
    use std::io::Write;
    file.write_all(certificate.pem().as_bytes()).and_then(|_| file.sync_all())
        .map_err(|error| format!("연결 인증서를 저장하지 못했습니다: {error}"))?;
    drop(file);
    fs::rename(&replacement, cert_path)
        .map_err(|error| format!("연결 인증서를 교체하지 못했습니다: {error}"))?;
    Ok(())
}

fn certificate_matches_key(pem: &str, key_pair: &KeyPair) -> Result<bool, String> {
    let invalid = || "기존 연결 인증서를 해석하지 못했습니다. 원본과 고정 연결 키는 유지됩니다.".to_string();
    let body = pem.trim().strip_prefix("-----BEGIN CERTIFICATE-----")
        .and_then(|value| value.strip_suffix("-----END CERTIFICATE-----")).ok_or_else(invalid)?;
    let encoded: String = body.chars().filter(|value| !value.is_ascii_whitespace()).collect();
    let der = base64::engine::general_purpose::STANDARD.decode(encoded).map_err(|_| invalid())?;
    // Use Windows' X.509 parser; compare the complete SPKI, including algorithm
    // parameters, rather than searching for public-key bytes inside the file.
    let context = unsafe { CertCreateCertificateContext(X509_ASN_ENCODING, &der) };
    if context.is_null() { return Err(invalid()); }
    let result = (|| {
        let info = unsafe { (*context).pCertInfo };
        if info.is_null() { return Err(invalid()); }
        let public_key = unsafe { &(*info).SubjectPublicKeyInfo };
        let mut size = 0_u32;
        unsafe { CryptEncodeObject(X509_ASN_ENCODING, X509_PUBLIC_KEY_INFO,
            std::ptr::from_ref(public_key).cast(), None, &mut size) }.map_err(|_| invalid())?;
        if size == 0 || size > 65_536 { return Err(invalid()); }
        let mut spki = vec![0_u8; size as usize];
        unsafe { CryptEncodeObject(X509_ASN_ENCODING, X509_PUBLIC_KEY_INFO,
            std::ptr::from_ref(public_key).cast(), Some(spki.as_mut_ptr()), &mut size) }.map_err(|_| invalid())?;
        spki.truncate(size as usize);
        Ok(spki == key_pair.subject_public_key_info())
    })();
    unsafe { let _ = CertFreeCertificateContext(Some(context)); }
    result
}

fn load_or_create_stable_key(key_path: &Path) -> Result<KeyPair, String> {
    if key_path.is_file() {
        let pem = fs::read_to_string(key_path)
            .map_err(|error| format!("고정 연결 개인키를 읽지 못했습니다: {error}"))?;
        return KeyPair::from_pem(&pem).map_err(|error| {
            format!("고정 연결 개인키가 손상되었습니다. 자동으로 덮어쓰지 않았습니다: {error}")
        });
    }

    let key_pair = KeyPair::generate_for(&PKCS_ECDSA_P256_SHA256)
        .map_err(|error| format!("고정 연결 인증서 키를 만들지 못했습니다: {error}"))?;
    fs::write(key_path, key_pair.serialize_pem())
        .map_err(|error| format!("고정 연결 개인키를 저장하지 못했습니다: {error}"))?;
    Ok(key_pair)
}

fn certificate_needs_renewal(path: &Path) -> Result<bool, String> {
    let modified = fs::metadata(path)
        .and_then(|metadata| metadata.modified())
        .map_err(|error| format!("연결 인증서 날짜를 확인하지 못했습니다: {error}"))?;
    Ok(SystemTime::now()
        .duration_since(modified)
        .unwrap_or_default()
        >= CERTIFICATE_RENEW_AFTER)
}

fn select_network_topology(
    adapter_candidates: impl IntoIterator<Item = PhysicalLanCandidate>,
    store_hotspot_host: Option<Ipv4Addr>,
) -> Result<HubNetworkTopology, String> {
    select_optional_network_topology(adapter_candidates, store_hotspot_host).ok_or_else(||
        "휴대폰과 연결할 매장 내부 네트워크가 없습니다. PC 업무와 본사 연결은 사용할 수 있습니다. 휴대폰 연결은 PC와 같은 매장 공유기 Wi-Fi에서 다시 확인해주세요.".to_string())
}

fn select_optional_network_topology(
    adapter_candidates: impl IntoIterator<Item = PhysicalLanCandidate>,
    store_hotspot_host: Option<Ipv4Addr>,
) -> Option<HubNetworkTopology> {
    let adapter_candidates: Vec<_> = adapter_candidates.into_iter().collect();
    let store_hotspot_host = store_hotspot_host.filter(|address| {
        address.is_private()
            && !address.is_loopback()
            && !address.is_unspecified()
            && adapter_candidates.iter().any(|candidate| {
                candidate.host == *address && is_hotspot_downstream_candidate(candidate)
            })
    });
    let lan_candidates = select_physical_lan_candidates(adapter_candidates, store_hotspot_host);
    let lan_candidate = lan_candidates.first();
    let lan_host = lan_candidate.as_ref().map(|candidate| candidate.host);
    let lan_interface_luid = lan_candidate
        .as_ref()
        .map(|candidate| format!("{:016x}", candidate.interface_luid));
    let lan_hosts: Vec<_> = lan_candidates
        .iter()
        .map(|candidate| candidate.host)
        .collect();
    let mut ordered_hosts = lan_hosts.clone();
    if let Some(address) = store_hotspot_host {
        if !ordered_hosts.contains(&address) {
            ordered_hosts.push(address);
        }
    }
    if ordered_hosts.is_empty() {
        return None;
    }
    let listener_identity = lan_candidates
        .iter()
        .map(|candidate| format!("lan:{:016x}@{}", candidate.interface_luid, candidate.host))
        .chain(store_hotspot_host.map(|host| format!("store-hotspot@{host}")))
        .collect::<Vec<_>>()
        .join("|");
    Some(HubNetworkTopology {
        lan_host,
        lan_hosts,
        lan_interface_luid,
        store_hotspot_host,
        ordered_hosts,
        listener_identity,
        primary_path: if lan_host.is_some() {
            "lan"
        } else {
            "store-hotspot"
        },
        fallback_available: lan_host.is_some() && store_hotspot_host.is_some(),
        exact_host_tls_only: true,
        plain_http_allowed: false,
        synthetic_data_only: true,
    })
}

// A private .1 address alone may belong to Hyper-V, WSL or another physical
// LAN. Accept the legacy hotspot hint only on an active downstream Wi-Fi
// adapter, never on virtual Ethernet or a gateway-bearing upstream interface.
fn is_hotspot_downstream_candidate(candidate: &PhysicalLanCandidate) -> bool {
    let name = candidate.display_name.to_ascii_lowercase();
    candidate.operational_up
        && candidate.host.is_private()
        && candidate.interface_type == IF_TYPE_IEEE80211
        && !candidate.has_ipv4_gateway
        && (candidate.hardware_interface
            || name.contains("wi-fi direct")
            || name.contains("wireless hosted network"))
        && !["vpn", "tunnel", "hyper-v", "vethernet", "wsl"]
            .iter()
            .any(|marker| name.contains(marker))
}

fn select_physical_lan_candidate(
    candidates: impl IntoIterator<Item = PhysicalLanCandidate>,
    store_hotspot_host: Option<Ipv4Addr>,
) -> Option<PhysicalLanCandidate> {
    select_physical_lan_candidates(candidates, store_hotspot_host)
        .into_iter()
        .next()
}

fn select_physical_lan_candidates(
    candidates: impl IntoIterator<Item = PhysicalLanCandidate>,
    store_hotspot_host: Option<Ipv4Addr>,
) -> Vec<PhysicalLanCandidate> {
    let mut eligible = candidates
        .into_iter()
        .filter(|candidate| {
            candidate.operational_up
                && candidate.hardware_interface
                && candidate.has_ipv4_gateway
                && matches!(
                    candidate.interface_type,
                    IF_TYPE_ETHERNET_CSMACD | IF_TYPE_IEEE80211
                )
                && candidate.host.is_private()
                && !candidate.host.is_loopback()
                && !candidate.host.is_unspecified()
                && Some(candidate.host) != store_hotspot_host
                && !looks_like_virtual_adapter(&candidate.display_name)
        })
        .collect::<Vec<_>>();
    eligible.sort_by(|left, right| {
        physical_interface_rank(left.interface_type)
            .cmp(&physical_interface_rank(right.interface_type))
            .then(left.ipv4_metric.cmp(&right.ipv4_metric))
            .then(left.interface_luid.cmp(&right.interface_luid))
            .then(left.host.octets().cmp(&right.host.octets()))
    });
    // One verified physical Ethernet and one verified physical Wi-Fi may both
    // be reachable from the shop. Never include arbitrary VPN/virtual adapters.
    let mut selected: Vec<PhysicalLanCandidate> = Vec::with_capacity(2);
    for candidate in eligible {
        if !selected.iter().any(|item| {
            item.interface_type == candidate.interface_type || item.host == candidate.host
        }) {
            selected.push(candidate);
        }
    }
    selected
}

fn physical_interface_rank(interface_type: u32) -> u8 {
    match interface_type {
        IF_TYPE_ETHERNET_CSMACD => 0,
        IF_TYPE_IEEE80211 => 1,
        _ => 2,
    }
}

fn looks_like_virtual_adapter(display_name: &str) -> bool {
    let normalized = display_name.to_ascii_lowercase();
    [
        "hyper-v",
        "vethernet",
        "virtual",
        "wsl",
        "vpn",
        "tunnel",
        "tap-",
        "tap ",
        "tailscale",
        "wireguard",
        "zerotier",
        "loopback",
        "wi-fi direct",
    ]
    .iter()
    .any(|marker| normalized.contains(marker))
}

fn detect_private_ipv4_topology() -> Result<HubNetworkTopology, String> {
    detect_optional_private_ipv4_topology()?.ok_or_else(||
        "휴대폰과 연결할 매장 내부 네트워크가 없습니다. PC 업무와 본사 연결은 사용할 수 있습니다. 휴대폰 연결은 PC와 같은 매장 공유기 Wi-Fi에서 다시 확인해주세요.".to_string())
}

fn detect_optional_private_ipv4_topology() -> Result<Option<HubNetworkTopology>, String> {
    let candidates = enumerate_windows_lan_candidates().map_err(|error| {
        format!("Windows의 실제 유선·무선 어댑터를 확인하지 못했습니다: {error}")
    })?;
    // Ordinary Ethernet/Wi-Fi does not wait on the optional tethering worker.
    let store_hotspot_host = (!crate::desktop_channel::FIELD_VISIT_DEVELOPMENT && candidates
        .iter()
        .any(is_hotspot_downstream_candidate))
        .then(crate::store_hotspot::detect_store_hotspot_ipv4)
        .flatten();
    Ok(select_optional_network_topology(candidates, store_hotspot_host))
}

// Read-only: use exactly the ordinary physical-interface selection that the
// installed helper uses. An address/listener is not proof of phone reachability.
pub(crate) fn connection_preparation_paths() -> Result<Value, Value> {
    let candidates = enumerate_windows_lan_candidates()
        .map_err(|_| json!({"code":"CONNECTION_ADAPTER_CHECK_FAILED"}))?;
    Ok(Value::Array(select_physical_lan_candidates(candidates, None).iter().map(|c| {
        json!({"kind": if c.interface_type == IF_TYPE_ETHERNET_CSMACD { "ethernet" } else { "wifi" },
            "address": c.host.to_string()})
    }).collect()))
}

fn enumerate_windows_lan_candidates() -> Result<Vec<PhysicalLanCandidate>, String> {
    let flags = GAA_FLAG_INCLUDE_GATEWAYS
        | GAA_FLAG_SKIP_ANYCAST
        | GAA_FLAG_SKIP_DNS_SERVER
        | GAA_FLAG_SKIP_MULTICAST;
    let mut buffer_size = 0u32;
    let initial_status =
        unsafe { GetAdaptersAddresses(AF_INET.0 as u32, flags, None, None, &mut buffer_size) };
    if initial_status != ERROR_BUFFER_OVERFLOW.0 && initial_status != NO_ERROR.0 {
        return Err(format!("GetAdaptersAddresses 준비 실패({initial_status})"));
    }
    if buffer_size == 0 {
        return Ok(Vec::new());
    }

    for _ in 0..3 {
        let word_size = size_of::<usize>();
        let words = (buffer_size as usize + word_size - 1) / word_size;
        let mut buffer = vec![0usize; words];
        let addresses = buffer.as_mut_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
        let status = unsafe {
            GetAdaptersAddresses(
                AF_INET.0 as u32,
                flags,
                None,
                Some(addresses),
                &mut buffer_size,
            )
        };
        if status == ERROR_BUFFER_OVERFLOW.0 {
            continue;
        }
        if status != NO_ERROR.0 {
            return Err(format!("GetAdaptersAddresses 조회 실패({status})"));
        }
        return Ok(unsafe { collect_adapter_candidates(addresses) });
    }
    Err("Windows 어댑터 목록 크기가 반복해서 변경되었습니다.".to_string())
}

unsafe fn collect_adapter_candidates(
    first: *mut IP_ADAPTER_ADDRESSES_LH,
) -> Vec<PhysicalLanCandidate> {
    let mut candidates = Vec::new();
    let mut current = first;
    while !current.is_null() {
        let adapter = unsafe { &*current };
        let display_name = format!(
            "{} {}",
            unsafe { wide_string(adapter.FriendlyName.0) },
            unsafe { wide_string(adapter.Description.0) },
        )
        .trim()
        .to_string();
        let hardware_interface = unsafe { adapter_is_physical(adapter) };
        let has_ipv4_gateway = unsafe { adapter_has_ipv4_gateway(adapter) };
        let interface_luid = unsafe { adapter.Luid.Value };
        let mut unicast = adapter.FirstUnicastAddress;
        while !unicast.is_null() {
            let address = unsafe { &*unicast };
            if address.DadState == IpDadStatePreferred {
                if let Some(host) = unsafe { socket_address_ipv4(&address.Address) } {
                    candidates.push(PhysicalLanCandidate {
                        host,
                        interface_luid,
                        interface_type: adapter.IfType,
                        operational_up: adapter.OperStatus == IfOperStatusUp,
                        hardware_interface,
                        has_ipv4_gateway,
                        ipv4_metric: adapter.Ipv4Metric,
                        display_name: display_name.clone(),
                    });
                }
            }
            unicast = unsafe { (*unicast).Next };
        }
        current = adapter.Next;
    }
    candidates
}

unsafe fn adapter_is_physical(adapter: &IP_ADAPTER_ADDRESSES_LH) -> bool {
    if adapter.PhysicalAddressLength == 0 {
        return false;
    }
    let mut row = MIB_IF_ROW2 {
        InterfaceLuid: adapter.Luid,
        ..Default::default()
    };
    if unsafe { GetIfEntry2(&mut row) } != NO_ERROR {
        return false;
    }
    row.InterfaceAndOperStatusFlags._bitfield & 0b0000_0001 != 0
}

unsafe fn adapter_has_ipv4_gateway(adapter: &IP_ADAPTER_ADDRESSES_LH) -> bool {
    let mut gateway = adapter.FirstGatewayAddress;
    while !gateway.is_null() {
        let address = unsafe { &*gateway };
        if let Some(host) = unsafe { socket_address_ipv4(&address.Address) } {
            if !host.is_unspecified() && !host.is_loopback() {
                return true;
            }
        }
        gateway = unsafe { (*gateway).Next };
    }
    false
}

unsafe fn socket_address_ipv4(address: &SOCKET_ADDRESS) -> Option<Ipv4Addr> {
    if address.lpSockaddr.is_null() || address.iSockaddrLength < size_of::<SOCKADDR_IN>() as i32 {
        return None;
    }
    let socket_address = unsafe { &*(address.lpSockaddr.cast::<SOCKADDR_IN>()) };
    if socket_address.sin_family != AF_INET {
        return None;
    }
    let octets = unsafe { socket_address.sin_addr.S_un.S_un_b };
    Some(Ipv4Addr::new(
        octets.s_b1,
        octets.s_b2,
        octets.s_b3,
        octets.s_b4,
    ))
}

unsafe fn wide_string(pointer: *const u16) -> String {
    if pointer.is_null() {
        return String::new();
    }
    let mut length = 0usize;
    while unsafe { *pointer.add(length) } != 0 {
        length += 1;
    }
    String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(pointer, length) })
}

// Intentionally has no kill/wait fallback. Only an observed successful exit
// after our EOF request may become update-exit evidence.
trait UpdateChildControl {
    fn poll_exit(&mut self) -> std::io::Result<Option<bool>>;
    fn request_drain(&mut self) -> std::io::Result<()>;
}
impl UpdateChildControl for Child {
    fn poll_exit(&mut self) -> std::io::Result<Option<bool>> {
        self.try_wait().map(|status| status.map(|status| status.success()))
    }
    fn request_drain(&mut self) -> std::io::Result<()> {
        let stdin = self.stdin.take().ok_or_else(|| std::io::Error::new(
            std::io::ErrorKind::BrokenPipe, "hub stdin unavailable"))?;
        drop(stdin);
        Ok(())
    }
}

fn wait_update_child<P: UpdateChildControl>(child: &mut P, timeout: Duration) -> Result<bool, Value> {
    let deadline = Instant::now() + timeout;
    loop {
        match child.poll_exit() {
            Ok(Some(success)) => return Ok(success),
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(50)),
            Ok(None) => return Err(update_exit_error("HUB_UPDATE_DRAIN_TIMEOUT")),
            Err(_) => return Err(update_exit_error("HUB_UPDATE_EXIT_UNCONFIRMED")),
        }
    }
}

fn stop_update_child<P: UpdateChildControl>(process: &mut Option<P>, timeout: Duration) -> Result<(), Value> {
    let child = process.as_mut().ok_or_else(|| update_exit_error("HUB_UPDATE_NOT_READY"))?;
    match child.poll_exit() {
        Ok(None) => {},
        Ok(Some(_)) => {
            *process = None;
            return Err(update_exit_error("HUB_UPDATE_EXIT_BEFORE_DRAIN"));
        },
        Err(_) => return Err(update_exit_error("HUB_UPDATE_EXIT_UNCONFIRMED")),
    }
    child.request_drain().map_err(|_| update_exit_error("HUB_UPDATE_DRAIN_FAILED"))?;
    let success = wait_update_child(child, timeout)?;
    *process = None;
    if success { Ok(()) } else { Err(update_exit_error("HUB_UPDATE_DRAIN_FAILED")) }
}

fn release_exited_update_child<P: UpdateChildControl>(process: &mut Option<P>, timeout: Duration) -> Result<(), Value> {
    if let Some(child) = process.as_mut() { wait_update_child(child, timeout)?; }
    *process = None;
    Ok(())
}

fn clear_child_identity(process: &mut HubProcessState) {
    process.network_hosts.clear();
    process.network_identity.clear();
    process.store_network = None;
    process.desktop_bridge_token = None;
}

fn update_exit_error(code: &str) -> Value {
    json!({"code":code, "nativeAvailable":true, "servicesRestored":false, "installation":"not_started"})
}

fn confirm_update_recovery(previous_token: &str, current_token: Option<&str>, child_alive: bool,
    bridge_ready: bool, pairing_ready: bool) -> Result<(), Value> {
    if current_token.map_or(true, |token| token.is_empty() || token == previous_token)
        || !child_alive || !bridge_ready || !pairing_ready {
        Err(update_exit_error("HUB_UPDATE_RECOVERY_UNCONFIRMED"))
    } else { Ok(()) }
}

fn stop_child(process: &mut HubProcessState) {
    if let Some(mut child) = process.child.take() {
        drop(child.stdin.take());
        for _ in 0..30 {
            if child.try_wait().ok().flatten().is_some() {
                process.network_hosts.clear();
                process.network_identity.clear();
                process.store_network = None;
                return;
            }
            thread::sleep(Duration::from_millis(50));
        }
        let _ = child.kill();
        let _ = child.wait();
    }
    process.network_hosts.clear();
    process.network_identity.clear();
    process.store_network = None;
    process.desktop_bridge_token = None;
}

fn hub_error(code: &str, message: &str) -> Value {
    json!({
        "code": code,
        "message": message,
        "managedByDesktopApp": true,
        "syntheticDataOnly": true,
        "realCustomerDataAllowed": false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    // Runs only in a child of the lifecycle regression tests below. EOF models
    // the helper's existing normal-exit protocol without real data or sockets.
    #[test]
    fn startup_lifecycle_test_child() {
        if std::env::var_os("BC_TEST_LATE_STARTUP_CHILD").is_some() {
            let _ = std::io::stdin().read_line(&mut String::new());
        }
    }

    fn startup_lifecycle_child() -> Child {
        Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "paired_fold_hub_runtime::tests::startup_lifecycle_test_child", "--nocapture"])
            .env("BC_TEST_LATE_STARTUP_CHILD", "1")
            .stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW).spawn().unwrap()
    }

    #[test]
    fn readiness_timeout_preserves_live_child_and_its_connection() {
        let runtime = PairedFoldHubRuntime::from_paths(PathBuf::new(), PathBuf::new());
        let mut process = runtime.process.lock().unwrap();
        process.child = Some(startup_lifecycle_child());
        let id = process.child.as_ref().unwrap().id();
        process.desktop_bridge_token = Some("synthetic-startup-token".into());
        process.network_identity = "synthetic-lan".into();
        process.network_hosts = vec![Ipv4Addr::new(192, 168, 1, 10)];
        process.last_error = Some("readiness deadline".into());
        for _ in 0..2 { finish_failed_helper_readiness(&mut process, false); }
        let child = process.child.as_mut().expect("a slow helper must not be discarded");
        assert_eq!(child.id(), id);
        assert!(child.stdin.is_some(), "timeout must not ask the helper to exit");
        assert!(child.try_wait().unwrap().is_none(), "timeout must not kill the helper");
        assert_eq!(process.desktop_bridge_token.as_deref(), Some("synthetic-startup-token"));
        assert_eq!(process.network_identity, "synthetic-lan");
        assert_eq!(process.network_hosts, vec![Ipv4Addr::new(192, 168, 1, 10)]);
        assert!(process.last_error.is_some(), "an unready helper is not reported as ready");
    }

    #[test]
    fn failed_update_recovery_retains_handle_until_confirmed_exit() {
        let runtime = PairedFoldHubRuntime::from_paths(PathBuf::new(), PathBuf::new());
        let mut process = runtime.process.lock().unwrap();
        process.child = Some(startup_lifecycle_child());
        process.desktop_bridge_token = Some("synthetic-recovery-token".into());
        finish_failed_helper_readiness(&mut process, true);
        let child = process.child.as_mut().expect("recovery retains the unconfirmed handle");
        assert!(child.stdin.is_none());
        assert!(child.wait().unwrap().success());
        assert_eq!(process.desktop_bridge_token.as_deref(), Some("synthetic-recovery-token"));
        finish_failed_helper_readiness(&mut process, false);
        assert!(process.child.is_none());
        assert!(process.desktop_bridge_token.is_none());
    }

    struct UpdateTestChild {
        states: std::collections::VecDeque<Result<Option<bool>, ()>>,
        drain_error: bool,
        drains: std::sync::Arc<std::sync::atomic::AtomicUsize>,
    }
    impl UpdateChildControl for UpdateTestChild {
        fn poll_exit(&mut self) -> std::io::Result<Option<bool>> {
            self.states.pop_front().unwrap_or(Ok(None))
                .map_err(|_| std::io::Error::other("synthetic status failure"))
        }
        fn request_drain(&mut self) -> std::io::Result<()> {
            self.drains.fetch_add(1, Ordering::SeqCst);
            if self.drain_error { Err(std::io::Error::other("synthetic drain failure")) } else { Ok(()) }
        }
    }
    fn update_child(states: Vec<Result<Option<bool>, ()>>, drain_error: bool)
        -> (Option<UpdateTestChild>, std::sync::Arc<std::sync::atomic::AtomicUsize>) {
        let drains = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        (Some(UpdateTestChild { states: states.into(), drain_error, drains: drains.clone() }), drains)
    }

    #[test]
    fn update_exit_requires_our_drain_and_an_observed_successful_exit() {
        let (mut child, drains) = update_child(vec![Ok(None), Ok(Some(true))], false);
        stop_update_child(&mut child, Duration::ZERO).unwrap();
        assert!(child.is_none());
        assert_eq!(drains.load(Ordering::SeqCst), 1);
        for status in [true, false] {
            let (mut child, drains) = update_child(vec![Ok(Some(status))], false);
            assert_eq!(stop_update_child(&mut child, Duration::ZERO).unwrap_err()["code"], "HUB_UPDATE_EXIT_BEFORE_DRAIN");
            assert!(child.is_none());
            assert_eq!(drains.load(Ordering::SeqCst), 0);
        }
        let (mut child, _) = update_child(vec![Ok(None), Ok(Some(false))], false);
        assert_eq!(stop_update_child(&mut child, Duration::ZERO).unwrap_err()["code"], "HUB_UPDATE_DRAIN_FAILED");
        assert!(child.is_none(), "failed but observed exit permits recovery, never installation");
    }

    #[test]
    fn update_exit_timeout_and_status_fault_keep_the_original_child() {
        for (states, drain_error, code, expected_drains) in [
            (vec![Ok(None), Ok(None)], false, "HUB_UPDATE_DRAIN_TIMEOUT", 1),
            (vec![Err(())], false, "HUB_UPDATE_EXIT_UNCONFIRMED", 0),
            (vec![Ok(None), Err(())], false, "HUB_UPDATE_EXIT_UNCONFIRMED", 1),
            (vec![Ok(None)], true, "HUB_UPDATE_DRAIN_FAILED", 1),
        ] {
            let (mut child, drains) = update_child(states, drain_error);
            assert_eq!(stop_update_child(&mut child, Duration::ZERO).unwrap_err()["code"], code);
            assert!(child.is_some(), "uncertain child must retain the single-writer slot");
            assert_eq!(drains.load(Ordering::SeqCst), expected_drains);
        }
    }

    #[test]
    fn update_exit_recovery_cannot_replace_a_still_running_or_unknown_child() {
        let (mut child, drains) = update_child(vec![Ok(None), Ok(None)], false);
        assert!(stop_update_child(&mut child, Duration::ZERO).is_err());
        assert!(release_exited_update_child(&mut child, Duration::ZERO).is_err());
        child.as_mut().unwrap().states.push_back(Err(()));
        assert!(release_exited_update_child(&mut child, Duration::ZERO).is_err());
        assert!(child.is_some());
        child.as_mut().unwrap().states.push_back(Ok(Some(false)));
        release_exited_update_child(&mut child, Duration::ZERO).unwrap();
        assert!(child.is_none());
        assert_eq!(drains.load(Ordering::SeqCst), 1, "recovery must not reissue drain or force a stop");
    }

    #[test]
    fn update_exit_recovery_requires_a_new_live_ready_instance() {
        confirm_update_recovery("old", Some("new"), true, true, true).unwrap();
        for (token, live, bridge, pairing) in [
            (None, true, true, true), (Some(""), true, true, true), (Some("old"), true, true, true),
            (Some("new"), false, true, true), (Some("new"), true, false, true), (Some("new"), true, true, false),
        ] {
            let error = confirm_update_recovery("old", token, live, bridge, pairing).unwrap_err();
            assert_eq!(error["code"], "HUB_UPDATE_RECOVERY_UNCONFIRMED");
            assert_eq!(error["servicesRestored"], false);
            assert_eq!(error["installation"], "not_started");
        }
    }

    #[test]
    fn update_exit_cancelled_queued_preparation_cannot_drain_after_release() {
        let runtime = std::sync::Arc::new(PairedFoldHubRuntime::new_for_test(PathBuf::new(), PathBuf::new()));
        let cancelled = std::sync::Arc::new(AtomicBool::new(false));
        let lock = runtime.update_recovery.lock().unwrap();
        let worker_runtime = runtime.clone();
        let worker_cancelled = cancelled.clone();
        let worker = thread::spawn(move || worker_runtime.prepare_update_exit("native-request", &worker_cancelled));
        cancelled.store(true, Ordering::Release);
        drop(lock);
        assert_eq!(worker.join().unwrap().unwrap_err()["code"], "HUB_UPDATE_EXIT_CANCELLED");
        assert!(!runtime.update_exit_requested.load(Ordering::Acquire));
        assert!(runtime.process.lock().unwrap().update_exit.is_none());
        runtime.update_exit_requested.store(true, Ordering::Release);
        assert_eq!(runtime.ensure_running(false).unwrap_err()["code"], "HUB_UPDATE_EXIT_IN_PROGRESS");
        assert_eq!(runtime.ensure_running(true).unwrap_err()["code"], "HUB_UPDATE_EXIT_IN_PROGRESS");
        runtime.update_exit_requested.store(false, Ordering::Release);
    }

    #[test]
    fn update_exit_real_child_reports_its_shutdown_result_without_force() {
        for code in [0, 1] {
            // An isolated stdin-only synthetic child: no server, app profile,
            // network, installer or product database is started by this test.
            let child = Command::new("node.exe").args(["-e", &format!(
                "process.stdin.resume();process.stdin.once('end',()=>{{process.exitCode={code};}});"
            )]).env_remove("NODE_OPTIONS").env_remove("NODE_PATH")
                .stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null())
                .creation_flags(CREATE_NO_WINDOW).spawn().expect("synthetic stdin child");
            let mut child = Some(child);
            let result = stop_update_child(&mut child, Duration::from_secs(3));
            assert!(child.is_none(), "exit must be observed before its handle is released");
            if code == 0 { result.unwrap(); }
            else { assert_eq!(result.unwrap_err()["code"], "HUB_UPDATE_DRAIN_FAILED"); }
        }
    }

    fn lan_candidate(
        host: Ipv4Addr,
        interface_luid: u64,
        interface_type: u32,
        display_name: &str,
    ) -> PhysicalLanCandidate {
        PhysicalLanCandidate {
            host,
            interface_luid,
            interface_type,
            operational_up: true,
            hardware_interface: true,
            has_ipv4_gateway: true,
            ipv4_metric: 25,
            display_name: display_name.to_string(),
        }
    }

    fn hotspot_candidate(host: Ipv4Addr) -> PhysicalLanCandidate {
        let mut candidate = lan_candidate(
            host,
            0xff,
            IF_TYPE_IEEE80211,
            "Microsoft Wi-Fi Direct Virtual Adapter",
        );
        candidate.hardware_interface = false;
        candidate.has_ipv4_gateway = false;
        candidate
    }

    #[test]
    fn hub_error_never_claims_real_customer_data() {
        let error = hub_error("TEST", "test");
        assert_eq!(error["managedByDesktopApp"], true);
        assert_eq!(error["realCustomerDataAllowed"], false);
    }

    #[test]
    fn desktop_bridge_token_is_memory_only_hex_material() {
        let token = generate_desktop_bridge_token().expect("token");
        assert_eq!(token.len(), 64);
        assert!(token.as_bytes().iter().all(|byte| byte.is_ascii_hexdigit()));
    }

    #[test]
    fn dual_lan_rejects_a_hyper_v_address_misidentified_as_hotspot() {
        let ethernet = lan_candidate(
            "172.30.1.32".parse().unwrap(),
            19,
            IF_TYPE_ETHERNET_CSMACD,
            "Intel Ethernet",
        );
        let wifi = lan_candidate(
            "172.30.1.45".parse().unwrap(),
            4,
            IF_TYPE_IEEE80211,
            "Intel Wi-Fi",
        );
        let mut virtual_lan = lan_candidate(
            "172.26.144.1".parse().unwrap(),
            25,
            IF_TYPE_ETHERNET_CSMACD,
            "vEthernet (Default Switch) Hyper-V",
        );
        virtual_lan.hardware_interface = false;
        virtual_lan.has_ipv4_gateway = false;
        let topology = select_network_topology(
            [ethernet.clone(), wifi.clone(), virtual_lan.clone()],
            Some(virtual_lan.host),
        )
        .unwrap();
        assert_eq!(topology.ordered_hosts, vec![ethernet.host, wifi.host]);
        assert_eq!(topology.store_hotspot_host, None);
        assert!(!topology.fallback_available);
        assert!(!topology.listener_identity.contains("store-hotspot"));
    }

    #[test]
    fn private_ipv4_rules_reject_loopback_and_public_addresses() {
        assert!(Ipv4Addr::new(192, 168, 0, 23).is_private());
        assert!(Ipv4Addr::new(10, 0, 0, 8).is_private());
        assert!(Ipv4Addr::new(172, 30, 1, 82).is_private());
        assert!(!Ipv4Addr::LOCALHOST.is_private());
        assert!(!Ipv4Addr::new(8, 8, 8, 8).is_private());
    }

    #[test]
    fn external_lan_is_primary_and_store_hotspot_is_an_exact_host_fallback() {
        let lan = Ipv4Addr::new(192, 168, 0, 23);
        let hotspot = Ipv4Addr::new(192, 168, 137, 1);
        let topology = select_network_topology(
            [
                lan_candidate(lan, 0x1234, IF_TYPE_ETHERNET_CSMACD, "Intel Ethernet"),
                hotspot_candidate(hotspot),
            ],
            Some(hotspot),
        )
        .expect("safe LAN and hotspot topology");

        assert_eq!(topology.lan_host, Some(lan));
        assert_eq!(
            topology.lan_interface_luid.as_deref(),
            Some("0000000000001234")
        );
        assert_eq!(topology.store_hotspot_host, Some(hotspot));
        assert_eq!(topology.ordered_hosts, vec![lan, hotspot]);
        assert_eq!(
            topology.listener_identity,
            "lan:0000000000001234@192.168.0.23|store-hotspot@192.168.137.1"
        );
        assert_eq!(topology.primary_path, "lan");
        assert!(topology.fallback_available);
        assert!(topology.exact_host_tls_only);
        assert!(!topology.plain_http_allowed);
    }

    #[test]
    fn store_hotspot_is_used_only_when_no_safe_lan_exists() {
        let hotspot = Ipv4Addr::new(192, 168, 137, 1);
        let topology = select_network_topology([hotspot_candidate(hotspot)], Some(hotspot))
            .expect("hotspot-only fallback");

        assert_eq!(topology.lan_host, None);
        assert_eq!(topology.ordered_hosts, vec![hotspot]);
        assert_eq!(topology.primary_path, "store-hotspot");
        assert!(!topology.fallback_available);
    }

    #[test]
    fn physical_ethernet_wins_when_a_vpn_owns_the_default_route() {
        let ethernet = lan_candidate(
            Ipv4Addr::new(172, 30, 1, 48),
            0x1001,
            IF_TYPE_ETHERNET_CSMACD,
            "Realtek PCIe Ethernet",
        );
        let mut vpn = lan_candidate(
            Ipv4Addr::new(10, 80, 0, 2),
            0x2001,
            131,
            "Corporate VPN Tunnel",
        );
        vpn.ipv4_metric = 1;

        let selected = select_physical_lan_candidate([vpn, ethernet.clone()], None)
            .expect("physical ethernet selection");
        assert_eq!(selected, ethernet);
    }

    #[test]
    fn hyper_v_and_wsl_virtual_ethernet_never_replace_physical_ethernet() {
        let ethernet = lan_candidate(
            Ipv4Addr::new(192, 168, 10, 20),
            0x3001,
            IF_TYPE_ETHERNET_CSMACD,
            "Intel Ethernet Controller",
        );
        let mut hyper_v = lan_candidate(
            Ipv4Addr::new(172, 24, 0, 1),
            0x3002,
            IF_TYPE_ETHERNET_CSMACD,
            "vEthernet (WSL Hyper-V)",
        );
        hyper_v.hardware_interface = false;
        hyper_v.ipv4_metric = 1;

        let selected = select_physical_lan_candidate([hyper_v, ethernet.clone()], None)
            .expect("physical ethernet selection");
        assert_eq!(selected, ethernet);
    }

    #[test]
    fn physical_wifi_is_lan_primary_and_windows_hotspot_is_fallback() {
        let wifi = lan_candidate(
            Ipv4Addr::new(192, 168, 50, 14),
            0x4001,
            IF_TYPE_IEEE80211,
            "Intel Wi-Fi 6E",
        );
        let hotspot = Ipv4Addr::new(192, 168, 137, 1);
        let mut direct_adapter = lan_candidate(
            hotspot,
            0x4002,
            IF_TYPE_IEEE80211,
            "Microsoft Wi-Fi Direct Virtual Adapter",
        );
        direct_adapter.hardware_interface = false;
        direct_adapter.has_ipv4_gateway = false;

        let topology = select_network_topology([direct_adapter, wifi.clone()], Some(hotspot))
            .expect("Wi-Fi LAN with hotspot fallback");
        assert_eq!(topology.lan_host, Some(wifi.host));
        assert_eq!(topology.ordered_hosts, vec![wifi.host, hotspot]);
    }

    #[test]
    fn gatewayless_virtual_adapter_is_not_a_lan_candidate() {
        let hotspot = Ipv4Addr::new(192, 168, 137, 1);
        let mut virtual_adapter = lan_candidate(
            Ipv4Addr::new(192, 168, 56, 1),
            0x5001,
            IF_TYPE_ETHERNET_CSMACD,
            "VirtualBox Host-Only Ethernet Adapter",
        );
        virtual_adapter.hardware_interface = false;
        virtual_adapter.has_ipv4_gateway = false;

        let topology =
            select_network_topology([virtual_adapter, hotspot_candidate(hotspot)], Some(hotspot))
                .expect("hotspot fallback");
        assert_eq!(topology.lan_host, None);
        assert_eq!(topology.ordered_hosts, vec![hotspot]);
    }

    #[test]
    fn listener_identity_changes_when_the_physical_interface_changes_at_the_same_ip() {
        let host = Ipv4Addr::new(192, 168, 0, 23);
        let first = select_network_topology(
            [lan_candidate(
                host,
                0x6001,
                IF_TYPE_ETHERNET_CSMACD,
                "Ethernet A",
            )],
            None,
        )
        .expect("first topology");
        let second = select_network_topology(
            [lan_candidate(
                host,
                0x6002,
                IF_TYPE_ETHERNET_CSMACD,
                "Ethernet B",
            )],
            None,
        )
        .expect("second topology");
        assert_ne!(first.listener_identity, second.listener_identity);
    }

    #[test]
    fn both_physical_shop_networks_are_retained_without_virtual_expansion() {
        let ethernet = lan_candidate(
            "172.30.1.10".parse().unwrap(),
            10,
            IF_TYPE_ETHERNET_CSMACD,
            "Ethernet",
        );
        let wifi = lan_candidate(
            "192.168.50.10".parse().unwrap(),
            20,
            IF_TYPE_IEEE80211,
            "Wi-Fi",
        );
        let hotspot = "192.168.137.1".parse().unwrap();
        let topology = select_network_topology(
            [ethernet.clone(), wifi.clone(), hotspot_candidate(hotspot)],
            Some(hotspot),
        )
        .unwrap();
        assert_eq!(topology.lan_hosts, vec![ethernet.host, wifi.host]);
        assert_eq!(
            topology.ordered_hosts,
            vec![ethernet.host, wifi.host, hotspot]
        );
        let mut moved = wifi.clone();
        moved.interface_luid = 21;
        assert_ne!(
            topology.listener_identity,
            select_network_topology([ethernet, moved, hotspot_candidate(hotspot)], Some(hotspot))
                .unwrap()
                .listener_identity
        );
    }

    #[test]
    fn no_shop_lan_runs_desktop_only_without_public_or_virtual_listeners() {
        assert!(select_optional_network_topology([], None).is_none());
        let public = lan_candidate("203.0.113.20".parse().unwrap(), 10, IF_TYPE_ETHERNET_CSMACD, "Ethernet");
        let mut virtual_lan = lan_candidate("172.28.64.1".parse().unwrap(), 20, IF_TYPE_ETHERNET_CSMACD, "vEthernet (Default Switch)");
        virtual_lan.hardware_interface = false;
        virtual_lan.has_ipv4_gateway = false;
        assert!(select_optional_network_topology([public, virtual_lan], None).is_none());
        // Pairing still fails without a real private LAN; desktop-only is not a QR target.
        assert!(select_network_topology([], None).is_err());
        let lan = lan_candidate("192.168.10.20".parse().unwrap(), 30, IF_TYPE_ETHERNET_CSMACD, "Ethernet");
        assert_eq!(select_optional_network_topology([lan.clone()], None).unwrap().ordered_hosts, vec![lan.host]);
    }

    #[test]
    fn missing_or_stopped_hotspot_metadata_never_creates_a_listener() {
        let host = "192.168.137.1".parse().unwrap();
        assert!(select_network_topology([], Some(host)).is_err());
        let mut stopped = hotspot_candidate(host);
        stopped.operational_up = false;
        assert!(select_network_topology([stopped], Some(host)).is_err());
        let wifi = lan_candidate(host, 20, IF_TYPE_IEEE80211, "Intel Wi-Fi upstream");
        let topology = select_network_topology([wifi], Some(host)).unwrap();
        assert_eq!(topology.lan_hosts, vec![host]);
        assert_eq!(topology.store_hotspot_host, None);
    }

    #[test]
    #[ignore = "Read-only enumeration of this Windows PC; does not start a hub or alter networks"]
    fn current_windows_topology_retains_physical_links_without_virtual_listeners() {
        let candidates = enumerate_windows_lan_candidates().unwrap();
        let expected = select_physical_lan_candidates(candidates.clone(), None);
        let topology = detect_optional_private_ipv4_topology().unwrap();
        let Some(topology) = topology else {
            assert!(expected.is_empty());
            println!("desktop-only: no eligible private physical LAN; no network listener");
            return;
        };
        for candidate in expected {
            assert!(topology.lan_hosts.contains(&candidate.host));
        }
        for host in &topology.ordered_hosts {
            assert!(candidates.iter().any(|candidate| candidate.host == *host
                && ((candidate.hardware_interface
                    && candidate.operational_up
                    && candidate.has_ipv4_gateway
                    && !looks_like_virtual_adapter(&candidate.display_name))
                    || is_hotspot_downstream_candidate(candidate))));
        }
        println!(
            "verified physical links={}, optional hotspot={}",
            topology.lan_hosts.len(),
            topology.store_hotspot_host.is_some()
        );
    }

    #[test]
    fn monitor_does_not_reuse_an_unready_or_changed_helper() {
        assert!(!can_reuse_running_helper(true, false, true, true, false));
        assert!(can_reuse_running_helper(true, false, true, true, true));
        assert!(!can_reuse_running_helper(true, true, true, true, true));
        assert!(!can_reuse_running_helper(true, false, false, true, true));
        assert!(!can_reuse_running_helper(true, false, true, false, true));
    }

    #[test]
    fn network_refresh_keeps_live_authority_but_not_explicit_restart_or_changed_store_network() {
        assert!(should_refresh_helper_network(true, false, true, false));
        assert!(!should_refresh_helper_network(false, false, true, false));
        assert!(!should_refresh_helper_network(true, true, true, false));
        assert!(!should_refresh_helper_network(true, false, false, false));
        assert!(!should_refresh_helper_network(true, false, true, true));
        let certificate = Path::new("synthetic-cert.pem");
        let empty = network_refresh_message("request", None, certificate);
        assert_eq!(empty["hosts"], json!([]));
        assert_eq!(empty["hotspotHost"], Value::Null);
        assert_eq!(empty["type"], "update-network");
        assert_eq!(empty["port"], HUB_PORT);
        assert_eq!(empty.as_object().unwrap().len(), 6);
        let topology = select_network_topology([
            lan_candidate("192.168.1.10".parse().unwrap(), 10, IF_TYPE_IEEE80211, "physical Wi-Fi")
        ], None).unwrap();
        let active = network_refresh_message("request", Some(&topology), certificate);
        assert_eq!(active["hosts"], json!(["192.168.1.10"]));
    }

    #[test]
    fn network_refresh_requires_the_exact_success_acknowledgement() {
        let log = "READY {}\nNETWORK_UPDATED {\"requestId\":\"old\",\"ok\":true}\nNETWORK_UPDATED {\"requestId\":\"new\",\"ok\":false}\n";
        assert_eq!(network_refresh_result(log, "old"), Some(true));
        assert_eq!(network_refresh_result(log, "new"), Some(false));
        assert_eq!(network_refresh_result(log, "pending"), None);
        assert_eq!(network_refresh_result("NETWORK_UPDATED {invalid", "pending"), None);
        assert_eq!(network_refresh_result("NETWORK_UPDATED {\"requestId\":\"pending\"}", "pending"), None);
    }

    #[test]
    fn network_refresh_failure_allows_pc_rpc_only_while_the_same_authenticated_core_is_alive() {
        let runtime = PairedFoldHubRuntime::from_paths(PathBuf::new(), PathBuf::new());
        let mut process = runtime.process.lock().unwrap();
        process.child = Some(startup_lifecycle_child());
        let pid = process.child.as_ref().unwrap().id();
        process.desktop_bridge_token = Some("same-private-token".into());
        process.network_identity = "old-physical-lan".into();
        process.network_hosts = vec!["192.168.1.10".parse().unwrap()];
        // This is the failure branch used by ensure_running before status,
        // touch and local-storage RPCs. Only the authenticated loopback probe
        // is injected; the live child, stdin, token and runtime state are real.
        finish_failed_network_refresh(&mut process, "bind failed".into(), |token| {
            assert_eq!(token, Some("same-private-token")); true
        }).expect("an optional LAN fault must not lock local PC work");
        assert_eq!(process.child.as_ref().unwrap().id(), pid);
        assert!(process.child.as_mut().unwrap().try_wait().unwrap().is_none());
        assert!(process.child.as_ref().unwrap().stdin.is_some());
        assert_eq!(process.desktop_bridge_token.as_deref(), Some("same-private-token"));
        assert_eq!(process.last_error.as_deref(), Some("bind failed"));
        assert_eq!(process.network_hosts, vec![Ipv4Addr::new(192, 168, 1, 10)]);
        assert!(should_refresh_helper_network(true, false, true, !process.network_identity.is_empty()),
            "even returning to the old address must retry after an uncertain rebind");
        assert_eq!(finish_failed_network_refresh(&mut process, "core busy".into(), |_| false)
            .unwrap_err()["code"], "HUB_RESPONSE_UNCONFIRMED");
        drop(process.child.as_mut().unwrap().stdin.take());
        assert!(process.child.as_mut().unwrap().wait().unwrap().success());
        assert_eq!(finish_failed_network_refresh(&mut process, "core exited".into(), |_| {
            panic!("a dead child never qualifies for loopback-only continuation")
        }).unwrap_err()["code"], "HUB_RESPONSE_UNCONFIRMED");
        drop(process);
        let topology = select_network_topology([
            lan_candidate("192.168.1.10".parse().unwrap(), 10, IF_TYPE_IEEE80211, "physical Wi-Fi")
        ], None).unwrap();
        assert_eq!(runtime.require_current_network(&topology).unwrap_err()["code"], "HUB_NETWORK_UNAVAILABLE",
            "pairing must not advertise an unconfirmed listener while PC RPCs continue");
    }

    #[test]
    fn desktop_request_is_not_gated_by_a_second_phone_or_bridge_health_probe() {
        let ready = request_readiness(false, || panic!("the real authenticated request is the observation"));
        assert!(can_reuse_running_helper(true, false, true, true, ready));
        // Bypassing a redundant probe never permits a dead/replaced process,
        // network change or explicit restart to reuse its old connection.
        assert!(!can_reuse_running_helper(false, false, true, true, ready));
        assert!(!can_reuse_running_helper(true, false, false, true, ready));
        assert!(!can_reuse_running_helper(true, false, true, false, ready));
        assert!(!can_reuse_running_helper(true, true, true, true, ready));
        assert!(!request_readiness(true, || false));
        assert!(request_readiness(true, || true));
    }

    #[test]
    fn unconfirmed_child_state_is_not_a_confirmed_exit() {
        use std::os::windows::process::ExitStatusExt;
        let unknown = || std::io::Error::new(std::io::ErrorKind::Other, "query failed");
        assert_eq!(observed_helper_child_alive(Err(unknown()), false), Err("HUB_RESPONSE_UNCONFIRMED"));
        assert_eq!(observed_helper_child_alive(Err(unknown()), true), Ok(false));
        assert_eq!(observed_helper_child_alive(Ok(None), false), Ok(true));
        assert_eq!(observed_helper_child_alive(Ok(Some(std::process::ExitStatus::from_raw(0))), false), Ok(false));
    }

    #[test]
    fn brief_pairing_delay_must_still_check_authenticated_bridge() {
        let mut pairing_calls = 0;
        let mut bridge_calls = 0;
        assert!(probe_running_helper_readiness(false, || {
            pairing_calls += 1;
            pairing_calls > 1
        }, || { bridge_calls += 1; true }));
        assert_eq!((pairing_calls, bridge_calls), (2, 1));
    }

    #[test]
    fn missing_or_unverified_helper_reply_is_not_readiness() {
        assert!(!probe_running_helper_readiness(false, || false, || true));
        assert!(!probe_running_helper_readiness(false, || true, || false));
        assert!(!probe_running_helper_readiness(false, || false, || false));
        assert!(probe_running_helper_readiness(true, || panic!("HQ has no pairing listener"), || true));
        assert!(!probe_running_helper_readiness(true, || panic!("HQ has no pairing listener"), || false));
    }

    #[test]
    fn desktop_only_update_recovery_still_requires_live_authenticated_fresh_instance() {
        let ready = probe_running_helper_readiness(true, || panic!("no QR listener in desktop-only"), || true);
        assert!(ready);
        confirm_update_recovery("old", Some("new"), true, ready, true).unwrap();
        let unavailable = probe_running_helper_readiness(true, || panic!("no QR listener in desktop-only"), || false);
        for (token, live, bridge) in [(Some("new"), true, unavailable), (Some("old"), true, ready), (Some("new"), false, ready)] {
            assert!(confirm_update_recovery("old", token, live, bridge, true).is_err());
        }
    }

    #[test]
    fn stable_hub_key_is_reused_when_the_pc_ip_changes() {
        let nonce = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "bodyconditioner-stable-hub-key-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("temporary certificate directory");
        let key = root.join("paired-hub-stable-key.pem");
        let first_cert = root.join("paired-hub-stable-192.168.0.10.pem");
        let second_cert = root.join("paired-hub-stable-192.168.0.42.pem");

        ensure_certificate(&first_cert, &key, &[Ipv4Addr::new(192, 168, 0, 10)])
            .expect("first certificate");
        let first_key = fs::read_to_string(&key).expect("first stable key");
        let local_cert = root.join("paired-hub-stable-127.0.0.1.pem");
        ensure_certificate(&local_cert, &key, &[Ipv4Addr::LOCALHOST]).expect("desktop-only archive certificate");
        assert_eq!(first_key, fs::read_to_string(&key).unwrap());
        ensure_certificate(
            &second_cert,
            &key,
            &[
                Ipv4Addr::new(192, 168, 0, 42),
                Ipv4Addr::new(192, 168, 137, 1),
            ],
        )
        .expect("second certificate");
        let second_key = fs::read_to_string(&key).expect("second stable key");

        assert_eq!(first_key, second_key);
        assert!(first_cert.is_file());
        assert!(second_cert.is_file());
        fs::remove_dir_all(root).expect("temporary certificate cleanup");
    }

    #[test]
    fn recent_mismatched_certificate_is_repaired_without_rotating_the_stable_key() {
        let nonce = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap().as_nanos();
        let root = std::env::temp_dir().join(format!("bodyconditioner-cert-repair-{}-{nonce}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        let key = root.join("stable-key.pem");
        let previous = root.join("previous-ip.pem");
        let current = root.join("current-ip.pem");
        ensure_certificate(&previous, &key, &[Ipv4Addr::new(192, 168, 1, 2)]).unwrap();
        let key_before = fs::read(&key).unwrap();
        let previous_before = fs::read(&previous).unwrap();
        let foreign_key = root.join("foreign-key.pem");
        ensure_certificate(&current, &foreign_key, &[Ipv4Addr::new(192, 168, 1, 3)]).unwrap();
        let mismatch = fs::read(&current).unwrap();
        let stable_key = load_or_create_stable_key(&key).unwrap();
        assert!(!certificate_matches_key(&fs::read_to_string(&current).unwrap(), &stable_key).unwrap());
        assert!(!certificate_needs_renewal(&current).unwrap());

        ensure_certificate(&current, &key, &[Ipv4Addr::new(192, 168, 1, 3)]).unwrap();
        assert!(certificate_matches_key(&fs::read_to_string(&current).unwrap(), &stable_key).unwrap());
        assert_eq!(fs::read(&key).unwrap(), key_before);
        assert_eq!(fs::read(&previous).unwrap(), previous_before);
        let backups: Vec<_> = fs::read_dir(&root).unwrap().map(|entry| entry.unwrap().path())
            .filter(|path| path.file_name().unwrap().to_string_lossy().contains("mismatch-")).collect();
        assert_eq!(backups.len(), 1);
        assert_eq!(fs::read(&backups[0]).unwrap(), mismatch);
        let repaired = fs::read(&current).unwrap();
        ensure_certificate(&current, &key, &[Ipv4Addr::new(192, 168, 1, 3)]).unwrap();
        assert_eq!(fs::read(&current).unwrap(), repaired);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn unusable_certificate_or_missing_key_does_not_reset_the_connection_identity() {
        let nonce = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap().as_nanos();
        let root = std::env::temp_dir().join(format!("bodyconditioner-cert-preserve-{}-{nonce}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        let key = root.join("stable-key.pem");
        let certificate = root.join("current-ip.pem");
        fs::write(&certificate, "invalid certificate").unwrap();
        assert!(ensure_certificate(&certificate, &key, &[Ipv4Addr::LOCALHOST]).is_err());
        assert!(!key.exists());
        load_or_create_stable_key(&key).unwrap();
        let key_before = fs::read(&key).unwrap();
        assert!(ensure_certificate(&certificate, &key, &[Ipv4Addr::LOCALHOST]).is_err());
        assert_eq!(fs::read(&key).unwrap(), key_before);
        assert_eq!(fs::read_to_string(&certificate).unwrap(), "invalid certificate");
        fs::remove_dir_all(root).unwrap();
    }
}
