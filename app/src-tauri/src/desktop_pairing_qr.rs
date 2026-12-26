use serde_json::{json, Value};

#[cfg(windows)]
use crate::paired_fold_hub_runtime::PairedFoldHubRuntime;
#[cfg(windows)]
use std::io::{Read, Write};
#[cfg(windows)]
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpStream};
#[cfg(windows)]
use std::sync::{Mutex, MutexGuard, OnceLock};
#[cfg(windows)]
use std::thread;
#[cfg(windows)]
use std::time::Duration;
#[cfg(windows)]
use tauri::State;

const QR_HOST: &str = "127.0.0.1";
const QR_PORT: u16 = crate::desktop_channel::QR_PORT;
const QR_PATH: &str = "/desktop-pairing.svg";
const QR_REFRESH_PATH: &str = "/desktop-pairing.svg?refresh=1";
#[cfg(windows)]
const PAIRING_SERVICE_STATUS_PATH: &str = "/desktop-pairing-status.json";
#[cfg(windows)]
const PAIRING_BOOTSTRAP_PATH: &str = "/desktop-pairing.json";
#[cfg(windows)]
const PAIRING_BOOTSTRAP_REFRESH_PATH: &str = "/desktop-pairing.json?refresh=1";
#[cfg(windows)]
const NEARBY_BOOTSTRAP_PATH: &str = "/desktop-nearby.json";
#[cfg(windows)]
const NEARBY_BOOTSTRAP_REFRESH_PATH: &str = "/desktop-nearby.json?refresh=1";
const QR_MARKER: &str = "synthetic-v1";
const MAX_RESPONSE_BYTES: usize = 1024 * 1024;
#[cfg(windows)]
static CONNECTION_SESSION: OnceLock<Mutex<()>> = OnceLock::new();

#[cfg(windows)]
pub(crate) struct NearbyBootstrapSnapshot {
    pub token: [u8; 8],
    pub spki_prefix: [u8; 8],
    pub expires_at: String,
}

#[cfg(windows)]
pub(crate) struct BleProvisioningSnapshot {
    pub payload: String,
    pub expires_at: String,
}

fn pairing_error(code: &str, message: &str) -> Value {
    json!({
        "code": code,
        "message": message,
        "syntheticDataOnly": true,
        "realCustomerDataAllowed": false,
    })
}

#[cfg(windows)]
pub(crate) fn begin_connection_session() -> Result<MutexGuard<'static, ()>, Value> {
    if crate::desktop_channel::VALIDATION {
        return Err(pairing_error("EDITION_ACTION_UNAVAILABLE", "검수판은 PC 내부 연결만 제공합니다."));
    }
    CONNECTION_SESSION
        .get_or_init(|| Mutex::new(()))
        .try_lock()
        .map_err(|_| {
            pairing_error(
                "CONNECTION_SESSION_BUSY",
                "PC가 이미 새 기기 연결을 준비하고 있습니다. 잠시만 기다려 주세요.",
            )
        })
}

#[cfg(windows)]
fn header_value<'a>(head: &'a str, name: &str) -> Option<&'a str> {
    head.lines().skip(1).find_map(|line| {
        let (key, value) = line.split_once(':')?;
        key.trim().eq_ignore_ascii_case(name).then(|| value.trim())
    })
}

#[cfg(windows)]
fn pairing_authorization_error(head: &str) -> Option<Value> {
    match header_value(head, "X-Body-Conditioner-Pairing-Error-Code") {
        Some("AUTH_REQUIRED") => Some(pairing_error(
            "PAIRING_MANAGER_AUTH_REQUIRED",
            "새 기기 연결은 PC에서 재직 중인 실장·원장 또는 본사 관리자로 로그인한 뒤 열 수 있습니다.",
        )),
        Some("ROLE_NOT_ALLOWED") => Some(pairing_error(
            "PAIRING_MANAGER_ROLE_REQUIRED",
            "새 기기 연결은 재직 중인 실장·원장 또는 본사 관리자만 열 수 있습니다.",
        )),
        _ => None,
    }
}

#[cfg(windows)]
fn parse_snapshot_response(response: &[u8]) -> Result<Value, Value> {
    let separator = response
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .ok_or_else(|| {
            pairing_error(
                "PAIRING_QR_INVALID_RESPONSE",
                "PC 연결 QR 응답을 확인하지 못했습니다.",
            )
        })?;
    let head = std::str::from_utf8(&response[..separator]).map_err(|_| {
        pairing_error(
            "PAIRING_QR_INVALID_RESPONSE",
            "PC 연결 QR 응답 헤더가 올바르지 않습니다.",
        )
    })?;
    let status = head
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|value| value.parse::<u16>().ok())
        .ok_or_else(|| {
            pairing_error(
                "PAIRING_QR_INVALID_RESPONSE",
                "PC 연결 QR 응답 상태를 확인하지 못했습니다.",
            )
        })?;

    if header_value(head, "X-Body-Conditioner-Pairing-QR") != Some(QR_MARKER) {
        return Err(pairing_error(
            "PAIRING_QR_UNTRUSTED_SOURCE",
            "바디컨디셔너 PC 연결 QR 허브를 확인하지 못했습니다.",
        ));
    }
    if status == 410 {
        return Err(pairing_error(
            "PAIRING_QR_EXPIRED",
            "연결 QR이 만료되었습니다. PC 연결 허브를 다시 시작해 주세요.",
        ));
    }
    if status != 200 {
        if let Some(error) = pairing_authorization_error(head) {
            return Err(error);
        }
    }
    if status != 200 {
        return Err(pairing_error(
            "PAIRING_QR_UNAVAILABLE",
            "PC 연결 QR을 불러오지 못했습니다.",
        ));
    }
    let content_type = header_value(head, "Content-Type").unwrap_or_default();
    if !content_type
        .to_ascii_lowercase()
        .starts_with("image/svg+xml")
    {
        return Err(pairing_error(
            "PAIRING_QR_INVALID_RESPONSE",
            "PC 연결 QR 형식이 올바르지 않습니다.",
        ));
    }

    let expires_at = header_value(head, "X-Body-Conditioner-Pairing-Expires-At")
        .unwrap_or_default()
        .trim();
    let hub_endpoint = header_value(head, "X-Body-Conditioner-Hub-Endpoint")
        .unwrap_or_default()
        .trim();
    let store_network = header_value(head, "X-Body-Conditioner-Store-Network")
        .unwrap_or_default()
        .trim();
    if !matches!(store_network, "included" | "not-included") {
        return Err(pairing_error(
            "PAIRING_QR_INVALID_RESPONSE",
            "PC 연결 QR의 연결 방식 응답이 올바르지 않습니다.",
        ));
    }
    if expires_at.is_empty() || !hub_endpoint.starts_with("https://") {
        return Err(pairing_error(
            "PAIRING_QR_INVALID_RESPONSE",
            "PC 연결 QR의 만료 시각 또는 허브 주소가 올바르지 않습니다.",
        ));
    }

    let body = std::str::from_utf8(&response[(separator + 4)..]).map_err(|_| {
        pairing_error(
            "PAIRING_QR_INVALID_RESPONSE",
            "PC 연결 QR 이미지가 올바르지 않습니다.",
        )
    })?;
    let normalized = body.trim_start().to_ascii_lowercase();
    if !normalized.starts_with("<svg")
        || normalized.contains("<script")
        || normalized.contains("<foreignobject")
        || normalized.contains(" onload=")
    {
        return Err(pairing_error(
            "PAIRING_QR_INVALID_RESPONSE",
            "PC 연결 QR 이미지의 안전성을 확인하지 못했습니다.",
        ));
    }

    Ok(json!({
        "available": true,
        "svg": body,
        "expiresAt": expires_at,
        "hubEndpoint": hub_endpoint,
        "storeNetworkIncluded": store_network == "included",
        "syntheticDataOnly": true,
        "realCustomerDataAllowed": false,
    }))
}

#[cfg(windows)]
fn hex_nibble(value: u8) -> Option<u8> {
    match value {
        b'0'..=b'9' => Some(value - b'0'),
        b'a'..=b'f' => Some(value - b'a' + 10),
        b'A'..=b'F' => Some(value - b'A' + 10),
        _ => None,
    }
}

#[cfg(windows)]
fn decode_nearby_token(value: &str) -> Option<[u8; 8]> {
    let bytes = value.as_bytes();
    if bytes.len() != 16 {
        return None;
    }
    let mut token = [0_u8; 8];
    for index in 0..8 {
        token[index] = (hex_nibble(bytes[index * 2])? << 4) | hex_nibble(bytes[index * 2 + 1])?;
    }
    Some(token)
}

#[cfg(windows)]
fn parse_nearby_bootstrap_response(response: &[u8]) -> Result<NearbyBootstrapSnapshot, Value> {
    let separator = response
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .ok_or_else(|| {
            pairing_error(
                "NEARBY_BOOTSTRAP_INVALID_RESPONSE",
                "블루투스 근거리 연결 준비 응답을 확인하지 못했습니다.",
            )
        })?;
    let head = std::str::from_utf8(&response[..separator]).map_err(|_| {
        pairing_error(
            "NEARBY_BOOTSTRAP_INVALID_RESPONSE",
            "블루투스 근거리 연결 준비 응답 헤더가 올바르지 않습니다.",
        )
    })?;
    let status = head
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|value| value.parse::<u16>().ok())
        .unwrap_or_default();
    if header_value(head, "X-Body-Conditioner-Nearby-Bootstrap") != Some(QR_MARKER) {
        return Err(pairing_error(
            "NEARBY_BOOTSTRAP_UNTRUSTED_SOURCE",
            "바디컨디셔너 블루투스 근거리 연결 도우미를 확인하지 못했습니다.",
        ));
    }
    if status != 200 {
        if let Some(error) = pairing_authorization_error(head) {
            return Err(error);
        }
    }
    if status != 200
        || !header_value(head, "Content-Type")
            .unwrap_or_default()
            .to_ascii_lowercase()
            .starts_with("application/json")
    {
        return Err(pairing_error(
            "NEARBY_BOOTSTRAP_INVALID_RESPONSE",
            "블루투스 근거리 연결 준비 형식이 올바르지 않습니다.",
        ));
    }
    let body: Value = serde_json::from_slice(&response[(separator + 4)..]).map_err(|_| {
        pairing_error(
            "NEARBY_BOOTSTRAP_INVALID_RESPONSE",
            "블루투스 근거리 연결 준비 JSON이 올바르지 않습니다.",
        )
    })?;
    let token = body["token"].as_str().unwrap_or_default().trim();
    let spki_prefix = body["spkiPrefix"].as_str().unwrap_or_default().trim();
    let expires_at = body["expiresAt"].as_str().unwrap_or_default().trim();
    let decoded_token = decode_nearby_token(token);
    let decoded_spki_prefix = decode_nearby_token(spki_prefix);
    if decoded_token.is_none()
        || decoded_spki_prefix.is_none()
        || expires_at.is_empty()
        || body["syntheticDataOnly"] != true
        || body["realCustomerDataAllowed"] != false
    {
        return Err(pairing_error(
            "NEARBY_BOOTSTRAP_INVALID_RESPONSE",
            "블루투스 근거리 연결 준비의 안전 경계를 확인하지 못했습니다.",
        ));
    }
    Ok(NearbyBootstrapSnapshot {
        token: decoded_token.expect("validated nearby token"),
        spki_prefix: decoded_spki_prefix.expect("validated SPKI prefix"),
        expires_at: expires_at.to_string(),
    })
}

#[cfg(windows)]
fn fetch_loopback_response(path: &str, accept: &str) -> Result<Vec<u8>, Value> {
    fetch_loopback_response_with_timeouts(
        path,
        accept,
        Duration::from_millis(900),
        Duration::from_millis(1_500),
        MAX_RESPONSE_BYTES,
    )
}

#[cfg(windows)]
fn fetch_loopback_response_with_timeouts(
    path: &str,
    accept: &str,
    connect_timeout: Duration,
    io_timeout: Duration,
    max_response_bytes: usize,
) -> Result<Vec<u8>, Value> {
    let address = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), QR_PORT);
    let mut stream = TcpStream::connect_timeout(&address, connect_timeout).map_err(|_| {
        pairing_error(
            "PAIRING_QR_HUB_OFFLINE",
            "PC 연결 도우미가 아직 준비되지 않았습니다.",
        )
    })?;
    let _ = stream.set_read_timeout(Some(io_timeout));
    let _ = stream.set_write_timeout(Some(io_timeout));
    let request = format!(
        "GET {path} HTTP/1.1\r\nHost: {QR_HOST}:{QR_PORT}\r\nAccept: {accept}\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(request.as_bytes()).map_err(|_| {
        pairing_error(
            "PAIRING_QR_HUB_OFFLINE",
            "PC 연결 도우미에 요청하지 못했습니다.",
        )
    })?;
    let mut response = Vec::new();
    let mut buffer = [0_u8; 16 * 1024];
    loop {
        let read = stream.read(&mut buffer).map_err(|_| {
            pairing_error(
                "PAIRING_QR_READ_FAILED",
                "PC 연결 도우미 응답을 읽지 못했습니다.",
            )
        })?;
        if read == 0 {
            break;
        }
        response.extend_from_slice(&buffer[..read]);
        if response.len() > max_response_bytes {
            return Err(pairing_error(
                "PAIRING_QR_TOO_LARGE",
                "PC 연결 도우미 응답이 허용 크기를 초과했습니다.",
            ));
        }
    }
    Ok(response)
}

#[cfg(windows)]
pub(crate) fn loopback_pairing_helper_ready() -> bool {
    fetch_loopback_response_with_timeouts(
        PAIRING_SERVICE_STATUS_PATH,
        "application/json",
        Duration::from_millis(250),
        Duration::from_millis(350),
        64 * 1024,
    )
    .and_then(|response| parse_pairing_service_status_response(&response))
    .is_ok()
}

#[cfg(windows)]
fn parse_pairing_service_status_response(response: &[u8]) -> Result<(), Value> {
    let separator = response
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .ok_or_else(|| {
            pairing_error(
                "PAIRING_SERVICE_INVALID_RESPONSE",
                "PC 연결 도우미 준비 응답을 확인하지 못했습니다.",
            )
        })?;
    let head = std::str::from_utf8(&response[..separator]).map_err(|_| {
        pairing_error(
            "PAIRING_SERVICE_INVALID_RESPONSE",
            "PC 연결 도우미 준비 응답 헤더가 올바르지 않습니다.",
        )
    })?;
    let status = head
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|value| value.parse::<u16>().ok())
        .unwrap_or_default();
    if status != 200
        || header_value(head, "X-Body-Conditioner-Pairing-Service") != Some(QR_MARKER)
        || !header_value(head, "Content-Type")
            .unwrap_or_default()
            .to_ascii_lowercase()
            .starts_with("application/json")
    {
        return Err(pairing_error(
            "PAIRING_SERVICE_INVALID_RESPONSE",
            "바디컨디셔너 PC 연결 도우미 준비 상태를 확인하지 못했습니다.",
        ));
    }
    let body: Value = serde_json::from_slice(&response[(separator + 4)..]).map_err(|_| {
        pairing_error(
            "PAIRING_SERVICE_INVALID_RESPONSE",
            "PC 연결 도우미 준비 응답 JSON이 올바르지 않습니다.",
        )
    })?;
    if body["ready"] != true
        || body["syntheticDataOnly"] != true
        || body["realCustomerDataAllowed"] != false
    {
        return Err(pairing_error(
            "PAIRING_SERVICE_INVALID_RESPONSE",
            "PC 연결 도우미 준비 상태의 안전 경계를 확인하지 못했습니다.",
        ));
    }
    Ok(())
}

#[cfg(windows)]
fn fetch_pairing_qr_snapshot(force_refresh: bool) -> Result<Value, Value> {
    let path = if force_refresh {
        QR_REFRESH_PATH
    } else {
        QR_PATH
    };
    let response = fetch_loopback_response(path, "image/svg+xml")?;
    parse_snapshot_response(&response)
}

#[cfg(windows)]
fn base64url(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut output = String::with_capacity((bytes.len() * 4 + 2) / 3);
    for chunk in bytes.chunks(3) {
        let value = (u32::from(chunk[0]) << 16)
            | (u32::from(*chunk.get(1).unwrap_or(&0)) << 8)
            | u32::from(*chunk.get(2).unwrap_or(&0));
        output.push(ALPHABET[((value >> 18) & 63) as usize] as char);
        output.push(ALPHABET[((value >> 12) & 63) as usize] as char);
        if chunk.len() > 1 {
            output.push(ALPHABET[((value >> 6) & 63) as usize] as char);
        }
        if chunk.len() > 2 {
            output.push(ALPHABET[(value & 63) as usize] as char);
        }
    }
    output
}

#[cfg(windows)]
fn parse_pairing_bootstrap_response(response: &[u8]) -> Result<(String, String, String), Value> {
    let separator = response
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .ok_or_else(|| {
            pairing_error(
                "PAIRING_BOOTSTRAP_INVALID_RESPONSE",
                "PC 연결정보 응답을 확인하지 못했습니다.",
            )
        })?;
    let head = std::str::from_utf8(&response[..separator]).map_err(|_| {
        pairing_error(
            "PAIRING_BOOTSTRAP_INVALID_RESPONSE",
            "PC 연결정보 응답 헤더가 올바르지 않습니다.",
        )
    })?;
    let status = head
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|value| value.parse::<u16>().ok())
        .unwrap_or_default();
    if status != 200
        || header_value(head, "X-Body-Conditioner-Pairing-Bootstrap") != Some(QR_MARKER)
        || !header_value(head, "Content-Type")
            .unwrap_or_default()
            .to_ascii_lowercase()
            .starts_with("application/json")
    {
        if let Some(error) = pairing_authorization_error(head) {
            return Err(error);
        }
        return Err(pairing_error(
            "PAIRING_BOOTSTRAP_INVALID_RESPONSE",
            "PC 연결정보의 출처 또는 형식이 올바르지 않습니다.",
        ));
    }
    let body: Value = serde_json::from_slice(&response[(separator + 4)..]).map_err(|_| {
        pairing_error(
            "PAIRING_BOOTSTRAP_INVALID_RESPONSE",
            "PC 연결정보 JSON이 올바르지 않습니다.",
        )
    })?;
    let bootstrap = body["pairingBootstrap"].as_str().unwrap_or_default().trim();
    let expires_at = body["expiresAt"].as_str().unwrap_or_default().trim();
    let hub_endpoint = body["hubEndpoint"].as_str().unwrap_or_default().trim();
    if !bootstrap.starts_with("bc-pair-v2.")
        || bootstrap.len() > 512
        || expires_at.is_empty()
        || !hub_endpoint.starts_with("https://")
        || body["syntheticDataOnly"] != true
        || body["realCustomerDataAllowed"] != false
    {
        return Err(pairing_error(
            "PAIRING_BOOTSTRAP_INVALID_RESPONSE",
            "PC 연결정보의 안전 경계를 확인하지 못했습니다.",
        ));
    }
    Ok((
        bootstrap.to_string(),
        expires_at.to_string(),
        hub_endpoint.to_string(),
    ))
}

#[cfg(windows)]
fn poll_pairing_bootstrap_response(force_refresh: bool) -> Result<(String, String, String), Value> {
    let path = if force_refresh {
        PAIRING_BOOTSTRAP_REFRESH_PATH
    } else {
        PAIRING_BOOTSTRAP_PATH
    };
    let mut last_error = pairing_error(
        "PAIRING_QR_HUB_OFFLINE",
        "PC 연결 도우미가 보안 연결을 준비하고 있습니다.",
    );
    for _ in 0..40 {
        match fetch_loopback_response(path, "application/json")
            .and_then(|response| parse_pairing_bootstrap_response(&response))
        {
            Ok(snapshot) => return Ok(snapshot),
            Err(error)
                if matches!(
                    error_code(&error),
                    "PAIRING_QR_HUB_OFFLINE"
                        | "PAIRING_QR_READ_FAILED"
                        | "PAIRING_BOOTSTRAP_INVALID_RESPONSE"
                ) =>
            {
                last_error = error;
                thread::sleep(Duration::from_millis(125));
            }
            Err(error) => return Err(error),
        }
    }
    Err(last_error)
}

#[cfg(windows)]
pub(crate) fn fetch_ble_provisioning_snapshot(
    runtime: &PairedFoldHubRuntime,
    force_refresh: bool,
) -> Result<BleProvisioningSnapshot, Value> {
    let credentials = prepare_store_network()?;
    runtime.ensure_running_for_store_network(false, credentials.clone())?;
    let expected_endpoint = runtime.primary_endpoint()?;
    let (mut bootstrap, mut expires_at, mut hub_endpoint) =
        match poll_pairing_bootstrap_response(force_refresh) {
            Ok(snapshot) => snapshot,
            Err(error) if helper_transport_failed(&error) => {
                runtime.ensure_running_for_store_network(true, credentials.clone())?;
                poll_pairing_bootstrap_response(true)?
            }
            Err(error) => return Err(error),
        };
    if hub_endpoint != expected_endpoint {
        runtime.ensure_running_for_store_network(true, credentials.clone())?;
        (bootstrap, expires_at, hub_endpoint) = poll_pairing_bootstrap_response(true)?;
    }
    if hub_endpoint != expected_endpoint {
        return Err(pairing_error(
            "PAIRING_HUB_ENDPOINT_MISMATCH",
            "PC 연결 도우미가 우선 연결 주소로 준비되지 않았습니다. 자동 재시도 후에도 일치하지 않습니다.",
        ));
    }
    let compact = bootstrap
        .strip_prefix("bc-pair-v2.")
        .expect("validated compact bootstrap");
    let payload = format!(
        "bc-edge-v1.{}.{}.{}",
        base64url(credentials.ssid.as_bytes()),
        base64url(credentials.passphrase.as_bytes()),
        compact,
    );
    // A GATT characteristic value is capped at 512 octets. Oversized bootstrap
    // data must fall back to QR instead of being silently truncated.
    if payload.len() > 512 {
        return Err(pairing_error(
            "PAIRING_BOOTSTRAP_TOO_LARGE",
            "Bluetooth 연결정보가 허용 크기를 초과했습니다.",
        ));
    }
    Ok(BleProvisioningSnapshot {
        payload,
        expires_at,
    })
}

#[cfg(windows)]
fn prepare_store_network() -> Result<crate::store_hotspot::StoreHotspotCredentials, Value> {
    crate::store_hotspot::ensure_store_hotspot_credentials().map_err(|status| {
        let mut error = pairing_error("STORE_WIFI_NOT_READY", status.operator_message);
        if let Some(code) = status.diagnostic_code {
            error["diagnosticCode"] = json!(code);
        }
        error["operationalState"] = json!(status.operational_state);
        error
    })
}

#[cfg(windows)]
pub(crate) fn fetch_nearby_bootstrap(
    runtime: &PairedFoldHubRuntime,
    force_refresh: bool,
) -> Result<NearbyBootstrapSnapshot, Value> {
    if runtime.is_headquarters() { return Err(pairing_error("EDITION_ACTION_UNAVAILABLE", "본사판은 새 휴대폰 연결을 제공하지 않습니다.")); }
    runtime.ensure_running(false)?;
    runtime.primary_endpoint()?;
    let path = if force_refresh {
        NEARBY_BOOTSTRAP_REFRESH_PATH
    } else {
        NEARBY_BOOTSTRAP_PATH
    };
    let mut last_error = pairing_error(
        "PAIRING_QR_HUB_OFFLINE",
        "PC 블루투스 연결 도우미를 준비하고 있습니다.",
    );
    for _ in 0..24 {
        match fetch_loopback_response(path, "application/json")
            .and_then(|response| parse_nearby_bootstrap_response(&response))
        {
            Ok(snapshot) => return Ok(snapshot),
            Err(error)
                if matches!(
                    error_code(&error),
                    "PAIRING_QR_HUB_OFFLINE" | "PAIRING_QR_READ_FAILED"
                ) =>
            {
                last_error = error;
                thread::sleep(Duration::from_millis(125));
            }
            Err(error) => return Err(error),
        }
    }
    Err(last_error)
}

#[cfg(windows)]
fn error_code(error: &Value) -> &str {
    error
        .get("code")
        .and_then(Value::as_str)
        .unwrap_or_default()
}

#[cfg(windows)]
fn helper_transport_failed(error: &Value) -> bool {
    matches!(
        error_code(error),
        "PAIRING_QR_HUB_OFFLINE" | "PAIRING_QR_READ_FAILED"
    )
}

#[cfg(windows)]
fn poll_pairing_qr_snapshot(force_refresh: bool) -> Result<Value, Value> {
    let mut last_error = pairing_error(
        "PAIRING_QR_HUB_OFFLINE",
        "PC 연결 도우미를 준비하고 있습니다. 잠시 후 다시 확인해 주세요.",
    );
    for _ in 0..24 {
        match fetch_pairing_qr_snapshot(force_refresh) {
            Ok(mut snapshot) => {
                snapshot["managedByDesktopApp"] = json!(true);
                return Ok(snapshot);
            }
            Err(error)
                if matches!(
                    error_code(&error),
                    "PAIRING_QR_HUB_OFFLINE" | "PAIRING_QR_READ_FAILED"
                ) =>
            {
                last_error = error;
                thread::sleep(Duration::from_millis(125));
            }
            Err(error) => return Err(error),
        }
    }
    Err(last_error)
}

#[cfg(windows)]
#[tauri::command]
pub fn desktop_pairing_qr_snapshot(
    runtime: State<'_, PairedFoldHubRuntime>,
    force_refresh: Option<bool>,
) -> Result<Value, Value> {
    desktop_pairing_qr_snapshot_inner(&runtime, force_refresh)
}

#[cfg(windows)]
pub(crate) fn desktop_pairing_qr_snapshot_inner(
    runtime: &PairedFoldHubRuntime,
    force_refresh: Option<bool>,
) -> Result<Value, Value> {
    if runtime.is_headquarters() { return Err(pairing_error("EDITION_ACTION_UNAVAILABLE", "본사판은 새 휴대폰 연결을 제공하지 않습니다.")); }
    let _connection_session = begin_connection_session()?;
    runtime.ensure_running(false)?;
    let expected_endpoint = runtime.primary_endpoint()?;
    let mut snapshot = match poll_pairing_qr_snapshot(force_refresh.unwrap_or(false)) {
        Err(error)
            if matches!(
                error_code(&error),
                "PAIRING_QR_EXPIRED" | "PAIRING_QR_STORE_NETWORK_NOT_READY"
            ) || helper_transport_failed(&error) =>
        {
            runtime.ensure_running(true)?;
            poll_pairing_qr_snapshot(true)?
        }
        Err(mut error) => {
            if let Some(detail) = runtime.last_error_message() {
                error["message"] = json!(format!(
                    "PC 연결 도우미가 준비되지 않았습니다. 앱을 다시 실행한 뒤 재시도해 주세요. ({detail})"
                ));
            }
            return Err(error);
        }
        Ok(snapshot) => snapshot,
    };
    if snapshot["hubEndpoint"].as_str() != Some(expected_endpoint.as_str()) {
        runtime.ensure_running(true)?;
        snapshot = poll_pairing_qr_snapshot(true)?;
    }
    if snapshot["hubEndpoint"].as_str() != Some(expected_endpoint.as_str()) {
        return Err(pairing_error(
            "PAIRING_HUB_ENDPOINT_MISMATCH",
            "PC 연결 QR이 우선 연결 주소를 가리키지 않습니다. 자동 재시도 후에도 일치하지 않습니다.",
        ));
    }
    Ok(snapshot)
}

#[cfg(not(windows))]
#[tauri::command]
pub fn desktop_pairing_qr_snapshot(force_refresh: Option<bool>) -> Result<Value, Value> {
    let _ = force_refresh;
    Err(pairing_error(
        "PLATFORM_NOT_SUPPORTED",
        "PC 연결 QR은 Windows 설치형 관리자 화면에서 확인할 수 있습니다.",
    ))
}

#[cfg(all(test, windows))]
mod tests {
    use super::{
        begin_connection_session, decode_nearby_token, helper_transport_failed, pairing_error,
        parse_nearby_bootstrap_response, parse_pairing_bootstrap_response,
        parse_pairing_service_status_response, parse_snapshot_response,
    };

    fn response(status: u16, body: &str, extra: &str) -> Vec<u8> {
        format!(
            "HTTP/1.1 {status} Test\r\nContent-Type: image/svg+xml; charset=utf-8\r\nX-Body-Conditioner-Pairing-QR: synthetic-v1\r\nX-Body-Conditioner-Pairing-Expires-At: 2026-08-26T12:00:00.000Z\r\nX-Body-Conditioner-Hub-Endpoint: https://192.168.0.23:43181\r\nX-Body-Conditioner-Store-Network: included\r\n{extra}\r\n{body}"
        )
        .into_bytes()
    }

    #[test]
    fn accepts_only_the_marked_loopback_svg_snapshot() {
        let result = parse_snapshot_response(&response(200, "<svg><path d=\"M0 0\"/></svg>", ""))
            .expect("marked QR response should be accepted");
        assert_eq!(result["available"], true);
        assert_eq!(result["realCustomerDataAllowed"], false);
        assert_eq!(result["hubEndpoint"], "https://192.168.0.23:43181");
        assert_eq!(result["storeNetworkIncluded"], true);
    }

    #[test]
    fn helper_readiness_uses_an_offer_independent_marked_status() {
        let valid = b"HTTP/1.1 200 OK\r\nContent-Type: application/json; charset=utf-8\r\nX-Body-Conditioner-Pairing-Service: synthetic-v1\r\n\r\n{\"ready\":true,\"pairingOfferActive\":false,\"syntheticDataOnly\":true,\"realCustomerDataAllowed\":false}";
        parse_pairing_service_status_response(valid)
            .expect("helper readiness must not require an active pairing offer");
        let untrusted = b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n{\"ready\":true,\"syntheticDataOnly\":true,\"realCustomerDataAllowed\":false}";
        assert!(parse_pairing_service_status_response(untrusted).is_err());
    }

    #[test]
    fn pairing_snapshot_preserves_manager_authentication_failures() {
        let error = parse_snapshot_response(&response(
            401,
            "pairing qr unavailable",
            "X-Body-Conditioner-Pairing-Error-Code: AUTH_REQUIRED\r\n",
        ))
        .expect_err("logged-out QR access must stay rejected");
        assert_eq!(error["code"], "PAIRING_MANAGER_AUTH_REQUIRED");
    }

    #[test]
    fn qr_and_bluetooth_share_one_connection_session_gate() {
        if crate::desktop_channel::VALIDATION {
            assert_eq!(begin_connection_session().unwrap_err()["code"], "EDITION_ACTION_UNAVAILABLE");
            return;
        }
        let first = begin_connection_session().expect("first connection session");
        let busy = begin_connection_session().expect_err("a second connection session must wait");
        assert_eq!(busy["code"], "CONNECTION_SESSION_BUSY");
        drop(first);
        let _reopened =
            begin_connection_session().expect("the gate must reopen after the first session");
    }

    #[test]
    fn only_loopback_transport_failures_trigger_one_helper_restart() {
        assert!(helper_transport_failed(&pairing_error(
            "PAIRING_QR_HUB_OFFLINE",
            "offline"
        )));
        assert!(helper_transport_failed(&pairing_error(
            "PAIRING_QR_READ_FAILED",
            "read"
        )));
        assert!(!helper_transport_failed(&pairing_error(
            "PAIRING_HUB_ENDPOINT_MISMATCH",
            "mismatch"
        )));
    }

    #[test]
    fn accepts_explicit_lan_only_qr_and_rejects_unknown_network_contract() {
        let lan = String::from_utf8(response(200, "<svg></svg>", ""))
            .unwrap()
            .replace("Store-Network: included", "Store-Network: not-included");
        assert_eq!(
            parse_snapshot_response(lan.as_bytes()).unwrap()["storeNetworkIncluded"],
            false
        );
        let response = String::from_utf8(response(200, "<svg></svg>", ""))
            .expect("test response should be UTF-8")
            .replace("X-Body-Conditioner-Store-Network: included\r\n", "");
        let error = parse_snapshot_response(response.as_bytes())
            .expect_err("unknown network contract must not be accepted");
        assert_eq!(error["code"], "PAIRING_QR_INVALID_RESPONSE");
    }

    #[test]
    fn maps_expired_qr_without_returning_the_body() {
        let error = parse_snapshot_response(&response(410, "expired", ""))
            .expect_err("expired response should be rejected");
        assert_eq!(error["code"], "PAIRING_QR_EXPIRED");
    }

    #[test]
    fn rejects_active_svg_content() {
        let error = parse_snapshot_response(&response(200, "<svg onload=\"alert(1)\"></svg>", ""))
            .expect_err("active SVG should be rejected");
        assert_eq!(error["code"], "PAIRING_QR_INVALID_RESPONSE");
    }

    #[test]
    fn decodes_only_the_fixed_size_nearby_token() {
        assert_eq!(
            decode_nearby_token("0011223344556677"),
            Some([0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77])
        );
        assert_eq!(decode_nearby_token("0011"), None);
        assert_eq!(decode_nearby_token("00112233445566zz"), None);
    }

    #[test]
    fn accepts_only_the_marked_nearby_token_response() {
        let body = r#"{"token":"0011223344556677","spkiPrefix":"8899aabbccddeeff","expiresAt":"2026-08-26T12:00:00.000Z","syntheticDataOnly":true,"realCustomerDataAllowed":false}"#;
        let response = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json; charset=utf-8\r\nX-Body-Conditioner-Nearby-Bootstrap: synthetic-v1\r\n\r\n{body}"
        );
        let snapshot = parse_nearby_bootstrap_response(response.as_bytes())
            .expect("marked nearby token response should be accepted");
        assert_eq!(
            snapshot.token,
            [0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77]
        );
        assert_eq!(
            snapshot.spki_prefix,
            [0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff]
        );
        assert_eq!(snapshot.expires_at, "2026-08-26T12:00:00.000Z");
    }

    #[test]
    fn pairing_bootstrap_preserves_the_verified_hub_endpoint() {
        let body = r#"{"pairingBootstrap":"bc-pair-v2.eyJ2IjoyfQ","expiresAt":"2026-08-26T12:00:00.000Z","hubEndpoint":"https://192.168.137.1:43181","syntheticDataOnly":true,"realCustomerDataAllowed":false}"#;
        let response = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json; charset=utf-8\r\nX-Body-Conditioner-Pairing-Bootstrap: synthetic-v1\r\n\r\n{body}"
        );
        let (_, _, endpoint) = parse_pairing_bootstrap_response(response.as_bytes())
            .expect("marked bootstrap should expose its hub endpoint");
        assert_eq!(endpoint, "https://192.168.137.1:43181");
    }
}
