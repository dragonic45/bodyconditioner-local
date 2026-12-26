use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

async fn portal_command(app: AppHandle, action: &'static str) -> Result<Value, Value> {
    if crate::desktop_channel::VALIDATION { return Err(portal_error("EDITION_ACTION_UNAVAILABLE")); }
    tauri::async_runtime::spawn_blocking(move || {
        let runtime = app.state::<crate::paired_fold_hub_runtime::PairedFoldHubRuntime>();
        crate::desktop_paired_hub::invoke_bridge(&runtime, action, json!({}))
            .map_err(public_portal_error)
    })
    .await
    .map_err(|_| portal_error("ANDROID_INSTALL_PORTAL_TASK_FAILED"))?
}

#[tauri::command]
pub async fn android_lan_install_portal_status(app: AppHandle) -> Result<Value, Value> {
    portal_command(app, "android-install-portal-status").await
}

#[tauri::command]
pub async fn android_lan_install_portal_open(app: AppHandle) -> Result<Value, Value> {
    portal_command(app, "android-install-portal-open").await
}

#[tauri::command]
pub async fn android_lan_install_portal_close(app: AppHandle) -> Result<Value, Value> {
    portal_command(app, "android-install-portal-close").await
}

// Open a fixed Windows page only after the operator clicks the help button.
// This command does not choose a network, change routing, or read credentials.
#[tauri::command]
pub fn android_install_open_pc_wifi_settings() -> Result<Value, Value> {
    let windows_dir = std::env::var_os("SystemRoot")
        .ok_or_else(|| portal_error("PC_WIFI_SETTINGS_UNAVAILABLE"))?;
    std::process::Command::new(std::path::PathBuf::from(windows_dir).join("explorer.exe"))
        .arg("ms-settings:network-wifi")
        .spawn()
        .map_err(|_| portal_error("PC_WIFI_SETTINGS_UNAVAILABLE"))?;
    Ok(json!({ "opened": true, "connected": false }))
}

fn public_portal_error(error: Value) -> Value {
    let code = error
        .get("code")
        .and_then(Value::as_str)
        .unwrap_or("ANDROID_INSTALL_PORTAL_FAILED");
    let message = match code {
        "AUTH_REQUIRED" => "PC 앱에서 실장·원장 계정으로 로그인해주세요.",
        "ROLE_NOT_ALLOWED" => "휴대폰 설치 링크는 실장·원장 권한에서만 만들 수 있습니다.",
        "ANDROID_PACKAGE_UNAVAILABLE" => "PC에 제공할 Android 설치 파일이 없습니다.",
        "ANDROID_INSTALL_PORTAL_START_FAILED" => {
            "휴대폰 설치 페이지를 열지 못했습니다. PC 방화벽과 매장 네트워크를 확인해주세요."
        }
        "ANDROID_INSTALL_PORTAL_UNAVAILABLE" => "휴대폰 설치 페이지를 사용할 수 없습니다.",
        "DESKTOP_BRIDGE_UNAVAILABLE" => "PC 허브가 준비되지 않았습니다. 잠시 후 다시 시도해주세요.",
        _ => "휴대폰 설치 링크를 만들지 못했습니다.",
    };
    json!({
        "code": code,
        "message": message,
        "syntheticDataOnly": true,
        "realCustomerDataAllowed": false
    })
}

fn portal_error(code: &str) -> Value {
    json!({
        "code": code,
        "message": "휴대폰 설치 링크 작업이 중단되었습니다.",
        "syntheticDataOnly": true,
        "realCustomerDataAllowed": false
    })
}
