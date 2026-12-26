use serde::Serialize;
use serde_json::{json, Value};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

#[cfg(windows)]
use crate::paired_fold_hub_runtime::PairedFoldHubRuntime;
#[cfg(windows)]
use tauri::State;

const PROVISIONING_TTL_SECONDS: u64 = 60;
const SERVICE_UUID: u128 = 0x8d9a5f10_6a2f_4b3a_9d71_4cb831ec2a01;
const PAYLOAD_UUID: u128 = 0x8d9a5f11_6a2f_4b3a_9d71_4cb831ec2a01;
const ADVERTISEMENT_MARKER: &[u8; 4] = b"BCP2";
static SESSION: OnceLock<Mutex<Option<ActiveGattSession>>> = OnceLock::new();

struct ActiveGattSession {
    session_id: String,
    started_at: Instant,
    expires_at: Instant,
    pairing_bootstrap_expires_at: String,
    #[cfg(windows)]
    provider: windows::Devices::Bluetooth::GenericAttributeProfile::GattServiceProvider,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct NearbyStatus {
    platform: &'static str,
    supported: bool,
    peripheral_role_supported: bool,
    gatt_peripheral_supported: bool,
    gatt_probe_result: String,
    fallback_recommended: bool,
    fallback_reason: Option<String>,
    radio_state: Option<String>,
    advertising: bool,
    gatt_service_active: bool,
    connectable: bool,
    session_id: Option<String>,
    expires_in_seconds: u64,
    service_uuid: String,
    discovery_marker: &'static str,
    pairing_bootstrap_expires_at: Option<String>,
    protection: &'static str,
    synthetic_data_only: bool,
    real_customer_data_allowed: bool,
    capability_spike_only: bool,
    pairing_transport_ready: bool,
}

#[tauri::command]
pub fn ble_nearby_capability() -> Result<Value, Value> {
    if crate::desktop_channel::VALIDATION { return Err(nearby_error("EDITION_ACTION_UNAVAILABLE", "검수판은 PC 내부 연결만 제공합니다.")); }
    #[cfg(windows)]
    {
        return Ok(json!(probe_windows_capability()?));
    }
    #[cfg(not(windows))]
    {
        Err(nearby_error(
            "PLATFORM_NOT_SUPPORTED",
            "Bluetooth 연결 준비는 Windows PC 앱에서만 사용할 수 있습니다.",
        ))
    }
}

#[tauri::command]
pub fn ble_nearby_status() -> Result<Value, Value> {
    if crate::desktop_channel::VALIDATION { return Err(nearby_error("EDITION_ACTION_UNAVAILABLE", "검수판은 PC 내부 연결만 제공합니다.")); }
    expire_if_needed();
    #[cfg(windows)]
    {
        if let Some(active) = current_active() {
            // Do not create a second provider with the same service UUID while the
            // provisioning window is already open. Some Windows adapters reject
            // that probe and would make an active service look unsupported.
            let (supported, peripheral_role_supported, radio_state) = probe_windows_adapter();
            let mut status = base_status(
                supported,
                peripheral_role_supported,
                true,
                "active-service",
                radio_state,
            );
            status.advertising = true;
            status.gatt_service_active = true;
            status.connectable = true;
            status.session_id = Some(active.session_id);
            status.expires_in_seconds = active.expires_in_seconds;
            status.pairing_bootstrap_expires_at = Some(active.pairing_bootstrap_expires_at);
            status.pairing_transport_ready = true;
            return Ok(json!(status));
        }
        return Ok(json!(probe_windows_capability()?));
    }
    #[cfg(not(windows))]
    {
        Err(nearby_error(
            "PLATFORM_NOT_SUPPORTED",
            "Bluetooth 연결 준비는 Windows PC 앱에서만 사용할 수 있습니다.",
        ))
    }
}

#[cfg(windows)]
#[tauri::command]
pub fn ble_nearby_start(runtime: State<'_, PairedFoldHubRuntime>) -> Result<Value, Value> {
    ble_nearby_start_inner(&runtime)
}

#[cfg(windows)]
fn ble_nearby_start_inner(runtime: &PairedFoldHubRuntime) -> Result<Value, Value> {
    let _connection_session = crate::desktop_pairing_qr::begin_connection_session()?;
    expire_if_needed();
    stop_active();
    let capability = probe_windows_capability()?;
    if !capability.gatt_peripheral_supported {
        return Err(nearby_error(
            "BLE_GATT_PERIPHERAL_UNSUPPORTED",
            capability.fallback_reason.as_deref().unwrap_or(
                "이 PC에서는 Bluetooth 연결정보 전송을 열 수 없습니다. QR 연결을 사용해 주세요.",
            ),
        ));
    }
    if !radio_is_on(capability.radio_state.as_deref()) {
        return Err(nearby_error(
            "BLUETOOTH_RADIO_OFF",
            "PC의 Bluetooth가 꺼져 있습니다. 켠 뒤 다시 눌러 주세요.",
        ));
    }
    let snapshot = crate::desktop_pairing_qr::fetch_ble_provisioning_snapshot(runtime, true)?;
    let provider = start_gatt_service(snapshot.payload.as_bytes())?;
    let session_id = create_session_id();
    let now = Instant::now();
    set_active(Some(ActiveGattSession {
        session_id: session_id.clone(),
        started_at: now,
        expires_at: now + Duration::from_secs(PROVISIONING_TTL_SECONDS),
        pairing_bootstrap_expires_at: snapshot.expires_at.clone(),
        provider,
    }));
    schedule_expiry(session_id);
    let mut status = capability;
    status.advertising = true;
    status.gatt_service_active = true;
    status.connectable = true;
    status.session_id = current_active().map(|value| value.session_id);
    status.expires_in_seconds = PROVISIONING_TTL_SECONDS;
    status.pairing_bootstrap_expires_at = Some(snapshot.expires_at);
    status.pairing_transport_ready = true;
    let mut result = json!(status);
    result["networkTopology"] = json!(runtime.network_topology()?);
    Ok(result)
}

#[cfg(not(windows))]
#[tauri::command]
pub fn ble_nearby_start() -> Result<Value, Value> {
    Err(nearby_error(
        "PLATFORM_NOT_SUPPORTED",
        "Bluetooth 연결 준비는 Windows PC 앱에서만 사용할 수 있습니다.",
    ))
}

#[tauri::command]
pub fn ble_nearby_stop() -> Result<Value, Value> {
    if crate::desktop_channel::VALIDATION { return Err(nearby_error("EDITION_ACTION_UNAVAILABLE", "검수판은 PC 내부 연결만 제공합니다.")); }
    #[cfg(windows)]
    {
        stop_active();
        return Ok(json!(probe_windows_capability()?));
    }
    #[cfg(not(windows))]
    {
        Err(nearby_error(
            "PLATFORM_NOT_SUPPORTED",
            "Bluetooth 연결 준비는 Windows PC 앱에서만 사용할 수 있습니다.",
        ))
    }
}

#[cfg(windows)]
fn probe_windows_capability() -> Result<NearbyStatus, Value> {
    let (supported, peripheral, radio_state) = probe_windows_adapter();
    if !supported {
        return Ok(base_status(false, false, false, "adapter-not-found", None));
    }
    if !peripheral {
        return Ok(base_status(
            true,
            false,
            false,
            "peripheral-role-unsupported",
            radio_state,
        ));
    }
    match create_gatt_provider() {
        Ok(provider) => {
            let _ = provider.StopAdvertising();
            Ok(base_status(
                true,
                true,
                true,
                "service-provider-created",
                radio_state,
            ))
        }
        Err(error) => Ok(base_status(
            true,
            true,
            false,
            &format!("service-provider-failed:{error:?}"),
            radio_state,
        )),
    }
}

#[cfg(windows)]
fn probe_windows_adapter() -> (bool, bool, Option<String>) {
    use windows::Devices::Bluetooth::BluetoothAdapter;
    let adapter = match BluetoothAdapter::GetDefaultAsync().and_then(|operation| operation.get()) {
        Ok(adapter) => adapter,
        Err(_) => return (false, false, None),
    };
    let peripheral = adapter.IsPeripheralRoleSupported().unwrap_or(false);
    let radio_state = adapter
        .GetRadioAsync()
        .ok()
        .and_then(|operation| operation.get().ok())
        .and_then(|radio| radio.State().ok())
        .map(|state| format!("{state:?}"));
    (true, peripheral, radio_state)
}

#[cfg(windows)]
fn create_gatt_provider(
) -> windows::core::Result<windows::Devices::Bluetooth::GenericAttributeProfile::GattServiceProvider>
{
    use windows::Devices::Bluetooth::{
        BluetoothError, GenericAttributeProfile::GattServiceProvider,
    };
    let result =
        GattServiceProvider::CreateAsync(windows::core::GUID::from_u128(SERVICE_UUID))?.get()?;
    if result.Error()? != BluetoothError::Success {
        return Err(windows::core::Error::new(
            windows::core::HRESULT(0x80004005_u32 as i32),
            "GATT service provider unavailable",
        ));
    }
    result.ServiceProvider()
}

#[cfg(windows)]
fn start_gatt_service(
    payload: &[u8],
) -> Result<windows::Devices::Bluetooth::GenericAttributeProfile::GattServiceProvider, Value> {
    use windows::Devices::Bluetooth::{
        BluetoothError,
        GenericAttributeProfile::{
            GattCharacteristicProperties, GattLocalCharacteristicParameters, GattProtectionLevel,
            GattServiceProviderAdvertisementStatus, GattServiceProviderAdvertisingParameters,
        },
    };
    use windows::Storage::Streams::DataWriter;
    let provider = create_gatt_provider().map_err(|_| {
        nearby_error(
            "BLE_GATT_PROVIDER_FAILED",
            "Bluetooth 연결 서비스가 이 PC에서 열리지 않았습니다. QR 연결을 사용해 주세요.",
        )
    })?;
    let writer = DataWriter::new().map_err(|_| {
        nearby_error(
            "BLE_GATT_PAYLOAD_FAILED",
            "Bluetooth 연결정보를 준비하지 못했습니다.",
        )
    })?;
    writer.WriteBytes(payload).map_err(|_| {
        nearby_error(
            "BLE_GATT_PAYLOAD_FAILED",
            "Bluetooth 연결정보를 기록하지 못했습니다.",
        )
    })?;
    let buffer = writer.DetachBuffer().map_err(|_| {
        nearby_error(
            "BLE_GATT_PAYLOAD_FAILED",
            "Bluetooth 연결정보를 확정하지 못했습니다.",
        )
    })?;
    let parameters = GattLocalCharacteristicParameters::new().map_err(|_| {
        nearby_error(
            "BLE_GATT_PROVIDER_FAILED",
            "Bluetooth 보안 특성을 만들지 못했습니다.",
        )
    })?;
    parameters
        .SetCharacteristicProperties(GattCharacteristicProperties::Read)
        .map_err(|_| {
            nearby_error(
                "BLE_GATT_PROVIDER_FAILED",
                "Bluetooth 읽기 특성을 설정하지 못했습니다.",
            )
        })?;
    parameters
        .SetReadProtectionLevel(GattProtectionLevel::EncryptionAndAuthenticationRequired)
        .map_err(|_| {
            nearby_error(
                "BLE_GATT_PROVIDER_FAILED",
                "Bluetooth 암호화·인증을 강제하지 못했습니다.",
            )
        })?;
    parameters.SetStaticValue(&buffer).map_err(|_| {
        nearby_error(
            "BLE_GATT_PAYLOAD_FAILED",
            "Bluetooth 연결정보를 특성에 보관하지 못했습니다.",
        )
    })?;
    let characteristic = provider
        .Service()
        .and_then(|service| {
            service.CreateCharacteristicAsync(
                windows::core::GUID::from_u128(PAYLOAD_UUID),
                &parameters,
            )
        })
        .and_then(|operation| operation.get())
        .map_err(|_| {
            nearby_error(
                "BLE_GATT_PROVIDER_FAILED",
                "Bluetooth 연결 특성을 만들지 못했습니다.",
            )
        })?;
    if characteristic.Error().unwrap_or(BluetoothError::OtherError) != BluetoothError::Success {
        return Err(nearby_error(
            "BLE_GATT_PROVIDER_FAILED",
            "Bluetooth 연결 특성을 열 수 없습니다. QR 연결을 사용해 주세요.",
        ));
    }
    let advertising = GattServiceProviderAdvertisingParameters::new().map_err(|_| {
        nearby_error(
            "BLE_GATT_ADVERTISEMENT_FAILED",
            "Bluetooth 연결 광고를 준비하지 못했습니다.",
        )
    })?;
    advertising.SetIsConnectable(true).map_err(|_| {
        nearby_error(
            "BLE_GATT_ADVERTISEMENT_FAILED",
            "Bluetooth 연결 허용 상태를 만들지 못했습니다.",
        )
    })?;
    advertising.SetIsDiscoverable(true).map_err(|_| {
        nearby_error(
            "BLE_GATT_ADVERTISEMENT_FAILED",
            "Bluetooth 검색 상태를 만들지 못했습니다.",
        )
    })?;
    let marker = DataWriter::new()
        .and_then(|writer| {
            writer.WriteBytes(ADVERTISEMENT_MARKER)?;
            writer.DetachBuffer()
        })
        .map_err(|_| {
            nearby_error(
                "BLE_GATT_ADVERTISEMENT_FAILED",
                "Bluetooth 비밀 없는 광고 표지를 만들지 못했습니다.",
            )
        })?;
    let _ = advertising.SetServiceData(&marker);
    provider
        .StartAdvertisingWithParameters(&advertising)
        .map_err(|_| {
            nearby_error(
                "BLE_GATT_ADVERTISEMENT_FAILED",
                "Bluetooth 연결 대기를 시작하지 못했습니다.",
            )
        })?;
    std::thread::sleep(Duration::from_millis(250));
    match provider.AdvertisementStatus() {
        Ok(GattServiceProviderAdvertisementStatus::Started)
        | Ok(GattServiceProviderAdvertisementStatus::StartedWithoutAllAdvertisementData) => {
            Ok(provider)
        }
        _ => {
            let _ = provider.StopAdvertising();
            Err(nearby_error(
                "BLE_GATT_ADVERTISEMENT_FAILED",
                "Bluetooth GATT 연결 대기가 시작되지 않았습니다. QR 연결을 사용해 주세요.",
            ))
        }
    }
}

fn base_status(
    supported: bool,
    peripheral: bool,
    gatt: bool,
    probe: &str,
    radio_state: Option<String>,
) -> NearbyStatus {
    NearbyStatus {
        platform: if cfg!(windows) { "windows" } else { "unsupported" }, supported, peripheral_role_supported: peripheral,
        gatt_peripheral_supported: gatt, gatt_probe_result: probe.to_string(), fallback_recommended: !gatt,
        fallback_reason: (!gatt).then(|| if !supported { "이 PC에서 Bluetooth 장치를 찾지 못했습니다. QR 연결을 사용해 주세요." } else if !peripheral { "이 PC의 Bluetooth 장치는 연결정보 전송을 지원하지 않습니다. QR 연결을 사용해 주세요." } else { "이 PC에서 Bluetooth GATT 서비스를 열지 못했습니다. QR 연결을 사용해 주세요." }.to_string()),
        radio_state, advertising: false, gatt_service_active: false, connectable: false, session_id: None, expires_in_seconds: 0,
        service_uuid: format!("{:032x}", SERVICE_UUID), discovery_marker: "BCP2", pairing_bootstrap_expires_at: None,
        protection: "encryption-and-authentication-required", synthetic_data_only: true, real_customer_data_allowed: false,
        capability_spike_only: false, pairing_transport_ready: false,
    }
}

fn radio_is_on(state: Option<&str>) -> bool {
    matches!(state, Some("On") | Some("RadioState(1)"))
}
fn lock() -> &'static Mutex<Option<ActiveGattSession>> {
    SESSION.get_or_init(|| Mutex::new(None))
}
fn set_active(next: Option<ActiveGattSession>) {
    let mut guard = lock().lock().expect("BLE GATT lock poisoned");
    if let Some(active) = guard.take() {
        stop_provider(&active);
    }
    *guard = next;
}
fn stop_active() {
    set_active(None);
}
fn stop_provider(active: &ActiveGattSession) {
    #[cfg(windows)]
    {
        let _ = active.provider.StopAdvertising();
    }
    let _ = active.started_at;
}
fn schedule_expiry(id: String) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(PROVISIONING_TTL_SECONDS));
        let stop = lock()
            .lock()
            .ok()
            .and_then(|guard| {
                guard
                    .as_ref()
                    .map(|active| active.session_id == id && Instant::now() >= active.expires_at)
            })
            .unwrap_or(false);
        if stop {
            stop_active();
        }
    });
}
fn expire_if_needed() {
    let expired = lock()
        .lock()
        .ok()
        .and_then(|guard| {
            guard
                .as_ref()
                .map(|active| Instant::now() >= active.expires_at)
        })
        .unwrap_or(false);
    if expired {
        stop_active();
    }
}
struct ActiveSnapshot {
    session_id: String,
    expires_in_seconds: u64,
    pairing_bootstrap_expires_at: String,
}
fn current_active() -> Option<ActiveSnapshot> {
    lock().lock().ok().and_then(|guard| {
        guard.as_ref().map(|active| ActiveSnapshot {
            session_id: active.session_id.clone(),
            expires_in_seconds: active
                .expires_at
                .saturating_duration_since(Instant::now())
                .as_secs(),
            pairing_bootstrap_expires_at: active.pairing_bootstrap_expires_at.clone(),
        })
    })
}
fn create_session_id() -> String {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    format!(
        "{:08x}",
        (now ^ u128::from(std::process::id())) & 0xffff_ffff
    )
}
fn nearby_error(code: &str, message: &str) -> Value {
    json!({ "code": code, "message": message, "syntheticDataOnly": true, "realCustomerDataAllowed": false, "capabilitySpikeOnly": false })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn window_is_exactly_sixty_seconds() {
        assert_eq!(PROVISIONING_TTL_SECONDS, 60);
    }
    #[test]
    fn advertisement_marker_has_no_bootstrap_material() {
        assert_eq!(ADVERTISEMENT_MARKER, b"BCP2");
        assert!(ADVERTISEMENT_MARKER.len() <= 4);
    }
    #[test]
    fn errors_never_claim_real_customer_data() {
        assert_eq!(nearby_error("X", "Y")["realCustomerDataAllowed"], false);
    }
    #[test]
    fn session_id_is_short_and_non_secret() {
        let id = create_session_id();
        assert_eq!(id.len(), 8);
        assert!(id.chars().all(|value| value.is_ascii_hexdigit()));
    }
    #[cfg(windows)]
    #[test]
    fn windows_gatt_provider_probe_reports_actual_capability() {
        let status =
            probe_windows_capability().expect("Windows GATT probe should return a closed status");
        println!(
            "gatt_probe_result={} supported={} peripheral={} gatt={}",
            status.gatt_probe_result,
            status.supported,
            status.peripheral_role_supported,
            status.gatt_peripheral_supported
        );
        assert_eq!(status.real_customer_data_allowed, false);
    }
    #[cfg(windows)]
    #[test]
    fn windows_gatt_service_can_start_and_stop_with_synthetic_payload() {
        let provider = start_gatt_service(b"bc-edge-v1.synthetic.synthetic.synthetic")
            .expect("this PC should start an authenticated GATT service");
        println!("gatt_service_status={:?}", provider.AdvertisementStatus());
        provider
            .StopAdvertising()
            .expect("GATT service should stop");
        println!("gatt_service_stopped=true");
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "requires Windows mobile hotspot, packaged helper resources, and Bluetooth GATT hardware"]
    fn full_qr_and_ble_command_cores_prepare_hotspot_helper_bootstrap_and_gatt() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let state_dir = std::env::temp_dir().join(format!(
            "bodyconditioner-command-session-{}-{nonce}",
            std::process::id()
        ));
        let resource_dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("paired-hub");
        assert!(resource_dir
            .join("bodyconditioner-paired-hub.exe")
            .is_file());
        let runtime = PairedFoldHubRuntime::new_for_test(resource_dir, state_dir.clone());

        let result = (|| -> Result<(), String> {
            let qr =
                crate::desktop_pairing_qr::desktop_pairing_qr_snapshot_inner(&runtime, Some(true))
                    .map_err(|error| error.to_string())?;
            if qr["available"] != true || qr["storeNetworkIncluded"] != true {
                return Err(format!("QR command core was not ready: {qr}"));
            }

            let topology = runtime
                .network_topology()
                .map_err(|error| error.to_string())?;
            if topology.lan_host.is_none()
                || topology.lan_interface_luid.is_none()
                || topology.store_hotspot_host.is_none()
                || topology.ordered_hosts.len() != 2
                || !topology.exact_host_tls_only
            {
                return Err(format!("unsafe or empty helper topology: {topology:?}"));
            }
            println!("dual_network_topology={topology:?}");
            for host in &topology.ordered_hosts {
                let address = std::net::SocketAddr::new(
                    std::net::IpAddr::V4(*host),
                    crate::paired_fold_hub_runtime::HUB_PORT,
                );
                std::net::TcpStream::connect_timeout(&address, std::time::Duration::from_secs(2))
                    .map_err(|error| {
                    format!("exact helper listener {address} was unavailable: {error}")
                })?;
            }

            let nearby = ble_nearby_start_inner(&runtime).map_err(|error| error.to_string())?;
            if nearby["advertising"] != true || nearby["pairingTransportReady"] != true {
                return Err(format!("BLE command core was not ready: {nearby}"));
            }
            Ok(())
        })();

        stop_active();
        drop(runtime);
        if result.is_ok() {
            let _ = std::fs::remove_dir_all(&state_dir);
        } else {
            eprintln!(
                "preserved failed command-session state at {}",
                state_dir.display()
            );
        }
        result.expect("full QR and BLE command paths should prepare the same connection session");
    }
}
