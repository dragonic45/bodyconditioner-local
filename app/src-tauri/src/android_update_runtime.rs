use serde::Deserialize;
use serde_json::{json, Value};

const INVALID: &str = "ANDROID_RUNTIME_INFO_INVALID";
const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Package {
    package_id: String,
    version_name: String,
    version_code: u64,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NativeFormats {
    paired_hub_protocol: u64,
    sync_queue_document: u64,
    local_offline_auth: u64,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NativeInfo {
    schema: String,
    platform: String,
    package: Package,
    current_signer_sha256: Vec<String>,
    native_formats: NativeFormats,
}

// Bind the native observation to this executing Rust architecture and the
// current Tauri context asset. Neither value comes from renderer arguments.
pub(crate) fn bind(native: Value, architecture: &str, client: Option<&Value>) -> Result<Value, &'static str> {
    if architecture != "aarch64" { return Err("ANDROID_RUNTIME_ARCH_UNSUPPORTED"); }
    let info: NativeInfo = serde_json::from_value(native.clone()).map_err(|_| INVALID)?;
    let package = &info.package;
    if info.schema != "BC-ANDROID-RUNTIME-INFO-1" || info.platform != "android"
        || !matches!(package.package_id.as_str(), "kr.co.bodyconditioner.charting.demo" | "kr.co.bodyconditioner.charting.demo.debug" | "kr.co.bodyconditioner.charting.demo.local")
        || package.version_name.is_empty() || package.version_name.trim() != package.version_name || package.version_name.encode_utf16().count() > 160
        || package.version_name.chars().any(|c| c <= '\u{001f}' || c == '\u{007f}' || c == '\u{2028}' || c == '\u{2029}')
        || package.version_code == 0 || package.version_code > MAX_SAFE_INTEGER
        || info.current_signer_sha256.is_empty()
        || info.current_signer_sha256.iter().any(|h| h.len() != 64 || !h.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)))
        || info.current_signer_sha256.windows(2).any(|p| p[0] >= p[1])
        || [info.native_formats.paired_hub_protocol, info.native_formats.sync_queue_document, info.native_formats.local_offline_auth]
            .iter().any(|v| *v == 0 || *v > i32::MAX as u64) { return Err(INVALID); }
    let client = client.ok_or("ANDROID_RUNTIME_CLIENT_FORMATS_UNAVAILABLE")?;
    let formats = client.as_object().ok_or("ANDROID_RUNTIME_CLIENT_FORMATS_UNAVAILABLE")?;
    if formats.len() != 3 || ["clinicDatabase", "deviceSync", "customerWorkspace"].iter()
        .any(|key| !formats.get(*key).and_then(Value::as_u64).is_some_and(|v| v > 0 && v <= MAX_SAFE_INTEGER)) {
        return Err("ANDROID_RUNTIME_CLIENT_FORMATS_UNAVAILABLE");
    }
    let mut value = native;
    value["abi"] = json!("arm64-v8a");
    value["clientFormats"] = client.clone();
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn native() -> Value { json!({"schema":"BC-ANDROID-RUNTIME-INFO-1","platform":"android",
        "package":{"packageId":"kr.co.bodyconditioner.charting.demo.debug","versionName":"0.3.0","versionCode":4294968378u64},
        "currentSignerSha256":["a".repeat(64),"b".repeat(64)],"nativeFormats":{"pairedHubProtocol":1,"syncQueueDocument":1,"localOfflineAuth":1}}) }
    fn client() -> Value { json!({"clinicDatabase":14,"deviceSync":1,"customerWorkspace":1}) }
    #[test]
    fn current_native_facts_bind_to_actual_architecture_and_context_asset() {
        let result = bind(native(), "aarch64", Some(&client())).unwrap();
        assert_eq!(result["abi"], "arm64-v8a"); assert_eq!(result["clientFormats"], client());
        assert_eq!(result["package"]["versionCode"], 4294968378u64);
        assert_eq!(result.as_object().unwrap().len(), 7);
        assert_eq!(bind(native(), "x86_64", Some(&client())).unwrap_err(), "ANDROID_RUNTIME_ARCH_UNSUPPORTED");
        assert_eq!(bind(native(), "aarch64", None).unwrap_err(), "ANDROID_RUNTIME_CLIENT_FORMATS_UNAVAILABLE");
    }
    #[test]
    fn version_labels_preserve_the_existing_utf16_string_contract() {
        for label in ["0.3".to_owned(), "2026.10 RC1".to_owned(), "판".repeat(160), "🟦".repeat(80)] {
            let mut value = native(); value["package"]["versionName"] = json!(label);
            assert_eq!(bind(value, "aarch64", Some(&client())).unwrap()["package"]["versionName"], json!(label));
        }
        for label in ["".to_owned(), " 0.3".to_owned(), "0.3\n".to_owned(), "판".repeat(161), "🟦".repeat(81)] {
            let mut value = native(); value["package"]["versionName"] = json!(label);
            assert_eq!(bind(value, "aarch64", Some(&client())).unwrap_err(), INVALID);
        }
    }
    #[test]
    fn invalid_or_forged_observations_cannot_supply_abi_formats_or_signers() {
        let mut changes = Vec::new();
        let mut v = native(); v["abi"] = json!("arm64-v8a"); changes.push(v);
        let mut v = native(); v["currentSignerSha256"] = json!([]); changes.push(v);
        let mut v = native(); v["currentSignerSha256"] = json!(["b".repeat(64), "a".repeat(64)]); changes.push(v);
        let mut v = native(); v["nativeFormats"]["localOfflineAuth"] = json!(0); changes.push(v);
        let mut v = native(); v["package"]["versionCode"] = json!(MAX_SAFE_INTEGER + 1); changes.push(v);
        let mut v = native(); v["package"]["packageId"] = json!("foreign.package"); changes.push(v);
        for v in changes { assert_eq!(bind(v, "aarch64", Some(&client())).unwrap_err(), INVALID); }
        let mut invalid_client = client(); invalid_client["extra"] = json!(1);
        assert_eq!(bind(native(), "aarch64", Some(&invalid_client)).unwrap_err(), "ANDROID_RUNTIME_CLIENT_FORMATS_UNAVAILABLE");
    }
}
