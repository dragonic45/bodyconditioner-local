use serde_json::{json, Value};

pub(crate) const REQUEST_MAX_BYTES: usize = 6 * 1024 * 1024;
pub(crate) const RESPONSE_MAX_BYTES: usize = 10 * 1024 * 1024;

fn invalid(code: &str) -> Value {
    json!({"code": code, "message": code, "syntheticDataOnly": true, "realCustomerDataAllowed": false})
}
fn exact(value: &Value, keys: &[&str]) -> bool {
    value
        .as_object()
        .is_some_and(|v| v.len() == keys.len() && keys.iter().all(|k| v.contains_key(*k)))
}
fn id(value: &Value) -> bool {
    value
        .as_str()
        .is_some_and(|v| !v.is_empty() && v.trim() == v && v.encode_utf16().count() <= 2048)
}
fn safe_integer(value: &Value, maximum: u64) -> bool {
    value
        .as_f64()
        .is_some_and(|n| n.is_finite() && n >= 0.0 && n.fract() == 0.0 && n <= maximum as f64)
}

pub(crate) fn bridge_action(action: &str) -> Option<&'static str> {
    match action {
        "snapshot" => Some("benefit-snapshot"),
        "sources" => Some("benefit-sources"),
        "adopt" => Some("benefit-adopt"),
        "push" => Some("benefit-push"),
        "pull" => Some("benefit-pull"),
        "resolve" => Some("benefit-resolve"),
        _ => None,
    }
}

// Shape, bounded request and captured UI-session intent only. Authority and
// exact originals remain validated by the signed service / native session.
pub(crate) fn validate_input(input: &Value) -> Result<&'static str, Value> {
    let fail = || invalid("INVALID_BENEFIT_REQUEST");
    if !exact(input, &["action", "request", "expected"]) {
        return Err(fail());
    }
    let action = input["action"].as_str().ok_or_else(fail)?;
    let bridge = bridge_action(action).ok_or_else(fail)?;
    let binding = &input["expected"];
    let ids = [
        "realmId",
        "storeId",
        "deviceId",
        "actorId",
        "authorizationId",
    ];
    if !exact(
        binding,
        &[
            "realmId",
            "storeId",
            "deviceId",
            "actorId",
            "authorizationId",
            "generation",
        ],
    ) || !ids.iter().all(|key| id(&binding[*key]))
        || !safe_integer(&binding["generation"], 9_007_199_254_740_991)
    {
        return Err(fail());
    }
    let request = &input["request"];
    let keys: &[&str] = match action {
        "push" => &["customerId", "transaction"],
        "snapshot" => &["customerId", "source"],
        "adopt" => &["customerId", "review"],
        "resolve" => &["customerId", "transaction", "resolution"],
        _ => &["customerId", "after", "limit"],
    };
    if !exact(request, keys) || !id(&request["customerId"]) {
        return Err(fail());
    }
    if matches!(action, "pull" | "sources") {
        if !safe_integer(&request["after"], 9_007_199_254_740_991)
            || !safe_integer(&request["limit"], 50)
            || request["limit"].as_f64() == Some(0.0)
        {
            return Err(fail());
        }
    } else if !request[keys[1]].is_object() {
        return Err(fail());
    }
    if action == "resolve" && !request["resolution"].is_object() {
        return Err(fail());
    }
    if serde_json::to_vec(input).map_err(|_| fail())?.len() > REQUEST_MAX_BYTES {
        return Err(invalid("BENEFIT_REQUEST_TOO_LARGE"));
    }
    Ok(bridge)
}

pub(crate) fn validate_response(result: &Value, payload: &Value) -> Result<(), Value> {
    let mut keys = vec![
            "ok",
            "contractVersion",
            "realmId",
            "storeId",
            "customerId",
            "syntheticDataOnly",
            "realCustomerDataAllowed",
            "data",
        ];
    if result.get("cleanupReceipts").is_some() {
        keys.push("cleanupReceipts");
        let receipts = result["cleanupReceipts"].as_array()
            .ok_or_else(|| invalid("BENEFIT_RESPONSE_INVALID"))?;
        if receipts.is_empty() || receipts.iter().any(|receipt| !receipt.is_object()
            || receipt["storeId"] != payload["expected"]["storeId"]
            || receipt["customerId"] != payload["request"]["customerId"]
            || receipt["proof"]["realmId"] != payload["expected"]["realmId"]) {
            return Err(invalid("BENEFIT_RESPONSE_INVALID"));
        }
    }
    if !exact(result, &keys) || result["ok"] != true
        || !safe_integer(&result["contractVersion"], 1)
        || result["contractVersion"].as_f64() != Some(1.0)
        || result["syntheticDataOnly"] != true
        || result["realCustomerDataAllowed"] != false
        || result["realmId"] != payload["expected"]["realmId"]
        || result["storeId"] != payload["expected"]["storeId"]
        || result["customerId"] != payload["request"]["customerId"]
        || !result["data"].is_object()
    {
        return Err(invalid("BENEFIT_RESPONSE_INVALID"));
    }
    if serde_json::to_vec(result)
        .map_err(|_| invalid("BENEFIT_RESPONSE_INVALID"))?
        .len()
        > RESPONSE_MAX_BYTES
    {
        return Err(invalid("BENEFIT_RESPONSE_TOO_LARGE"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn input() -> Value {
        json!({"action":"pull", "request":{"customerId":"synthetic-customer", "after":0, "limit":20},
            "expected":{"realmId":"realm", "storeId":"store", "deviceId":"device", "actorId":"staff", "authorizationId":"grant", "generation":2}})
    }
    #[test]
    fn optional_cleanup_evidence_keeps_the_exact_customer_scope() {
        let payload = input();
        let mut response = json!({"ok":true,"contractVersion":1,"realmId":"realm","storeId":"store",
            "customerId":"synthetic-customer","syntheticDataOnly":true,"realCustomerDataAllowed":false,"data":{}});
        assert!(validate_response(&response, &payload).is_ok());
        response["cleanupReceipts"] = json!([{"storeId":"store","customerId":"synthetic-customer","proof":{"realmId":"realm"}}]);
        assert!(validate_response(&response, &payload).is_ok());
        for field in ["storeId", "customerId"] {
            let mut invalid = response.clone();
            invalid["cleanupReceipts"][0][field] = json!("other");
            assert!(validate_response(&invalid, &payload).is_err());
        }
        let mut invalid = response.clone();
        invalid["cleanupReceipts"][0]["proof"]["realmId"] = json!("other");
        assert!(validate_response(&invalid, &payload).is_err());
        for malformed in [json!([]), json!({}), Value::Null] {
            response["cleanupReceipts"] = malformed;
            assert!(validate_response(&response, &payload).is_err());
        }
    }
    #[test]
    fn accepts_only_fixed_benefit_actions_and_exact_scope() {
        assert_eq!(validate_input(&input()).unwrap(), "benefit-pull");
        for field in [
            "realmId",
            "deviceId",
            "storeId",
            "actorId",
            "authorizationId",
            "generation",
        ] {
            let mut v = input();
            v["expected"].as_object_mut().unwrap().remove(field);
            assert!(validate_input(&v).is_err());
        }
        for name in ["status", "../sync/v1/push", "benefit-push", "unpair"] {
            let mut v = input();
            v["action"] = json!(name);
            assert!(validate_input(&v).is_err());
        }
        let mut v = input();
        v["request"]["requestActorId"] = json!("forged");
        assert!(validate_input(&v).is_err());
    }
    #[test]
    fn bounds_numbers_and_utf8_payload_without_coercion() {
        let mut semantic_integer = input();
        semantic_integer["request"]["after"] = json!(1.0);
        semantic_integer["request"]["limit"] = json!(20.0);
        assert!(validate_input(&semantic_integer).is_ok());
        for value in [
            json!("1"),
            json!(-1),
            json!(1.5),
            json!(9_007_199_254_740_992_u64),
        ] {
            let mut v = input();
            v["request"]["after"] = value.clone();
            assert!(validate_input(&v).is_err());
            v = input();
            v["expected"]["generation"] = value;
            assert!(validate_input(&v).is_err());
        }
        for value in [json!(0), json!(51), json!("20")] {
            let mut v = input();
            v["request"]["limit"] = value;
            assert!(validate_input(&v).is_err());
        }
        let mut v = input();
        v["action"] = json!("snapshot");
        v["request"] = json!({"customerId":"synthetic-customer","source":{"note":"가".repeat(REQUEST_MAX_BYTES/3)}});
        assert_eq!(
            validate_input(&v).unwrap_err()["code"],
            "BENEFIT_REQUEST_TOO_LARGE"
        );
    }
    #[test]
    fn v2_original_and_binary64_are_not_rewritten() {
        let mut v = input();
        v["action"] = json!("push");
        v["request"] = json!({"customerId":"synthetic-customer","transaction":{"version":2,"automaticTransmissionAllowed":false,"delta":0.30000000000000004_f64,"note":"한글 🧾", "writeBases":[]}});
        let before = v.clone();
        assert_eq!(validate_input(&v).unwrap(), "benefit-push");
        assert_eq!(v, before);
    }
}
