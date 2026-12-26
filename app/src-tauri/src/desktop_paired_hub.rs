use crate::paired_fold_hub_runtime::PairedFoldHubRuntime;
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

const BRIDGE_HOST: &str = "127.0.0.1";
const BRIDGE_PATH: &str = "/desktop/v1/rpc";
const BENEFIT_BRIDGE_PATH: &str = "/desktop/v1/benefits/rpc";
const MAX_BRIDGE_REQUEST_BYTES: usize = 1_048_576;
const MAX_BRIDGE_RESPONSE_BYTES: usize = 1_048_576;
const BRIDGE_CONNECT_TIMEOUT: Duration = Duration::from_millis(900);
const BRIDGE_READ_TIMEOUT: Duration = Duration::from_secs(5);
const BRIDGE_WRITE_TIMEOUT: Duration = Duration::from_secs(5);
// Includes the central recovery channel's 60s response deadline and the local
// bridge response. Ordinary local login/chart reads keep their 5s deadline.
const DIRECTOR_RECOVERY_READ_TIMEOUT: Duration = Duration::from_secs(65);
// Central login has a 180s response window plus protected local preparation and
// any previous-session revocation. Never change local PIN/chart deadlines.
const CENTRAL_LOGIN_READ_TIMEOUT: Duration = Duration::from_secs(215);
// Master login also waits for one sent background read (60s), and can revoke
// a previous session (12s), before its 180s request. No automatic replay.
const MASTER_LOGIN_READ_TIMEOUT: Duration = Duration::from_secs(275);
// A protected login may also read account context (60s) and live authority
// (60s). This only observes one operation; it cannot restart or replay it.
const PROTECTED_LOGIN_READ_TIMEOUT: Duration = Duration::from_secs(335);
// Observe one already-sent background read (60s), then authority + work (60s
// each). Queued requests that lose their caller are discarded before sending;
// this deadline never promises completion or replays a started operation.
const CENTRAL_WORK_READ_TIMEOUT: Duration = Duration::from_secs(185);
// Authority preview/apply, account updates and master/legacy account lists may
// perform a live self read (180s) before their directory request (180s). The
// renderer queues work before this timer. Observe both without retrying either.
const DIRECTORY_AUTHORITY_READ_TIMEOUT: Duration = Duration::from_secs(365);
// Current overview/master management: one already-sent 60s read, then its 180s response.
// This only changes observation time, not current authority or retry rules.
const CENTRAL_OVERVIEW_READ_TIMEOUT: Duration = Duration::from_secs(245);
// Daily receipt reads may spend 60s behind an already-sent read, then 60s
// checking current authority and 180s receiving the protected business result.
// Observe that one request; never extend local PIN work or replay on timeout.
const DAILY_RECEIPT_READ_TIMEOUT: Duration = Duration::from_secs(305);
// Enrollment can read status, submit the same registration and recheck approval
// before protected installation. Each network exchange has a 30s bound.
const PC_ENROLLMENT_READ_TIMEOUT: Duration = Duration::from_secs(125);
// First certificate issue retains ten bounded live authority/get/publish reads
// plus local protected-key work. Do not abandon a still-running signed issue.
const PC_ENROLLMENT_ISSUE_READ_TIMEOUT: Duration = Duration::from_secs(365);
static BRIDGE_RPC_ORDER: OnceLock<Mutex<()>> = OnceLock::new();

fn is_director_recovery_request(action: &str, payload: &Value) -> bool {
    (action == "business-exchange"
        && payload["request"]["action"].as_str() == Some("directory.recovery.email"))
        || (action == "manage-staff"
            && matches!(payload["action"].as_str(), Some(
                "director-recovery-status" | "director-recovery-request"
                | "director-recovery-cancel" | "director-recovery-complete"
                | "director-recovery-email-preview" | "director-recovery-email-send"
                | "director-recovery-email-verify"
            )))
}

fn bridge_read_timeout(action: &str, payload: &Value) -> Duration {
    if action == "first-owner-status" && crate::desktop_channel::STORE_DEVELOPMENT {
        // A cold Windows sign-in can spend up to 10s opening the protected
        // journal plus three 3s revision checks. Observe this local read only.
        Duration::from_secs(20)
    } else if action == "booking-inbox" {
        // Interactive OAuth may include a two-minute visit to the system browser.
        Duration::from_secs(195)
    } else if is_email_authentication(action, payload) {
        CENTRAL_LOGIN_READ_TIMEOUT
    } else if action == "email-login" && matches!(payload["action"].as_str(), Some("auto-login-status" | "auto-login-set" | "auto-login-clear" | "local-work-status")) {
        // Current-user protection has its own 15 second bound; observe that
        // same local operation rather than timing out and replaying a save.
        Duration::from_secs(20)
    } else if action == "email-login" && payload["action"].as_str() == Some("local-work-unlock")
        && (payload["useRememberedPassword"].as_bool() == Some(true)
            || payload["rememberWorkPassword"].as_bool() == Some(true)) {
        // This can open a saved credential or protect a newly entered one in
        // addition to verifying the password and saving the optional session.
        Duration::from_secs(55)
    } else if action == "email-login" && payload["action"].as_str() == Some("local-work-unlock")
        && payload["rememberOnPc"].as_bool() == Some(true) {
        // One opt-in request can unprotect the password verifier and then
        // protect the session proof, each with its own 15 second bound.
        Duration::from_secs(40)
    } else if action == "business-exchange" && payload["request"]["action"].as_str() == Some("saju.trial.generate") {
        // One explicit local synthetic API job; read the same durable result,
        // never restart/replay the helper after a lost provider reply.
        Duration::from_secs(90)
    } else if action == "business-exchange" && payload["request"]["action"].as_str() == Some("directory.pc.prepare") {
        PC_ENROLLMENT_READ_TIMEOUT
    } else if action == "business-exchange" && payload["request"]["action"].as_str() == Some("directory.pc.enrollment.issue") {
        PC_ENROLLMENT_ISSUE_READ_TIMEOUT
    } else if action == "authenticate-account" {
        MASTER_LOGIN_READ_TIMEOUT
    } else if action == "business-exchange" && matches!(payload["request"]["action"].as_str(),
        Some("connection.prepared.login" | "directory.login")) {
        CENTRAL_LOGIN_READ_TIMEOUT
    } else if action == "business-exchange" && payload["request"]["action"].as_str() == Some("directory.master") {
        CENTRAL_OVERVIEW_READ_TIMEOUT
    } else if action == "business-exchange"
        && payload["request"]["action"].as_str() == Some("directory.connection.status")
        && payload["request"]["includeStores"].as_bool() == Some(true) {
        CENTRAL_OVERVIEW_READ_TIMEOUT
    } else if action == "business-exchange"
        && payload["request"]["action"].as_str() == Some("directory.business")
        && matches!(payload["request"]["request"]["action"].as_str(),
            Some("employeeData.dailyCopies.proof" | "closes.list")) {
        DAILY_RECEIPT_READ_TIMEOUT
    } else if action == "business-exchange"
        && (matches!(payload["request"]["action"].as_str(),
            Some("directory.authority.preview" | "directory.authority.apply"))
            || payload["request"]["action"].as_str() == Some("directory.request")
                && matches!(payload["request"]["request"]["action"].as_str(),
                    Some("directory.accounts" | "directory.account.update"))) {
        DIRECTORY_AUTHORITY_READ_TIMEOUT
    } else if action == "business-exchange" && matches!(payload["request"]["action"].as_str(),
        Some("directory.connection.status" | "directory.aiCredits.open" | "directory.request" | "directory.business" | "directory.password" | "directory.store.verification" | "directory.social.signupRequests" | "directory.websiteAdministration")) {
        CENTRAL_WORK_READ_TIMEOUT
    } else if action == "store-work-entitlement-exchange"
        || action == "email-login" && payload["action"].as_str() == Some("local-work-setup") {
        CENTRAL_WORK_READ_TIMEOUT
    } else if action == "administrator-identity" && payload["action"].as_str() == Some("protected-login") {
        PROTECTED_LOGIN_READ_TIMEOUT
    } else if action == "administrator-identity" || is_director_recovery_request(action, payload) {
        DIRECTOR_RECOVERY_READ_TIMEOUT
    } else if matches!(action, "central-email-entry" | "social-login" | "social-entry" | "account-closure") {
        // Enrollment and receipt checks can each take up to 60s, followed by
        // protected local installation. Observe the same work without replay.
        Duration::from_secs(180)
    } else if matches!(action, "archive" | "first-run-recovery" | "store-self-registration") {
        Duration::from_secs(60)
    } else if matches!(action, "business-exchange" | "update-install-prepare" | "store-trial-exchange" | "store-subscription-exchange" | "store-payment-method-registration" | "store-support-site" | "store-subscription-site" | "store-plan-exchange" | "store-work-entitlement-exchange") {
        Duration::from_secs(25)
    } else {
        BRIDGE_READ_TIMEOUT
    }
}

fn is_remote_bridge_request(action: &str, payload: &Value) -> bool {
    if action == "booking-inbox" { return true; }
    matches!(action, "administrator-identity" | "authenticate-account" | "business-exchange" | "update-install-prepare" | "archive" | "store-trial-exchange" | "store-subscription-exchange" | "store-payment-method-registration" | "store-support-site" | "store-subscription-site" | "store-plan-exchange" | "store-work-entitlement-exchange" | "store-self-registration" | "central-email-entry" | "social-login" | "social-entry" | "account-closure")
        || is_director_recovery_request(action, payload)
        || is_email_authentication(action, payload)
        || action == "email-login" && matches!(payload["action"].as_str(), Some("local-work-setup" | "local-work-unlock" | "local-work-status" | "local-work-forget"))
}

fn is_email_authentication(action: &str, payload: &Value) -> bool {
    action == "email-login" && matches!(payload["action"].as_str(), Some("login" | "resume" | "auto-login-resume"))
        || action == "social-login" && matches!(payload["action"].as_str(), Some("finish" | "resume-entry"))
}

fn invalidates_edit_authority(action: &str, payload: &Value) -> bool {
    matches!(action, "logout" | "authenticate" | "authenticate-account")
        || is_email_authentication(action, payload)
        || action == "account-closure" && matches!(payload["action"].as_str(), Some("close" | "retry"))
}

pub(crate) fn invoke_bridge(
    runtime: &PairedFoldHubRuntime,
    action: &str,
    payload: Value,
) -> Result<Value, Value> {
    validate_bridge_action(action)?;
    if crate::desktop_channel::LOCAL_ONLY && matches!(action,
        "store-self-registration" | "central-email-entry" | "social-entry" | "social-login" | "email-login"
        | "administrator-identity" | "account-closure" | "authenticate-account" | "staff-private-access"
        | "business-exchange" | "store-trial-exchange" | "store-subscription-exchange" | "store-plan-exchange"
        | "store-work-entitlement-status" | "store-device-usage-status"
        | "store-support-site" | "store-subscription-site" | "store-payment-method-registration"
        | "authority-service-issue" | "authority-service-bind-process" | "authority-service-status"
        | "update-install-prepare") {
        return Err(desktop_bridge_error("EDITION_ACTION_UNAVAILABLE"));
    }
    if action == "booking-inbox" && !crate::desktop_channel::STORE_DEVELOPMENT {
        return Err(desktop_bridge_error("EDITION_ACTION_UNAVAILABLE"));
    }
    if crate::desktop_channel::PUBLIC && !public_bridge_allows(action, &payload) {
        return Err(desktop_bridge_error("EDITION_ACTION_UNAVAILABLE"));
    }
    if crate::desktop_channel::VALIDATION && matches!(action,
        "pair" | "reconnect" | "unpair" | "pairing-qr" | "pairing-refresh" |
        "android-install-portal-status" | "android-install-portal-open" | "android-install-portal-close" | "live-caption" | "booking-inbox") {
        return Err(desktop_bridge_error("EDITION_ACTION_UNAVAILABLE"));
    }
    // Even a logout that cannot reach a removed DAS terminates the temporary
    // edit authority; a failed new PIN attempt never inherits the old user.
    if invalidates_edit_authority(action, &payload) { crate::storage_edits::invalidate(); }
    if is_remote_bridge_request(action, &payload) {
        // An optional NAS/API request must not serialize or restart local login
        // and chart operations. The bridge checks the actor generation again
        // after the remote response, even if logout ran concurrently. A slow or
        // lost central recovery reply must not restart the helper or resend a
        // code/PIN mutation. The user can query the durable recovery status.
        runtime.ensure_running_for_request()?;
        let token = runtime.desktop_bridge_token()?;
        let local_work_unlock = action == "email-login" && payload["action"].as_str() == Some("local-work-unlock");
        let result = post_bridge_rpc(action, payload, &token, runtime.bridge_port())?;
        if local_work_unlock && result["ok"] == true { crate::storage_edits::invalidate(); }
        return Ok(result);
    }
    let _order_guard = bridge_rpc_order()
        .lock()
        .map_err(|_| desktop_bridge_error("DESKTOP_BRIDGE_ORDER_FAILED"))?;
    runtime.ensure_running(false)?;
    let token = runtime.desktop_bridge_token()?;
    match post_bridge_rpc(action, payload.clone(), &token, runtime.bridge_port()) {
        Ok(result) => { crate::storage_edits::observe(action,&result); Ok(result) },
        Err(error) if bridge_error_is_restartable(&error) => {
            // A connection failure may mean the child exited after readiness.
            // Recover only that confirmed process/network transition. An alive
            // helper's delayed response must not destroy its session or replay
            // a potentially completed operation.
            runtime.ensure_running(false)?;
            let recovered_token = runtime.desktop_bridge_token()?;
            if recovered_token == token { return Err(error); }
            let result=post_bridge_rpc(action, payload, &recovered_token, runtime.bridge_port())?;
            crate::storage_edits::observe(action,&result);Ok(result)
        }
        Err(error) => Err(error),
    }
}

fn public_bridge_allows(action: &str, payload: &Value) -> bool {
    if action.starts_with("android-install-portal-") {
        return false;
    }
    // The authenticated desktop hub verifies the selected store's subscription
    // for PC appointments, benefits and these survey operations on every call.
    match action {
        "pairing-qr" | "pairing-refresh" | "pair" | "update-install-prepare"
        | "android-package-status" | "android-package-chunk" | "live-caption" | "booking-inbox" => false,
        "customer-signature-exchange" => matches!(payload["request"]["action"].as_str(), Some(
            "submit-pc-intake" | "list-intakes" | "read-intake" | "link-intake" | "purge-intakes"
            | "survey-feedback-list" | "survey-feedback-read"
        )),
        _ => true,
    }
}

pub(crate) fn observe_startup(runtime: &PairedFoldHubRuntime) -> Result<Value, Value> {
    let token = runtime.startup_bridge_token()?;
    let observed = post_bridge_rpc("update-startup-observe", json!({}), &token, runtime.bridge_port())?;
    if runtime.startup_bridge_token()? != token { return Err(desktop_bridge_error("INSTALL_STARTUP_HUB_CHANGED")); }
    Ok(observed)
}

fn bridge_rpc_order() -> &'static Mutex<()> {
    BRIDGE_RPC_ORDER.get_or_init(|| Mutex::new(()))
}

pub(crate) fn loopback_bridge_ready(token: Option<&str>, port: u16) -> bool {
    let Some(token) = token else {
        return false;
    };
    post_bridge_rpc("status", json!({ "readinessProbe": true }), token, port).is_ok()
}

fn post_bridge_rpc(action: &str, payload: Value, token: &str, port: u16) -> Result<Value, Value> {
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    post_bridge_rpc_to(address, action, payload, token)
}

fn post_bridge_rpc_to(
    address: SocketAddr,
    action: &str,
    payload: Value,
    token: &str,
) -> Result<Value, Value> {
    validate_bridge_action(action)?;
    validate_bridge_token(token)?;
    let benefit = action
        .strip_prefix("benefit-")
        .and_then(crate::benefit_native::bridge_action)
        .is_some();
    if benefit {
        if !payload.is_object()
            || payload.as_object().unwrap().len() != 2
            || payload.get("request").is_none()
            || payload.get("expected").is_none()
        {
            return Err(desktop_bridge_error("INVALID_BENEFIT_REQUEST"));
        }
        crate::benefit_native::validate_input(
            &json!({"action": action.strip_prefix("benefit-").unwrap(),
            "request": payload["request"], "expected": payload["expected"]}),
        )?;
    }
    let path = if benefit {
        BENEFIT_BRIDGE_PATH
    } else {
        BRIDGE_PATH
    };
    let request_max = if benefit {
        crate::benefit_native::REQUEST_MAX_BYTES + 4096
    } else {
        MAX_BRIDGE_REQUEST_BYTES
    };
    let response_max = if benefit {
        crate::benefit_native::RESPONSE_MAX_BYTES + 8192
    } else if action == "business-exchange"
        && payload["request"]["action"].as_str() == Some("directory.websiteAdministration")
        && payload["request"]["request"]["action"].as_str() == Some("document") {
        // The existing 8 MiB image contract expands when encoded as JSON base64.
        16 * 1024 * 1024 + 8192
    } else if matches!(action, "appointment-exchange" | "business-exchange" | "update-install-prepare") {
        8 * 1024 * 1024 + 8192
    } else {
        MAX_BRIDGE_RESPONSE_BYTES
    };
    let read_timeout = bridge_read_timeout(action, &payload);
    let request_body = bridge_rpc_payload(action, payload);
    let request_bytes = serde_json::to_vec(&request_body)
        .map_err(|_| desktop_bridge_error("DESKTOP_BRIDGE_SERIALIZATION_FAILED"))?;
    if request_bytes.len() > request_max {
        return Err(desktop_bridge_error("DESKTOP_BRIDGE_REQUEST_TOO_LARGE"));
    }

    let mut stream = TcpStream::connect_timeout(&address, BRIDGE_CONNECT_TIMEOUT)
        .map_err(|error| bridge_connect_error(error.kind()))?;
    stream
        .set_read_timeout(Some(read_timeout))
        .map_err(|_| desktop_bridge_error("DESKTOP_BRIDGE_UNAVAILABLE"))?;
    stream
        .set_write_timeout(Some(BRIDGE_WRITE_TIMEOUT))
        .map_err(|_| desktop_bridge_error("DESKTOP_BRIDGE_UNAVAILABLE"))?;

    let bridge_port = address.port();
    let request = format!(
        "POST {path} HTTP/1.1\r\n\
         Host: {BRIDGE_HOST}:{bridge_port}\r\n\
         Content-Type: application/json; charset=utf-8\r\n\
         Accept: application/json\r\n\
         X-BC-Desktop-Token: {token}\r\n\
         Connection: close\r\n\
         Content-Length: {}\r\n\r\n",
        request_bytes.len()
    );
    stream
        .write_all(request.as_bytes())
        .and_then(|_| stream.write_all(&request_bytes))
        .map_err(|_| desktop_bridge_error("DESKTOP_BRIDGE_WRITE_FAILED"))?;
    stream
        .flush()
        .map_err(|_| desktop_bridge_error("DESKTOP_BRIDGE_WRITE_FAILED"))?;

    let mut response = Vec::new();
    let mut buffer = [0_u8; 8192];
    loop {
        let count = stream
            .read(&mut buffer)
            .map_err(|_| desktop_bridge_error("DESKTOP_BRIDGE_READ_FAILED"))?;
        if count == 0 {
            break;
        }
        response.extend_from_slice(&buffer[..count]);
        if response.len() > response_max {
            return Err(desktop_bridge_error("DESKTOP_BRIDGE_RESPONSE_TOO_LARGE"));
        }
    }
    let result = parse_bridge_response(&response)?;
    if benefit {
        let separator = response
            .windows(4)
            .position(|window| window == b"\r\n\r\n")
            .ok_or_else(|| desktop_bridge_error("BENEFIT_RESPONSE_INVALID"))?;
        let envelope: Value = serde_json::from_slice(&response[separator + 4..])
            .map_err(|_| desktop_bridge_error("BENEFIT_RESPONSE_INVALID"))?;
        if envelope["action"] != action
            || envelope["contractVersion"] != 1
            || envelope["ok"] != true
            || envelope["syntheticDataOnly"] != true
            || envelope["realCustomerDataAllowed"] != false
        {
            return Err(desktop_bridge_error("BENEFIT_RESPONSE_INVALID"));
        }
        crate::benefit_native::validate_response(&result, &request_body["payload"])?;
    }
    Ok(result)
}

#[cfg(test)]
pub(crate) fn post_bridge_rpc_to_for_test(
    address: SocketAddr,
    action: &str,
    payload: Value,
    token: &str,
) -> Result<Value, Value> {
    post_bridge_rpc_to(address, action, payload, token)
}

fn bridge_rpc_payload(action: &str, payload: Value) -> Value {
    json!({
        "contractVersion": 1,
        "action": action,
        "payload": payload,
        "syntheticDataOnly": true,
        "realCustomerDataAllowed": false
    })
}

fn validate_bridge_action(action: &str) -> Result<(), Value> {
    if action
        .strip_prefix("benefit-")
        .and_then(crate::benefit_native::bridge_action)
        .is_some()
    {
        return Ok(());
    }
    if matches!(
        action,
        "status"
            | "appointment-exchange"
            | "close-request-exchange"
            | "customer-data-request-exchange"
            | "customer-data-request-edit-plan"
            | "customer-data-request-native-result"
            | "customer-signature-exchange"
            | "store-trial-exchange"
            | "store-subscription-exchange"
            | "store-payment-method-registration"
            | "store-support-site" | "store-subscription-site"
            | "store-plan-exchange"
            | "store-work-entitlement-exchange"
            | "store-work-entitlement-status"
            | "business-exchange"
            | "update-install-prepare"
            | "update-startup-observe"
            | "archive"
            | "first-owner-status"
            | "create-first-owner"
            | "first-run-recovery"
            | "store-self-registration"
            | "central-email-entry"
            | "social-login"
            | "social-entry"
            | "account-closure"
            | "email-login"
            | "administrator-identity"
            | "staff-directory"
            | "authenticate"
            | "authenticate-account"
            | "logout"
            | "sync-push"
            | "sync-pull"
            | "manage-staff"
            | "emergency-manage"
            | "device-sync-status"
            | "device-sync-request"
            | "edit-session"
            | "chart-live-exchange"
            | "live-caption"
            | "booking-inbox"
            | "android-install-portal-status"
            | "android-install-portal-open"
            | "android-install-portal-close"
            | "voice-status"
            | "voice-list"
            | "voice-sync"
            | "voice-update"
            | "voice-policy"
            | "voice-delete-preview"
            | "voice-delete-apply"
            | "voice-bind"
            | "voice-read-chunk"
            | "app-session-issue"
            | "app-session-bind-process"
            | "app-session-status"
            | "app-session-revoke"
            | "suite-activity"
            | "authority-service-issue"
            | "authority-service-bind-process"
            | "authority-service-status"
            | "lan-approval-start"
            | "lan-approval-status"
            | "lan-approval-approve"
            | "lan-approval-reject"
            | "lan-approval-cancel"
            | "staff-private-access"
    ) {
        return Ok(());
    }
    Err(desktop_bridge_error("DESKTOP_BRIDGE_UNSUPPORTED_ACTION"))
}

fn validate_bridge_token(token: &str) -> Result<(), Value> {
    if token.len() == 64 && token.as_bytes().iter().all(|byte| byte.is_ascii_hexdigit()) {
        return Ok(());
    }
    Err(desktop_bridge_error("DESKTOP_BRIDGE_TOKEN_UNAVAILABLE"))
}

fn parse_bridge_response(response: &[u8]) -> Result<Value, Value> {
    let separator = response
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .ok_or_else(|| desktop_bridge_error("DESKTOP_BRIDGE_INVALID_RESPONSE"))?;
    let (head, body_with_separator) = response.split_at(separator);
    let body = &body_with_separator[4..];
    let head = std::str::from_utf8(head)
        .map_err(|_| desktop_bridge_error("DESKTOP_BRIDGE_INVALID_RESPONSE"))?;
    let mut header_lines = head.split("\r\n");
    let status_line = header_lines
        .next()
        .ok_or_else(|| desktop_bridge_error("DESKTOP_BRIDGE_INVALID_RESPONSE"))?;
    let status = parse_status_code(status_line)?;
    if (300..400).contains(&status) {
        return Err(desktop_bridge_error("DESKTOP_BRIDGE_REDIRECT_REJECTED"));
    }
    let content_type = header_lines
        .find_map(|line| {
            let (name, value) = line.split_once(':')?;
            name.eq_ignore_ascii_case("content-type")
                .then(|| value.trim().to_ascii_lowercase())
        })
        .unwrap_or_default();
    if !content_type.starts_with("application/json") {
        return Err(desktop_bridge_error("DESKTOP_BRIDGE_INVALID_RESPONSE"));
    }
    let parsed = serde_json::from_slice::<Value>(body)
        .map_err(|_| desktop_bridge_error("DESKTOP_BRIDGE_INVALID_RESPONSE"))?;
    if !(200..300).contains(&status) {
        return Err(public_bridge_error(parsed, status));
    }
    unwrap_bridge_result(parsed)
}

fn parse_status_code(status_line: &str) -> Result<u16, Value> {
    let mut parts = status_line.split_whitespace();
    let protocol = parts
        .next()
        .ok_or_else(|| desktop_bridge_error("DESKTOP_BRIDGE_INVALID_RESPONSE"))?;
    if !protocol.starts_with("HTTP/1.") {
        return Err(desktop_bridge_error("DESKTOP_BRIDGE_INVALID_RESPONSE"));
    }
    parts
        .next()
        .and_then(|status| status.parse::<u16>().ok())
        .ok_or_else(|| desktop_bridge_error("DESKTOP_BRIDGE_INVALID_RESPONSE"))
}

fn unwrap_bridge_result(body: Value) -> Result<Value, Value> {
    if body.get("ok").and_then(Value::as_bool) == Some(false) {
        return Err(public_bridge_error(body, 500));
    }
    if let Some(result) = body.get("result") {
        return Ok(result.clone());
    }
    Ok(body)
}

fn public_bridge_error(body: Value, status: u16) -> Value {
    let raw_code = body
        .get("errorCode")
        .or_else(|| body.get("code"))
        .and_then(Value::as_str)
        .unwrap_or("DESKTOP_BRIDGE_REQUEST_FAILED");
    let code = allowlisted_error_code(raw_code).unwrap_or("DESKTOP_BRIDGE_REQUEST_FAILED");
    json!({
        "code": code,
        "message": code,
        "status": status,
        "managedByDesktopApp": true,
        "syntheticDataOnly": true,
        "realCustomerDataAllowed": false
    })
}

fn bridge_connect_error(kind: std::io::ErrorKind) -> Value {
    use std::io::ErrorKind;
    // Preserve the pre-send policy. An OS result alone cannot identify a firewall.
    let mut error = desktop_bridge_error("DESKTOP_BRIDGE_UNAVAILABLE");
    error["reasonCode"] = json!(match kind {
        ErrorKind::ConnectionRefused => "DESKTOP_BRIDGE_CONNECT_REFUSED",
        ErrorKind::PermissionDenied => "DESKTOP_BRIDGE_CONNECT_DENIED",
        ErrorKind::TimedOut => "DESKTOP_BRIDGE_CONNECT_TIMEOUT",
        _ => "DESKTOP_BRIDGE_CONNECT_FAILED",
    });
    error
}

fn desktop_bridge_error(code: &str) -> Value {
    json!({
        "code": code,
        "message": code,
        "managedByDesktopApp": true,
        "syntheticDataOnly": true,
        "realCustomerDataAllowed": false
    })
}

fn allowlisted_error_code(code: &str) -> Option<&'static str> {
    if let Some(error) = crate::work_public_error::WorkPublicError::parse(code) {
        return Some(error.as_str());
    }
    const KNOWN_CODES: &[&str] = &[
        "BOOKING_AUTH", "BOOKING_BUSY", "BOOKING_CONFIGURATION", "BOOKING_READ_FAILED",
        "BOOKING_OFFLINE", "BOOKING_TIMEOUT", "BOOKING_LIMIT", "BOOKING_STALE", "BOOKING_ROLE",
        "BOOKING_CONFLICT", "BOOKING_UNCERTAIN",
        "LIVE_CAPTION_FORBIDDEN", "LIVE_CAPTION_MODEL_REQUIRED", "LIVE_CAPTION_ENGINE_FAILED",
        "LIVE_CAPTION_MODEL_STARTING",
        "LIVE_CAPTION_VISIT_REQUIRED", "LIVE_CAPTION_TABLET_NOT_READY", "LIVE_CAPTION_TABLET_BUSY",
        "LIVE_CAPTION_DEVICE_BUSY", "LIVE_CAPTION_AUDIO_PENDING",
        "HQ_EMAIL_LOGIN_UNAVAILABLE", "HQ_EMAIL_STAFF_LINK_REQUIRED", "HQ_EMAIL_SESSION_CHANGED",
        "HQ_AUTH_INVALID_CREDENTIALS", "HQ_AUTH_TRY_LATER", "HQ_AUTH_BUSY", "HQ_AUTH_PC_IN_USE",
        // Exact public reasons only. Preserve them on both HTTP and RPC
        // failures so observers can check status without replaying a command.
        "HQ_CENTRAL_SOCIAL_ENTRY_UNCONFIRMED", "HQ_CENTRAL_SOCIAL_ENTRY_UNAVAILABLE",
        "HQ_CENTRAL_SOCIAL_UNAVAILABLE", "HQ_CENTRAL_SOCIAL_RESPONSE_UNCONFIRMED",
        "HQ_CENTRAL_SOCIAL_ENTRY_EXPIRED", "HQ_CENTRAL_SOCIAL_EXPIRED",
        "HQ_CENTRAL_SOCIAL_ENTRY_SOURCE_CHANGED", "HQ_CENTRAL_SOCIAL_SOURCE_CHANGED",
        "HQ_CENTRAL_SOCIAL_ENTRY_LOCAL_INVALID", "HQ_CENTRAL_SOCIAL_LOCAL_INVALID",
        "HQ_CENTRAL_SOCIAL_ENTRY_LOCAL_CHANGED", "HQ_CENTRAL_SOCIAL_LOCAL_STORAGE_UNAVAILABLE",
        "HQ_CENTRAL_SOCIAL_ENTRY_BUSY", "HQ_CENTRAL_SOCIAL_BUSY", "HQ_CENTRAL_SOCIAL_ENTRY_IN_PROGRESS",
        "HQ_CENTRAL_SOCIAL_ENTRY_NOT_FOUND", "HQ_CENTRAL_SOCIAL_ENTRY_CANCELLED",
        "HQ_CENTRAL_SOCIAL_ENTRY_RESPONSE_INVALID", "HQ_CENTRAL_SOCIAL_RESPONSE_INVALID",
        "HQ_CENTRAL_SOCIAL_ACCOUNT_STORE_MISMATCH", "HQ_CENTRAL_SOCIAL_ACCOUNT_AMBIGUOUS",
        "HQ_CENTRAL_SOCIAL_ACCOUNT_NOT_FOUND", "HQ_CENTRAL_SOCIAL_ACCOUNT_REQUIRED",
        "HQ_CENTRAL_SOCIAL_EXISTING_ACCOUNT_REQUIRED", "HQ_CENTRAL_SOCIAL_OPERATION_FORBIDDEN",
        "HQ_CENTRAL_SOCIAL_PC_FORBIDDEN",
        "HQ_CENTRAL_SOCIAL_ACCOUNT_CHANGED", "HQ_CENTRAL_SOCIAL_ENTRY_PC_AUTHORITY_CHANGED",
        "HQ_CENTRAL_SOCIAL_ENTRY_NEW_PC_REQUIRED", "HQ_CENTRAL_EMAIL_NEW_PC_REQUIRED",
        "HQ_CENTRAL_SOCIAL_ENTRY_PC_CONNECTION_REQUIRED", "HQ_SELF_REGISTRATION_NOT_EMPTY",
        "HQ_SELF_REGISTRATION_PC_PENDING", "HQ_SELF_REGISTRATION_PC_ISSUER_REQUIRED",
        "HQ_SELF_REGISTRATION_PC_UNAVAILABLE", "HQ_SELF_REGISTRATION_UNCONFIRMED",
        "HQ_CENTRAL_EMAIL_DAILY_LIMIT", "HQ_CENTRAL_EMAIL_MONTHLY_LIMIT",
        "HQ_DIRECTORY_TRANSPORT_FAILED", "HQ_CENTRAL_SOCIAL_TRANSPORT_FAILED",
        "HQ_CENTRAL_SOCIAL_ENTRY_TRANSPORT_FAILED", "SOCIAL_LOGIN_TRANSPORT_FAILED",
        "SOCIAL_LOGIN_CANCELLED", "SOCIAL_LOGIN_PROVIDER_REJECTED",
        "SOCIAL_LOGIN_PROVIDER_UNAVAILABLE", "SOCIAL_LOGIN_EXPIRED",
        "HQ_CENTRAL_EMAIL_LOCAL_STORAGE_UNAVAILABLE", "HQ_CENTRAL_EMAIL_UNCONFIRMED",
        "HQ_CENTRAL_EMAIL_CODE_INVALID", "HQ_CENTRAL_EMAIL_TRY_LATER", "HQ_CENTRAL_EMAIL_EXPIRED",
        "HQ_CENTRAL_EMAIL_EXHAUSTED", "HQ_CENTRAL_EMAIL_SUPERSEDED", "HQ_CENTRAL_EMAIL_UNAVAILABLE",
        "HQ_CENTRAL_EMAIL_CONFIGURATION_REQUIRED", "HQ_CENTRAL_EMAIL_SOURCE_CHANGED",
        "HQ_CENTRAL_EMAIL_LOCAL_CHANGED", "HQ_CENTRAL_EMAIL_LOCAL_INVALID", "HQ_CENTRAL_EMAIL_INPUT_INVALID",
        "HQ_CENTRAL_EMAIL_DELIVERY_FAILED", "HQ_CENTRAL_EMAIL_EMAIL_IN_USE", "HQ_CENTRAL_EMAIL_EMAIL_CHANGED",
        "HQ_PC_CONFIGURATION_REQUIRED", "HQ_PC_REQUEST_INVALID", "HQ_PC_PROOF_INVALID", "HQ_PC_CERTIFICATE_INVALID",
        "HQ_PC_DESTINATION_CHANGED", "HQ_PC_INVITATION_CHANGED", "HQ_PC_INVITATION_EXPIRED", "HQ_PC_REVIEW_CHANGED",
        "HQ_PC_ALREADY_APPROVED", "HQ_PC_ALREADY_REVOKED", "HQ_PC_SCOPE_REPLACEMENT_REQUIRED", "HQ_PC_SOURCE_REPLACEMENT_REQUIRED",
        "HQ_PC_CURRENT_DEVICE_REQUIRED", "HQ_PC_LAST_HEADQUARTERS_REQUIRED", "HQ_PC_RENEWAL_INVALID", "HQ_PC_RENEWAL_UNAVAILABLE",
        "HQ_PC_RENEWAL_CHANGED", "HQ_PC_RENEWAL_CERTIFICATE_INVALID", "HQ_PC_CERTIFICATE_ALREADY_USED", "HQ_PC_CERTIFICATE_RETIRED",
        "HQ_PC_RENEWAL_RESULT_UNCONFIRMED", "HQ_PC_ENROLLMENT_DESTINATION_INVALID", "HQ_PC_ENROLLMENT_RESPONSE_CHANGED",
        "HQ_PC_ENROLLMENT_CONNECTION_EXISTS", "HQ_PC_ENROLLMENT_LOCAL_INVALID", "HQ_PC_ENROLLMENT_LOCAL_CHANGED",
        "HQ_EMPLOYEE_BACKUP_PRIVATE_PARENT_REQUIRED",
        "HQ_EMPLOYEE_BACKUP_REMOTE_UNCONFIRMED", "HQ_EMPLOYEE_BACKUP_REMOTE_BUSY", "HQ_EMPLOYEE_BACKUP_LOCK_BUSY",
        "HQ_SIGNED_PC_RESPONSE_UNCONFIRMED", "HQ_SIGNED_PC_REQUEST_CANCELLED", "HQ_SIGNED_PC_RESPONSE_INVALID",
        "HQ_SIGNED_PC_ROUTE_UNAVAILABLE",
        "TOSS_CONNECTION_REQUEST_INVALID", "TOSS_CONNECTION_FORBIDDEN", "TOSS_CONNECTION_CHANGED",
        "TOSS_CONNECTION_BUSY", "TOSS_CONNECTION_EXPIRED", "TOSS_CONNECTION_PROOF_NOT_FOUND",
        "TOSS_CONNECTION_PROOF_AMBIGUOUS", "TOSS_CONNECTION_PROOF_VISIBILITY_UNCONFIRMED",
        "TOSS_CONNECTION_ALREADY_CLAIMED", "TOSS_CONNECTION_ALREADY_CONNECTED",
        "TOSS_CONNECTION_MERCHANT_REPLACEMENT_REQUIRED", "TOSS_CONNECTION_CONFIGURATION_REQUIRED",
        "TOSS_CONNECTION_PROVIDER_FAILED", "TOSS_CONNECTION_RATE_LIMITED", "TOSS_CONNECTION_LIMIT_EXCEEDED",
        "TOSS_CONNECTION_TIMEOUT", "TOSS_CONNECTION_STORAGE_INVALID", "TOSS_CONNECTION_OPERATION_REUSED",
        "TOSS_CONNECTION_RESPONSE_INVALID", "TOSS_CONNECTION_INSTALLATION_CHANGED",
        "HQ_RELEASE_INSTALL_PROTOCOL_REQUIRED", "HQ_RELEASE_INSTALL_PREPARATION_CHANGED",
        "HQ_RELEASE_INSTALL_FORMATS_REQUIRED", "HQ_RELEASE_INSTALL_FORMATS_UNAVAILABLE",
        "HQ_RELEASE_TRANSFER_RECEIPT_CHANGED", "HQ_RELEASE_TRANSFER_CURRENT_TRUST_REQUIRED",
        "HQ_RELEASE_TRANSFER_WINDOWS_RECEIPT_REQUIRED", "HQ_RELEASE_TRANSFER_CONFIGURATION_REQUIRED",
        "HQ_RELEASE_INSTALL_RESULT_INVALID",
        "HQ_STORE_TRIAL_INVALID", "HQ_STORE_TRIAL_INVALID_RESPONSE", "HQ_STORE_TRIAL_SCOPE_CHANGED", "HQ_STORE_TRIAL_STALE",
        "HQ_STORE_TRIAL_DIRECTOR_REQUIRED", "HQ_STORE_TRIAL_PROOF_EXPIRED", "HQ_STORE_TRIAL_SIGNATURE_INVALID",
        "HQ_STORE_SUBSCRIPTION_INVALID", "HQ_STORE_SUBSCRIPTION_INVALID_RESPONSE", "HQ_STORE_SUBSCRIPTION_SCOPE_CHANGED",
        "HQ_STORE_SUBSCRIPTION_SITE_INVALID", "HQ_STORE_SUBSCRIPTION_SITE_INVALID_RESPONSE", "HQ_STORE_SUBSCRIPTION_SITE_OPEN_FAILED",
        "HQ_STORE_SUBSCRIPTION_SITE_AUTH_REQUIRED", "HQ_STORE_SUBSCRIPTION_SITE_SCOPE_CHANGED", "HQ_STORE_SUBSCRIPTION_SITE_UNAVAILABLE",
        "HQ_STORE_SUBSCRIPTION_DIRECTOR_REQUIRED", "HQ_STORE_SUBSCRIPTION_PROOF_EXPIRED", "HQ_STORE_SUBSCRIPTION_SIGNATURE_INVALID",
        "HQ_STORE_SUBSCRIPTION_TRUST_REQUIRED", "HQ_STORE_SUBSCRIPTION_PRICE_POLICY_REQUIRED", "HQ_STORE_SUBSCRIPTION_PRICE_POLICY_INVALID",
        "HQ_STORE_SUBSCRIPTION_PRICE_NOT_CONFIGURED", "HQ_STORE_SUBSCRIPTION_PRICE_NOT_BILLABLE", "HQ_STORE_SUBSCRIPTION_QUOTE_INVALID",
        "HQ_STORE_SUBSCRIPTION_QUOTE_REUSED", "HQ_STORE_SUBSCRIPTION_QUOTE_NOT_FOUND", "HQ_STORE_SUBSCRIPTION_QUOTE_CHANGED",
        "HQ_STORE_PAID_SUBSCRIPTION_NOT_FOUND", "HQ_STORE_PAID_SUBSCRIPTION_CANCELED",
        "HQ_STORE_PAID_CANCELLATION_REUSED", "HQ_STORE_PAID_CONFIRMATION_PENDING", "HQ_STORE_PAID_APPLICATION_INVALID",
        "HQ_STORE_PAID_APPLICATION_REUSED", "HQ_STORE_PAID_SUBSCRIPTION_EXISTS",
        "HQ_STORE_PAYMENT_METHOD_CONFIGURATION_REQUIRED", "HQ_STORE_PAYMENT_METHOD_INVALID", "HQ_STORE_PAYMENT_METHOD_REQUEST_REUSED",
        "HQ_STORE_PAYMENT_METHOD_REGISTRATION_NOT_FOUND", "HQ_STORE_PAYMENT_METHOD_SCOPE_CHANGED", "HQ_STORE_PAYMENT_METHOD_SEAL_INVALID",
        "HQ_TOSS_BILLING_METHOD_CONFIGURATION_REQUIRED", "HQ_TOSS_BILLING_METHOD_INVALID_REQUEST", "HQ_TOSS_BILLING_METHOD_INVALID_RESPONSE",
        "HQ_TOSS_BILLING_METHOD_SCOPE_CHANGED", "HQ_TOSS_BILLING_METHOD_UNAVAILABLE",
        "ACCESS_FILE_INVALID", "ACCESS_FILE_SCOPE_MISMATCH", "ACCESS_FILE_MANAGER_REQUIRED", "ACCESS_FILE_ID_REUSED",
        "ACCESS_FILE_DISPOSED", "ACCESS_FILE_SUBJECT_MISSING", "ACCESS_FILE_CHANGED", "ACCESS_FILE_INCOMPLETE",
        "ACCESS_FILE_UNAVAILABLE", "ACCESS_FILE_MISSING", "ACCESS_FILE_UNSAFE", "ACCESS_FILE_DENIED", "ACCESS_FILE_FAILED",
        "ACCESS_FILE_BUSY", "ACCESS_FILE_SOURCE_CHANGED", "ACCESS_FILE_RESULT_MISMATCH", "ACCESS_FILE_CONFIRM_REQUIRED",
        "HQ_AUTHORITY_PC_REQUIRED", "HQ_AUTHORITY_LINK_REQUIRED", "HQ_AUTHORITY_DESTINATION_CHANGED", "HQ_AUTHORITY_REVIEW_CHANGED",
        "HQ_AUTHORITY_STALE", "HQ_AUTHORITY_LOCAL_STAFF_MISSING", "HQ_AUTHORITY_REASSIGNMENT_REQUIRED", "HQ_AUTHORITY_LAST_MANAGER_REQUIRED",
        "HQ_AUTHORITY_MANAGED_STAFF", "HQ_AUTHORITY_SNAPSHOT_INVALID", "HQ_AUTHORITY_ACCOUNT_MISSING",
        "HQ_SOURCE_DEVICE_CHANGED", "HQ_SOURCE_AUTHORITY_CHANGED", "HQ_SOURCE_REGISTRY_REQUIRED",
        "HQ_DIRECTORY_NOT_CONFIGURED", "HQ_DIRECTORY_LOGIN_REQUIRED", "HQ_DIRECTORY_CONFIGURATION_REQUIRED", "HQ_DIRECTORY_FORBIDDEN",
        "HQ_DIRECTORY_AUTHORIZATION_CHANGED", "HQ_DIRECTORY_SESSION_CHANGED", "HQ_DIRECTORY_REQUEST_INVALID", "HQ_DIRECTORY_CONFIRMATION_REQUIRED",
        "HQ_DIRECTORY_OPERATION_REUSED", "HQ_DIRECTORY_STORE_INACTIVE", "HQ_AUTH_LOGIN_REQUIRED", "HQ_AUTH_FORBIDDEN",
        "HQ_WEBSITE_ADMIN_INPUT_INVALID", "HQ_WEBSITE_ADMIN_RESPONSE_INVALID", "HQ_WEBSITE_ADMIN_FORBIDDEN",
        "HQ_WEBSITE_ADMIN_SITE_LOGIN_REQUIRED", "HQ_WEBSITE_ADMIN_CONFIGURATION_REQUIRED",
        "HQ_WEBSITE_ADMIN_UNCONFIRMED", "HQ_WEBSITE_ADMIN_IN_PROGRESS", "HQ_WEBSITE_ADMIN_CONFLICT",
        "PIN_RECOVERY_INVALID", "PIN_RECOVERY_CHANGED", "PIN_RECOVERY_EXPIRED", "PIN_RECOVERY_FORBIDDEN",
        "PIN_RECOVERY_PC_REQUIRED", "PIN_RECOVERY_USED", "PIN_RECOVERY_UNAVAILABLE",
        "HQ_PIN_RECOVERY_INVALID", "HQ_PIN_RECOVERY_FORBIDDEN", "HQ_PIN_RECOVERY_CHANGED",
        "HQ_PIN_RECOVERY_LINK_REQUIRED", "HQ_PIN_RECOVERY_UNAVAILABLE", "HQ_PIN_RECOVERY_CONNECTION_REQUIRED",
        "HQ_ADMIN_IDENTITY_BINDING_REQUIRED", "HQ_ADMIN_IDENTITY_LOCAL_LOGIN_REQUIRED",
        "HQ_ADMIN_IDENTITY_CONFIGURATION_REQUIRED", "HQ_ADMIN_IDENTITY_UNAVAILABLE", "HQ_ADMIN_IDENTITY_BUSY",
        "HQ_ADMIN_IDENTITY_BINDING_CHANGED", "HQ_ADMIN_IDENTITY_TARGET_CHANGED", "HQ_ADMIN_IDENTITY_PC_REQUIRED",
        "HQ_ADMIN_IDENTITY_LINK_REQUIRED", "HQ_ADMIN_IDENTITY_RECOVERY_UNAVAILABLE",
        "HQ_ADMIN_IDENTITY_RECOVERY_CONFIGURATION_REQUIRED", "HQ_ADMIN_IDENTITY_EXPIRED",
        "HQ_ADMIN_CREDENTIAL_UNAVAILABLE", "HQ_ADMIN_CREDENTIAL_BINDING_CHANGED",
        "HQ_RECOVERY_EMAIL_DAILY_LIMIT", "HQ_RECOVERY_EMAIL_MONTHLY_LIMIT",
        "HQ_RECOVERY_EMAIL_UNAVAILABLE", "HQ_RECOVERY_EMAIL_INVALID", "HQ_RECOVERY_EMAIL_TRY_LATER",
        "HQ_RECOVERY_EMAIL_DELIVERY_FAILED", "HQ_RECOVERY_EMAIL_CODE_INVALID", "HQ_RECOVERY_EMAIL_EXPIRED",
        "HQ_RECOVERY_EMAIL_CHANGED", "HQ_RECOVERY_EMAIL_RESPONSE_INVALID",
        "ARCHIVE_RESTART_REQUIRED", "ARCHIVE_TRIAL_ONLY", "ARCHIVE_RECOVERY_NOT_READY", "ARCHIVE_RECOVERY_STATE_INVALID", "ARCHIVE_RECOVERY_BUSY",
        "ARCHIVE_SESSION_CHANGED", "ARCHIVE_UNAVAILABLE", "ARCHIVE_FORBIDDEN", "ARCHIVE_SOURCE_MISSING", "ARCHIVE_SOURCE_INVALID", "ARCHIVE_DATABASE_INVALID",
        "ARCHIVE_IDENTITY_MISMATCH", "ARCHIVE_HASH_MISMATCH", "ARCHIVE_EDITION_MISMATCH", "ARCHIVE_TOO_LARGE", "ARCHIVE_LOCAL_PATH_REQUIRED",
        "HQ_NOT_CONFIGURED", "HQ_CONFIGURATION_INVALID", "HQ_CONNECTION_FAILED", "HQ_FORBIDDEN", "HQ_PC_REQUIRED", "HQ_REQUEST_INVALID", "HQ_POLICY_STALE",
        "HQ_CLOSE_BATCH_UNSUPPORTED", "HQ_CLOSE_BATCH_TOO_LARGE",
        "HQ_CONNECTION_PASSWORD_REQUIRED", "HQ_CONNECTION_PASSWORD_OR_FILE_INVALID", "HQ_CONNECTION_PACKAGE_INVALID", "HQ_CONNECTION_LAN_REQUIRED",
        "HQ_CONNECTION_CERTIFICATE_INVALID", "HQ_CONNECTION_BUSY", "HQ_CONNECTION_STORE_MISMATCH", "HQ_CONNECTION_CONFIRMATION_REQUIRED", "HQ_CONNECTION_REVIEW_EXPIRED",
        "HQ_CONNECTION_RESTART_REQUIRED", "HQ_PREPARED_CONNECTION_UNAVAILABLE", "HQ_PREPARED_CONNECTION_INVALID",
        "HQ_PREPARED_CONNECTION_CHANGED", "HQ_PREPARED_CONNECTION_MISMATCH",
        "HQ_FIRST_CONNECTION_WINDOWS_USER_MISMATCH", "HQ_FIRST_CONNECTION_UNPROTECT_FAILED",
        "NAVER_SERVER_KEY_REQUIRED", "NAVER_COST_REVIEW_REQUIRED", "NAVER_DAILY_LIMIT", "NAVER_AUTH_FAILED", "NAVER_CONNECTION_FAILED", "NAVER_RETRY_LATER",
        "APPOINTMENT_EXCHANGE_FAILED", "APPOINTMENT_SERVICE_UNAVAILABLE", "APPOINTMENT_AUTHOR_REQUIRED", "INVALID_APPOINTMENT_REQUEST", "INVALID_APPOINTMENT_RESPONSE", "APPOINTMENT_AUTH_REQUIRED", "APPOINTMENT_DEPENDENCY_PENDING",
        "INVALID_BENEFIT_REQUEST",
        "BENEFIT_SESSION_CHANGED",
        "BENEFIT_CURRENT_SESSION_REQUIRED",
        "BENEFIT_EXCHANGE_FAILED",
        "BENEFIT_REQUEST_TOO_LARGE",
        "BENEFIT_RESPONSE_TOO_LARGE",
        "BENEFIT_RESPONSE_INVALID",
        "BENEFIT_CUSTOMER_NOT_READY",
        "BENEFIT_SERVICE_UNAVAILABLE",
        "BENEFIT_DEVICE_AUTHORIZATION_REQUIRED",
        "BENEFIT_AUTHORIZATION_REQUIRED",
        "BENEFIT_SOURCE_CHANGED",
        "BENEFIT_SOURCE_REQUIRED",
        "AUTH_FAILED",
        "AUTH_CANCELLED",
        "AUTH_GRANT_EXPIRED",
        "AUTH_REQUIRED",
        "APP_SESSION_UNSUPPORTED_APP",
        "APP_SESSION_INVALID",
        "APP_SESSION_MISMATCH",
        "ANDROID_INSTALL_PORTAL_INVALID_HOST",
        "ANDROID_INSTALL_PORTAL_INVALID_REQUEST",
        "ANDROID_INSTALL_PORTAL_START_FAILED",
        "ANDROID_INSTALL_PORTAL_UNAVAILABLE",
        "ANDROID_PACKAGE_UNAVAILABLE",
        "DESKTOP_BRIDGE_AUTH_FAILED",
        "DESKTOP_BRIDGE_INVALID_REQUEST",
        "DESKTOP_BRIDGE_REQUEST_FAILED",
        "EDITION_ACTION_UNAVAILABLE",
        "DEVICE_NOT_FOUND",
        "DEVICE_SESSION_MISMATCH",
        "DEVICE_SYNC_REQUEST_UNAVAILABLE",
        "DEVICE_REVOKED",
        "FIRST_OWNER_ALREADY_CONFIGURED",
        "FIRST_OWNER_CONFIRMATION_REQUIRED",
        "FIRST_OWNER_INVALID_NAME",
        "FIRST_OWNER_INVALID_PIN",
        "FIRST_OWNER_CREATE_FAILED",
        "FIRST_OWNER_BOOTSTRAP_UNAVAILABLE",
        "HQ_ALREADY_CONFIGURED",
        "HQ_BOOTSTRAP_CONFIRMATION_REQUIRED",
        "LAST_ACTIVE_HQ",
        "LAN_APPROVAL_NOT_OPEN",
        "LAN_APPROVAL_WINDOW_ACTIVE",
        "LAN_APPROVAL_RATE_LIMITED",
        "LAN_APPROVAL_INVALID_REQUEST",
        "LAN_APPROVAL_EXPIRED",
        "LAN_APPROVAL_CANCELLED",
        "LAN_APPROVAL_REJECTED",
        "LAN_APPROVAL_MANAGER_INVALID",
        "LAN_APPROVAL_ORDER_INVALID",
        "LAN_APPROVAL_REPLAY",
        "LAN_APPROVAL_IDENTITY_MISMATCH",
        "LAN_APPROVAL_ENDPOINT_MISMATCH",
        "LAN_APPROVAL_SIGNATURE_INVALID",
        "LAN_APPROVAL_COMMITMENT_MISMATCH",
        "LAN_APPROVAL_TRANSCRIPT_MISMATCH",
        "LAN_APPROVAL_ISSUANCE_FAILED",
        "LAN_APPROVAL_UNAVAILABLE",
        "INVALID_ARGUMENT",
        "INVALID_LAUNCH_ID",
        "INVALID_PROCESS_NONCE",
        "INVALID_PROCESS_ID",
        "INVALID_AUTH_GRANT",
        "INVALID_PAYLOAD",
        "INVALID_ENVELOPE",
        "INVALID_PAYLOAD_HASH",
        "PAYLOAD_HASH_MISMATCH",
        "OPERATION_ID_REUSED",
        "OPERATION_IMMUTABLE_MISMATCH",
        "INVALID_PIN",
        "INVALID_AUDIO_REQUEST",
        "AUDIO_SCOPE_MISMATCH",
        "AUDIO_IDENTITY_MISMATCH",
        "AUDIO_UPLOAD_CONFLICT",
        "AUDIO_CHUNK_TOO_LARGE",
        "AUDIO_SEGMENT_TOO_LARGE",
        "AUDIO_HASH_MISMATCH",
        "AUDIO_INCOMPLETE",
        "AUTHOR_AUTHORIZATION_REVIEW_REQUIRED",
        "REVISION_CONFLICT",
        "ROLE_NOT_ALLOWED",
        "ENGINE_REQUIRED",
        "EMERGENCY_PROOF_REVIEW_REQUIRED",
        "EMERGENCY_PROOF_INVALID",
        "EMERGENCY_PROVISIONING_UNAVAILABLE",
        "EMERGENCY_REQUEST_EXPIRED",
        "EMERGENCY_REQUEST_CONSUMED",
        "EMERGENCY_REQUEST_MISSING",
        "EMERGENCY_APPROVER_NOT_READY",
        "REASON_REQUIRED",
        "INVALID_REQUEST",
        "LAUNCH_TICKET_INVALID",
        "LAUNCH_TICKET_EXPIRED",
        "LAUNCH_TICKET_UNBOUND",
        "MANAGE_STAFF_FAILED",
        "PIN_LOCKED",
        "REALM_MISMATCH",
        "REQUEST_TOO_LARGE",
        "ROLE_NOT_ALLOWED",
        "SESSION_EXPIRED",
        "SIGNATURE_INVALID",
        "STAFF_DIRECTORY_FAILED",
        "STAFF_NOT_FOUND",
        "STORE_NOT_ALLOWED",
        "SYNC_PULL_FAILED",
        "SYNC_PUSH_FAILED",
        "TOO_MANY_OPERATIONS",
    ];
    KNOWN_CODES.iter().copied().find(|known| *known == code)
}

fn bridge_error_is_restartable(error: &Value) -> bool {
    matches!(
        error.get("code").and_then(Value::as_str),
        Some("DESKTOP_BRIDGE_UNAVAILABLE")
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::thread;

    #[test]
    fn customer_signature_exchange_reaches_the_authenticated_local_bridge() {
        assert!(validate_bridge_action("customer-signature-exchange").is_ok());
        for unsupported in ["customer-signature", "customer-signature-submit", "customer-signature-exchange-extra"] {
            assert_eq!(validate_bridge_action(unsupported).unwrap_err()["code"], "DESKTOP_BRIDGE_UNSUPPORTED_ACTION");
        }
    }

    #[test]
    fn protected_first_run_read_does_not_extend_pin_creation_or_general_readiness() {
        let empty = json!({});
        let limit = if crate::desktop_channel::STORE_DEVELOPMENT { 20 } else { 5 };
        assert_eq!(bridge_read_timeout("first-owner-status", &empty), Duration::from_secs(limit));
        assert!(!is_remote_bridge_request("first-owner-status", &empty));
        for action in ["create-first-owner", "authenticate", "status", "staff-directory"] {
            assert_eq!(bridge_read_timeout(action, &empty), BRIDGE_READ_TIMEOUT);
        }
    }

    #[test]
    fn email_authentication_observes_one_remote_request_without_retaining_old_edit_authority() {
        for action in ["login", "resume", "auto-login-resume"] {
            let payload = json!({"action":action});
            assert!(validate_bridge_action("email-login").is_ok());
            assert!(is_remote_bridge_request("email-login", &payload));
            assert_eq!(bridge_read_timeout("email-login", &payload), CENTRAL_LOGIN_READ_TIMEOUT);
            assert!(invalidates_edit_authority("email-login", &payload));
        }
        for action in ["auto-login-status", "auto-login-set", "auto-login-clear"] {
            let local = json!({"action":action});
            assert!(!is_remote_bridge_request("email-login", &local));
            assert_eq!(bridge_read_timeout("email-login", &local), Duration::from_secs(20));
            assert!(!invalidates_edit_authority("email-login", &local));
        }
        let status = json!({"action":"status"});
        assert!(!is_remote_bridge_request("email-login", &status));
        assert_eq!(bridge_read_timeout("email-login", &status), BRIDGE_READ_TIMEOUT);
        assert!(!invalidates_edit_authority("email-login", &status));
        let opted_in = json!({"action":"local-work-unlock","rememberOnPc":true});
        assert!(is_remote_bridge_request("email-login", &opted_in));
        assert_eq!(bridge_read_timeout("email-login", &opted_in), Duration::from_secs(40));
        assert_eq!(bridge_read_timeout("email-login", &json!({"action":"local-work-unlock","rememberOnPc":false})), BRIDGE_READ_TIMEOUT);
        for local in [
            json!({"action":"local-work-unlock","useRememberedPassword":true}),
            json!({"action":"local-work-unlock","rememberWorkPassword":true,"rememberOnPc":true}),
        ] {
            assert!(is_remote_bridge_request("email-login", &local));
            assert_eq!(bridge_read_timeout("email-login", &local), Duration::from_secs(55));
        }
        let remembered_status = json!({"action":"local-work-status"});
        assert_eq!(bridge_read_timeout("email-login", &remembered_status), Duration::from_secs(20));
        assert!(is_remote_bridge_request("email-login", &json!({"action":"local-work-forget"})));
        let finish = json!({"action":"finish"});
        assert!(validate_bridge_action("social-login").is_ok());
        assert!(is_remote_bridge_request("social-login", &finish));
        assert_eq!(bridge_read_timeout("social-login", &finish), CENTRAL_LOGIN_READ_TIMEOUT);
        assert!(invalidates_edit_authority("social-login", &finish));
        let resumed_entry = json!({"action":"resume-entry"});
        assert_eq!(bridge_read_timeout("social-login", &resumed_entry), CENTRAL_LOGIN_READ_TIMEOUT);
        assert!(invalidates_edit_authority("social-login", &resumed_entry));
        assert!(!invalidates_edit_authority("social-login", &status));
        for action in ["begin", "beginSignup", "finishSignup", "connect", "status", "cancel"] {
            let payload = json!({"action":action});
            assert!(validate_bridge_action("social-entry").is_ok());
            assert!(is_remote_bridge_request("social-entry", &payload));
            assert_eq!(bridge_read_timeout("social-entry", &payload), Duration::from_secs(180));
        }
        assert!(invalidates_edit_authority("logout", &json!({})));
        for action in ["prepare", "close", "status", "retry", "acknowledge"] {
            let payload = json!({"action":action});
            assert!(validate_bridge_action("account-closure").is_ok());
            assert!(is_remote_bridge_request("account-closure", &payload));
            assert_eq!(bridge_read_timeout("account-closure", &payload), Duration::from_secs(180));
            assert_eq!(invalidates_edit_authority("account-closure", &payload), matches!(action, "close" | "retry"));
        }
        assert_eq!(bridge_read_timeout("authenticate", &json!({})), BRIDGE_READ_TIMEOUT);
    }

    #[test]
    fn email_requests_cross_the_authenticated_http_bridge_with_their_full_result() {
        for action in ["status", "login", "resume"] {
            let payload = json!({"action":action,"email":"fixture@example.test","password":"synthetic-only"});
            let expected = payload.clone();
            let address = once_server(move |request| {
                let request = String::from_utf8(request).unwrap();
                assert!(request.starts_with("POST /desktop/v1/rpc HTTP/1.1"));
                let body: Value = serde_json::from_str(request.split("\r\n\r\n").nth(1).unwrap()).unwrap();
                assert_eq!(body["action"], "email-login");
                assert_eq!(body["payload"], expected);
                http_json(200, r#"{"ok":true,"result":{"actorId":"staff-fixture","sessionExpiresAt":"2026-10-31T00:00:00.000Z","generation":3}}"#)
            });
            let result = post_bridge_rpc_to(address, "email-login", payload, &"a".repeat(64)).unwrap();
            assert_eq!(result["actorId"], "staff-fixture");
            assert_eq!(result["generation"], 3);
            assert_eq!(result["sessionExpiresAt"], "2026-10-31T00:00:00.000Z");
        }
    }

    #[test]
    fn email_failure_responses_keep_public_reasons_without_credentials_or_internal_details() {
        for code in ["HQ_EMAIL_LOGIN_UNAVAILABLE", "HQ_EMAIL_STAFF_LINK_REQUIRED", "HQ_EMAIL_SESSION_CHANGED",
            "HQ_AUTH_INVALID_CREDENTIALS", "HQ_AUTH_TRY_LATER", "HQ_AUTH_BUSY",
            "HQ_CENTRAL_EMAIL_LOCAL_STORAGE_UNAVAILABLE", "HQ_CENTRAL_EMAIL_CODE_INVALID", "HQ_CENTRAL_EMAIL_DELIVERY_FAILED"] {
            let response = http_json(401, &json!({"ok":false,"errorCode":code,
                "message":"private detail","password":"do-not-return","token":"private-token"}).to_string());
            let error = parse_bridge_response(&response).unwrap_err();
            assert_eq!(error["code"], code);
            assert_eq!(error["status"], 401);
            assert!(!error.to_string().contains("private"));
            assert!(!error.to_string().contains("do-not-return"));
        }
        let response = http_json(500, r#"{"errorCode":"HQ_EMAIL_PRIVATE_UNKNOWN","message":"private"}"#);
        assert_eq!(parse_bridge_response(&response).unwrap_err()["code"], "DESKTOP_BRIDGE_REQUEST_FAILED");
    }

    #[test]
    fn windows_login_errors_are_exact_and_never_replayed() {
        for code in [
            "HQ_CENTRAL_SOCIAL_ENTRY_UNCONFIRMED", "HQ_CENTRAL_SOCIAL_UNAVAILABLE",
            "HQ_CENTRAL_SOCIAL_ENTRY_EXPIRED", "HQ_CENTRAL_SOCIAL_ACCOUNT_STORE_MISMATCH",
            "HQ_CENTRAL_SOCIAL_ENTRY_PC_AUTHORITY_CHANGED", "SOCIAL_LOGIN_PROVIDER_REJECTED",
            "HQ_DIRECTORY_TRANSPORT_FAILED", "HQ_SIGNED_PC_RESPONSE_UNCONFIRMED",
            "HQ_CENTRAL_EMAIL_CODE_INVALID", "HQ_CENTRAL_EMAIL_EXPIRED", "HQ_CENTRAL_EMAIL_DAILY_LIMIT",
            "HQ_SELF_REGISTRATION_PC_PENDING", "HQ_SELF_REGISTRATION_PC_ISSUER_REQUIRED",
            "HQ_AUTH_PC_IN_USE", "HQ_DIRECTORY_FORBIDDEN",
            "HQ_CENTRAL_SOCIAL_ACCOUNT_NOT_FOUND", "HQ_CENTRAL_SOCIAL_ACCOUNT_REQUIRED",
            "HQ_CENTRAL_SOCIAL_EXISTING_ACCOUNT_REQUIRED", "HQ_CENTRAL_SOCIAL_OPERATION_FORBIDDEN",
            "HQ_CENTRAL_SOCIAL_PC_FORBIDDEN",
        ] {
            for status in [200, 409] {
                let response = http_json(status, &json!({"ok":false, "errorCode":code,
                    "message":"private", "reasonCode":"private", "token":"private"}).to_string());
                let error = parse_bridge_response(&response).unwrap_err();
                assert_eq!(error["code"], code);
                assert_eq!(error["message"], code);
                assert!(!error.to_string().contains("private"));
                assert!(!bridge_error_is_restartable(&error));
            }
        }
        let unknown = public_bridge_error(json!({"errorCode":"HQ_CENTRAL_SOCIAL_ENTRY_PRIVATE",
            "reasonCode":"HQ_CENTRAL_SOCIAL_UNAVAILABLE", "message":"private"}), 409);
        assert_eq!(unknown["code"], "DESKTOP_BRIDGE_REQUEST_FAILED");
        assert!(unknown.get("reasonCode").is_none());
        assert!(!unknown.to_string().contains("private"));
    }

    #[test]
    fn windows_loopback_connect_reasons_do_not_guess_a_firewall_or_change_policy() {
        use std::io::ErrorKind;
        for (kind, reason) in [
            (ErrorKind::ConnectionRefused, "DESKTOP_BRIDGE_CONNECT_REFUSED"),
            (ErrorKind::PermissionDenied, "DESKTOP_BRIDGE_CONNECT_DENIED"),
            (ErrorKind::TimedOut, "DESKTOP_BRIDGE_CONNECT_TIMEOUT"),
            (ErrorKind::Other, "DESKTOP_BRIDGE_CONNECT_FAILED"),
        ] {
            let error = bridge_connect_error(kind);
            assert_eq!(error["code"], "DESKTOP_BRIDGE_UNAVAILABLE");
            assert_eq!(error["reasonCode"], reason);
            assert!(bridge_error_is_restartable(&error));
        }
    }

    #[test]
    fn uncertain_rpc_result_never_restarts_or_replays_the_helper() {
        for code in ["DESKTOP_BRIDGE_READ_FAILED", "DESKTOP_BRIDGE_WRITE_FAILED",
            "DESKTOP_BRIDGE_INVALID_RESPONSE", "AUTH_REQUIRED", "SESSION_EXPIRED"] {
            assert!(!bridge_error_is_restartable(&json!({"code": code})));
        }
        assert!(bridge_error_is_restartable(&json!({"code": "DESKTOP_BRIDGE_UNAVAILABLE"})));
    }

    #[test]
    fn central_recovery_deadline_does_not_expand_local_login_or_other_business() {
        let saju = json!({"request":{"action":"saju.trial.generate"}});
        assert_eq!(bridge_read_timeout("business-exchange", &saju), Duration::from_secs(90));
        assert!(is_remote_bridge_request("business-exchange", &saju), "synthetic generation must not restart/replay the helper");
        assert_eq!(bridge_read_timeout("authenticate", &saju), Duration::from_secs(5));
        for local in ["saju.trial.status", "saju.trial.get"] {
            assert_eq!(bridge_read_timeout("business-exchange", &json!({"request":{"action":local}})), Duration::from_secs(25));
        }
        for recovery in ["status", "request", "cancel", "complete", "email-preview", "email-send", "email-verify"] {
            let payload = json!({"action":format!("director-recovery-{recovery}"),"input":{}});
            assert!(is_director_recovery_request("manage-staff", &payload));
            assert_eq!(bridge_read_timeout("manage-staff", &payload), Duration::from_secs(65));
            assert!(!is_director_recovery_request("authenticate", &payload));
        }
        let email = json!({"request":{"action":"directory.recovery.email"}});
        assert_eq!(bridge_read_timeout("business-exchange", &email), Duration::from_secs(65));
        for local in ["authenticate", "logout", "status", "staff-directory"] {
            assert_eq!(bridge_read_timeout(local, &email), Duration::from_secs(5));
        }
        for local in ["reset-pin", "recovery-approve", "recovery-complete", "director-recovery-unknown"] {
            let payload = json!({"action":local});
            assert!(!is_director_recovery_request("manage-staff", &payload));
            assert_eq!(bridge_read_timeout("manage-staff", &payload), Duration::from_secs(5));
        }
        for login in ["connection.prepared.login", "directory.login"] {
            let payload = json!({"request":{"action":login}});
            assert_eq!(bridge_read_timeout("business-exchange", &payload), Duration::from_secs(215));
            assert!(is_remote_bridge_request("business-exchange", &payload), "login must not restart/replay the helper");
            assert_eq!(bridge_read_timeout("authenticate", &payload), Duration::from_secs(5));
        }
        for action in ["connection.prepared.status", "connection.prepared.apply", "directory.self", "directory.logout"] {
            assert_eq!(bridge_read_timeout("business-exchange", &json!({"request":{"action":action}})), Duration::from_secs(25));
        }
        for action in ["directory.connection.status", "directory.aiCredits.open", "directory.request", "directory.business", "directory.password", "directory.store.verification", "directory.social.signupRequests"] {
            let payload = json!({"request":{"action":action}});
            assert_eq!(bridge_read_timeout("business-exchange", &payload), Duration::from_secs(185));
            assert!(is_remote_bridge_request("business-exchange", &payload), "central work must not restart/replay the helper");
            assert_eq!(bridge_read_timeout("authenticate", &payload), Duration::from_secs(5));
        }
        for request in [
            json!({"action":"directory.authority.preview"}),
            json!({"action":"directory.authority.apply"}),
            json!({"action":"directory.request","request":{"action":"directory.accounts"}}),
            json!({"action":"directory.request","request":{"action":"directory.account.update"}}),
        ] {
            let payload = json!({"request":request});
            assert_eq!(bridge_read_timeout("business-exchange", &payload), Duration::from_secs(365));
            assert!(is_remote_bridge_request("business-exchange", &payload), "authority work must not restart/replay the helper");
            assert_eq!(bridge_read_timeout("authenticate", &payload), Duration::from_secs(5));
            assert_eq!(bridge_read_timeout("manage-staff", &payload), Duration::from_secs(5));
        }
        for action in ["directory.accounts", "directory.account.update", "directory.authority.unknown"] {
            assert_eq!(bridge_read_timeout("business-exchange", &json!({"request":{"action":action}})), Duration::from_secs(25));
        }
        for action in ["directory.account.create", "directory.account.unknown"] {
            assert_eq!(bridge_read_timeout("business-exchange", &json!({"request":{"action":"directory.request","request":{"action":action}}})), Duration::from_secs(185));
        }
        let overview = json!({"request":{"action":"directory.connection.status","includeStores":true}});
        assert_eq!(bridge_read_timeout("business-exchange", &overview), Duration::from_secs(245));
        assert_eq!(bridge_read_timeout("authenticate", &overview), Duration::from_secs(5));
        assert!(is_remote_bridge_request("business-exchange", &overview));
        let master = json!({"request":{"action":"directory.master","request":{"action":"status"}}});
        assert_eq!(bridge_read_timeout("business-exchange", &master), Duration::from_secs(245));
        assert!(is_remote_bridge_request("business-exchange", &master));
        assert_eq!(bridge_read_timeout("authenticate-account", &json!({})), Duration::from_secs(275));
        assert!(is_remote_bridge_request("authenticate-account", &json!({})));
        assert_eq!(bridge_read_timeout("authenticate", &master), Duration::from_secs(5));
        for (action, seconds) in [("directory.pc.prepare", 125), ("directory.pc.enrollment.issue", 365)] {
            let payload = json!({"request":{"action":action}});
            assert_eq!(bridge_read_timeout("business-exchange", &payload), Duration::from_secs(seconds));
            assert!(is_remote_bridge_request("business-exchange", &payload));
            assert_eq!(bridge_read_timeout("authenticate", &payload), Duration::from_secs(5));
        }
        for action in ["employeeData.dailyCopies.proof", "closes.list"] {
            let payload = json!({"request":{"action":"directory.business","request":{"action":action}}});
            assert_eq!(bridge_read_timeout("business-exchange", &payload), Duration::from_secs(305));
            assert!(is_remote_bridge_request("business-exchange", &payload));
            assert_eq!(bridge_read_timeout("authenticate", &payload), Duration::from_secs(5));
            assert_eq!(bridge_read_timeout("business-exchange", &json!({"request":{"action":action}})), Duration::from_secs(25));
            assert_eq!(bridge_read_timeout("business-exchange", &json!({"request":{"action":"directory.request","request":{"action":action}}})), Duration::from_secs(185));
        }
        for action in ["employeeData.monthlyCopies.proof", "closes.receive", "closes.unknown"] {
            let payload = json!({"request":{"action":"directory.business","request":{"action":action}}});
            assert_eq!(bridge_read_timeout("business-exchange", &payload), Duration::from_secs(185));
        }
        assert!(validate_bridge_action("update-install-prepare").is_ok());
        assert_eq!(bridge_read_timeout("update-install-prepare", &json!({})), Duration::from_secs(25));
        let protected_login = json!({"action":"protected-login"});
        assert_eq!(bridge_read_timeout("administrator-identity", &protected_login), Duration::from_secs(335));
        assert!(is_remote_bridge_request("administrator-identity", &protected_login));
        assert_eq!(bridge_read_timeout("authenticate", &protected_login), Duration::from_secs(5));
        assert_eq!(bridge_read_timeout("administrator-identity", &json!({"action":"status"})), Duration::from_secs(65));
    }

    fn once_server<F>(handler: F) -> SocketAddr
    where
        F: FnOnce(Vec<u8>) -> Vec<u8> + Send + 'static,
    {
        let listener = TcpListener::bind(("127.0.0.1", 0)).expect("test server bind");
        let address = listener.local_addr().expect("test server address");
        thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("test server accept");
            let mut request = Vec::new();
            let mut buffer = [0_u8; 4096];
            loop {
                let read = stream.read(&mut buffer).expect("test server read");
                if read == 0 {
                    break;
                }
                request.extend_from_slice(&buffer[..read]);
                if let Some(index) = request.windows(4).position(|window| window == b"\r\n\r\n") {
                    let headers = String::from_utf8_lossy(&request[..index]);
                    let content_length = headers
                        .lines()
                        .find_map(|line| {
                            let (name, value) = line.split_once(':')?;
                            name.eq_ignore_ascii_case("content-length")
                                .then(|| value.trim().parse::<usize>().ok())
                                .flatten()
                        })
                        .unwrap_or(0);
                    if request.len() >= index + 4 + content_length {
                        break;
                    }
                }
            }
            let response = handler(request);
            stream.write_all(&response).expect("test server write");
        });
        address
    }

    fn http_json(status: u16, body: &str) -> Vec<u8> {
        format!(
            "HTTP/1.1 {status} Test\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.as_bytes().len()
        )
        .into_bytes()
    }

    #[test]
    fn live_caption_forwards_device_queries_and_preserves_store_errors() {
        let token = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        for request_action in ["ready", "devices"] {
            let payload = json!({"lane":"desk","request":{"action":request_action}});
            assert!(validate_bridge_action("live-caption").is_ok());
            assert!(!public_bridge_allows("live-caption", &payload));
            let captured = payload.clone();
            let address = once_server(move |request| {
                let text = String::from_utf8(request).expect("valid bridge request");
                assert!(text.contains(&format!("X-BC-Desktop-Token: {token}")));
                let (_, body) = text.split_once("\r\n\r\n").expect("request body");
                let envelope: Value = serde_json::from_str(body).expect("valid bridge JSON");
                assert_eq!(envelope["action"], "live-caption");
                assert_eq!(envelope["payload"], captured);
                http_json(200, r#"{"ok":true,"result":{"forwarded":true}}"#)
            });
            assert_eq!(post_bridge_rpc_to(address, "live-caption", payload, token)
                .expect("live caption query reaches the authenticated bridge")["forwarded"], true);
        }
        let address = once_server(|_| {
            http_json(409, r#"{"ok":false,"errorCode":"LIVE_CAPTION_TABLET_NOT_READY"}"#)
        });
        let failure = post_bridge_rpc_to(address, "live-caption", json!({"lane":"desk","request":{"action":"tablet-status"}}), token)
            .expect_err("tablet readiness failure remains visible");
        assert_eq!(failure["code"], "LIVE_CAPTION_TABLET_NOT_READY");
    }

    fn benefit_payload(action: &str) -> Value {
        let request = match action {
            "snapshot" => json!({"customerId":"synthetic-customer", "source":{"original":"한글"}}),
            "adopt" => json!({"customerId":"synthetic-customer", "review":{"selection":[]}}),
            "push" => {
                json!({"customerId":"synthetic-customer", "transaction":{"version":2,"delta":0.30000000000000004_f64,"writeBases":[],"automaticTransmissionAllowed":false}})
            }
            _ => json!({"customerId":"synthetic-customer", "after":0, "limit":20}),
        };
        json!({"request":request, "expected":{"realmId":"realm", "storeId":"store", "deviceId":"device", "actorId":"staff", "authorizationId":"grant", "generation":2}})
    }

    fn benefit_response(action: &str) -> Value {
        json!({"ok":true,"contractVersion":1,"action":format!("benefit-{action}"),"syntheticDataOnly":true,"realCustomerDataAllowed":false,
            "result":{"ok":true,"contractVersion":1,"realmId":"realm","storeId":"store","customerId":"synthetic-customer","syntheticDataOnly":true,"realCustomerDataAllowed":false,"data":{"state":"fixture-only"}}})
    }

    #[test]
    fn benefit_five_actions_use_dedicated_authenticated_route_and_exact_originals() {
        for action in ["snapshot", "sources", "adopt", "push", "pull"] {
            let expected = benefit_payload(action);
            let captured = expected.clone();
            let address = once_server(move |request| {
                let text = String::from_utf8(request).unwrap();
                assert!(text.starts_with("POST /desktop/v1/benefits/rpc HTTP/1.1\r\n"));
                assert!(text.contains("X-BC-Desktop-Token:"));
                let body: Value =
                    serde_json::from_str(text.split_once("\r\n\r\n").unwrap().1).unwrap();
                assert_eq!(body["payload"], captured);
                assert_eq!(body["action"], format!("benefit-{action}"));
                assert!(body["payload"]["request"]
                    .get("requestAuthGrantId")
                    .is_none());
                http_json(200, &benefit_response(action).to_string())
            });
            let result = post_bridge_rpc_to(
                address,
                &format!("benefit-{action}"),
                expected,
                &"a".repeat(64),
            )
            .unwrap();
            assert_eq!(result, benefit_response(action)["result"]);
        }
    }

    #[test]
    fn benefit_route_carries_large_history_but_does_not_expand_ordinary_request_limit() {
        let mut payload = benefit_payload("snapshot");
        payload["request"]["source"]["original"] = json!("가".repeat(400_000));
        let original = payload["request"]["source"].clone();
        let address = once_server(move |request| {
            let text = String::from_utf8(request).unwrap();
            let body: Value = serde_json::from_str(text.split_once("\r\n\r\n").unwrap().1).unwrap();
            assert_eq!(body["payload"]["request"]["source"], original);
            let mut response = benefit_response("snapshot");
            response["result"]["data"]["history"] = json!("후속 원문".repeat(120_000));
            http_json(200, &response.to_string())
        });
        let result = post_bridge_rpc_to(
            address,
            "benefit-snapshot",
            payload.clone(),
            &"b".repeat(64),
        )
        .unwrap();
        assert!(result["data"]["history"].as_str().unwrap().len() > MAX_BRIDGE_RESPONSE_BYTES);
        // A refused request must fail before even trying to connect.
        let unused = SocketAddr::from(([127, 0, 0, 1], 0));
        assert_eq!(
            post_bridge_rpc_to(unused, "sync-push", payload, &"b".repeat(64)).unwrap_err()["code"],
            "DESKTOP_BRIDGE_REQUEST_TOO_LARGE"
        );
        let mut too_big = benefit_payload("snapshot");
        too_big["request"]["source"]["original"] =
            json!("x".repeat(crate::benefit_native::REQUEST_MAX_BYTES));
        assert_eq!(
            post_bridge_rpc_to(unused, "benefit-snapshot", too_big, &"b".repeat(64)).unwrap_err()
                ["code"],
            "BENEFIT_REQUEST_TOO_LARGE"
        );
    }

    #[test]
    fn benefit_response_rejects_wrong_action_customer_flags_and_queue_acceptance() {
        for alteration in 0..5 {
            let mut response = benefit_response("pull");
            match alteration {
                0 => response["action"] = json!("benefit-push"),
                1 => response["result"]["customerId"] = json!("other-customer"),
                2 => response["result"]["realCustomerDataAllowed"] = json!(true),
                3 => response["syntheticDataOnly"] = json!("true"),
                _ => response["result"] = json!({"accepted":true, "state":"queued"}),
            }
            let address = once_server(move |_| http_json(200, &response.to_string()));
            assert_eq!(
                post_bridge_rpc_to(
                    address,
                    "benefit-pull",
                    benefit_payload("pull"),
                    &"c".repeat(64)
                )
                .unwrap_err()["code"],
                "BENEFIT_RESPONSE_INVALID"
            );
        }
    }

    #[test]
    fn benefit_response_has_its_own_bound_and_ordinary_response_limit_stays_small() {
        let address = once_server(|_| {
            let mut response = benefit_response("pull");
            response["result"]["data"]["history"] =
                json!("x".repeat(crate::benefit_native::RESPONSE_MAX_BYTES));
            http_json(200, &response.to_string())
        });
        assert_eq!(
            post_bridge_rpc_to(
                address,
                "benefit-pull",
                benefit_payload("pull"),
                &"d".repeat(64)
            )
            .unwrap_err()["code"],
            "BENEFIT_RESPONSE_TOO_LARGE"
        );
        let address = once_server(|_| {
            http_json(
                200,
                &json!({"ok":true,"result":{"history":"x".repeat(MAX_BRIDGE_RESPONSE_BYTES)}})
                    .to_string(),
            )
        });
        assert_eq!(
            post_bridge_rpc_to(address, "status", json!({}), &"d".repeat(64)).unwrap_err()["code"],
            "DESKTOP_BRIDGE_RESPONSE_TOO_LARGE"
        );
    }

    #[test]
    fn website_document_base64_fits_its_own_response_bound() {
        let length = ((8 * 1024 * 1024 + 2) / 3) * 4;
        let address = once_server(move |_| http_json(200,
            &json!({"ok":true,"result":{"schema":"BC-WEBSITE-ADMINISTRATION-1","action":"document","document":{"base64":"A".repeat(length)}}}).to_string()));
        let payload = json!({"request":{"action":"directory.websiteAdministration","request":{"action":"document"}}});
        let result = post_bridge_rpc_to(address, "business-exchange", payload.clone(), &"d".repeat(64)).unwrap();
        assert_eq!(result["document"]["base64"].as_str().unwrap().len(), length);
        assert_eq!(bridge_read_timeout("business-exchange", &payload), CENTRAL_WORK_READ_TIMEOUT);
        assert!(is_remote_bridge_request("business-exchange", &payload));
        let address = once_server(move |_| http_json(200,
            &json!({"ok":true,"result":{"history":"A".repeat(length)}}).to_string()));
        let ordinary = json!({"request":{"action":"directory.websiteAdministration","request":{"action":"members"}}});
        assert_eq!(post_bridge_rpc_to(address,"business-exchange",ordinary,&"d".repeat(64)).unwrap_err()["code"],"DESKTOP_BRIDGE_RESPONSE_TOO_LARGE");
    }

    #[test]
    fn website_administration_errors_preserve_recovery_meaning_without_private_payload() {
        for code in ["HQ_WEBSITE_ADMIN_INPUT_INVALID", "HQ_WEBSITE_ADMIN_RESPONSE_INVALID", "HQ_WEBSITE_ADMIN_FORBIDDEN",
            "HQ_WEBSITE_ADMIN_SITE_LOGIN_REQUIRED", "HQ_WEBSITE_ADMIN_CONFIGURATION_REQUIRED",
            "HQ_WEBSITE_ADMIN_UNCONFIRMED", "HQ_WEBSITE_ADMIN_IN_PROGRESS", "HQ_WEBSITE_ADMIN_CONFLICT"] {
            let result = parse_bridge_response(&http_json(409,&json!({"ok":false,"errorCode":code,"message":"private-document-detail"}).to_string())).unwrap_err();
            assert_eq!(result["code"],code);assert!(!result.to_string().contains("private-document-detail"));
        }
        let unknown = parse_bridge_response(&http_json(409,r#"{"ok":false,"errorCode":"HQ_WEBSITE_ADMIN_PRIVATE_DETAIL","message":"private-document-detail"}"#)).unwrap_err();
        assert_eq!(unknown["code"],"DESKTOP_BRIDGE_REQUEST_FAILED");
    }

    #[test]
    fn benefit_errors_are_allowlisted_and_never_return_private_payload() {
        for (raw, expected) in [
            ("BENEFIT_SESSION_CHANGED", "BENEFIT_SESSION_CHANGED"),
            ("BENEFIT_CUSTOMER_NOT_READY", "BENEFIT_CUSTOMER_NOT_READY"),
            ("PRIVATE_LEDGER_DETAIL", "DESKTOP_BRIDGE_REQUEST_FAILED"),
        ] {
            let address = once_server(move |_| {
                http_json(409, &json!({"ok":false,"errorCode":raw,"message":"private benefit history","customer":"do-not-return"}).to_string())
            });
            let error = post_bridge_rpc_to(
                address,
                "benefit-pull",
                benefit_payload("pull"),
                &"e".repeat(64),
            )
            .unwrap_err();
            assert_eq!(error["code"], expected);
            assert!(!error.to_string().contains("private benefit history"));
            assert!(!error.to_string().contains("do-not-return"));
        }
    }

    #[test]
    fn device_request_rpc_uses_loopback_auth_and_preserves_accepted_not_completed() {
        validate_bridge_action("device-sync-status").unwrap();
        let address = once_server(|request| {
            let text = String::from_utf8_lossy(&request);
            assert!(text.contains("X-BC-Desktop-Token:"));
            let body: Value = serde_json::from_str(text.split("\r\n\r\n").nth(1).unwrap()).unwrap();
            assert_eq!(body["action"], "device-sync-request");
            assert_eq!(body["payload"]["deviceId"], "dev_fixture");
            assert!(body["payload"].get("authGrant").is_none());
            http_json(
                200,
                r#"{"ok":true,"result":{"accepted":true,"request":{"requestId":"SYNCREQ-fixture","state":"queued"}}}"#,
            )
        });
        let result = post_bridge_rpc_to(
            address,
            "device-sync-request",
            json!({"deviceId":"dev_fixture","idempotencyKey":"request-123"}),
            "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
        )
        .unwrap();
        assert_eq!(result["accepted"], true);
        assert_eq!(result["request"]["state"], "queued");
        assert!(result.get("pcAcknowledged").is_none());
    }

    #[test]
    fn bridge_request_uses_secret_header_and_not_body() {
        let token = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        let address = once_server(move |request| {
            let text = String::from_utf8_lossy(&request);
            assert!(text.contains("X-BC-Desktop-Token: 0123456789abcdef"));
            let body = text.split("\r\n\r\n").nth(1).unwrap_or_default();
            assert!(!body.contains(token));
            assert!(body.contains(r#""action":"status""#));
            http_json(
                200,
                r#"{"ok":true,"result":{"platform":"windows","paired":true}}"#,
            )
        });
        let result = post_bridge_rpc_to(address, "status", json!({}), token)
            .expect("bridge status should succeed");
        assert_eq!(result["platform"], "windows");
        assert_eq!(result["paired"], true);
    }

    #[test]
    fn wrong_bridge_auth_is_returned_as_allowlisted_error() {
        let address = once_server(|request| {
            let text = String::from_utf8_lossy(&request);
            assert!(text.contains("X-BC-Desktop-Token:"));
            http_json(
                401,
                r#"{"ok":false,"errorCode":"DESKTOP_BRIDGE_AUTH_FAILED"}"#,
            )
        });
        let error = post_bridge_rpc_to(
            address,
            "status",
            json!({}),
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        )
        .unwrap_err();
        assert_eq!(error["code"], "DESKTOP_BRIDGE_AUTH_FAILED");
        assert_eq!(error["managedByDesktopApp"], true);
    }

    #[test]
    fn all_five_lan_approval_actions_round_trip_exact_payload_and_secret_header() {
        let token = "1212121212121212121212121212121212121212121212121212121212121212";
        for (action, expected_payload) in [
            ("lan-approval-start", json!({})),
            ("lan-approval-status", json!({})),
            (
                "lan-approval-approve",
                json!({
                    "sessionId": "lan_fixture",
                    "transcriptHash": "a".repeat(64),
                    "matches": true
                }),
            ),
            (
                "lan-approval-reject",
                json!({
                    "sessionId": "lan_fixture",
                    "transcriptHash": "a".repeat(64)
                }),
            ),
            ("lan-approval-cancel", json!({"sessionId": "lan_fixture"})),
        ] {
            let expected_action = action.to_string();
            let server_action = expected_action.clone();
            let server_payload = expected_payload.clone();
            let address = once_server(move |request| {
                let text = String::from_utf8_lossy(&request);
                assert!(text.contains(&format!("X-BC-Desktop-Token: {token}")));
                let body: Value = serde_json::from_str(
                    text.split("\r\n\r\n")
                        .nth(1)
                        .expect("private bridge request body"),
                )
                .expect("valid private bridge JSON");
                assert_eq!(body["contractVersion"], 1);
                assert_eq!(body["action"], server_action);
                assert_eq!(body["payload"], server_payload);
                assert_eq!(body["syntheticDataOnly"], true);
                assert_eq!(body["realCustomerDataAllowed"], false);
                http_json(
                    200,
                    &json!({
                        "ok": true,
                        "result": {"state": "accepted", "action": server_action}
                    })
                    .to_string(),
                )
            });
            let result = post_bridge_rpc_to(address, action, expected_payload, token)
                .expect("each exact LAN approval action must reach the private loopback bridge");
            assert_eq!(result["state"], "accepted");
            assert_eq!(result["action"], expected_action);
        }
    }

    #[test]
    fn lan_approval_manager_auth_and_session_errors_survive_rpc_but_unknown_is_sanitized() {
        let token = "3434343434343434343434343434343434343434343434343434343434343434";
        for (code, status) in [
            ("LAN_APPROVAL_MANAGER_INVALID", 401),
            ("AUTH_REQUIRED", 401),
            ("LAN_APPROVAL_IDENTITY_MISMATCH", 409),
        ] {
            let response_code = code.to_string();
            let address = once_server(move |_| {
                http_json(
                    status,
                    &json!({
                        "ok": false,
                        "errorCode": response_code,
                        "message": "private manager detail",
                        "sessionSecret": "must-not-leak"
                    })
                    .to_string(),
                )
            });
            let error = post_bridge_rpc_to(
                address,
                "lan-approval-status",
                json!({"sessionId":"lan_fixture"}),
                token,
            )
            .expect_err("known LAN/auth/session error must remain an error");
            assert_eq!(error["code"], code);
            assert_eq!(error["status"], status);
            assert!(!error.to_string().contains("private manager detail"));
            assert!(!error.to_string().contains("must-not-leak"));
        }

        let address = once_server(|_| {
            http_json(
                409,
                r#"{"ok":false,"errorCode":"LAN_APPROVAL_PRIVATE_UNKNOWN","message":"secret"}"#,
            )
        });
        let error = post_bridge_rpc_to(
            address,
            "lan-approval-status",
            json!({"sessionId":"lan_fixture"}),
            token,
        )
        .expect_err("unknown server errors must stay sanitized");
        assert_eq!(error["code"], "DESKTOP_BRIDGE_REQUEST_FAILED");
        assert!(!error.to_string().contains("PRIVATE_UNKNOWN"));
        assert!(!error.to_string().contains("secret"));
    }

    #[test]
    fn every_known_server_lan_error_code_is_allowlisted_exactly() {
        for code in [
            "LAN_APPROVAL_NOT_OPEN",
            "LAN_APPROVAL_WINDOW_ACTIVE",
            "LAN_APPROVAL_RATE_LIMITED",
            "LAN_APPROVAL_INVALID_REQUEST",
            "LAN_APPROVAL_EXPIRED",
            "LAN_APPROVAL_CANCELLED",
            "LAN_APPROVAL_REJECTED",
            "LAN_APPROVAL_MANAGER_INVALID",
            "LAN_APPROVAL_ORDER_INVALID",
            "LAN_APPROVAL_REPLAY",
            "LAN_APPROVAL_IDENTITY_MISMATCH",
            "LAN_APPROVAL_ENDPOINT_MISMATCH",
            "LAN_APPROVAL_SIGNATURE_INVALID",
            "LAN_APPROVAL_COMMITMENT_MISMATCH",
            "LAN_APPROVAL_TRANSCRIPT_MISMATCH",
            "LAN_APPROVAL_ISSUANCE_FAILED",
            "LAN_APPROVAL_UNAVAILABLE",
        ] {
            assert_eq!(allowlisted_error_code(code), Some(code));
        }
        assert_eq!(allowlisted_error_code("LAN_APPROVAL_PRIVATE_UNKNOWN"), None);
    }

    #[test]
    fn daily_close_batch_fallback_codes_survive_without_exposing_private_details() {
        for code in ["HQ_CLOSE_BATCH_UNSUPPORTED", "HQ_CLOSE_BATCH_TOO_LARGE"] {
            let error = public_bridge_error(json!({"ok": false, "errorCode": code,
                "message": "private-path", "token": "private-token"}), 409);
            assert_eq!(error["code"], code);
            assert_eq!(error["message"], code);
            assert_eq!(error["status"], 409);
            assert!(!error.to_string().contains("private-path"));
            assert!(!error.to_string().contains("private-token"));
        }
        assert_eq!(allowlisted_error_code("HQ_CLOSE_BATCH_PRIVATE_UNKNOWN"), None);
        let unknown = public_bridge_error(json!({"errorCode": "HQ_CLOSE_BATCH_PRIVATE_UNKNOWN"}), 500);
        assert_eq!(unknown["code"], "DESKTOP_BRIDGE_REQUEST_FAILED");
    }

    #[test]
    fn pc_enrollment_errors_keep_recovery_codes_but_strip_private_details() {
        for code in ["HQ_PC_INVITATION_EXPIRED", "HQ_PC_INVITATION_CHANGED", "HQ_PC_ENROLLMENT_RESPONSE_CHANGED",
            "HQ_PC_ENROLLMENT_LOCAL_INVALID", "HQ_PC_ENROLLMENT_LOCAL_CHANGED", "HQ_EMPLOYEE_BACKUP_PRIVATE_PARENT_REQUIRED"] {
            let error = public_bridge_error(json!({"ok": false, "errorCode": code,
                "message": "private-path", "key": "private-key"}), 409);
            assert_eq!(error["code"], code);
            assert_eq!(error["message"], code);
            assert!(!error.to_string().contains("private-path"));
            assert!(!error.to_string().contains("private-key"));
        }
        assert_eq!(allowlisted_error_code("HQ_PC_PRIVATE_UNKNOWN"), None);
        assert_eq!(allowlisted_error_code("HQ_EMPLOYEE_BACKUP_PRIVATE_UNKNOWN"), None);
    }

    #[test]
    fn toss_connection_public_errors_preserve_exact_codes_without_private_details() {
        for code in [
            "HQ_SIGNED_PC_ROUTE_UNAVAILABLE",
            "TOSS_CONNECTION_REQUEST_INVALID", "TOSS_CONNECTION_FORBIDDEN", "TOSS_CONNECTION_CHANGED",
            "TOSS_CONNECTION_BUSY", "TOSS_CONNECTION_EXPIRED", "TOSS_CONNECTION_PROOF_NOT_FOUND",
            "TOSS_CONNECTION_PROOF_AMBIGUOUS", "TOSS_CONNECTION_PROOF_VISIBILITY_UNCONFIRMED",
            "TOSS_CONNECTION_ALREADY_CLAIMED", "TOSS_CONNECTION_ALREADY_CONNECTED",
            "TOSS_CONNECTION_MERCHANT_REPLACEMENT_REQUIRED", "TOSS_CONNECTION_CONFIGURATION_REQUIRED",
            "TOSS_CONNECTION_PROVIDER_FAILED", "TOSS_CONNECTION_RATE_LIMITED", "TOSS_CONNECTION_LIMIT_EXCEEDED",
            "TOSS_CONNECTION_TIMEOUT", "TOSS_CONNECTION_STORAGE_INVALID", "TOSS_CONNECTION_OPERATION_REUSED",
            "TOSS_CONNECTION_RESPONSE_INVALID", "TOSS_CONNECTION_INSTALLATION_CHANGED",
        ] {
            let error = public_bridge_error(json!({"ok":false,"errorCode":code,
                "message":"private-path","url":"https://private.invalid","key":"private-key","token":"private-token"}), 409);
            assert_eq!(error["code"], code);
            assert_eq!(error["message"], code);
            for private in ["private-path", "private.invalid", "private-key", "private-token"] {
                assert!(!error.to_string().contains(private));
            }
        }
        for code in ["TOSS_CONNECTION_PRIVATE_UNKNOWN", "TOSS_CONNECTION_PROVIDER_FAILED_SUFFIX",
            "PREFIX_TOSS_CONNECTION_CHANGED", "HQ_SIGNED_PC_PRIVATE_UNKNOWN"] {
            assert_eq!(allowlisted_error_code(code), None);
            let error = public_bridge_error(json!({"errorCode":code,"message":"private-detail"}), 500);
            assert_eq!(error["code"], "DESKTOP_BRIDGE_REQUEST_FAILED");
            assert!(!error.to_string().contains("private-detail"));
        }
    }

    #[test]
    fn prepared_connection_errors_preserve_recovery_codes_without_private_details() {
        for code in [
            "HQ_CONNECTION_RESTART_REQUIRED", "HQ_PREPARED_CONNECTION_UNAVAILABLE", "HQ_PREPARED_CONNECTION_INVALID",
            "HQ_PREPARED_CONNECTION_CHANGED", "HQ_PREPARED_CONNECTION_MISMATCH",
            "HQ_SIGNED_PC_RESPONSE_UNCONFIRMED", "HQ_SIGNED_PC_REQUEST_CANCELLED", "HQ_SIGNED_PC_RESPONSE_INVALID",
            "HQ_FIRST_CONNECTION_WINDOWS_USER_MISMATCH", "HQ_FIRST_CONNECTION_UNPROTECT_FAILED",
        ] {
            let error = public_bridge_error(json!({"ok": false, "errorCode": code, "password": "private-password", "message": "private-path"}), 409);
            assert_eq!(error["code"], code);
            assert!(!error.to_string().contains("private-password"));
            assert!(!error.to_string().contains("private-path"));
        }
        assert_eq!(allowlisted_error_code("HQ_PREPARED_CONNECTION_PRIVATE_UNKNOWN"), None);
        assert_eq!(allowlisted_error_code("HQ_SIGNED_PC_PRIVATE_UNKNOWN"), None);
        assert_eq!(allowlisted_error_code("HQ_FIRST_CONNECTION_PRIVATE_UNKNOWN"), None);
    }

    #[test]
    fn backup_read_errors_preserve_only_reviewed_codes() {
        for code in ["HQ_EMPLOYEE_BACKUP_REMOTE_UNCONFIRMED", "HQ_EMPLOYEE_BACKUP_REMOTE_BUSY", "HQ_EMPLOYEE_BACKUP_LOCK_BUSY"] {
            let error = public_bridge_error(json!({"ok": false, "code": code,
                "message": "private-path", "token": "private-token", "records": ["private-record"]}), 503);
            assert_eq!(error["code"], code);
            assert_eq!(error["message"], code);
            for private in ["private-path", "private-token", "private-record"] {
                assert!(!error.to_string().contains(private));
            }
        }
        let unknown = public_bridge_error(json!({"code": "HQ_EMPLOYEE_BACKUP_PRIVATE_UNKNOWN", "message": "private-path"}), 500);
        assert_eq!(unknown["code"], "DESKTOP_BRIDGE_REQUEST_FAILED");
        assert!(!unknown.to_string().contains("private-path"));
    }

    #[test]
    fn directory_authority_errors_survive_without_private_details() {
        for code in [
            "HQ_AUTHORITY_PC_REQUIRED", "HQ_AUTHORITY_LINK_REQUIRED", "HQ_AUTHORITY_DESTINATION_CHANGED",
            "HQ_AUTHORITY_REVIEW_CHANGED", "HQ_AUTHORITY_STALE", "HQ_AUTHORITY_LOCAL_STAFF_MISSING",
            "HQ_AUTHORITY_REASSIGNMENT_REQUIRED", "HQ_AUTHORITY_LAST_MANAGER_REQUIRED", "HQ_AUTHORITY_MANAGED_STAFF",
            "HQ_AUTHORITY_SNAPSHOT_INVALID", "HQ_AUTHORITY_ACCOUNT_MISSING", "HQ_SOURCE_DEVICE_CHANGED",
            "HQ_SOURCE_AUTHORITY_CHANGED", "HQ_SOURCE_REGISTRY_REQUIRED",
        ] {
            let error = public_bridge_error(json!({"ok": false, "errorCode": code, "staff": "private-staff", "message": "private-details"}), 409);
            assert_eq!(error["code"], code);
            assert!(!error.to_string().contains("private-staff"));
            assert!(!error.to_string().contains("private-details"));
        }
        assert_eq!(allowlisted_error_code("HQ_AUTHORITY_PRIVATE_UNKNOWN"), None);
    }

    #[test]
    fn pin_recovery_errors_survive_public_bridge_mapping_without_private_details() {
        for code in [
            "PIN_RECOVERY_INVALID", "PIN_RECOVERY_CHANGED", "PIN_RECOVERY_EXPIRED",
            "PIN_RECOVERY_FORBIDDEN", "PIN_RECOVERY_PC_REQUIRED", "PIN_RECOVERY_USED",
            "PIN_RECOVERY_UNAVAILABLE",
            "HQ_PIN_RECOVERY_FORBIDDEN", "HQ_RECOVERY_EMAIL_DELIVERY_FAILED",
            "HQ_PIN_RECOVERY_LINK_REQUIRED", "HQ_PIN_RECOVERY_UNAVAILABLE", "HQ_PIN_RECOVERY_CONNECTION_REQUIRED",
            "HQ_ADMIN_IDENTITY_BINDING_REQUIRED", "HQ_ADMIN_IDENTITY_LOCAL_LOGIN_REQUIRED",
            "HQ_ADMIN_IDENTITY_CONFIGURATION_REQUIRED", "HQ_ADMIN_IDENTITY_UNAVAILABLE", "HQ_ADMIN_IDENTITY_BUSY",
            "HQ_ADMIN_IDENTITY_BINDING_CHANGED", "HQ_ADMIN_IDENTITY_TARGET_CHANGED", "HQ_ADMIN_IDENTITY_PC_REQUIRED",
            "HQ_ADMIN_IDENTITY_LINK_REQUIRED", "HQ_ADMIN_IDENTITY_RECOVERY_UNAVAILABLE",
            "HQ_ADMIN_IDENTITY_RECOVERY_CONFIGURATION_REQUIRED", "HQ_ADMIN_IDENTITY_EXPIRED",
            "HQ_ADMIN_CREDENTIAL_UNAVAILABLE", "HQ_ADMIN_CREDENTIAL_BINDING_CHANGED",
            "HQ_RECOVERY_EMAIL_DAILY_LIMIT", "HQ_RECOVERY_EMAIL_MONTHLY_LIMIT",
            "HQ_RECOVERY_EMAIL_CODE_INVALID", "HQ_RECOVERY_EMAIL_RESPONSE_INVALID",
        ] {
            let error = public_bridge_error(json!({"ok": false, "errorCode": code, "token": "private-token", "message": "private-details"}), 400);
            assert_eq!(error["code"], code);
            assert!(!error.to_string().contains("private-token"));
            assert!(!error.to_string().contains("private-details"));
        }
        assert_eq!(allowlisted_error_code("PIN_RECOVERY_PRIVATE_UNKNOWN"), None);
        for code in ["HQ_PIN_RECOVERY_PRIVATE_UNKNOWN", "HQ_RECOVERY_EMAIL_PRIVATE_UNKNOWN",
            "HQ_ADMIN_IDENTITY_PRIVATE_UNKNOWN", "HQ_ADMIN_CREDENTIAL_PRIVATE_UNKNOWN"] {
            assert_eq!(allowlisted_error_code(code), None);
            let error = public_bridge_error(json!({"ok": false, "errorCode": code, "token": "private-token", "message": "private-details"}), 400);
            assert_eq!(error["code"], "DESKTOP_BRIDGE_REQUEST_FAILED");
            assert_eq!(error["message"], "DESKTOP_BRIDGE_REQUEST_FAILED");
            assert!(!error.to_string().contains(code));
            assert!(!error.to_string().contains("private-token"));
            assert!(!error.to_string().contains("private-details"));
        }
    }

    #[test]
    fn work_entitlement_errors_survive_http_and_rpc_wrappers_without_private_details() {
        for code in [
            "HQ_STORE_WORK_ENTITLEMENT_REQUIRED", "HQ_STORE_BUSINESS_VERIFICATION_REQUIRED",
            "HQ_STORE_WORK_ENTITLEMENT_DENIED", "HQ_STORE_WORK_ENTITLEMENT_FORBIDDEN", "HQ_SOURCE_AUTHORITY_CHANGED",
            "HQ_STORE_WORK_ENTITLEMENT_REVOKED", "HQ_STORE_WORK_ENTITLEMENT_SCOPE_CHANGED",
            "HQ_STORE_WORK_ENTITLEMENT_SIGNATURE_INVALID", "HQ_STORE_WORK_ENTITLEMENT_STALE",
            "HQ_STORE_WORK_ENTITLEMENT_TRUST_REQUIRED", "HQ_STORE_WORK_ENTITLEMENT_PROOF_EXPIRED",
            "HQ_STORE_WORK_ENTITLEMENT_CLOCK_UNCERTAIN", "HQ_STORE_WORK_ENTITLEMENT_ISSUER_REQUIRED",
            "HQ_STORE_WORK_ENTITLEMENT_ISSUER_INVALID", "HQ_STORE_WORK_ENTITLEMENT_INVALID",
            "HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE", "HQ_STORE_DEVICE_LIMIT_EXCEEDED", "HQ_STORE_DEVICE_LIMIT_REQUIRED",
        ] {
            for (status, code_key, public_status) in [(409, "errorCode", 409), (200, "code", 500)] {
                let mut body = json!({"ok":false,"message":"private-details","token":"private-token"});
                body[code_key] = json!(code);
                let response = http_json(status, &body.to_string());
                let error = parse_bridge_response(&response).unwrap_err();
                assert_eq!(error["code"], code);
                assert_eq!(error["message"], code);
                assert_eq!(error["status"], public_status);
                assert!(!error.to_string().contains("private-details"));
                assert!(!error.to_string().contains("private-token"));
            }
        }
    }

    #[test]
    fn unknown_work_entitlement_errors_remain_generic_through_bridge_response_parsing() {
        for code in [
            "HQ_STORE_WORK_ENTITLEMENT_PRIVATE_UNKNOWN",
            "prefix_HQ_STORE_WORK_ENTITLEMENT_SCOPE_CHANGED_suffix",
            "raw private server failure",
        ] {
            for (status, code_key) in [(409, "errorCode"), (200, "code")] {
                let mut body = json!({"ok":false,"message":"private-details","token":"private-token"});
                body[code_key] = json!(code);
                let response = http_json(status, &body.to_string());
                let error = parse_bridge_response(&response).unwrap_err();
                assert_eq!(error["code"], "DESKTOP_BRIDGE_REQUEST_FAILED");
                assert_eq!(error["message"], "DESKTOP_BRIDGE_REQUEST_FAILED");
                for private in [code, "private-details", "private-token"] {
                    assert!(!error.to_string().contains(private));
                }
            }
        }
    }

    #[test]
    fn auth_and_role_errors_survive_public_bridge_mapping() {
        let auth_error = public_bridge_error(json!({"ok":false,"errorCode":"AUTH_REQUIRED"}), 401);
        assert_eq!(auth_error["code"], "AUTH_REQUIRED");
        assert_eq!(auth_error["status"], 401);

        let role_error =
            public_bridge_error(json!({"ok":false,"errorCode":"ROLE_NOT_ALLOWED"}), 403);
        assert_eq!(role_error["code"], "ROLE_NOT_ALLOWED");
        assert_eq!(role_error["status"], 403);
        let entitlement_error = public_bridge_error(json!({"ok":false,
            "errorCode":"HQ_STORE_WORK_ENTITLEMENT_FORBIDDEN", "message":"private-details"}), 403);
        assert_eq!(entitlement_error["code"], "HQ_STORE_WORK_ENTITLEMENT_FORBIDDEN");
        assert!(!entitlement_error.to_string().contains("private-details"));
    }

    #[test]
    fn managed_access_recovery_errors_keep_exact_codes_without_private_file_content() {
        for code in [
            "ACCESS_FILE_SCOPE_MISMATCH", "ACCESS_FILE_CHANGED", "ACCESS_FILE_DISPOSED",
            "ACCESS_FILE_UNAVAILABLE", "ACCESS_FILE_MANAGER_REQUIRED", "ACCESS_FILE_BUSY",
        ] {
            let error = public_bridge_error(json!({"ok": false, "errorCode": code,
                "message": "PRIVATE-TXT-CONTENT", "path": "PRIVATE-MANAGED-PATH"}), 409);
            assert_eq!(error["code"], code);
            assert!(!error.to_string().contains("PRIVATE-TXT-CONTENT"));
            assert!(!error.to_string().contains("PRIVATE-MANAGED-PATH"));
            assert!(!bridge_error_is_restartable(&error));
        }
        assert_eq!(allowlisted_error_code("ACCESS_FILE_PRIVATE_UNKNOWN"), None);
    }

    #[test]
    fn hq_errors_survive_rpc_without_leaking_server_details() {
        for code in [
            "HQ_ALREADY_CONFIGURED",
            "HQ_BOOTSTRAP_CONFIRMATION_REQUIRED",
            "LAST_ACTIVE_HQ",
            "LAUNCH_TICKET_INVALID",
            "LAUNCH_TICKET_EXPIRED",
            "LAUNCH_TICKET_UNBOUND",
            "AUTH_CANCELLED",
        ] {
            let body = json!({"ok":false,"errorCode":code,"message":"private server detail","pin":"123456"}).to_string();
            let address = once_server(move |_| http_json(409, &body));
            let error = post_bridge_rpc_to(
                address,
                "manage-staff",
                json!({}),
                "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            )
            .unwrap_err();
            assert_eq!(error["code"], code);
            assert!(!error.to_string().contains("123456"));
            assert!(!error.to_string().contains("private server detail"));
        }
    }

    #[test]
    fn bridge_request_size_matches_hub_contract() {
        assert_eq!(MAX_BRIDGE_REQUEST_BYTES, 1_048_576);
        assert_eq!(MAX_BRIDGE_RESPONSE_BYTES, 1_048_576);

        let error = post_bridge_rpc_to(
            SocketAddr::from(([127, 0, 0, 1], 9)),
            "sync-push",
            json!({ "blob": "x".repeat(MAX_BRIDGE_REQUEST_BYTES) }),
            "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
        )
        .unwrap_err();
        assert_eq!(error["code"], "DESKTOP_BRIDGE_REQUEST_TOO_LARGE");
    }

    #[test]
    fn malformed_bridge_response_is_sanitized() {
        let address =
            once_server(|_| b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n\r\nsecret".to_vec());
        let error = post_bridge_rpc_to(
            address,
            "status",
            json!({}),
            "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        )
        .unwrap_err();
        assert_eq!(error["code"], "DESKTOP_BRIDGE_INVALID_RESPONSE");
        assert!(!error["message"]
            .as_str()
            .unwrap_or_default()
            .contains("secret"));
    }

    #[test]
    fn oversized_bridge_response_is_rejected() {
        let address = once_server(|_| {
            let body = " ".repeat(MAX_BRIDGE_RESPONSE_BYTES + 1);
            format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            )
            .into_bytes()
        });
        let error = post_bridge_rpc_to(
            address,
            "status",
            json!({}),
            "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
        )
        .unwrap_err();
        assert_eq!(error["code"], "DESKTOP_BRIDGE_RESPONSE_TOO_LARGE");
    }

    #[test]
    fn work_entitlement_reaches_authenticated_bridge_with_original_request() {
        for action in ["store-work-entitlement-exchange", "store-work-entitlement-status"] {
            let payload = json!({"expected":{"realmId":"test-realm","storeId":"test-store","deviceId":"test-device","actorId":"test-actor","authorizationId":"test-grant","generation":3},"request":{"action":"issue","requestId":"test-request"}});
            let captured = payload.clone();
            let address = once_server(move |request| {
                let request = String::from_utf8(request).unwrap();
                assert!(request.starts_with("POST /desktop/v1/rpc HTTP/1.1\r\n"));
                assert!(request.contains("X-BC-Desktop-Token: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\r\n"));
                let envelope: Value = serde_json::from_str(request.split_once("\r\n\r\n").unwrap().1).unwrap();
                assert_eq!(envelope["action"], action);
                assert_eq!(envelope["payload"], captured);
                assert_eq!(envelope["syntheticDataOnly"], true);
                assert_eq!(envelope["realCustomerDataAllowed"], false);
                http_json(200, r#"{"ok":true,"result":{"fixture":"entitlement-response"}}"#)
            });
            let result = post_bridge_rpc_to(address, action, payload, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa").unwrap();
            assert_eq!(result, json!({"fixture":"entitlement-response"}));
        }
    }

    #[test]
    fn work_entitlement_issuance_does_not_serialize_or_restart_local_operations() {
        let payload = json!({"request":{"action":"issue"}});
        assert!(is_remote_bridge_request("store-work-entitlement-exchange", &payload));
        assert_eq!(bridge_read_timeout("store-work-entitlement-exchange", &payload), Duration::from_secs(185));
        for action in ["store-work-entitlement-status", "authenticate", "chart-live-exchange", "sync-push"] {
            assert!(!is_remote_bridge_request(action, &payload));
            assert_eq!(bridge_read_timeout(action, &payload), Duration::from_secs(5));
        }
    }

    #[test]
    fn unsupported_bridge_action_is_rejected_before_network() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).expect("test listener bind");
        listener
            .set_nonblocking(true)
            .expect("test listener nonblocking");
        let address = listener.local_addr().expect("test listener address");
        let error = post_bridge_rpc_to(
            address,
            "delete-all",
            json!({}),
            "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
        )
        .unwrap_err();
        assert_eq!(error["code"], "DESKTOP_BRIDGE_UNSUPPORTED_ACTION");
        assert!(matches!(
            listener.accept(),
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock
        ));
    }

    #[test]
    fn voice_rpc_uses_the_common_input_as_the_direct_private_bridge_payload() {
        validate_bridge_action("voice-list").unwrap();
        validate_bridge_action("voice-read-chunk").unwrap();
        let token = "abababababababababababababababababababababababababababababababab";
        let address = once_server(|request| {
            let text = String::from_utf8_lossy(&request);
            let body = text.split("\r\n\r\n").nth(1).unwrap_or_default();
            let envelope: Value = serde_json::from_str(body).expect("valid private bridge JSON");
            assert_eq!(envelope["action"], "voice-list");
            assert_eq!(envelope["payload"]["limit"], 25);
            assert_eq!(envelope["payload"]["scope"]["visitId"], "v1");
            assert!(envelope["payload"].get("input").is_none());
            assert_eq!(envelope["syntheticDataOnly"], true);
            http_json(
                200,
                r#"{"ok":true,"result":{"recordings":[],"segments":[]}}"#,
            )
        });
        let result = post_bridge_rpc_to(
            address,
            "voice-list",
            json!({ "scope": { "kind": "visit", "customerId": "c1", "visitId": "v1" }, "limit": 25 }),
            token,
        )
        .expect("voice-list RPC should succeed");
        assert_eq!(result["recordings"], json!([]));
    }
}
