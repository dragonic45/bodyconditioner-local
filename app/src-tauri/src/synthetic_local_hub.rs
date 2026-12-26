use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const HOST: &str = "127.0.0.1";
const PORT: u16 = crate::desktop_channel::MEMORY_PORT;
const REALM_ID: &str = crate::desktop_channel::MEMORY_REALM;
const CONTRACT_VERSION: i64 = 1;
const MAX_REQUEST_BYTES: usize = 1024 * 1024;

fn safety_boundary() -> Value {
    json!({
      "mode": "synthetic_localhost_only",
      "syntheticDataOnly": true,
      "realCustomerDataAllowed": false,
      "encryptedAtRest": false,
      "automaticNetworkSyncEnabled": false,
      "localhostOnly": true,
      "minimumHubAllowlist": ["programs"],
      "bindHost": HOST,
      "sqliteEncrypted": false,
      "productionReady": false,
      "warning": "설치형 내장 메모리 허브·합성 프로그램·127.0.0.1 전용입니다. 실고객·LAN 운영은 금지됩니다."
    })
}

#[derive(Clone)]
struct RecordHead {
    revision: i64,
    server_seq: i64,
    tombstone: bool,
    payload: Value,
}

#[derive(Clone)]
struct OperationAck {
    payload_hash: String,
    ack: Value,
}

#[derive(Default)]
struct HubState {
    server_seq: i64,
    operations: HashMap<String, OperationAck>,
    heads: HashMap<String, RecordHead>,
    changes: Vec<Value>,
}

pub struct SyntheticLocalHubRuntime {
    stop: Arc<AtomicBool>,
    handle: Mutex<Option<JoinHandle<()>>>,
}

impl Drop for SyntheticLocalHubRuntime {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        let _ = TcpStream::connect((HOST, PORT)).and_then(|stream| stream.shutdown(Shutdown::Both));
        if let Ok(mut handle) = self.handle.lock() {
            if let Some(handle) = handle.take() {
                let _ = handle.join();
            }
        }
    }
}

pub fn start_synthetic_local_hub() -> SyntheticLocalHubRuntime {
    if existing_demo_hub_is_ready() {
        return SyntheticLocalHubRuntime {
            stop: Arc::new(AtomicBool::new(true)),
            handle: Mutex::new(None),
        };
    }

    let stop = Arc::new(AtomicBool::new(false));
    let thread_stop = Arc::clone(&stop);
    let handle = thread::spawn(move || run_server(thread_stop));

    SyntheticLocalHubRuntime {
        stop,
        handle: Mutex::new(Some(handle)),
    }
}

fn existing_demo_hub_is_ready() -> bool {
    let Ok(mut stream) = TcpStream::connect((HOST, PORT)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
    let request =
        format!("GET /health HTTP/1.1\r\nHost: {HOST}:{PORT}\r\nConnection: close\r\n\r\n");
    if stream.write_all(request.as_bytes()).is_err() {
        return false;
    }
    let mut response = String::new();
    if stream.read_to_string(&mut response).is_err() {
        return false;
    }
    response.starts_with("HTTP/1.1 200")
        && response.contains("\"status\":\"demo_only\"")
        && response.contains("\"realmId\":\"demo-localhost\"")
}

fn run_server(stop: Arc<AtomicBool>) {
    let Ok(listener) = TcpListener::bind((HOST, PORT)) else {
        return;
    };
    let _ = listener.set_nonblocking(true);
    let state = Arc::new(Mutex::new(HubState::default()));

    while !stop.load(Ordering::Relaxed) {
        match listener.accept() {
            Ok((stream, _)) => {
                let state = Arc::clone(&state);
                thread::spawn(move || handle_stream(stream, state));
            }
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(50));
            }
            Err(_) => break,
        }
    }
}

fn handle_stream(mut stream: TcpStream, state: Arc<Mutex<HubState>>) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    let mut buffer = vec![0_u8; 16 * 1024];
    let mut request = Vec::new();
    loop {
        let Ok(read) = stream.read(&mut buffer) else {
            return;
        };
        if read == 0 {
            break;
        }
        request.extend_from_slice(&buffer[..read]);
        if request.len() > MAX_REQUEST_BYTES {
            write_json(
                &mut stream,
                413,
                None,
                json!({
                  "errorCode": "REQUEST_TOO_LARGE",
                  "message": "요청 본문은 1 MiB를 넘을 수 없습니다."
                }),
            );
            return;
        }
        if request_headers_complete(&request) && request_body_complete(&request) {
            break;
        }
    }

    let response = route_request(&request, state);
    write_json(
        &mut stream,
        response.status,
        response.cors_origin.as_deref(),
        response.body,
    );
}

struct HttpResponse {
    status: u16,
    cors_origin: Option<String>,
    body: Value,
}

fn route_request(request: &[u8], state: Arc<Mutex<HubState>>) -> HttpResponse {
    let Some((head, body)) = split_request(request) else {
        return error_response(400, None, "INVALID_REQUEST", "올바른 HTTP 요청이 아닙니다.");
    };
    let head_text = String::from_utf8_lossy(head);
    let mut lines = head_text.lines();
    let Some(request_line) = lines.next() else {
        return error_response(400, None, "INVALID_REQUEST", "요청 행이 없습니다.");
    };
    let mut request_parts = request_line.split_whitespace();
    let method = request_parts.next().unwrap_or_default();
    let target = request_parts.next().unwrap_or_default();
    let cors_origin = allowed_cors_origin(&head_text);

    if method == "OPTIONS" {
        return HttpResponse {
            status: 204,
            cors_origin,
            body: Value::Null,
        };
    }

    let (path, query) = split_target(target);
    match (method, path.as_str()) {
        ("GET", "/health") => HttpResponse {
            status: 200,
            cors_origin,
            body: json!({
              "status": "demo_only",
              "realmId": REALM_ID,
              "safetyBoundary": safety_boundary()
            }),
        },
        ("POST", "/sync/v1/push") => match serde_json::from_slice::<Value>(body) {
            Ok(payload) => HttpResponse {
                status: 200,
                cors_origin,
                body: push(payload, state),
            },
            Err(_) => error_response(
                400,
                cors_origin,
                "INVALID_JSON",
                "올바른 JSON 요청이 아닙니다.",
            ),
        },
        ("GET", "/sync/v1/pull") => HttpResponse {
            status: 200,
            cors_origin,
            body: pull(&query, state),
        },
        _ => error_response(
            404,
            cors_origin,
            "NOT_FOUND",
            "지원하지 않는 localhost 경로입니다.",
        ),
    }
}

fn push(request: Value, state: Arc<Mutex<HubState>>) -> Value {
    if request.get("contractVersion").and_then(Value::as_i64) != Some(CONTRACT_VERSION)
        || request.get("realmId").and_then(Value::as_str) != Some(REALM_ID)
    {
        return json!({
          "errorCode": "REALM_MISMATCH",
          "message": "허브 Realm 또는 계약 버전이 일치하지 않습니다."
        });
    }

    let device_id = request
        .get("deviceId")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let Some(operations) = request.get("operations").and_then(Value::as_array) else {
        return json!({
          "errorCode": "INVALID_REQUEST",
          "message": "push에는 deviceId와 operations 배열이 필요합니다."
        });
    };
    if device_id.trim().is_empty() || operations.len() > 100 {
        return json!({
          "errorCode": "INVALID_REQUEST",
          "message": "push에는 deviceId와 100개 이하의 operations 배열이 필요합니다."
        });
    }

    let mut hub = state.lock().expect("synthetic hub state poisoned");
    let acknowledgements = operations
        .iter()
        .map(|operation| push_operation(&mut hub, operation, device_id))
        .collect::<Vec<_>>();

    json!({
      "contractVersion": CONTRACT_VERSION,
      "realmId": REALM_ID,
      "syntheticDataOnly": true,
      "acknowledgements": acknowledgements,
      "serverHighWatermark": hub.server_seq
    })
}

fn push_operation(hub: &mut HubState, operation: &Value, request_device_id: &str) -> Value {
    let operation_id = operation
        .get("operationId")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let payload_hash = operation
        .get("payloadHash")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if let Some(existing) = hub.operations.get(operation_id) {
        if existing.payload_hash == payload_hash {
            let mut ack = existing.ack.clone();
            ack["status"] = json!("duplicate");
            ack["originalStatus"] = existing
                .ack
                .get("status")
                .cloned()
                .unwrap_or(json!("applied"));
            return ack;
        }
        return rejected(
            operation,
            "OPERATION_ID_REUSED",
            "같은 operationId에 다른 payloadHash를 사용할 수 없습니다.",
        );
    }

    if let Err((code, message)) = validate_operation(operation, request_device_id) {
        return rejected(operation, code, message);
    }

    let store_name = operation
        .get("storeName")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let record_id = operation
        .get("recordId")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let key = format!("{store_name}:{record_id}");
    let base_revision = operation
        .get("baseRevision")
        .and_then(Value::as_i64)
        .unwrap_or(0);
    if let Some(head) = hub.heads.get(&key) {
        if head.revision != base_revision
            || (head.tombstone
                && operation.get("operation").and_then(Value::as_str) == Some("upsert"))
        {
            let ack = json!({
              "operationId": operation_id,
              "payloadHash": payload_hash,
              "status": "conflict",
              "conflictId": format!("conflict:{operation_id}"),
              "conflictType": if head.tombstone { "TOMBSTONE_STALE_UPDATE" } else { "SAME_BASE_REVISION" },
              "serverSeq": null,
              "recordRevision": null,
              "currentRecordRevision": head.revision,
              "currentServerSeq": head.server_seq,
              "currentPayload": head.payload
            });
            hub.operations.insert(
                operation_id.to_string(),
                OperationAck {
                    payload_hash: payload_hash.to_string(),
                    ack: ack.clone(),
                },
            );
            return ack;
        }
    } else if base_revision != 0 {
        let ack = json!({
          "operationId": operation_id,
          "payloadHash": payload_hash,
          "status": "conflict",
          "conflictId": format!("conflict:{operation_id}"),
          "conflictType": "MISSING_BASE_REVISION",
          "serverSeq": null,
          "recordRevision": null,
          "currentRecordRevision": null,
          "currentServerSeq": null
        });
        hub.operations.insert(
            operation_id.to_string(),
            OperationAck {
                payload_hash: payload_hash.to_string(),
                ack: ack.clone(),
            },
        );
        return ack;
    }

    let revision = hub
        .heads
        .get(&key)
        .map(|head| head.revision + 1)
        .unwrap_or(1);
    hub.server_seq += 1;
    let server_seq = hub.server_seq;
    let tombstone = operation
        .get("tombstone")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let committed_at_hub = iso_now();
    let payload = operation
        .get("payload")
        .cloned()
        .unwrap_or_else(|| json!({}));
    let change = json!({
      "contractVersion": CONTRACT_VERSION,
      "realmId": REALM_ID,
      "operationId": operation_id,
      "deviceId": operation.get("deviceId").cloned().unwrap_or(json!(request_device_id)),
      "transactionId": operation.get("transactionId").cloned().unwrap_or(Value::Null),
      "transactionIndex": operation.get("transactionIndex").cloned().unwrap_or(json!(0)),
      "transactionSize": operation.get("transactionSize").cloned().unwrap_or(json!(1)),
      "storeName": store_name,
      "recordId": record_id,
      "operation": operation.get("operation").cloned().unwrap_or(json!("upsert")),
      "baseRevision": base_revision,
      "clientRevision": operation.get("clientRevision").cloned().unwrap_or(json!(revision)),
      "recordRevision": revision,
      "serverSeq": server_seq,
      "tombstone": tombstone,
      "payload": payload,
      "payloadHash": payload_hash,
      "committedAtHub": committed_at_hub
    });
    hub.changes.push(change);
    hub.heads.insert(
        key,
        RecordHead {
            revision,
            server_seq,
            tombstone,
            payload: operation
                .get("payload")
                .cloned()
                .unwrap_or_else(|| json!({})),
        },
    );
    let ack = json!({
      "operationId": operation_id,
      "payloadHash": payload_hash,
      "status": "applied",
      "serverSeq": server_seq,
      "recordRevision": revision
    });
    hub.operations.insert(
        operation_id.to_string(),
        OperationAck {
            payload_hash: payload_hash.to_string(),
            ack: ack.clone(),
        },
    );
    ack
}

fn validate_operation(
    operation: &Value,
    request_device_id: &str,
) -> Result<(), (&'static str, &'static str)> {
    let operation_id = operation
        .get("operationId")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let device_id = operation
        .get("deviceId")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let operation_type = operation
        .get("operation")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let record_id = operation
        .get("recordId")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let payload = operation.get("payload").unwrap_or(&Value::Null);

    if operation_id.trim().is_empty() {
        return Err(("INVALID_OPERATION_ID", "operationId가 필요합니다."));
    }
    if operation.get("realmId").and_then(Value::as_str) != Some(REALM_ID) {
        return Err(("REALM_MISMATCH", "연산 Realm이 허브와 일치하지 않습니다."));
    }
    if device_id != request_device_id {
        return Err((
            "DEVICE_MISMATCH",
            "요청 장치와 연산 장치가 일치하지 않습니다.",
        ));
    }
    if operation.get("storeName").and_then(Value::as_str) != Some("programs")
        || !matches!(operation_type, "upsert" | "delete")
    {
        return Err((
            "STORE_NOT_ALLOWED",
            "합성 프로그램 저장소만 동기화할 수 있습니다.",
        ));
    }
    if operation.get("transactionIndex").and_then(Value::as_i64) != Some(0)
        || operation.get("transactionSize").and_then(Value::as_i64) != Some(1)
    {
        return Err((
            "TRANSACTION_GROUP_NOT_SUPPORTED",
            "1차 합성 슬라이스는 단일 연산 transaction만 허용합니다.",
        ));
    }
    if payload.get("synthetic").and_then(Value::as_bool) != Some(true)
        || payload.get("id").and_then(Value::as_str) != Some(record_id)
    {
        return Err(("INVALID_PAYLOAD", "합성 프로그램 payload만 허용합니다."));
    }
    if operation_type == "upsert"
        && payload
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim()
            .is_empty()
    {
        return Err(("INVALID_PAYLOAD", "합성 프로그램 이름이 필요합니다."));
    }
    if operation.get("operationSignature") != Some(&Value::Null) {
        return Err((
            "UNSIGNED_SYNTHETIC_ONLY",
            "1차 localhost 슬라이스는 서명 없는 합성 연산만 허용합니다.",
        ));
    }
    Ok(())
}

fn pull(query: &str, state: Arc<Mutex<HubState>>) -> Value {
    let params = query_params(query);
    if params.get("realmId").map(String::as_str) != Some(REALM_ID) {
        return json!({
          "errorCode": "REALM_MISMATCH",
          "message": "pull Realm이 허브와 일치하지 않습니다."
        });
    }
    let after = params
        .get("afterServerSeq")
        .and_then(|value| value.parse::<i64>().ok())
        .unwrap_or(0)
        .max(0);
    let requested_limit = params
        .get("limit")
        .and_then(|value| value.parse::<usize>().ok())
        .unwrap_or(200);
    let limit = requested_limit.clamp(1, 500);
    let hub = state.lock().expect("synthetic hub state poisoned");
    let current_high_watermark = hub.server_seq;
    let high_watermark = params
        .get("highWatermarkServerSeq")
        .and_then(|value| value.parse::<i64>().ok())
        .map(|value| value.max(0).min(current_high_watermark))
        .unwrap_or(current_high_watermark);
    let rows = hub
        .changes
        .iter()
        .filter(|change| {
            let seq = change.get("serverSeq").and_then(Value::as_i64).unwrap_or(0);
            seq > after && seq <= high_watermark
        })
        .take(limit + 1)
        .cloned()
        .collect::<Vec<_>>();
    let has_more = rows.len() > limit;
    let changes = rows.into_iter().take(limit).collect::<Vec<_>>();
    let next_after = changes
        .last()
        .and_then(|change| change.get("serverSeq"))
        .and_then(Value::as_i64)
        .unwrap_or(after);

    json!({
      "contractVersion": CONTRACT_VERSION,
      "realmId": REALM_ID,
      "syntheticDataOnly": true,
      "changes": changes,
      "nextAfterServerSeq": next_after,
      "highWatermarkServerSeq": high_watermark,
      "hasMore": has_more
    })
}

fn rejected(operation: &Value, code: &str, message: &str) -> Value {
    json!({
      "operationId": operation.get("operationId").cloned().unwrap_or(Value::Null),
      "payloadHash": operation.get("payloadHash").cloned().unwrap_or(Value::Null),
      "status": "rejected",
      "serverSeq": null,
      "recordRevision": null,
      "errorCode": code,
      "message": message
    })
}

fn error_response(
    status: u16,
    cors_origin: Option<String>,
    code: &str,
    message: &str,
) -> HttpResponse {
    HttpResponse {
        status,
        cors_origin,
        body: json!({
          "errorCode": code,
          "message": message
        }),
    }
}

fn write_json(stream: &mut TcpStream, status: u16, cors_origin: Option<&str>, body: Value) {
    let payload = if status == 204 {
        String::new()
    } else {
        serde_json::to_string(&body).unwrap_or_else(|_| "{}".to_string())
    };
    let status_text = match status {
        200 => "OK",
        204 => "No Content",
        400 => "Bad Request",
        404 => "Not Found",
        413 => "Payload Too Large",
        _ => "Internal Server Error",
    };
    let mut headers = format!(
    "HTTP/1.1 {status} {status_text}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Body-Conditioner-Safety-Mode: synthetic_localhost_only\r\nConnection: close\r\n",
    payload.as_bytes().len()
  );
    if let Some(origin) = cors_origin {
        headers.push_str(&format!(
      "Access-Control-Allow-Origin: {origin}\r\nVary: Origin\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type\r\nAccess-Control-Max-Age: 600\r\n"
    ));
    }
    headers.push_str("\r\n");
    let _ = stream.write_all(headers.as_bytes());
    let _ = stream.write_all(payload.as_bytes());
}

fn split_request(request: &[u8]) -> Option<(&[u8], &[u8])> {
    request
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .map(|index| (&request[..index + 4], &request[index + 4..]))
}

fn request_headers_complete(request: &[u8]) -> bool {
    request.windows(4).any(|window| window == b"\r\n\r\n")
}

fn request_body_complete(request: &[u8]) -> bool {
    let Some((head, body)) = split_request(request) else {
        return false;
    };
    let head_text = String::from_utf8_lossy(head);
    let length = head_text
        .lines()
        .find_map(|line| {
            line.strip_prefix("Content-Length:")
                .or_else(|| line.strip_prefix("content-length:"))
        })
        .and_then(|value| value.trim().parse::<usize>().ok())
        .unwrap_or(0);
    body.len() >= length
}

fn split_target(target: &str) -> (String, String) {
    let mut parts = target.splitn(2, '?');
    (
        parts.next().unwrap_or_default().to_string(),
        parts.next().unwrap_or_default().to_string(),
    )
}

fn query_params(query: &str) -> HashMap<String, String> {
    query
        .split('&')
        .filter(|part| !part.is_empty())
        .filter_map(|part| {
            let mut pieces = part.splitn(2, '=');
            let key = pieces.next()?.to_string();
            let value = pieces.next().unwrap_or_default().to_string();
            Some((key, percent_decode(&value)))
        })
        .collect()
}

fn percent_decode(value: &str) -> String {
    let mut bytes = Vec::new();
    let mut chars = value.as_bytes().iter().copied();
    while let Some(byte) = chars.next() {
        if byte == b'%' {
            let high = chars.next();
            let low = chars.next();
            if let (Some(high), Some(low)) = (high, low) {
                if let Ok(hex) = std::str::from_utf8(&[high, low]) {
                    if let Ok(decoded) = u8::from_str_radix(hex, 16) {
                        bytes.push(decoded);
                        continue;
                    }
                }
            }
            bytes.push(byte);
        } else if byte == b'+' {
            bytes.push(b' ');
        } else {
            bytes.push(byte);
        }
    }
    String::from_utf8_lossy(&bytes).to_string()
}

fn allowed_cors_origin(head_text: &str) -> Option<String> {
    let origin = head_text
        .lines()
        .find_map(|line| {
            line.strip_prefix("Origin:")
                .or_else(|| line.strip_prefix("origin:"))
        })?
        .trim();
    if origin == "http://tauri.localhost" || origin.starts_with("http://127.0.0.1:") {
        return Some(origin.to_string());
    }
    None
}

fn iso_now() -> String {
    let duration = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_else(|_| Duration::from_secs(0));
    let seconds = duration.as_secs() as i64;
    let millis = duration.subsec_millis();
    let days = seconds.div_euclid(86_400);
    let seconds_of_day = seconds.rem_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    let hour = seconds_of_day / 3_600;
    let minute = (seconds_of_day % 3_600) / 60;
    let second = seconds_of_day % 60;
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

fn civil_from_days(days_since_epoch: i64) -> (i64, u32, u32) {
    let z = days_since_epoch + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    (year, m as u32, d as u32)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn demo_operation(record_id: &str) -> Value {
        json!({
            "contractVersion": CONTRACT_VERSION,
            "realmId": REALM_ID,
            "operationId": "00000000-0000-4000-8000-000000000001",
            "deviceId": "demo-tablet",
            "deviceSeq": 1,
            "actorId": "synthetic-staff",
            "authGrantId": "synthetic-grant",
            "transactionId": "00000000-0000-4000-8000-000000000001",
            "transactionIndex": 0,
            "transactionSize": 1,
            "storeName": "programs",
            "recordId": record_id,
            "operation": "upsert",
            "baseRevision": 0,
            "clientRevision": 1,
            "serverSeq": null,
            "tombstone": false,
            "payload": {
                "id": record_id,
                "name": "합성 내장 허브 프로그램",
                "synthetic": true
            },
            "payloadHash": "sha256:synthetic_embedded_hub_contract_test",
            "operationSignature": null,
            "createdAtClient": "2026-08-25T00:00:00.000Z"
        })
    }

    #[test]
    fn embedded_hub_pushes_duplicates_and_pulls_synthetic_changes() {
        let state = Arc::new(Mutex::new(HubState::default()));
        let operation = demo_operation("PROGRAM-EMBEDDED-HUB");
        let request = json!({
            "contractVersion": CONTRACT_VERSION,
            "realmId": REALM_ID,
            "deviceId": "demo-tablet",
            "lastPulledServerSeq": 0,
            "operations": [operation]
        });

        let first = push(request.clone(), Arc::clone(&state));
        assert_eq!(first["acknowledgements"][0]["status"], "applied");
        assert_eq!(first["serverHighWatermark"], 1);

        let duplicate = push(request, Arc::clone(&state));
        assert_eq!(duplicate["acknowledgements"][0]["status"], "duplicate");
        assert_eq!(duplicate["serverHighWatermark"], 1);

        let page = pull(
            &format!("realmId={REALM_ID}&afterServerSeq=0&limit=50"),
            Arc::clone(&state),
        );
        assert_eq!(page["changes"].as_array().unwrap().len(), 1);
        assert_eq!(page["changes"][0]["recordId"], "PROGRAM-EMBEDDED-HUB");
        assert_eq!(page["nextAfterServerSeq"], 1);
        assert_eq!(page["hasMore"], false);
    }

    #[test]
    fn embedded_hub_rejects_non_synthetic_payloads() {
        let state = Arc::new(Mutex::new(HubState::default()));
        let mut operation = demo_operation("PROGRAM-REAL-DATA-BLOCK");
        operation["payload"]["synthetic"] = json!(false);
        let response = push(
            json!({
                "contractVersion": CONTRACT_VERSION,
                "realmId": REALM_ID,
                "deviceId": "demo-tablet",
                "operations": [operation]
            }),
            state,
        );

        assert_eq!(response["acknowledgements"][0]["status"], "rejected");
        assert_eq!(
            response["acknowledgements"][0]["errorCode"],
            "INVALID_PAYLOAD"
        );
    }

    #[test]
    fn embedded_hub_formats_iso_utc_timestamps() {
        let timestamp = iso_now();
        assert!(timestamp.ends_with('Z'));
        assert_eq!(timestamp.as_bytes()[4], b'-');
        assert_eq!(timestamp.as_bytes()[10], b'T');
    }
}
