//! Public store-work failures shared by the desktop bridge and Android boundary.
//! Only exact public codes are admitted; native envelopes carry no server details.
use serde_json::Value;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum WorkPublicError {
    Required,
    BusinessVerificationRequired,
    Denied,
    Forbidden,
    Revoked,
    ScopeChanged,
    SignatureInvalid,
    Stale,
    TrustRequired,
    ProofExpired,
    IssuerRequired,
    IssuerInvalid,
    Invalid,
    InvalidResponse,
    ClockUncertain,
    DeviceLimitExceeded,
    DeviceLimitRequired,
}

impl WorkPublicError {
    // Order is the existing Android rejection priority (authority change sits
    // between the first four and remaining codes in paired_hub).
    pub(crate) const ALL: &'static [Self] = &[
        Self::Required,
        Self::BusinessVerificationRequired,
        Self::Denied,
        Self::Forbidden,
        Self::Revoked,
        Self::ScopeChanged,
        Self::SignatureInvalid,
        Self::Stale,
        Self::TrustRequired,
        Self::ProofExpired,
        Self::IssuerRequired,
        Self::IssuerInvalid,
        Self::Invalid,
        Self::InvalidResponse,
        Self::ClockUncertain,
        Self::DeviceLimitExceeded,
        Self::DeviceLimitRequired,
    ];

    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::Required => "HQ_STORE_WORK_ENTITLEMENT_REQUIRED",
            Self::BusinessVerificationRequired => "HQ_STORE_BUSINESS_VERIFICATION_REQUIRED",
            Self::Denied => "HQ_STORE_WORK_ENTITLEMENT_DENIED",
            Self::Forbidden => "HQ_STORE_WORK_ENTITLEMENT_FORBIDDEN",
            Self::Revoked => "HQ_STORE_WORK_ENTITLEMENT_REVOKED",
            Self::ScopeChanged => "HQ_STORE_WORK_ENTITLEMENT_SCOPE_CHANGED",
            Self::SignatureInvalid => "HQ_STORE_WORK_ENTITLEMENT_SIGNATURE_INVALID",
            Self::Stale => "HQ_STORE_WORK_ENTITLEMENT_STALE",
            Self::TrustRequired => "HQ_STORE_WORK_ENTITLEMENT_TRUST_REQUIRED",
            Self::ProofExpired => "HQ_STORE_WORK_ENTITLEMENT_PROOF_EXPIRED",
            Self::IssuerRequired => "HQ_STORE_WORK_ENTITLEMENT_ISSUER_REQUIRED",
            Self::IssuerInvalid => "HQ_STORE_WORK_ENTITLEMENT_ISSUER_INVALID",
            Self::Invalid => "HQ_STORE_WORK_ENTITLEMENT_INVALID",
            Self::InvalidResponse => "HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE",
            Self::ClockUncertain => "HQ_STORE_WORK_ENTITLEMENT_CLOCK_UNCERTAIN",
            Self::DeviceLimitExceeded => "HQ_STORE_DEVICE_LIMIT_EXCEEDED",
            Self::DeviceLimitRequired => "HQ_STORE_DEVICE_LIMIT_REQUIRED",
        }
    }

    pub(crate) fn parse(code: &str) -> Option<Self> {
        Self::ALL.iter().copied().find(|error| error.as_str() == code)
    }
}

pub(crate) const NATIVE_PUBLIC_ERROR_KEY: &str = "__bcNativePublicError";

// None means an ordinary successful result. A reserved marker always means
// failure, including malformed/unknown versions, fields, family or code.
pub(crate) fn native_public_error(result: &Value) -> Option<Result<WorkPublicError, ()>> {
    let outer = result.as_object()?;
    let marker = outer.get(NATIVE_PUBLIC_ERROR_KEY)?;
    Some((|| {
        if outer.len() != 1 { return Err(()); }
        let marker = marker.as_object().ok_or(())?;
        if marker.len() != 3
            || marker.get("version").and_then(Value::as_u64) != Some(1)
            || marker.get("family").and_then(Value::as_str) != Some("store-work") {
            return Err(());
        }
        WorkPublicError::parse(marker.get("code").and_then(Value::as_str).ok_or(())?).ok_or(())
    })())
}

// Decode only the fixed chart-queue transport string, never an exception body.
// No stored queue schema, payload, state or retry decision changes are needed.
fn queued_work_http_error(code: &str) -> Option<String> {
    let encoded = code.strip_prefix("__bcNativeWorkHttpError:1:")?;
    if code.len() > 160 { return None; }
    let (status, candidate) = encoded.split_once(':')?;
    if status.len() != 3 || !status.bytes().all(|byte| byte.is_ascii_digit()) { return None; }
    let status: u16 = status.parse().ok()?;
    if !(100..=599).contains(&status) || (200..=299).contains(&status)
        || candidate.len() > 110
        || !candidate.bytes().all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit() || byte == b'_')
        || !(candidate.starts_with("HQ_STORE_WORK_ENTITLEMENT_") || candidate.starts_with("HQ_STORE_BUSINESS_VERIFICATION_")
            || candidate.starts_with("HQ_STORE_DEVICE_LIMIT_")) { return None; }
    Some(WorkPublicError::parse(candidate).map(|error| error.as_str().to_string())
        .unwrap_or_else(|| format!("HTTP_{status}")))
}

// Only these native command DTOs contain locally persisted queue errors. Do
// not walk results/customer envelopes: their bodies and hashes are immutable.
pub(crate) fn sanitize_queue_status_errors(command: &str, result: &mut Value) {
    let (status, fallback, business_queue) = match command {
        "syncQueueStatus" => (Some(result), "SYNC_PUSH_FAILED", false),
        "syncEnqueue" | "syncQueueRetry" => (result.get_mut("queueStatus"), "SYNC_PUSH_FAILED", false),
        "benefitQueue" => (Some(result), "BENEFIT_EXCHANGE_FAILED", true),
        "appointmentQueue" => (Some(result), "APPOINTMENT_EXCHANGE_FAILED", true),
        _ => return,
    };
    let Some(operations) = status.and_then(|status| status.get_mut("operations")).and_then(Value::as_array_mut) else { return; };
    for operation in operations {
        let Some(operation) = operation.as_object_mut() else { continue; };
        let auth_paused = operation.get("state").and_then(Value::as_str) == Some("awaiting_auth");
        let Some(error) = operation.get_mut("lastErrorCode") else { continue; };
        let Some(code) = error.as_str() else { continue; };
        if code.starts_with("__bcNativeWorkHttpError") {
            *error = Value::String(if business_queue { None } else { queued_work_http_error(code) }
                .unwrap_or_else(|| fallback.to_string()));
        } else if (code.contains("HQ_STORE_WORK_ENTITLEMENT_") || code.contains("HQ_STORE_BUSINESS_VERIFICATION_")
            || code.contains("HQ_STORE_DEVICE_LIMIT_")) && WorkPublicError::parse(code).is_none() {
            *error = Value::String(if auth_paused && business_queue { "AUTH_REQUIRED" } else { fallback }.to_string());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn work_public_codes_are_exact_and_finite() {
        assert_eq!(WorkPublicError::ALL.len(), 17);
        for error in WorkPublicError::ALL {
            let code = error.as_str();
            assert_eq!(WorkPublicError::parse(code), Some(*error));
            for invalid in [format!(" {code}"), code.to_lowercase(), format!("prefix_{code}_suffix"), format!("한{code}"), format!("{code} private token/path")] {
                assert_eq!(WorkPublicError::parse(&invalid), None);
            }
        }
        assert_eq!(WorkPublicError::parse("HQ_SOURCE_AUTHORITY_CHANGED"), None);
        assert_eq!(WorkPublicError::parse("HQ_STORE_WORK_ENTITLEMENT_UNKNOWN"), None);
    }

    #[test]
    fn queue_http_transport_keeps_known_work_and_unknown_http_fallback() {
        for code in WorkPublicError::ALL {
            assert_eq!(queued_work_http_error(&format!("__bcNativeWorkHttpError:1:409:{}", code.as_str())), Some(code.as_str().to_string()));
        }
        assert_eq!(queued_work_http_error("__bcNativeWorkHttpError:1:403:HQ_STORE_WORK_ENTITLEMENT_UNKNOWN"), Some("HTTP_403".into()));
        for invalid in ["__bcNativeWorkHttpError:2:409:HQ_STORE_WORK_ENTITLEMENT_REVOKED", "__bcNativeWorkHttpError:1:200:HQ_STORE_WORK_ENTITLEMENT_REVOKED",
            "__bcNativeWorkHttpError:1:409:AUTH_REQUIRED", "__bcNativeWorkHttpError:1:409:HQ_STORE_WORK_ENTITLEMENT_REVOKED:private token/path"] {
            assert_eq!(queued_work_http_error(invalid), None);
        }
    }

    #[test]
    fn queue_sanitization_is_limited_to_command_status_error_fields() {
        let known = "HQ_STORE_WORK_ENTITLEMENT_REVOKED";
        let unknown = "HQ_STORE_WORK_ENTITLEMENT_UNKNOWN";
        for (command, nested, fallback) in [("syncQueueStatus", false, "SYNC_PUSH_FAILED"),
            ("syncEnqueue", true, "SYNC_PUSH_FAILED"), ("syncQueueRetry", true, "SYNC_PUSH_FAILED"),
            ("benefitQueue", false, "BENEFIT_EXCHANGE_FAILED"), ("appointmentQueue", false, "APPOINTMENT_EXCHANGE_FAILED")] {
            let status = json!({"counts":{"awaiting_network":3},"operations":[
                {"state":"awaiting_network","lastErrorCode":known,"nextAttemptAt":2000},
                {"state":"awaiting_network","lastErrorCode":unknown,"nextAttemptAt":2000},
                {"state":"awaiting_auth","lastErrorCode":unknown,"nextAttemptAt":0},
                {"state":"queued","lastErrorCode":null}, {"state":"awaiting_auth","lastErrorCode":"AUTH_REQUIRED"}],
                "payload":{"lastErrorCode":unknown,"operations":[{"lastErrorCode":unknown}]}});
            let mut value = if nested { json!({"queueStatus":status,"lastErrorCode":unknown}) } else { status };
            let before = value.clone();
            sanitize_queue_status_errors(command, &mut value);
            let status = if nested { &value["queueStatus"] } else { &value };
            assert_eq!(status["operations"][0]["lastErrorCode"], known);
            assert_eq!(status["operations"][1]["lastErrorCode"], fallback);
            assert_eq!(status["operations"][2]["lastErrorCode"], if command == "benefitQueue" || command == "appointmentQueue" { "AUTH_REQUIRED" } else { fallback });
            assert_eq!(status["operations"][1]["state"], "awaiting_network");
            assert_eq!(status["operations"][1]["nextAttemptAt"], 2000);
            assert!(status["operations"][3]["lastErrorCode"].is_null());
            assert_eq!(status["operations"][4]["lastErrorCode"], "AUTH_REQUIRED");
            assert_eq!(status["payload"]["lastErrorCode"], unknown);
            assert_eq!(status["payload"]["operations"][0]["lastErrorCode"], unknown);
            let mut unrelated = before.clone();
            sanitize_queue_status_errors("syncPull", &mut unrelated);
            assert_eq!(unrelated, before);
        }
    }

    #[test]
    fn native_marker_is_strict_and_success_is_untouched() {
        assert_eq!(native_public_error(&json!({"ok":true})), None);
        let valid = json!({"__bcNativePublicError":{"version":1,"family":"store-work","code":"HQ_STORE_WORK_ENTITLEMENT_REVOKED"}});
        assert_eq!(native_public_error(&valid), Some(Ok(WorkPublicError::Revoked)));
        for invalid in [
            json!({"__bcNativePublicError":null}),
            json!({"__bcNativePublicError":{"version":2,"family":"store-work","code":"HQ_STORE_WORK_ENTITLEMENT_REVOKED"}}),
            json!({"__bcNativePublicError":{"version":1,"family":"other","code":"HQ_STORE_WORK_ENTITLEMENT_REVOKED"}}),
            json!({"__bcNativePublicError":{"version":1,"family":"store-work","code":"HQ_STORE_WORK_ENTITLEMENT_UNKNOWN"}}),
            json!({"__bcNativePublicError":{"version":1,"family":"store-work","code":"HQ_STORE_WORK_ENTITLEMENT_REVOKED","detail":"private token/path"}}),
            json!({"__bcNativePublicError":valid["__bcNativePublicError"],"detail":"private token/path"}),
        ] {
            assert_eq!(native_public_error(&invalid), Some(Err(())));
        }
    }
}
