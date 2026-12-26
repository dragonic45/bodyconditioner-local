use serde_json::{json, Value};

#[cfg(any(windows, test))]
fn validate_request(input: &Value) -> Result<(), Value> {
    let fields = input.as_object().ok_or_else(|| json!({"code":"HQ_ADMIN_IDENTITY_INPUT_INVALID"}))?;
    let action = input["action"].as_str().unwrap_or("");
    let allowed: &[&str] = match action {
        "status" | "begin" | "open-identity" | "verify" | "complete" | "resume" | "cancel" =>
            &["action", "purpose", "staffId", "requestId", "confirmed", "newPin"],
        "protected-login" => &["action", "staffId", "resumeExpiredOnly"],
        "email-enroll" => &["action", "staffId", "email"],
        "approved-credential-complete" => &["action", "requestId"],
        _ => return Err(json!({"code":"HQ_ADMIN_IDENTITY_INPUT_INVALID"})),
    };
    if fields.keys().any(|key| !allowed.contains(&key.as_str()))
        || input.get("resumeExpiredOnly").is_some_and(|value| value.as_bool() != Some(true))
        || input.get("newPin").is_some_and(|pin| pin.as_str().is_none_or(|p| p.len() != 6 || !p.bytes().all(|c| c.is_ascii_digit()))) {
        return Err(json!({"code":"HQ_ADMIN_IDENTITY_INPUT_INVALID"}));
    }
    Ok(())
}

#[cfg(any(windows, test))]
fn identity_open_url(value: &Value, port: u16) -> Result<String, Value> {
    let url = value["nativeOpenUrl"].as_str().unwrap_or("");
    let prefix = format!("http://127.0.0.1:{port}/desktop/v1/administrator-identity/verify?token=");
    let token = url.strip_prefix(&prefix).unwrap_or("");
    if port == 0 || token.len() != 43 || !token.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
        || value["state"] != "identity_pending" || value["identityOpened"] != true {
        return Err(json!({"code":"HQ_ADMIN_IDENTITY_BROWSER_INVALID"}));
    }
    Ok(url.to_owned())
}

#[tauri::command]
pub async fn hub_administrator_identity(app: tauri::AppHandle, window: tauri::WebviewWindow, input: Value) -> Result<Value, Value> {
    #[cfg(windows)]
    {
        use tauri::Manager;
        if window.label() != "main" { return Err(json!({"code":"HQ_ADMIN_IDENTITY_MAIN_REQUIRED"})); }
        validate_request(&input)?;
        tauri::async_runtime::spawn_blocking(move || {
            let runtime = app.state::<crate::paired_fold_hub_runtime::PairedFoldHubRuntime>();
            let open = input["action"] == "open-identity";
            let mut result = crate::desktop_paired_hub::invoke_bridge(&runtime, "administrator-identity", input)?;
            if open && result.get("nativeOpenUrl").is_some() {
                let url = identity_open_url(&result, runtime.bridge_port())?;
                use windows::core::{w, PCWSTR};
                use windows::Win32::Foundation::HWND;
                use windows::Win32::UI::Shell::ShellExecuteW;
                use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
                let wide: Vec<u16> = url.encode_utf16().chain(std::iter::once(0)).collect();
                let opened = unsafe { ShellExecuteW(Some(HWND(std::ptr::null_mut())), w!("open"), PCWSTR(wide.as_ptr()), PCWSTR::null(), PCWSTR::null(), SW_SHOWNORMAL) };
                if opened.0 as isize <= 32 { return Err(json!({"code":"HQ_ADMIN_IDENTITY_BROWSER_OPEN_FAILED"})); }
            }
            if let Some(fields) = result.as_object_mut() { fields.remove("nativeOpenUrl"); }
            Ok(result)
        }).await.map_err(|_| json!({"code":"HQ_ADMIN_IDENTITY_TASK_FAILED"}))?
    }
    #[cfg(not(windows))]
    { let _ = (app, window, input); Err(json!({"code":"PLATFORM_NOT_SUPPORTED"})) }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn identity_browser_and_input_stay_native_scoped() {
        let url = format!("http://127.0.0.1:43184/desktop/v1/administrator-identity/verify?token={}", "A".repeat(43));
        let value = json!({"state":"identity_pending","identityOpened":true,"nativeOpenUrl":url});
        assert_eq!(identity_open_url(&value, 43184).unwrap(), url);
        assert!(identity_open_url(&value, 43185).is_err());
        assert!(identity_open_url(&json!({"state":"identity_pending","identityOpened":true,"nativeOpenUrl":format!("{url}&next=evil")}),43184).is_err());
        assert!(validate_request(&json!({"action":"begin","purpose":"reset_local_pin","staffId":"STAFF","confirmed":true})).is_ok());
        assert!(validate_request(&json!({"action":"begin","accountId":"other"})).is_err());
        assert!(validate_request(&json!({"action":"complete","newPin":"12345a"})).is_err());
        assert!(validate_request(&json!({"action":"protected-login","staffId":"STAFF","resumeExpiredOnly":true})).is_ok());
        assert!(validate_request(&json!({"action":"protected-login","resumeExpiredOnly":false})).is_err());
        assert!(validate_request(&json!({"action":"protected-login","resumeExpiredOnly":"true"})).is_err());
        assert!(validate_request(&json!({"action":"begin","resumeExpiredOnly":true})).is_err());
    }
}
