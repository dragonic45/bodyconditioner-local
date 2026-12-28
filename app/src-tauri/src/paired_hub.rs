#[cfg(test)]
use serde_json::Map;
use serde_json::{json, Value};
#[cfg(windows)]
use tauri::AppHandle;
#[cfg(windows)]
use windows::Win32::Foundation::HWND;
#[cfg(windows)]
use windows::Win32::UI::Shell::ShellExecuteW;
#[cfg(windows)]
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
#[cfg(windows)]
use windows::core::{w, PCWSTR};
use tauri::{plugin::TauriPlugin, Manager, State};

const MAX_SYNC_PULL_LIMIT: u32 = 500;
const MAX_PAIRING_QR_CHARS: usize = 8_192;

pub struct PairedHubMobile {
    #[cfg(target_os = "android")]
    handle: tauri::plugin::PluginHandle<tauri::Wry>,
}

impl PairedHubMobile {
    #[cfg(target_os = "android")]
    fn new(handle: tauri::plugin::PluginHandle<tauri::Wry>) -> Self {
        Self { handle }
    }

    #[cfg(not(target_os = "android"))]
    fn unsupported() -> Self {
        Self {}
    }

    #[cfg(target_os = "android")]
    pub(crate) async fn open_field_visit_map(&self, url: &str) -> Result<Value, Value> {
        self.invoke("openFieldVisitMap", json!({"url":url})).await
    }

    // No hub, clinic, identity or credentials are used for public release checks.
    // The native plugin pins the application id, feed, signing key and destination.
    #[cfg(not(windows))]
    pub(crate) async fn local_update(&self, action: String, version: String) -> Result<Value, Value> {
        #[cfg(target_os = "android")]
        {
            let request = json!({"action":action,"version":version});
            self.handle.run_mobile_plugin_async("localReleaseUpdate", request).await
                .map_err(|error| {
                    let message = error.to_string();
                    let code = ["UPDATE_OFFLINE", "UPDATE_INVALID", "UPDATE_BUSY", "UPDATE_INSTALL_FAILED",
                                "UPDATE_DOWNLOAD_FAILED", "UPDATE_SPACE", "UPDATE_CHANGED"]
                        .into_iter().find(|c| message == *c || message == format!("[{c}] - {c}"))
                        .unwrap_or("UPDATE_INVALID");
                    json!({"code":code})
                })
        }
        #[cfg(not(target_os = "android"))]
        {
            let _ = (action, version);
            Err(json!({"code":"UPDATE_INVALID"}))
        }
    }

    // A synchronous SDK call blocks the WebView IPC thread for the entire
    // native/network wait, even when Kotlin uses a background executor.
    // Yield end-to-end so local UI/auth/storage remain usable while the PC is off.
    async fn invoke(&self, command: &str, payload: Value) -> Result<Value, Value> {
        #[cfg(target_os = "android")]
        {
            let result = self.handle
                .run_mobile_plugin_async(command, payload)
                .await
                .map_err(|error| native_plugin_error(&error.to_string()))?;
            native_command_result(command, result)
        }

        #[cfg(not(target_os = "android"))]
        {
            let _ = command;
            let _ = payload;
            Err(paired_error(
                "PLATFORM_NOT_SUPPORTED",
                "paired hub transport is only available on Android builds",
            ))
        }
    }
}

// Read-only installed metadata, independent of pairing, login and network.
#[tauri::command]
pub async fn app_build_info(
    app: tauri::AppHandle,
    state: State<'_, PairedHubMobile>,
) -> Result<Value, Value> {
    #[cfg(target_os = "android")]
    {
        let _ = app;
        state.invoke("appBuildInfo", json!({})).await
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = state;
        Ok(json!({ "platform": "windows", "version": app.package_info().version.to_string(), "channel": crate::desktop_channel::CHANNEL }))
    }
}

// Read-only executing-app facts. Payload cannot select a package, signer,
// architecture, DB or format value, and no update/install action is invoked.
#[tauri::command]
pub async fn android_update_runtime_info(app: tauri::AppHandle, state: State<'_, PairedHubMobile>) -> Result<Value, Value> {
    #[cfg(target_os = "android")]
    {
        if std::env::consts::ARCH != "aarch64" {
            return Err(paired_error("ANDROID_RUNTIME_ARCH_UNSUPPORTED", "Android 실행 형식을 확인할 수 없습니다."));
        }
        let formats = app.try_state::<crate::embedded_client_formats::EmbeddedClientFormats>()
            .and_then(|state| state.formats)
            .ok_or_else(|| paired_error("ANDROID_RUNTIME_CLIENT_FORMATS_UNAVAILABLE", "실행 앱의 자료 형식을 확인할 수 없습니다."))?;
        let client = serde_json::to_value(formats)
            .map_err(|_| paired_error("ANDROID_RUNTIME_CLIENT_FORMATS_UNAVAILABLE", "실행 앱의 자료 형식을 확인할 수 없습니다."))?;
        let native = state.invoke("androidUpdateRuntimeInfo", json!({})).await?;
        crate::android_update_runtime::bind(native, std::env::consts::ARCH, Some(&client))
            .map_err(|code| paired_error(code, "Android 실행 앱 정보를 확인할 수 없습니다."))
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, state);
        Err(paired_error("PLATFORM_NOT_SUPPORTED", "Android 앱에서만 확인할 수 있습니다."))
    }
}

pub fn init() -> TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new("pairedHub")
        .setup(|app, api| {
            #[cfg(not(target_os = "android"))]
            let _ = &api;

            #[cfg(target_os = "android")]
            {
                let handle = api.register_android_plugin(
                    "kr.co.bodyconditioner.charting.demo",
                    "PairedHubPlugin",
                )?;
                app.manage(PairedHubMobile::new(handle));
            }

            #[cfg(not(target_os = "android"))]
            {
                app.manage(PairedHubMobile::unsupported());
            }

            Ok(())
        })
        .build()
}

#[tauri::command]
pub async fn hub_pair(
    state: State<'_, PairedHubMobile>,
    pairing_offer: Option<String>,
    pairing_code: Option<String>,
    displayed_fingerprint: Option<String>,
    qr_payload: Option<String>,
    scan_qr: Option<bool>,
) -> Result<Value, Value> {
    state.invoke(
        "hubPair",
        pairing_payload(
            pairing_offer,
            pairing_code,
            displayed_fingerprint,
            qr_payload,
            scan_qr,
        )?,
    ).await
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn hub_reconnect(
    state: State<'_, PairedHubMobile>,
    allow_store_network_switch: Option<bool>,
) -> Result<Value, Value> {
    state.invoke(
        "hubReconnect",
        json!({ "allowStoreNetworkSwitch": allow_store_network_switch.unwrap_or(false) }),
    ).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn hub_reconnect(
    app: AppHandle,
    allow_store_network_switch: Option<bool>,
) -> Result<Value, Value> {
    let _ = allow_store_network_switch;
    invoke_windows_bridge(app, "status", json!({ "reconnect": true })).await
}

#[tauri::command]
pub async fn hub_refresh_profile_from_qr(
    state: State<'_, PairedHubMobile>,
    confirm_identity_recovery: Option<bool>,
) -> Result<Value, Value> {
    state.invoke(
        "hubRefreshProfileFromQr",
        json!({ "confirmIdentityRecovery": confirm_identity_recovery.unwrap_or(false) }),
    ).await
}

#[tauri::command]
pub async fn hub_pair_nearby(
    state: State<'_, PairedHubMobile>,
    reconnect: Option<bool>,
    allow_store_network_switch: Option<bool>,
) -> Result<Value, Value> {
    state.invoke(
        "hubPairNearby",
        json!({ "reconnect": reconnect.unwrap_or(false), "allowStoreNetworkSwitch": allow_store_network_switch.unwrap_or(false) }),
    ).await
}

fn validate_lan_approval_payload(payload: Option<Value>) -> Result<Value, Value> {
    let value = payload.unwrap_or_else(|| json!({}));
    if !value.is_object()
        || serde_json::to_vec(&value)
            .map(|bytes| bytes.len())
            .unwrap_or(usize::MAX)
            > 16_384
    {
        return Err(paired_error(
            "LAN_APPROVAL_INVALID_REQUEST",
            "LAN 승인 요청 형식이 올바르지 않습니다.",
        ));
    }
    Ok(value)
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn hub_lan_approval(
    state: State<'_, PairedHubMobile>,
    action: String,
    payload: Option<Value>,
) -> Result<Value, Value> {
    if !matches!(
        action.as_str(),
        "discover" | "begin" | "confirm" | "poll" | "cancel" | "complete"
    ) {
        return Err(paired_error(
            "LAN_APPROVAL_INVALID_ACTION",
            "지원하지 않는 LAN 승인 작업입니다.",
        ));
    }
    state.invoke(
        "hubLanApproval",
        json!({ "action": action, "payload": validate_lan_approval_payload(payload)? }),
    ).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn hub_lan_approval(
    app: AppHandle,
    action: String,
    payload: Option<Value>,
) -> Result<Value, Value> {
    let bridge_action = windows_lan_approval_action(&action)?;
    invoke_windows_bridge(app, bridge_action, validate_lan_approval_payload(payload)?).await
}

#[cfg(any(windows, test))]
fn windows_lan_approval_action(action: &str) -> Result<&'static str, Value> {
    Ok(match action {
        "lan-approval-start" => "lan-approval-start",
        "lan-approval-status" => "lan-approval-status",
        "lan-approval-approve" => "lan-approval-approve",
        "lan-approval-reject" => "lan-approval-reject",
        "lan-approval-cancel" => "lan-approval-cancel",
        _ => {
            return Err(paired_error(
                "LAN_APPROVAL_INVALID_ACTION",
                "지원하지 않는 LAN 승인 작업입니다.",
            ));
        }
    })
}

#[tauri::command]
pub async fn hub_open_permission_settings(state: State<'_, PairedHubMobile>) -> Result<Value, Value> {
    state.invoke("hubOpenPermissionSettings", json!({})).await
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn hub_observe_selected_app_update_result(app: tauri::AppHandle, state: State<'_, PairedHubMobile>, selected_trial: Value) -> Result<Value, Value> {
    validate_trial_observation(&app, &state, Some(&selected_trial)).await?;
    state.invoke("hubObserveSelectedAppUpdateResult", json!({ "selectedTrial": selected_trial })).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn hub_observe_selected_app_update_result(selected_trial: Value) -> Result<Value, Value> {
    let _ = selected_trial;
    Err(paired_error("PLATFORM_NOT_SUPPORTED", "Android 앱에서만 확인할 수 있습니다."))
}

#[cfg(not(windows))]
async fn validate_trial_observation(app: &tauri::AppHandle, state: &State<'_, PairedHubMobile>, selected: Option<&Value>) -> Result<(), Value> {
    let Some(selected) = selected else { return Ok(()); };
    #[cfg(target_os = "android")]
    {
        let formats = app.try_state::<crate::embedded_client_formats::EmbeddedClientFormats>()
            .and_then(|value| value.formats)
            .ok_or_else(|| paired_error("ANDROID_RUNTIME_CLIENT_FORMATS_UNAVAILABLE", "실행 앱의 자료 형식을 확인할 수 없습니다."))?;
        let client = serde_json::to_value(formats).map_err(|_| paired_error("ANDROID_RUNTIME_INFO_INVALID", "자료 형식을 확인해주세요."))?;
        let native = state.invoke("androidUpdateRuntimeInfo", json!({})).await?;
        let current = crate::android_update_runtime::bind(native, std::env::consts::ARCH, Some(&client))
            .map_err(|code| paired_error(code, "실행 앱 정보를 다시 확인해주세요."))?;
        let observed = &selected["observation"];
        if observed["schema"] != "BC-ANDROID-UPDATE-OBSERVATION-1" || observed["native"] != current
            || observed["rendererFormats"] != client || observed["openedClinicDatabaseVersion"].as_u64() != Some(formats.clinic_database) {
            return Err(paired_error("ANDROID_RUNTIME_CONTEXT_CHANGED", "현재 앱과 열린 자료 형식을 다시 확인해주세요."));
        }
        if let Some(database) = selected.get("databaseObservation") {
            if !database.as_object().is_some_and(|value| value.len() == 2 && value.contains_key("name") && value.contains_key("version"))
                || !database["name"].as_str().is_some_and(|value| !value.is_empty() && value.len() <= 255)
                || database["version"] != observed["openedClinicDatabaseVersion"] {
                return Err(paired_error("ANDROID_INSTALL_STORAGE_CHANGED", "현재 열린 자료 위치를 다시 확인해주세요."));
            }
        }
        Ok(())
    }
    #[cfg(not(target_os = "android"))]
    { let _ = (app, state, selected); Err(paired_error("PLATFORM_NOT_SUPPORTED", "Android 앱에서만 이용할 수 있습니다.")) }
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn hub_check_app_update(app: tauri::AppHandle, selected_trial: Option<Value>, state: State<'_, PairedHubMobile>) -> Result<Value, Value> {
    validate_trial_observation(&app, &state, selected_trial.as_ref()).await?;
    state.invoke("hubCheckAppUpdate", json!({ "selectedTrial": selected_trial })).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn hub_check_app_update(selected_trial: Option<Value>) -> Result<Value, Value> {
    let _ = selected_trial;
    Err(paired_error(
        "PLATFORM_NOT_SUPPORTED",
        "Android self update is only available on Android builds",
    ))
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn hub_download_app_update(
    app: tauri::AppHandle,
    state: State<'_, PairedHubMobile>,
    selected_trial: Option<Value>,
    package_id: String,
    version_code: Option<u64>,
) -> Result<Value, Value> {
    require_non_empty("packageId", &package_id)?;
    validate_trial_observation(&app, &state, selected_trial.as_ref()).await?;
    state.invoke(
        "hubDownloadAppUpdate",
        json!({
            "packageId": package_id,
            "versionCode": version_code,
            "selectedTrial": selected_trial
        }),
    ).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn hub_download_app_update(
    selected_trial: Option<Value>,
    package_id: String,
    version_code: Option<u64>,
) -> Result<Value, Value> {
    let _ = selected_trial;
    let _ = package_id;
    let _ = version_code;
    Err(paired_error(
        "PLATFORM_NOT_SUPPORTED",
        "Android self update is only available on Android builds",
    ))
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn hub_install_app_update(
    app: tauri::AppHandle,
    state: State<'_, PairedHubMobile>,
    selected_trial: Option<Value>,
    package_id: String,
    version_code: Option<u64>,
) -> Result<Value, Value> {
    require_non_empty("packageId", &package_id)?;
    validate_trial_observation(&app, &state, selected_trial.as_ref()).await?;
    state.invoke(
        "hubInstallAppUpdate",
        json!({
            "packageId": package_id,
            "versionCode": version_code,
            "selectedTrial": selected_trial
        }),
    ).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn hub_install_app_update(
    selected_trial: Option<Value>,
    package_id: String,
    version_code: Option<u64>,
) -> Result<Value, Value> {
    let _ = selected_trial;
    let _ = package_id;
    let _ = version_code;
    Err(paired_error(
        "PLATFORM_NOT_SUPPORTED",
        "Android self update is only available on Android builds",
    ))
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn hub_open_update_settings(state: State<'_, PairedHubMobile>) -> Result<Value, Value> {
    state.invoke("hubOpenUpdateSettings", json!({})).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn hub_open_update_settings() -> Result<Value, Value> {
    Err(paired_error(
        "PLATFORM_NOT_SUPPORTED",
        "Android self update is only available on Android builds",
    ))
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn hub_authenticate(
    state: State<'_, PairedHubMobile>,
    staff_id: String,
    pin: String,
) -> Result<Value, Value> {
    require_non_empty("staffId", &staff_id)?;
    require_pin(&pin)?;

    state.invoke(
        "hubAuthenticate",
        json!({
            "staffId": staff_id,
            "pin": pin
        }),
    ).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn hub_authenticate(
    app: AppHandle,
    staff_id: String,
    pin: String,
    central_session_hours: Option<f64>,
) -> Result<Value, Value> {
    require_non_empty("staffId", &staff_id)?;
    require_pin(&pin)?;

    invoke_windows_bridge(
        app,
        "authenticate",
        json!({
            "staffId": staff_id,
            "pin": pin,
            "centralSessionHours": central_session_hours.unwrap_or(8.0)
        }),
    )
    .await
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn hub_authenticate_account(login_name: String, pin: String) -> Result<Value, Value> {
    require_non_empty("loginName", &login_name)?;
    require_pin(&pin)?;
    Err(paired_error("PLATFORM_NOT_SUPPORTED", "Central account login requires the registered PC"))
}

#[cfg(windows)]
#[tauri::command]
pub async fn hub_authenticate_account(app: AppHandle, login_name: String, pin: String, central_session_hours: Option<f64>) -> Result<Value, Value> {
    require_non_empty("loginName", &login_name)?;
    if login_name.len() > 120 || login_name.trim() != login_name {
        return Err(paired_error("HQ_MASTER_LOGIN_INVALID", "Check the account ID"));
    }
    require_pin(&pin)?;
    invoke_windows_bridge(app, "authenticate-account", json!({"loginName": login_name, "pin": pin, "centralSessionHours": central_session_hours.unwrap_or(8.0)})).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn hub_email_login(app: AppHandle, input: Value) -> Result<Value, Value> {
    invoke_windows_bridge(app, "email-login", input).await
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn hub_email_login(state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    state.invoke("hubEmailLogin", json!({"input": input})).await
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn hub_social_login(state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    state.invoke("hubSocialLogin", json!({"input": input})).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn hub_social_login() -> Result<Value, Value> {
    Err(paired_error("PLATFORM_NOT_SUPPORTED", "Use the existing desktop social login entry"))
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn hub_local_authenticate(
    state: State<'_, PairedHubMobile>,
    staff_id: String,
    pin: String,
) -> Result<Value, Value> {
    require_non_empty("staffId", &staff_id)?;
    require_pin(&pin)?;
    state.invoke(
        "hubLocalAuthenticate",
        json!({
            "staffId": staff_id,
            "pin": pin
        }),
    ).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn hub_local_authenticate(staff_id: String, pin: String) -> Result<Value, Value> {
    require_non_empty("staffId", &staff_id)?;
    require_pin(&pin)?;
    Err(paired_error(
        "PLATFORM_NOT_SUPPORTED",
        "Device-local PIN authentication is only available on Android builds",
    ))
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn hub_status(state: State<'_, PairedHubMobile>) -> Result<Value, Value> {
    state.invoke("hubStatus", json!({})).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn hub_status(app: AppHandle) -> Result<Value, Value> {
    invoke_windows_bridge(app, "status", json!({})).await
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn hub_staff_directory(state: State<'_, PairedHubMobile>) -> Result<Value, Value> {
    state.invoke("hubStaffDirectory", json!({})).await
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn hub_local_staff_directory(state: State<'_, PairedHubMobile>) -> Result<Value, Value> {
    state.invoke("hubLocalStaffDirectory", json!({})).await
}

#[cfg(windows)]
#[tauri::command]
pub fn hub_local_staff_directory() -> Result<Value, Value> {
    Err(paired_error(
        "PLATFORM_NOT_SUPPORTED",
        "Device-local staff credentials are only available on Android builds",
    ))
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn hub_edit_session(state: State<'_, PairedHubMobile>, request: Value) -> Result<Value, Value> {
    validate_edit_session_request(&request)?;
    state.invoke("hubEditSession", json!({ "request": request })).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn hub_edit_session(app: AppHandle, request: Value) -> Result<Value, Value> {
    validate_edit_session_request(&request)?;
    invoke_windows_bridge(app, "edit-session", json!({ "request": request })).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn hub_staff_directory(app: AppHandle) -> Result<Value, Value> {
    invoke_windows_bridge(app, "staff-directory", json!({})).await
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn hub_manage_staff(state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    validate_manage_staff_input(&input)?;
    state.invoke("hubManageStaff", json!({ "input": input })).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn hub_manage_staff(app: AppHandle, input: Value) -> Result<Value, Value> {
    validate_desktop_manage_staff_input(&input)?;
    invoke_windows_bridge(app, "manage-staff", input).await
}

#[cfg(not(windows))]
#[tauri::command]
pub fn hub_device_sync(input: Value) -> Result<Value, Value> {
    let _ = input;
    Err(paired_error(
        "PLATFORM_NOT_SUPPORTED",
        "Device requests are managed on the PC",
    ))
}

#[cfg(windows)]
#[tauri::command]
pub async fn hub_device_sync(app: AppHandle, input: Value) -> Result<Value, Value> {
    let command = validate_device_sync_input(&input)?;
    let mut payload = input;
    payload.as_object_mut().unwrap().remove("action");
    invoke_windows_bridge(app, command, payload).await
}

fn validate_device_sync_input(input: &Value) -> Result<&'static str, Value> {
    let invalid = || paired_error("INVALID_REQUEST", "Invalid device sync request");
    let object = input.as_object().ok_or_else(invalid)?;
    if object
        .keys()
        .any(|key| !matches!(key.as_str(), "action" | "deviceId" | "idempotencyKey"))
    {
        return Err(invalid());
    }
    let valid_id = |key: &str, min: usize, max: usize| {
        input.get(key).and_then(Value::as_str).is_some_and(|value| {
            value.len() >= min
                && value.len() <= max
                && value
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"-._~".contains(&c))
        })
    };
    match input.get("action").and_then(Value::as_str) {
        Some("status")
            if !object.contains_key("idempotencyKey")
                && (!object.contains_key("deviceId") || valid_id("deviceId", 1, 160)) =>
        {
            Ok("device-sync-status")
        }
        Some("request") if valid_id("deviceId", 1, 160) && valid_id("idempotencyKey", 8, 128) => {
            Ok("device-sync-request")
        }
        _ => Err(invalid()),
    }
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn hub_emergency(state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    validate_emergency_input(&input, false)?;
    state.invoke("hubEmergency", input).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn hub_emergency(app: AppHandle, input: Value) -> Result<Value, Value> {
    validate_emergency_input(&input, true)?;
    invoke_windows_bridge(app, "emergency-manage", input).await
}

fn validate_emergency_input(input: &Value, desktop: bool) -> Result<(), Value> {
    let action = input.get("action").and_then(Value::as_str).unwrap_or("");
    let allowed = if desktop {
        matches!(action, "status" | "designate" | "revoke")
    } else {
        matches!(
            action,
            "status"
                | "prepare-approver"
                | "create-request"
                | "share-request"
                | "import-request"
                | "approve-request"
                | "share-approval"
                | "import-approval"
                | "apply-approval"
                | "cancel-request"
        )
    };
    // Files and secrets remain native-owned; this IPC accepts only short form fields.
    if !allowed || !input.is_object() || input.to_string().len() > 4096 {
        return Err(paired_error(
            "INVALID_ARGUMENT",
            "invalid emergency preparation action",
        ));
    }
    Ok(())
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn hub_logout(
    state: State<'_, PairedHubMobile>,
    reason: Option<String>,
) -> Result<Value, Value> {
    let reason = match reason.as_deref() {
        Some("idle_lock") => "idle_lock",
        _ => "explicit_logout",
    };
    state.invoke("hubLogout", json!({ "reason": reason })).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn hub_logout(app: AppHandle, reason: Option<String>) -> Result<Value, Value> {
    let reason = match reason.as_deref() {
        Some("idle_lock") => "idle_lock",
        _ => "explicit_logout",
    };
    invoke_windows_bridge(app, "logout", json!({ "reason": reason })).await
}

fn validate_workroom_operations(operations: &[Value]) -> Result<(), Value> {
    let required = [
        "operationId",
        "deviceId",
        "storeName",
        "entityId",
        "operation",
        "baseRevision",
        "clientRevision",
        "author",
        "authoredAt",
        "payloadHash",
        "payload",
    ];
    if operations.is_empty()
        || operations.len() > 100
        || serde_json::to_vec(operations)
            .map(|bytes| bytes.len() > 1024 * 1024)
            .unwrap_or(true)
        || operations.iter().any(|operation| {
            let Some(object) = operation.as_object() else {
                return true;
            };
            required.iter().any(|field| !object.contains_key(*field))
        })
    {
        return Err(paired_error(
            "WORKROOM_INVALID_INPUT",
            "Invalid workroom operation batch",
        ));
    }
    Ok(())
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn workroom_push(state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    let operations = input
        .get("operations")
        .and_then(Value::as_array)
        .ok_or_else(|| {
            paired_error("WORKROOM_INVALID_INPUT", "Invalid workroom operation batch")
        })?;
    validate_workroom_operations(&operations)?;
    state.invoke("workroomPush", json!({ "input": input })).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn workroom_push(app: AppHandle, input: Value) -> Result<Value, Value> {
    let operations = input
        .get("operations")
        .and_then(Value::as_array)
        .ok_or_else(|| {
            paired_error("WORKROOM_INVALID_INPUT", "Invalid workroom operation batch")
        })?;
    validate_workroom_operations(&operations)?;
    invoke_windows_bridge(app, "workroom-push", input).await
}

fn validate_workroom_pull_input(input: &Value) -> Result<(), Value> {
    let after_server_seq = input
        .get("afterServerSeq")
        .and_then(Value::as_u64)
        .ok_or_else(|| paired_error("WORKROOM_INVALID_INPUT", "Invalid workroom pull cursor"))?;
    let high_watermark_server_seq = input.get("highWatermarkServerSeq").and_then(Value::as_u64);
    let limit = input.get("limit").and_then(Value::as_u64).unwrap_or(100);
    if high_watermark_server_seq.is_some_and(|high| high < after_server_seq) {
        return Err(paired_error(
            "WORKROOM_INVALID_INPUT",
            "Invalid workroom pull cursor",
        ));
    }
    if !(1..=200).contains(&limit) {
        return Err(paired_error(
            "WORKROOM_INVALID_INPUT",
            "Invalid workroom pull limit",
        ));
    }
    Ok(())
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn workroom_pull(state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    validate_workroom_pull_input(&input)?;
    state.invoke("workroomPull", json!({ "input": input })).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn workroom_pull(app: AppHandle, input: Value) -> Result<Value, Value> {
    validate_workroom_pull_input(&input)?;
    invoke_windows_bridge(app, "workroom-pull", input).await
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn sync_push(
    state: State<'_, PairedHubMobile>,
    operations: Vec<Value>,
    last_pulled_server_seq: Option<u64>,
    sync_request_id: Option<String>,
) -> Result<Value, Value> {
    if operations.len() > 100 {
        return Err(paired_error(
            "TOO_MANY_OPERATIONS",
            "sync_push accepts at most 100 operations",
        ));
    }
    for operation in &operations {
        validate_synthetic_sync_operation(operation)?;
    }
    state.invoke(
        "syncPush",
        attach_sync_request_id(
            sync_push_payload(operations, last_pulled_server_seq),
            sync_request_id,
        )?,
    ).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn sync_push(
    app: AppHandle,
    operations: Vec<Value>,
    last_pulled_server_seq: Option<u64>,
    sync_request_id: Option<String>,
) -> Result<Value, Value> {
    if operations.len() > 100 {
        return Err(paired_error(
            "TOO_MANY_OPERATIONS",
            "sync_push accepts at most 100 operations",
        ));
    }
    for operation in &operations {
        validate_synthetic_sync_operation(operation)?;
    }
    invoke_windows_bridge(
        app,
        "sync-push",
        attach_sync_request_id(
            sync_push_payload(operations, last_pulled_server_seq),
            sync_request_id,
        )?,
    )
    .await
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn hub_benefit_exchange(
    state: State<'_, PairedHubMobile>,
    input: Value,
) -> Result<Value, Value> {
    crate::benefit_native::validate_input(&input)?;
    state.invoke("benefitExchange", input).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn hub_benefit_exchange(app: AppHandle, input: Value) -> Result<Value, Value> {
    let action = crate::benefit_native::validate_input(&input)?;
    invoke_windows_bridge(
        app,
        action,
        json!({"request": input["request"], "expected": input["expected"]}),
    )
    .await
}

// Native queue acceptance is not a hub acknowledgement. Enforce the same
// immutable/synthetic operation contract as immediate upload before staging.
#[tauri::command]
pub async fn hub_benefit_enqueue(state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    crate::benefit_native::validate_input(&input)?;
    state.invoke("benefitEnqueue", input).await
}

#[tauri::command]
pub async fn hub_benefit_queue(state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    if !matches!(input["action"].as_str(), Some("status" | "results" | "acknowledge" | "retry")) {
        return Err(paired_error("INVALID_BENEFIT_REQUEST", "Unknown benefit queue action"));
    }
    state.invoke("benefitQueue", input).await
}

#[tauri::command]
pub async fn hub_appointment_widget(state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    if !matches!(input["action"].as_str(), Some("publish" | "consumeNavigation")) {
        return Err(paired_error("INVALID_REQUEST", "Unknown widget action"));
    }
    state.invoke("appointmentWidget", input).await
}

#[tauri::command]
pub async fn hub_privacy(state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    if !matches!(input["action"].as_str(), Some("status" | "uiReady" | "publish" | "startEmergency" | "endEmergency"))
        || input.to_string().len() > 320_000 {
        return Err(paired_error("INVALID_REQUEST", "Invalid privacy action"));
    }
    #[cfg(target_os = "android")]
    { state.invoke("hubPrivacy", input).await }
    #[cfg(not(target_os = "android"))]
    { let _ = state; Ok(json!({"available":false,"protected":false,"mode":"not_applicable"})) }
}

#[cfg(windows)]
#[tauri::command]
pub async fn hub_staff_private(app: AppHandle, input: Value) -> Result<Value, Value> {
    if crate::desktop_channel::PUBLIC || crate::desktop_channel::VALIDATION || input.to_string().len() > 256 {
        return Err(paired_error("STAFF_PRIVATE_UNAVAILABLE", "Private staff access unavailable"));
    }
    let mut access = invoke_windows_bridge(app, "staff-private-access", input).await?;
    if let Some(body) = access.as_object_mut() {
        body.insert("transport".into(), crate::desktop_private_tunnel::observe());
    }
    Ok(access)
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn hub_staff_private(state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    let fields = input.as_object();
    let valid = match input["action"].as_str() {
        Some("status" | "check" | "clear") => fields.is_some_and(|o| o.len() == 1),
        Some("save") => fields.is_some_and(|o| o.len() == 2)
            && input["address"].as_str().is_some_and(|value| value.len() <= 32),
        _ => false,
    };
    if !valid { return Err(paired_error("INVALID_REQUEST", "Invalid private staff access action")); }
    state.invoke("hubStaffPrivate", input).await
}

fn validate_appointment_input(input: &Value) -> Result<(), Value> {
    let valid = input.as_object().map(|o| o.len() == 2 && o.contains_key("expected") && o.contains_key("request")).unwrap_or(false)
        && input["expected"].is_object() && input["request"]["storeId"].as_str().is_some()
        && input["request"]["cursor"].as_u64().is_some()
        && input["request"]["operations"].as_array().map(|a| a.len() <= 100).unwrap_or(false)
        && input.to_string().len() <= 1024 * 1024;
    if valid { Ok(()) } else { Err(paired_error("INVALID_APPOINTMENT_REQUEST", "Invalid appointment request")) }
}

#[tauri::command]
pub async fn hub_appointment_enqueue(state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    if input["action"].as_str() != Some("exchange") {
        return Err(paired_error("INVALID_APPOINTMENT_REQUEST", "Unknown appointment queue action"));
    }
    validate_appointment_input(&json!({ "expected": input["expected"], "request": input["request"] }))?;
    state.invoke("appointmentEnqueue", input).await
}

#[tauri::command]
pub async fn hub_appointment_queue(state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    if !matches!(input["action"].as_str(), Some("status" | "results" | "acknowledge" | "retry")) {
        return Err(paired_error("INVALID_APPOINTMENT_REQUEST", "Unknown appointment queue action"));
    }
    state.invoke("appointmentQueue", input).await
}

#[cfg(windows)]
#[tauri::command]
pub fn hub_recovery_boot(app: AppHandle) -> Result<Value, Value> {
    app.state::<crate::paired_fold_hub_runtime::PairedFoldHubRuntime>().recovery_boot()
        .and_then(|boot| boot.public_status()).map_err(|message| paired_error("ARCHIVE_RECOVERY_NOT_READY", &message))
}
#[cfg(windows)]
#[tauri::command]
pub fn hub_recovery_verify(app: AppHandle, trial_id: String, digest: String) -> Result<Value, Value> {
    app.state::<crate::paired_fold_hub_runtime::PairedFoldHubRuntime>().recovery_boot()
        .and_then(|boot| boot.verify_client(&trial_id, &digest)).map_err(|message| paired_error("ARCHIVE_RECOVERY_NOT_READY", &message))
}
#[cfg(windows)]
#[tauri::command]
pub fn hub_recovery_cancel(app: AppHandle, window: tauri::WebviewWindow, trial_id: String) -> Result<Value, Value> {
    let runtime = app.state::<crate::desktop_work_windows::DesktopWorkWindows>();
    let _change = crate::desktop_work_windows::reserve_storage_change(&app, &runtime, &window)?;
    app.state::<crate::paired_fold_hub_runtime::PairedFoldHubRuntime>().recovery_boot()
        .and_then(|boot| boot.cancel_trial(&trial_id)).map_err(|message| paired_error("ARCHIVE_RECOVERY_NOT_READY", &message))
}
#[cfg(not(windows))]
#[tauri::command]
pub fn hub_recovery_boot() -> Result<Value, Value> { Ok(Value::Null) }
#[cfg(not(windows))]
#[tauri::command]
pub fn hub_recovery_verify() -> Result<Value, Value> { Err(paired_error("ARCHIVE_PC_REQUIRED", "PC recovery only")) }
#[cfg(not(windows))]
#[tauri::command]
pub fn hub_recovery_cancel() -> Result<Value, Value> { Err(paired_error("ARCHIVE_PC_REQUIRED", "PC recovery only")) }

#[cfg(windows)]
#[tauri::command]
pub async fn hub_archive(app: AppHandle, window: tauri::WebviewWindow, input: Value) -> Result<Value, Value> {
    if !input["expected"].is_object() || !input["request"].is_object() || input.to_string().len() > 1024 * 1024 {
        return Err(paired_error("ARCHIVE_REQUEST_INVALID", "Invalid archive request"));
    }
    let runtime = app.state::<crate::desktop_work_windows::DesktopWorkWindows>();
    let _change = if matches!(input["request"]["action"].as_str(), Some("recovery.schedule" | "recovery.return" | "recovery.commit")) {
        Some(crate::desktop_work_windows::reserve_storage_change(&app, &runtime, &window)?)
    } else { None };
    invoke_windows_bridge(app.clone(), "archive", input).await
}

#[cfg(not(windows))]
#[tauri::command]
pub fn hub_archive() -> Result<Value, Value> {
    Err(paired_error("ARCHIVE_PC_REQUIRED", "Use the PC for authority archives"))
}

#[cfg(windows)]
#[tauri::command]
pub async fn hub_business_exchange(app: AppHandle, input: Value) -> Result<Value, Value> {
    if !input["expected"].is_object() || !input["request"].is_object() || input.to_string().len() > 1024 * 1024 {
        return Err(paired_error("HQ_REQUEST_INVALID", "Invalid business request"));
    }
    invoke_windows_bridge(app, "business-exchange", input).await
}

#[cfg(not(windows))]
#[tauri::command]
pub fn hub_business_exchange() -> Result<Value, Value> {
    Err(paired_error("HQ_PC_REQUIRED", "Use the PC for headquarters management"))
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn hub_appointment_exchange(state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    validate_appointment_input(&input)?;
    state.invoke("appointmentExchange", input).await
}

#[cfg(target_os = "android")]
#[tauri::command]
pub async fn hub_assigned_vault(state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    validate_assigned_vault(&input)?;
    state.invoke("assignedVault", input).await
}

#[cfg(any(target_os = "android", test))]
fn validate_assigned_vault(input: &Value) -> Result<(), Value> {
    let invalid = || paired_error("ASSIGNED_VAULT_INVALID", "Invalid assigned chart request");
    let fields = input.as_object().ok_or_else(invalid)?;
    let expected = input["expected"].as_object().ok_or_else(invalid)?;
    if expected.len() != 4 || !["realmId", "storeId", "staffId", "deviceId"].iter().all(|key| {
        expected.get(*key).and_then(Value::as_str)
            .is_some_and(|v| !v.trim().is_empty() && v.len() <= 2048)
    }) {
        return Err(invalid());
    }
    match input["action"].as_str() {
        Some("read") if fields.len() == 2 => {}
        Some("write") if fields.len() == 4 => {
            let body = input["content"].as_str().ok_or_else(invalid)?;
            if !input["version"].as_u64().is_some_and(|v| v < 9_007_199_254_740_991)
                || body.len() > 1_572_864
                || !serde_json::from_str::<Value>(body).is_ok_and(|v| v.is_object())
            {
                return Err(invalid());
            }
        }
        _ => return Err(invalid()),
    }
    Ok(())
}

#[cfg(any(target_os = "android", test))]
fn valid_personal_chart(input: &Value, may_write: bool) -> bool {
    let Some(map) = input.as_object() else { return false; };
    match input["action"].as_str() {
        Some("list") => map.len() == 1,
        Some("read") => map.len() == 2 && valid_uuid(&input["id"]),
        Some("save") => may_write && map.len() == 8 && valid_uuid(&input["id"])
            && input["expectedRevision"].as_u64().is_some_and(|rev| rev <= 9_007_199_254_740_991)
            && input["title"].as_str().is_some_and(|s| s.chars().count() <= 80)
            && input["date"].as_str().is_some_and(|s| s.len() == 10)
            && input["blocks"].is_array() && input["annotationsByView"].is_object()
            && input["pendingDrawingText"].is_string() && input.to_string().len() <= 1_572_864,
        _ => false,
    }
}

#[cfg(any(target_os = "android", test))]
fn validate_mobile_workspace(input: &Value) -> Result<(), Value> {
    let invalid = || paired_error("MEMBER_AUTH_REQUIRED", "회원 인증을 다시 확인해 주세요.");
    let count = input.as_object().ok_or_else(invalid)?.len();
    if !valid_uuid(&input["sessionId"]) { return Err(invalid()); }
    match input["action"].as_str() {
        Some("begin" | "status" | "cancel" | "close" | "inspect") if count == 2 => Ok(()),
        Some("vault") if count == 3 && valid_personal_chart(&input["request"], true) => Ok(()),
        _ => Err(invalid()),
    }
}

#[cfg(any(target_os = "android", test))]
fn valid_field_transfer(input: &Value) -> bool {
    let Some(map) = input.as_object() else { return false; };
    let valid_id = |key: &str| input[key].as_str().is_some_and(|id| id.trim() == id && !id.is_empty()
        && id.encode_utf16().count() <= 160 && !id.chars().any(char::is_control));
    match input["action"].as_str() {
        Some("review") if valid_id("customerId") && valid_id("visitId") => match input["source"].as_str() {
            Some("personal") => map.len() == 6 && valid_uuid(&input["id"]) &&
                input["revision"].as_u64().is_some_and(|n| (1..=9_007_199_254_740_991).contains(&n)),
            Some("draft") => map.len() == 5 && valid_id("id") &&
                input["id"].as_str().is_some_and(|id| id.starts_with("CHART-DOC-")),
            _ => false,
        },
        Some("status") => map.len() == 2 && valid_uuid(&input["reviewId"]),
        Some("commit") => map.len() == 3 && valid_uuid(&input["reviewId"]) && input["confirmed"] == true,
        _ => false,
    }
}

#[cfg(target_os = "android")]
#[tauri::command]
pub async fn hub_mobile_workspace(state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    validate_mobile_workspace(&input)?;
    state.invoke("mobileWorkspace", input).await
}

// Native code owns the account, membership, PIN lease and stored document.
// A renderer may select a source and confirm a review, never submit a PC record.
#[cfg(any(target_os = "android", test))]
fn validate_staff_field(input: &Value) -> Result<(), Value> {
    let invalid = || paired_error("FIELD_ACCESS_DENIED", "직원 차팅 요청을 다시 확인해 주세요.");
    let count = input.as_object().ok_or_else(invalid)?.len();
    if !valid_uuid(&input["sessionId"]) {
        return Err(invalid());
    }
    match input["action"].as_str() {
        Some("open") if (count == 5 || (count == 6 && (valid_uuid(&input["workspaceId"])
            || (input["viaRelay"] == true && input["local"] == false)))) && input["local"].is_boolean()
            && input["staffId"].as_str().is_some_and(|id| !id.is_empty() && id.trim() == id
                && id.encode_utf16().count() <= 160 && !id.chars().any(char::is_control))
            && input["pin"].as_str().is_some_and(|pin| pin.len() == 6 && pin.bytes().all(|b| b.is_ascii_digit())) => Ok(()),
        Some("inspect" | "close" | "roster") if count == 2 => Ok(()),
        Some("vault") if count == 3 => validate_assigned_vault(&input["request"]),
        Some("archive") if count == 3 && valid_personal_chart(&input["request"], false) => Ok(()),
        Some("transfer") if count == 3 && valid_field_transfer(&input["request"]) => Ok(()),
        Some("exchange") if count == 3 => {
            let req = &input["request"];
            let fields = req.as_object().ok_or_else(invalid)?.len();
            let allowed = match req["scope"].as_str() {
                Some("assigned-charts-v1") => fields == 5 && req["customerId"] == "assigned",
                Some("assigned-preview-v1") => fields == 6 && req["records"].is_array()
                    && req["customerId"].as_str().is_some_and(|id| !id.trim().is_empty() && id != "assigned"),
                _ => false,
            };
            if !allowed || req["version"] != 1 || !valid_uuid(&req["sessionId"])
                || !req["sequence"].as_u64().is_some_and(|seq| (1..=9_007_199_254_740_991).contains(&seq))
                || req.to_string().len() > 256 * 1024 {
                return Err(invalid());
            }
            Ok(())
        }
        _ => Err(invalid()),
    }
}

#[cfg(target_os = "android")]
#[tauri::command]
pub async fn hub_staff_field(state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    validate_staff_field(&input)?;
    state.invoke("staffField", input).await
}

fn validate_chart_live_input(input: &Value) -> Result<(), Value> {
    if !input["expected"].is_object() || !input["request"].is_object() || input.to_string().len() > 256 * 1024 {
        return Err(paired_error("INVALID_CHART_LIVE_REQUEST", "Invalid live chart request"));
    }
    Ok(())
}
#[cfg(not(windows))]
#[tauri::command]
pub async fn hub_chart_live_exchange(state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    validate_chart_live_input(&input)?;
    state.invoke("chartLiveExchange", input).await
}
#[cfg(windows)]
#[tauri::command]
pub async fn hub_chart_live_exchange(app: AppHandle, input: Value) -> Result<Value, Value> {
    validate_chart_live_input(&input)?;
    invoke_windows_bridge(app, "chart-live-exchange", input).await
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn hub_live_caption(state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    if !input.is_object() || input.to_string().len() > 64 * 1024 {
        return Err(paired_error("LIVE_CAPTION_INVALID", "Invalid live caption request"));
    }
    state.invoke("liveCaption", input).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn hub_live_caption(app: AppHandle, input: Value) -> Result<Value, Value> {
    if !input.is_object() || input.to_string().len() > 64 * 1024 {
        return Err(paired_error("LIVE_CAPTION_INVALID", "Invalid live caption request"));
    }
    invoke_windows_bridge(app, "live-caption", input).await
}

#[cfg(all(windows, feature = "pc-store-development"))]
#[tauri::command]
pub async fn hub_booking_inbox(app: AppHandle, input: Value) -> Result<Value, Value> {
    if !input.as_object().is_some_and(|m| m.len() == 2)
        || !input["expected"].is_object()
        || !matches!(input["request"]["action"].as_str(),
            Some("status" | "manual" | "configure" | "disconnect" | "poll" | "ack"))
        || input.to_string().len() > 64 * 1024
    {
        return Err(paired_error("BOOKING_CONFIGURATION", "Invalid booking inbox request"));
    }
    invoke_windows_bridge(app, "booking-inbox", input).await
}

fn validate_close_request_input(input: &Value) -> Result<(), Value> {
    if !input["expected"].is_object() || !input["request"].is_object()
        || input.to_string().len() > 128 * 1024 {
        return Err(paired_error("INVALID_CLOSE_REQUEST", "Invalid store close request"));
    }
    Ok(())
}

fn validate_customer_signature_input(input: &Value, mobile: bool) -> Result<(), Value> {
    let valid_id = |value: &Value| value.as_str().is_some_and(|v|
        !v.is_empty() && v.trim() == v && v.encode_utf16().count() <= 256);
    let request = &input["request"];
    let valid_shape = input.as_object().is_some_and(|v| if mobile {
        v.len() == 1 && v.contains_key("request")
    } else { v.len() == 2 && v.contains_key("expected") && v.contains_key("request") });
    let action = request["action"].as_str();
    if !valid_shape || !request.is_object() || input.to_string().len() > 1024 * 1024 {
        return Err(paired_error("INVALID_CUSTOMER_SIGNATURE_REQUEST", "Invalid customer signature request"));
    }
    if mobile {
        let valid = match action {
            Some("status") => request.as_object().is_some_and(|v| v.len() == 1),
            Some("begin") => request.as_object().is_some_and(|v| v.len() == 2) && valid_id(&request["id"]),
            Some("portal-request") => request.as_object().is_some_and(|v| v.len()==4)
                && valid_id(&request["requestId"]) && request["operation"].is_string() && request["payload"].is_object(),
            Some("portal-status") => request.as_object().is_some_and(|v| v.len()==2) && valid_id(&request["requestId"]),
            Some("terminal-request") => request.as_object().is_some_and(|v| v.len()==4)
                && valid_id(&request["requestId"]) && request["payload"].as_object().is_some_and(|payload| match request["operation"].as_str() {
                    Some("search") => payload.keys().all(|key| matches!(key.as_str(), "query" | "unsignedOnly"))
                        && payload.get("query").and_then(|value| value.as_str()).is_some_and(|query| (2..=80).contains(&query.trim().chars().count()))
                        && payload.get("unsignedOnly").is_none_or(|value| value.is_boolean()),
                    Some("select") => payload.len()==1 && valid_id(&request["payload"]["customerId"]),
                    Some("overview") => payload.keys().all(|key| matches!(key.as_str(), "offset" | "revision"))
                        && payload.get("offset").is_none_or(|value| value.as_u64().is_some_and(|offset| offset <= 9_007_199_254_740_991))
                        && payload.get("revision").is_none_or(|value| value.as_str().is_some_and(|revision| revision.len()==64 && revision.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)))),
                    Some("prepare") => payload.len()==2 && valid_id(&request["payload"]["rowId"])
                        && request["payload"]["revision"].as_str().is_some_and(|revision| revision.len()==64 && revision.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))),
                    Some("signature-read") => payload.len()==1 && valid_id(&request["payload"]["id"]),
                    _ => false,
                }),
            Some("terminal-status" | "terminal-end") => request.as_object().is_some_and(|v| v.len()==2) && valid_id(&request["requestId"]),
            Some("terminal-ledger-work") => request.as_object().is_some_and(|v| v.len() == 4)
                && valid_id(&request["requestId"]) && request["payload"].is_object()
                && matches!(request["operation"].as_str(), Some("unlock" | "check" | "lock" | "status" | "staff-ledger-search" | "staff-ledger-read" | "staff-ledger-save")),
            Some("terminal-cancel") => request.as_object().is_some_and(|v| v.len()==3) && valid_id(&request["id"]) && valid_id(&request["requestId"]),
            Some("staff-return" | "customer-home") => request.as_object().is_some_and(|v| v.len()==3) && valid_id(&request["id"]) && valid_id(&request["requestId"]),
            Some("customer-next" | "customer-standby" | "customer-lobby") => request.as_object().is_some_and(|v| v.len()==2) && valid_id(&request["requestId"]),
            Some("submit-intake") => request.as_object().is_some_and(|v| v.len()==4)
                && valid_id(&request["id"]) && valid_id(&request["requestId"]) && request["form"].is_object(),
            Some("submit") => request.as_object().is_some_and(|v| (v.len() == 6 || (v.len() == 7 && v.contains_key("decision"))) &&
                ["action", "id", "requestId", "signaturePng", "choices", "signer"].iter().all(|key| v.contains_key(*key)))
                && valid_id(&request["id"]) && valid_id(&request["requestId"])
                && ((request["signaturePng"].is_null() && request["decision"] == "declined")
                    || (request.get("decision").is_none() && request["signaturePng"].as_str().is_some_and(|v|
                        v.starts_with("data:image/png;base64,") && v.len() >= 32 && v.len() <= 699_052 + 22)))
                && request["choices"].is_object()
                && (request["signer"].is_object() || (request["signaturePng"].is_null() && request["signer"].is_null())),
            _ => false,
        };
        if !valid { return Err(paired_error("CUSTOMER_SIGNATURE_MOBILE_ACTION_FORBIDDEN", "Only the assigned customer handoff is available")); }
    } else {
        let expected = &input["expected"];
        let valid_ledger_password = action != Some("terminal-ledger-password") || valid_id(&request["targetDeviceId"])
            && request.as_object().is_some_and(|fields| match request["operation"].as_str() {
                Some("status" | "clear") => fields.len() == 3,
                Some("set") => fields.len() == 4 && request["password"].as_str().is_some_and(|value|
                    (8..=12).contains(&value.len()) && value.bytes().all(|digit| digit.is_ascii_digit())),
                _ => false,
            });
        if !matches!(action, Some("devices" | "prepare" | "list" | "read" | "end" | "portal-poll" | "portal-complete" | "terminal-ledger-approve" | "terminal-ledger-password" | "prepare-intake" | "submit-pc-intake" | "list-intakes" | "read-intake" | "link-intake" | "purge-intakes" | "survey-relay-setup" | "survey-relay-status" | "survey-relay-poll" | "survey-feedback-list" | "survey-feedback-read"))
            || !valid_ledger_password
            || action == Some("terminal-ledger-approve") && (!request.as_object().is_some_and(|v| v.len() == 2) || !valid_id(&request["targetDeviceId"]))
            || !expected.as_object().is_some_and(|v| v.len() == 6)
            || !["realmId", "storeId", "deviceId", "actorId", "authorizationId"].iter().all(|key| valid_id(&expected[*key]))
            || !expected["generation"].as_u64().is_some_and(|v| v <= 9_007_199_254_740_991)
        {
            return Err(paired_error("INVALID_CUSTOMER_SIGNATURE_REQUEST", "Current store PC session required"));
        }
    }
    Ok(())
}

#[cfg(windows)]
#[tauri::command]
pub async fn hub_customer_signature_exchange(app: AppHandle, input: Value) -> Result<Value, Value> {
    validate_customer_signature_input(&input, false)?;
    invoke_windows_bridge(app, "customer-signature-exchange", input).await
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn hub_customer_signature_exchange(state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    validate_customer_signature_input(&input, true)?;
    state.invoke("hubCustomerSignatureExchange", input).await
}

fn validate_customer_data_request_input(input: &Value) -> Result<(), Value> {
    let expected = &input["expected"];
    let request = &input["request"];
    let ids = ["realmId", "storeId", "deviceId", "actorId", "authorizationId"];
    let valid_id = |value: &Value| value.as_str().is_some_and(|v|
        !v.is_empty() && v.trim() == v && v.encode_utf16().count() <= 2048);
    if !input.as_object().is_some_and(|v| v.len() == 2 && v.contains_key("expected") && v.contains_key("request"))
        || !expected.as_object().is_some_and(|v| v.len() == 6)
        || !ids.iter().all(|key| valid_id(&expected[*key]))
        || !expected["generation"].as_u64().is_some_and(|v| v <= 9_007_199_254_740_991)
        || !request.is_object() || !valid_id(&request["storeId"])
        || request["storeId"] != expected["storeId"]
        || input.to_string().len() > 1024 * 1024
    {
        return Err(paired_error("INVALID_CUSTOMER_DATA_REQUEST", "Invalid customer data request"));
    }
    // The signed service validates the action, current director and exact targets.
    Ok(())
}

fn validate_store_trial_input(input: &Value) -> Result<(), Value> {
    let request = &input["request"];
    let valid_request = match request["action"].as_str() {
        Some("status") => request.as_object().is_some_and(|v| v.len() == 1),
        Some("start") => request.as_object().is_some_and(|v| v.len() == 2) && request["confirmed"] == true,
        _ => false,
    };
    if !input.as_object().is_some_and(|v| v.len() == 2) || !input["expected"].is_object()
        || input.to_string().len() > 8192 || !valid_request {
        return Err(paired_error("HQ_STORE_TRIAL_INVALID", "Invalid store trial request"));
    }
    Ok(())
}
fn valid_uuid(value: &Value) -> bool {
    value.as_str().is_some_and(|v| v.len() == 36 && v.bytes().enumerate().all(|(i, c)| match i {
        8 | 13 | 18 | 23 => c == b'-', 14 => c == b'4', 19 => matches!(c, b'8' | b'9' | b'a' | b'b' | b'A' | b'B'), _ => c.is_ascii_hexdigit()
    }))
}
fn validate_store_subscription_input(input: &Value) -> Result<(), Value> {
    let request = &input["request"];
    let valid_request = match request["action"].as_str() {
        Some("status") => request.as_object().is_some_and(|v| v.len() == 1),
        Some("cancelRenewal" | "resumeRenewal") => request.as_object().is_some_and(|v| v.len() == 4)
            && valid_uuid(&request["requestId"]) && request["subscriptionId"].is_string() && request["confirmed"] == true,
        Some("previewRefund") => request.as_object().is_some_and(|v| v.len() == 4 || v.len() == 5 && v.contains_key("orderId"))
            && valid_uuid(&request["requestId"]) && valid_subscription_id(&request["subscriptionId"]) && request["confirmed"] == true
            && request.get("orderId").is_none_or(valid_subscription_id),
        Some("confirmRefund") => request.as_object().is_some_and(|v| v.len() == 8)
            && valid_uuid(&request["requestId"]) && valid_uuid(&request["previewRequestId"])
            && valid_subscription_id(&request["subscriptionId"]) && valid_subscription_id(&request["orderId"]) && request["confirmed"] == true
            && request["previewHash"].as_str().is_some_and(|v| v.len() == 64 && v.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c)))
            && request["refundAmount"].as_u64().is_some_and(|v| v > 0 && v <= 9_007_199_254_740_991),
        Some("reconcileRefund") => request.as_object().is_some_and(|v| v.len() == 4)
            && valid_uuid(&request["requestId"]) && valid_uuid(&request["refundRequestId"]) && request["confirmed"] == true,
        Some("preparePaymentMethodRegistration") => request.as_object().is_some_and(|v| v.len() == 3)
            && valid_uuid(&request["requestId"]) && request["confirmed"] == true,
        Some("confirmPaymentMethodRegistration") => request.as_object().is_some_and(|v| v.len() == if request["provider"] == "portone-billing" { 6 } else { 5 })
            && valid_uuid(&request["requestId"]) && valid_uuid(&request["customerKey"]) && request["confirmed"] == true
            && if request["provider"] == "portone-billing" {
                request.get("authKey").is_none() && request["billingKey"].as_str().is_some_and(|v| !v.is_empty() && v.len() <= 200 && !v.chars().any(|c| c.is_control()))
            } else { request.get("provider").is_none() && request.get("billingKey").is_none()
                && request["authKey"].as_str().is_some_and(|v| !v.is_empty() && v.len() <= 300 && !v.chars().any(|c| c.is_control())) },
        Some("preparePaidSubscriptionApplication" | "preparePaidSubscriptionApplicationCondition") => request.as_object().is_some_and(|v| v.len() == 4)
            && valid_uuid(&request["requestId"]) && matches!(request["planId"].as_str(), Some("light" | "middle1" | "middle2" | "middle3" | "hard"))
            && request["confirmed"] == true,
        Some("confirmPaidSubscriptionApplication") => request.as_object().is_some_and(|v| v.len() == 8 || v.len() == 9 && request["accumulatedBillingConsent"] == true)
            && valid_uuid(&request["requestId"]) && valid_uuid(&request["quoteRequestId"]) && request["confirmed"] == true
            && request["automaticBillingConsent"] == true
            && request["quoteHash"].as_str().is_some_and(|v| v.len() == 64 && v.bytes().all(|c| c.is_ascii_hexdigit()))
            && request["noticeHash"].as_str().is_some_and(|v| v.len() == 64 && v.bytes().all(|c| c.is_ascii_hexdigit()))
            && request["noticeVersion"].as_str().is_some_and(|v| !v.is_empty() && v.len() <= 120 && !v.chars().any(|c| c.is_control())),
        _ => false,
    };
    if !input.as_object().is_some_and(|v| v.len() == 2) || !input["expected"].is_object()
        || input.to_string().len() > 8192 || !valid_request {
        return Err(paired_error("HQ_STORE_SUBSCRIPTION_INVALID", "Invalid store subscription request"));
    }
    Ok(())
}
fn valid_subscription_id(value: &Value) -> bool {
    value.as_str().is_some_and(|v| !v.is_empty() && v.chars().count() <= 256 && !v.chars().any(|c| c.is_control()))
}
fn valid_safe_token(value: &Value) -> bool {
    value.as_str().is_some_and(|v| v.len() >= 32 && v.len() <= 128 && v.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-'))
}
fn validate_store_subscription_site_input(input: &Value) -> Result<(), Value> {
    if !input.as_object().is_some_and(|v| v.len() == 2) || !input["expected"].is_object()
        || input.to_string().len() > 8192 || input["request"]["action"] != "start"
        || !input["request"].as_object().is_some_and(|v| v.len() == 1) {
        return Err(paired_error("HQ_STORE_SUBSCRIPTION_SITE_INVALID", "Invalid subscription site request"));
    }
    Ok(())
}
fn strict_store_subscription_site_url(value: &Value) -> Result<String, Value> {
    let invalid = || paired_error("HQ_STORE_SUBSCRIPTION_SITE_INVALID_RESPONSE", "공식 구독 사이트 주소를 확인하지 못했습니다.");
    if value.pointer("/data/state").and_then(Value::as_str) != Some("opened") {
        return Err(invalid());
    }
    let url = value.pointer("/data/url").and_then(Value::as_str).ok_or_else(invalid)?;
    let fragment = url.strip_prefix("https://bodyconditioner.kr/charting/subscription#handoff=").ok_or_else(invalid)?;
    let (handoff, port) = fragment.split_once("&bridgePort=").ok_or_else(invalid)?;
    if handoff.len() != 43 || !handoff.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
        || port != crate::desktop_channel::STORE_BRIDGE_PORT.to_string() {
        return Err(invalid());
    }
    Ok(url.to_string())
}
fn validate_store_support_site_input(input: &Value) -> Result<(), Value> {
    if !input.as_object().is_some_and(|v| v.len() == 2) || !input["expected"].is_object()
        || input.to_string().len() > 8192 || input["request"]["action"] != "start"
        || !input["request"].as_object().is_some_and(|v| v.len() == 1) {
        return Err(paired_error("HQ_STORE_SUPPORT_SITE_INVALID", "Invalid support site request"));
    }
    Ok(())
}
fn strict_store_support_site_url(value: &Value) -> Result<String, Value> {
    let invalid = || paired_error("HQ_STORE_SUPPORT_SITE_INVALID_RESPONSE", "공식 제보 사이트 주소를 확인하지 못했습니다.");
    if value.pointer("/data/state").and_then(Value::as_str) != Some("opened") {
        return Err(invalid());
    }
    let url = value.pointer("/data/url").and_then(Value::as_str).ok_or_else(invalid)?;
    let fragment = url.strip_prefix("https://bodyconditioner.kr/charting/support/send#handoff=").ok_or_else(invalid)?;
    let (handoff, port) = fragment.split_once("&bridgePort=").ok_or_else(invalid)?;
    if handoff.len() != 43 || !handoff.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
        || port != crate::desktop_channel::STORE_BRIDGE_PORT.to_string() {
        return Err(invalid());
    }
    Ok(url.to_string())
}
fn valid_toss_client_key(value: &str) -> bool {
    if value.is_empty() || value.len() > 200 || value.chars().any(|c| c.is_control()) {
        return false;
    }
    if let Some(rest) = value.strip_prefix("test_ck") {
        return rest.is_empty() || rest.strip_prefix('_').is_some_and(|v| !v.is_empty() && v.len() <= 180 && v.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-'));
    }
    if let Some(rest) = value.strip_prefix("live_ck") {
        return rest.is_empty() || rest.strip_prefix('_').is_some_and(|v| !v.is_empty() && v.len() <= 180 && v.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-'));
    }
    false
}
fn validate_store_payment_method_registration_input(input: &Value) -> Result<(), Value> {
    let request = &input["request"];
    let valid_registration = |value: &Value| {
        if value["provider"] == "portone-billing" {
            return value.as_object().is_some_and(|v| v.len() == 6)
                && valid_uuid(&value["requestId"]) && valid_uuid(&value["customerKey"])
                && valid_portone_public_id(&value["storeId"], "store-")
                && valid_portone_public_id(&value["channelKey"], "channel-key-") && value["liveMode"].is_boolean();
        }
        let has_client_key = value.get("clientKey").is_some();
        value.as_object().is_some_and(|v| v.len() == if has_client_key { 4 } else { 3 })
            && value["provider"] == "toss-billing"
            && valid_uuid(&value["requestId"])
            && valid_uuid(&value["customerKey"])
            && (!has_client_key || value["clientKey"].as_str().is_some_and(valid_toss_client_key))
    };
    let valid_request = match request["action"].as_str() {
        Some("start") => {
            let has_recover_only = request.get("recoverOnly").is_some();
            request.as_object().is_some_and(|v| v.len() == if has_recover_only { 3 } else { 2 })
                && valid_registration(&request["registration"])
                && (!has_recover_only || request["recoverOnly"] == true)
        },
        Some("confirm") => request.as_object().is_some_and(|v| v.len() == 3) && valid_safe_token(&request["sessionId"]) && valid_uuid(&request["requestId"]),
        _ => false,
    };
    if !input.as_object().is_some_and(|v| v.len() == 2) || !input["expected"].is_object()
        || input.to_string().len() > 8192 || !valid_request {
        return Err(paired_error("HQ_STORE_PAYMENT_METHOD_REGISTRATION_INVALID", "Invalid store payment method registration request"));
    }
    Ok(())
}
fn valid_portone_public_id(value: &Value, prefix: &str) -> bool {
    value.as_str().and_then(|v| v.strip_prefix(prefix)).is_some_and(|v| v.len() == 36
        && v.bytes().enumerate().all(|(i, c)| if [8, 13, 18, 23].contains(&i) { c == b'-' } else { c.is_ascii_hexdigit() }))
}
fn validate_store_plan_input(input: &Value) -> Result<(), Value> {
    let request = &input["request"];
    let valid_request = match request["action"].as_str() {
        Some("status") => request.as_object().is_some_and(|v| v.len() == 2),
        Some("issue") => request.as_object().is_some_and(|v| v.len() == 4) && request["confirmed"] == true && request["planId"] == "free",
        _ => false,
    };
    if !input.as_object().is_some_and(|v| v.len() == 2) || !input["expected"].is_object() || input.to_string().len() > 8192
        || !valid_uuid(&request["requestId"]) || !valid_request {
        return Err(paired_error("HQ_STORE_PLAN_INVALID", "Invalid store plan request"));
    }
    Ok(())
}
fn validate_store_work_entitlement_input(input: &Value) -> Result<(), Value> {
    let request = &input["request"];
    let valid_request = request["action"] == "issue" && request.as_object().is_some_and(|v| {
        v.keys().all(|key| matches!(key.as_str(), "action" | "requestId" | "supportsFreeLight" | "supportsMasterOverride" | "supportsRoleFeatureAccess"))
            && (!v.contains_key("supportsFreeLight") || request["supportsFreeLight"] == true)
            && (!v.contains_key("supportsRoleFeatureAccess") || request["supportsRoleFeatureAccess"] == true)
            && (!v.contains_key("supportsMasterOverride") || cfg!(windows) && request["supportsMasterOverride"] == true)
    });
    let valid_fields = input.as_object().is_some_and(|v| v.keys().all(|key| matches!(key.as_str(), "expected" | "request" | "preferCurrentProof"))
        && (!v.contains_key("preferCurrentProof") || cfg!(windows) && input["preferCurrentProof"] == true));
    if !valid_fields || !input["expected"].is_object() || input.to_string().len() > 8192
        || !valid_uuid(&request["requestId"]) || !valid_request {
        return Err(paired_error("HQ_STORE_WORK_ENTITLEMENT_INVALID", "Invalid store work entitlement request"));
    }
    Ok(())
}

fn validate_store_work_entitlement_status_input(input: &Value) -> Result<(), Value> {
    if !input.as_object().is_some_and(|v| v.len() == 1) || !input["expected"].is_object() || input.to_string().len() > 8192 {
        return Err(paired_error("HQ_STORE_WORK_ENTITLEMENT_INVALID", "Invalid store work entitlement status request"));
    }
    Ok(())
}
#[cfg(windows)]
fn validate_desktop_work_status(input: &Value, store_development: bool) -> Result<(), Value> {
    let Some(request) = input.get("directOffice") else {
        return validate_store_work_entitlement_status_input(input);
    };
    if !store_development || !input.as_object().is_some_and(|v| v.len() == 2)
        || !input["expected"].is_object() || input.to_string().len() > 8192
        || !request.as_object().is_some_and(|v| v.len() == 2)
        || !matches!(request["action"].as_str(), Some("status" | "verify"))
        || !valid_uuid(&request["requestId"]) {
        return Err(paired_error("HQ_STORE_WORK_ENTITLEMENT_INVALID", "Invalid direct office request"));
    }
    Ok(())
}
#[cfg(not(windows))]
#[tauri::command]
pub async fn hub_store_plan_exchange(state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    validate_store_plan_input(&input)?;
    state.invoke("storePlanExchange", input).await
}
#[cfg(windows)]
#[tauri::command]
pub async fn hub_store_plan_exchange(app: AppHandle, input: Value) -> Result<Value, Value> {
    validate_store_plan_input(&input)?;
    invoke_windows_bridge(app, "store-plan-exchange", input).await
}
#[cfg(not(windows))]
#[tauri::command]
pub async fn hub_store_subscription_exchange(_state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    validate_store_subscription_input(&input)?;
    Err(paired_error("PLATFORM_NOT_SUPPORTED", "Store subscription management is PC-only"))
}
#[cfg(windows)]
#[tauri::command]
pub async fn hub_store_subscription_exchange(app: AppHandle, input: Value) -> Result<Value, Value> {
    validate_store_subscription_input(&input)?;
    invoke_windows_bridge(app, "store-subscription-exchange", input).await
}
#[cfg(not(windows))]
#[tauri::command]
pub async fn hub_store_subscription_site(_state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    validate_store_subscription_site_input(&input)?;
    Err(paired_error("PLATFORM_NOT_SUPPORTED", "Store subscription site entry is PC-only"))
}
#[cfg(windows)]
#[tauri::command]
pub async fn hub_store_subscription_site(app: AppHandle, input: Value) -> Result<Value, Value> {
    validate_store_subscription_site_input(&input)?;
    let response = invoke_windows_bridge(app, "store-subscription-site", input).await?;
    let url = strict_store_subscription_site_url(&response)?;
    let wide: Vec<u16> = url.encode_utf16().chain(std::iter::once(0)).collect();
    let result = unsafe { ShellExecuteW(Some(HWND(std::ptr::null_mut())), w!("open"), PCWSTR(wide.as_ptr()), PCWSTR::null(), PCWSTR::null(), SW_SHOWNORMAL) };
    if result.0 as isize <= 32 {
        return Err(paired_error("HQ_STORE_SUBSCRIPTION_SITE_OPEN_FAILED", "공식 구독 사이트를 열지 못했습니다."));
    }
    Ok(response)
}
#[cfg(not(windows))]
#[tauri::command]
pub async fn hub_store_support_site(_state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    validate_store_support_site_input(&input)?;
    Err(paired_error("PLATFORM_NOT_SUPPORTED", "Store support site entry is PC-only"))
}
#[cfg(windows)]
#[tauri::command]
pub async fn hub_store_support_site(app: AppHandle, input: Value) -> Result<Value, Value> {
    validate_store_support_site_input(&input)?;
    let mut response = invoke_windows_bridge(app, "store-support-site", input).await?;
    let url = strict_store_support_site_url(&response)?;
    let wide: Vec<u16> = url.encode_utf16().chain(std::iter::once(0)).collect();
    let result = unsafe { ShellExecuteW(Some(HWND(std::ptr::null_mut())), w!("open"), PCWSTR(wide.as_ptr()), PCWSTR::null(), PCWSTR::null(), SW_SHOWNORMAL) };
    if result.0 as isize <= 32 {
        return Err(paired_error("HQ_STORE_SUPPORT_SITE_OPEN_FAILED", "공식 제보 사이트를 열지 못했습니다."));
    }
    if let Some(data) = response.get_mut("data").and_then(Value::as_object_mut) { data.remove("url"); }
    Ok(response)
}
#[cfg(windows)]
fn strict_store_payment_method_registration_url(value: &Value) -> Result<Option<String>, Value> {
    if value.pointer("/data/state").and_then(Value::as_str) != Some("opened") {
        return Ok(None);
    }
    let url = value.pointer("/data/url").and_then(Value::as_str).ok_or_else(|| paired_error("HQ_STORE_PAYMENT_METHOD_REGISTRATION_INVALID_RESPONSE", "카드 등록 URL을 확인하지 못했습니다."))?;
    let rest = url.strip_prefix("http://127.0.0.1:").ok_or_else(|| paired_error("HQ_STORE_PAYMENT_METHOD_REGISTRATION_INVALID_RESPONSE", "카드 등록 URL을 확인하지 못했습니다."))?;
    let (port, path) = rest.split_once('/').ok_or_else(|| paired_error("HQ_STORE_PAYMENT_METHOD_REGISTRATION_INVALID_RESPONSE", "카드 등록 URL을 확인하지 못했습니다."))?;
    if port.parse::<u16>().is_err() || !path.starts_with("desktop/v1/store-payment-method-registration?") || url.chars().any(|c| c.is_control()) {
        return Err(paired_error("HQ_STORE_PAYMENT_METHOD_REGISTRATION_INVALID_RESPONSE", "카드 등록 URL을 확인하지 못했습니다."));
    }
    Ok(Some(url.to_string()))
}
#[cfg(windows)]
fn open_registration_url(url: &str) -> Result<(), Value> {
    let wide: Vec<u16> = url.encode_utf16().chain(std::iter::once(0)).collect();
    let result = unsafe { ShellExecuteW(Some(HWND(std::ptr::null_mut())), w!("open"), PCWSTR(wide.as_ptr()), PCWSTR::null(), PCWSTR::null(), SW_SHOWNORMAL) };
    if result.0 as isize <= 32 {
        return Err(paired_error("HQ_STORE_PAYMENT_METHOD_REGISTRATION_OPEN_FAILED", "카드 등록창을 열지 못했습니다."));
    }
    Ok(())
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn hub_store_payment_method_registration(_state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    validate_store_payment_method_registration_input(&input)?;
    Err(paired_error("PLATFORM_NOT_SUPPORTED", "Store payment method registration is PC-only"))
}
#[cfg(windows)]
#[tauri::command]
pub async fn hub_store_payment_method_registration(app: AppHandle, input: Value) -> Result<Value, Value> {
    validate_store_payment_method_registration_input(&input)?;
    let response = invoke_windows_bridge(app, "store-payment-method-registration", input).await?;
    if let Some(url) = strict_store_payment_method_registration_url(&response)? {
        open_registration_url(&url)?;
    }
    Ok(response)
}
#[cfg(not(windows))]
#[tauri::command]
pub async fn hub_store_work_entitlement_exchange(state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    validate_store_work_entitlement_input(&input)?;
    state.invoke("storeWorkEntitlementExchange", input).await
}
#[cfg(windows)]
#[tauri::command]
pub async fn hub_store_work_entitlement_exchange(app: AppHandle, input: Value) -> Result<Value, Value> {
    validate_store_work_entitlement_input(&input)?;
    invoke_windows_bridge(app, "store-work-entitlement-exchange", input).await
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn hub_store_work_entitlement_status(state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    validate_store_work_entitlement_status_input(&input)?;
    state.invoke("storeWorkEntitlementStatus", input).await
}
#[cfg(windows)]
#[tauri::command]
pub async fn hub_store_work_entitlement_status(app: AppHandle, input: Value) -> Result<Value, Value> {
    validate_desktop_work_status(&input, crate::desktop_channel::STORE_DEVELOPMENT
        && crate::desktop_channel::is_store(&app.config().identifier))?;
    invoke_windows_bridge(app, "store-work-entitlement-status", input).await
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn hub_store_device_usage_status(state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    if !input.as_object().is_some_and(|v| v.len() == 1) || !input["expected"].is_object() || input.to_string().len() > 8192 {
        return Err(paired_error("HQ_STORE_TRIAL_INVALID", "Invalid store device usage request"));
    }
    state.invoke("storeDeviceUsageStatus", input).await
}
#[cfg(windows)]
#[tauri::command]
pub async fn hub_store_device_usage_status(app: AppHandle, input: Value) -> Result<Value, Value> {
    if !input.as_object().is_some_and(|v| v.len() == 1) || !input["expected"].is_object() || input.to_string().len() > 8192 {
        return Err(paired_error("HQ_STORE_TRIAL_INVALID", "Invalid store device usage request"));
    }
    invoke_windows_bridge(app, "store-device-usage-status", input).await
}


#[cfg(not(windows))]
#[tauri::command]
pub async fn hub_store_device_lease_renew(state: State<'_, PairedHubMobile>) -> Result<Value, Value> {
    state.invoke("storeDeviceLeaseRenew", json!({})).await
}
#[cfg(windows)]
#[tauri::command]
pub async fn hub_store_device_lease_renew(app: AppHandle) -> Result<Value, Value> {
    invoke_windows_bridge(app, "store-device-lease-renew", json!({})).await
}
#[cfg(not(windows))]
#[tauri::command]
pub async fn hub_store_device_lease_release(state: State<'_, PairedHubMobile>, reason: Option<String>) -> Result<Value, Value> {
    state.invoke("storeDeviceLeaseRelease", json!({ "reason": reason.unwrap_or_else(|| "release".to_string()) })).await
}
#[cfg(windows)]
#[tauri::command]
pub async fn hub_store_device_lease_release(app: AppHandle, reason: Option<String>) -> Result<Value, Value> {
    invoke_windows_bridge(app, "store-device-lease-release", json!({ "reason": reason.unwrap_or_else(|| "release".to_string()) })).await
}
#[cfg(not(windows))]
#[tauri::command]
pub async fn hub_store_trial_exchange(state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    validate_store_trial_input(&input)?;
    state.invoke("storeTrialExchange", input).await
}
#[cfg(windows)]
#[tauri::command]
pub async fn hub_store_trial_exchange(app: AppHandle, input: Value) -> Result<Value, Value> {
    validate_store_trial_input(&input)?;
    invoke_windows_bridge(app, "store-trial-exchange", input).await
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn hub_close_request_exchange(state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    validate_close_request_input(&input)?;
    state.invoke("closeRequestExchange", input).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn hub_close_request_exchange(app: AppHandle, input: Value) -> Result<Value, Value> {
    validate_close_request_input(&input)?;
    invoke_windows_bridge(app, "close-request-exchange", input).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn hub_customer_data_request_exchange(app: AppHandle, input: Value) -> Result<Value, Value> {
    validate_customer_data_request_input(&input)?;
    invoke_windows_bridge(app, "customer-data-request-exchange", input).await
}

#[cfg(not(windows))]
#[tauri::command]
pub fn hub_customer_data_request_exchange() -> Result<Value, Value> {
    Err(paired_error("CUSTOMER_DATA_REQUEST_PC_MANAGER_REQUIRED", "Use the store PC for customer data requests"))
}

#[cfg(windows)]
#[tauri::command]
pub async fn hub_appointment_exchange(app: AppHandle, input: Value) -> Result<Value, Value> {
    validate_appointment_input(&input)?;
    invoke_windows_bridge(app, "appointment-exchange", input).await
}

#[tauri::command]
pub async fn sync_enqueue(
    state: State<'_, PairedHubMobile>,
    operations: Vec<Value>,
    last_pulled_server_seq: Option<u64>,
) -> Result<Value, Value> {
    if operations.len() > 100 {
        return Err(paired_error(
            "TOO_MANY_OPERATIONS",
            "sync_enqueue accepts at most 100 operations",
        ));
    }
    for operation in &operations {
        validate_synthetic_sync_operation(operation)?;
    }
    state.invoke(
        "syncEnqueue",
        sync_push_payload(operations, last_pulled_server_seq),
    ).await
}

#[tauri::command]
pub async fn sync_queue_status(state: State<'_, PairedHubMobile>) -> Result<Value, Value> {
    state.invoke("syncQueueStatus", json!({})).await
}

#[tauri::command]
pub async fn sync_queue_results(state: State<'_, PairedHubMobile>) -> Result<Value, Value> {
    state.invoke("syncQueueResults", json!({})).await
}

fn validate_receipt_ids(ids: &[String]) -> Result<(), Value> {
    if ids.len() > 100
        || ids.iter().any(|id| {
            let segments: Vec<_> = id.split('-').collect();
            segments.len() != 5
                || segments.iter().zip([8, 4, 4, 4, 12]).any(|(part, len)| {
                    part.len() != len || !part.bytes().all(|b| b.is_ascii_hexdigit())
                })
                || id.as_bytes().get(14) != Some(&b'4')
                || !matches!(
                    id.as_bytes().get(19),
                    Some(b'8' | b'9' | b'a' | b'A' | b'b' | b'B')
                )
        })
    {
        return Err(paired_error(
            "INVALID_RECEIPTS",
            "Expected at most 100 native UUIDv4 receipt IDs",
        ));
    }
    Ok(())
}

#[tauri::command]
pub async fn sync_queue_acknowledge(
    state: State<'_, PairedHubMobile>,
    receipt_ids: Vec<String>,
) -> Result<Value, Value> {
    validate_receipt_ids(&receipt_ids)?;
    state.invoke("syncQueueAcknowledge", json!({ "receiptIds": receipt_ids })).await
}

#[tauri::command]
pub async fn sync_queue_retry(
    state: State<'_, PairedHubMobile>,
    allow_store_network_switch: Option<bool>,
) -> Result<Value, Value> {
    state.invoke(
        "syncQueueRetry",
        json!({ "allowStoreNetworkSwitch": allow_store_network_switch.unwrap_or(false) }),
    ).await
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn sync_pull(
    state: State<'_, PairedHubMobile>,
    cursor: Option<Value>,
    limit: Option<u32>,
    allow_store_network_switch: Option<bool>,
    sync_request_progress: Option<Value>,
    customer_device_results: Option<Value>,
    customer_use_control_acks: Option<Value>,
) -> Result<Value, Value> {
    state.invoke(
        "syncPull",
        attach_sync_request_progress(
            json!({
                "cursor": cursor.unwrap_or(Value::Null),
                "limit": clamp_pull_limit(limit),
                "customerDeviceResults": customer_device_results.unwrap_or(json!([])),
                "customerUseControlAcks": customer_use_control_acks.unwrap_or(json!([])),
                "allowStoreNetworkSwitch": allow_store_network_switch.unwrap_or(false)
            }),
            sync_request_progress,
        )?,
    ).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn sync_pull(
    app: AppHandle,
    cursor: Option<Value>,
    limit: Option<u32>,
    allow_store_network_switch: Option<bool>,
    sync_request_progress: Option<Value>,
    customer_device_results: Option<Value>,
    customer_use_control_acks: Option<Value>,
) -> Result<Value, Value> {
    let _ = allow_store_network_switch;
    invoke_windows_bridge(
        app,
        "sync-pull",
        attach_sync_request_progress(
            json!({
                "cursor": cursor.unwrap_or(Value::Null),
                "customerDeviceResults": customer_device_results.unwrap_or(json!([])),
                "customerUseControlAcks": customer_use_control_acks.unwrap_or(json!([])),
                "limit": clamp_pull_limit(limit)
            }),
            sync_request_progress,
        )?,
    )
    .await
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn voice_status(state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    state.invoke("voiceStatus", json!({ "input": input })).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn voice_status(app: AppHandle, input: Value) -> Result<Value, Value> {
    invoke_windows_bridge(app, "voice-status", input).await
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn voice_start(state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    state.invoke("voiceStart", json!({ "input": input })).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn voice_start(input: Value) -> Result<Value, Value> {
    let _ = input;
    Err(paired_error(
        "PLATFORM_NOT_SUPPORTED",
        "Microphone capture is only available on Android builds",
    ))
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn voice_stop(state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    state.invoke("voiceStop", json!({ "input": input })).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn voice_stop(input: Value) -> Result<Value, Value> {
    let _ = input;
    Err(paired_error(
        "PLATFORM_NOT_SUPPORTED",
        "No Android recording is active",
    ))
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn voice_flush(state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    state.invoke("voiceFlush", json!({ "input": input })).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn voice_flush(input: Value) -> Result<Value, Value> {
    let _ = input;
    Err(paired_error(
        "PLATFORM_NOT_SUPPORTED",
        "No Android recording is active",
    ))
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn voice_list(state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    state.invoke("voiceList", json!({ "input": input })).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn voice_list(app: AppHandle, input: Value) -> Result<Value, Value> {
    invoke_windows_bridge(app, "voice-list", input).await
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn voice_sync(state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    state.invoke("voiceSync", json!({ "input": input })).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn voice_sync(app: AppHandle, input: Value) -> Result<Value, Value> {
    invoke_windows_bridge(app, "voice-sync", input).await
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn voice_play(state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    state.invoke("voicePlay", json!({ "input": input })).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn voice_play(input: Value) -> Result<Value, Value> {
    let _ = input;
    Err(paired_error(
        "PLATFORM_NOT_SUPPORTED",
        "Use bounded voice_read_chunk playback on Windows",
    ))
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn voice_stop_playback(
    state: State<'_, PairedHubMobile>,
    input: Value,
) -> Result<Value, Value> {
    state.invoke("voiceStopPlayback", json!({ "input": input })).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn voice_stop_playback(input: Value) -> Result<Value, Value> {
    let _ = input;
    Err(paired_error(
        "PLATFORM_NOT_SUPPORTED",
        "Native playback is Android-only",
    ))
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn voice_update(state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    state.invoke("voiceUpdate", json!({ "input": input })).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn voice_update(app: AppHandle, input: Value) -> Result<Value, Value> {
    invoke_windows_bridge(app, "voice-update", input).await
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn voice_policy(state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    state.invoke("voicePolicy", json!({ "input": input })).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn voice_policy(app: AppHandle, input: Value) -> Result<Value, Value> {
    invoke_windows_bridge(app, "voice-policy", input).await
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn voice_delete_preview(
    state: State<'_, PairedHubMobile>,
    input: Value,
) -> Result<Value, Value> {
    state.invoke("voiceDeletePreview", json!({ "input": input })).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn voice_delete_preview(app: AppHandle, input: Value) -> Result<Value, Value> {
    invoke_windows_bridge(app, "voice-delete-preview", input).await
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn voice_delete_apply(state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    state.invoke("voiceDeleteApply", json!({ "input": input })).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn voice_delete_apply(app: AppHandle, input: Value) -> Result<Value, Value> {
    invoke_windows_bridge(app, "voice-delete-apply", input).await
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn voice_bind(state: State<'_, PairedHubMobile>, input: Value) -> Result<Value, Value> {
    state.invoke("voiceBind", json!({ "input": input })).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn voice_bind(app: AppHandle, input: Value) -> Result<Value, Value> {
    invoke_windows_bridge(app, "voice-bind", input).await
}

#[cfg(not(windows))]
#[tauri::command]
pub fn voice_read_chunk(input: Value) -> Result<Value, Value> {
    let _ = input;
    Err(paired_error(
        "PLATFORM_NOT_SUPPORTED",
        "Android playback stays inside the native encrypted store",
    ))
}

#[cfg(windows)]
#[tauri::command]
pub async fn voice_read_chunk(app: AppHandle, input: Value) -> Result<Value, Value> {
    invoke_windows_bridge(app, "voice-read-chunk", input).await
}

#[tauri::command]
pub async fn hub_unpair(
    state: State<'_, PairedHubMobile>,
    staff_id: String,
    pin: String,
    reason: String,
) -> Result<Value, Value> {
    require_non_empty("staffId", &staff_id)?;
    require_pin(&pin)?;
    require_non_empty("reason", &reason)?;

    state.invoke(
        "hubUnpair",
        json!({
            "staffId": staff_id,
            "pin": pin,
            "reason": reason
        }),
    ).await
}

#[cfg(windows)]
async fn invoke_windows_bridge(
    app: AppHandle,
    action: &'static str,
    payload: Value,
) -> Result<Value, Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let runtime = app.state::<crate::paired_fold_hub_runtime::PairedFoldHubRuntime>();
        crate::desktop_paired_hub::invoke_bridge(&runtime, action, payload)
    })
    .await
    .map_err(|_| {
        paired_error(
            "DESKTOP_BRIDGE_TASK_FAILED",
            "PC 브리지 작업이 중단되었습니다.",
        )
    })?
}

fn paired_error(code: &str, message: &str) -> Value {
    json!({
        "code": code,
        "message": message,
        "syntheticDataOnly": true,
        "realCustomerDataAllowed": false
    })
}

#[cfg(any(target_os = "android", test))]
fn native_command_result(command: &str, result: Value) -> Result<Value, Value> {
    let mut result = native_plugin_result(result)?;
    crate::work_public_error::sanitize_queue_status_errors(command, &mut result);
    Ok(result)
}

#[cfg(any(target_os = "android", test))]
fn native_plugin_result(result: Value) -> Result<Value, Value> {
    match crate::work_public_error::native_public_error(&result) {
        Some(Ok(code)) => Err(paired_error(code.as_str(), code.as_str())),
        Some(Err(())) => Err(paired_error("NATIVE_PLUGIN_ERROR", "PC 허브 통신을 완료하지 못했습니다.")),
        None => Ok(result),
    }
}

#[cfg(any(target_os = "android", test))]
fn native_plugin_error(message: &str) -> Value {
    // A reserved envelope cannot fall back to token scanning when malformed.
    if let Ok(result) = serde_json::from_str::<Value>(message) {
        if result.get(crate::work_public_error::NATIVE_PUBLIC_ERROR_KEY).is_some() {
            return native_plugin_result(result).expect_err("reserved native marker is always an error");
        }
    }
    if let Some(code) = known_native_error_code(message) {
        let description = match code {
            "ASSIGNED_CHART_DENIED" => "이 차트의 담당 권한을 매장 PC에서 다시 확인해 주세요.",
            "DEVICE_REVOKED" => "기기 승인이 해제되었습니다. 매장 PC에서 다시 확인해 주세요.",
            "ASSIGNED_VAULT_DENIED" => "직원 인증과 기기 연결을 다시 확인해 주세요.",
            "ASSIGNED_VAULT_CONFLICT" => "먼저 저장된 변경이 있습니다. 다시 열어 확인해 주세요.",
            "ASSIGNED_VAULT_INVALID" | "ASSIGNED_VAULT_UNAVAILABLE" => "보호 보관함을 사용할 수 없습니다. 기기 상태를 확인해 주세요.",
            _ => code,
        };
        return paired_error(code, description);
    }
    paired_error("NATIVE_PLUGIN_ERROR", "PC 허브 통신을 완료하지 못했습니다.")
}

#[cfg(any(target_os = "android", test))]
fn known_native_error_code(message: &str) -> Option<&'static str> {
    // Tauri 2.11 ErrorResponse formats invoke.reject(code, code) as [code] - code.
    // Do not turn a token embedded in arbitrary text into an assignment revocation.
    match message {
        "ASSIGNED_CHART_DENIED" | "[ASSIGNED_CHART_DENIED] - ASSIGNED_CHART_DENIED" => return Some("ASSIGNED_CHART_DENIED"),
        "DEVICE_REVOKED" | "[DEVICE_REVOKED] - DEVICE_REVOKED" => return Some("DEVICE_REVOKED"),
        _ => {}
    }
    const KNOWN_CODES: &[&str] = &[
        "MEMBER_AUTH_REQUIRED",
        "MEMBER_NOT_AVAILABLE",
        "MEMBER_BROWSER_ERROR",
        "MEMBER_PROOF_INVALID",
        "PERSONAL_CONFLICT",
        "PERSONAL_INVALID",
        "PERSONAL_MISSING",
        "PERSONAL_STORAGE",
        "PERSONAL_READ_ONLY",
        "PERSONAL_LIMIT",
        "FIELD_REMOTE_UNAVAILABLE",
        "FIELD_MEMBER_MISMATCH",
        "FIELD_TARGET_CHANGED",
        "FIELD_SOURCE_CHANGED",
        "FIELD_TARGET_BOUND",
        "FIELD_IMPORT_UNCONFIRMED",
        "FIELD_EMPTY_CHART",
        "FIELD_DRAWING_INVALID",
        "FIELD_ACCESS_DENIED",
        "FIELD_LOGIN_FAILED",
        "FIELD_LOCK_REQUIRED",
        "CUSTOMER_PORTAL_DEVICE_BUSY",
        "CUSTOMER_PORTAL_PC_ACCOUNT_CHANGED",
        "FIELD_LOCAL_EXPIRED",
        "FIELD_NOT_PREPARED",
        "FIELD_STORE_UNAVAILABLE",
        "FIELD_HUB_UPDATE_REQUIRED",
        "FIELD_BUSY",
        "ASSIGNED_TOO_LARGE",
        "ASSIGNED_VAULT_DENIED",
        "ASSIGNED_VAULT_INVALID",
        "ASSIGNED_VAULT_CONFLICT",
        "ASSIGNED_VAULT_UNAVAILABLE",
        "ANDROID_RUNTIME_INFO_UNAVAILABLE",
        "ANDROID_RUNTIME_CONTEXT_CHANGED",
        "ANDROID_UPDATE_TRIAL_EVIDENCE_INVALID",
        "ANDROID_UPDATE_TRIAL_SELECTION_CHANGED",
        "ANDROID_UPDATE_TRIAL_FORMATS_MISMATCH",
        "ANDROID_UPDATE_CURRENT_SIGNER_MISMATCH",
        "ANDROID_UPDATE_TRANSFER_IN_PROGRESS",
        "HQ_STORE_TRIAL_INVALID", "HQ_STORE_TRIAL_INVALID_RESPONSE", "HQ_STORE_TRIAL_SCOPE_CHANGED", "HQ_STORE_TRIAL_STALE",
        "HQ_STORE_TRIAL_DIRECTOR_REQUIRED", "HQ_STORE_TRIAL_PROOF_EXPIRED", "HQ_STORE_TRIAL_SIGNATURE_INVALID", "HQ_STORE_PAID_CONFIRMATION_PENDING",
        "HQ_AUTHORITY_LINK_REQUIRED", "HQ_DIRECTORY_NOT_CONFIGURED",
    ];
    const KNOWN_CODES_AFTER_WORK: &[&str] = &[
        "HQ_SOURCE_AUTHORITY_CHANGED",
        "HQ_PC_CURRENT_SESSION_CHANGED", "HQ_PC_CURRENT_SESSION_UNAVAILABLE", "HQ_AUTH_BUSY",
        "HQ_EMAIL_SESSION_INVALID", "HQ_MOBILE_ACCOUNT_APPROVAL_INVALID",
        "APPOINTMENT_EXCHANGE_FAILED", "APPOINTMENT_SERVICE_UNAVAILABLE", "APPOINTMENT_AUTHOR_REQUIRED", "INVALID_APPOINTMENT_REQUEST", "INVALID_APPOINTMENT_RESPONSE", "APPOINTMENT_AUTH_REQUIRED",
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
        "AUTH_REQUIRED",
        "ONLINE_AUTH_REQUIRED",
        "FORBIDDEN",
        "INVALID_CONTRACT_VERSION",
        "INVALID_REALM",
        "INVALID_DEVICE",
        "AUTH_FAILED",
        "PLATFORM_NOT_SUPPORTED",
        "LOGOUT_FAILED",
        "STAFF_DIRECTORY_FAILED",
        "LOCAL_STAFF_DIRECTORY_FAILED",
        "MANAGE_STAFF_FAILED",
        "EDIT_SESSION_FAILED",
        "CUSTOMER_SIGNATURE_HANDOFF_REQUIRED",
        "LEASE_CONFLICT",
        "LEASE_NOT_FOUND",
        "ANDROID_TRIAL_INVALID_REQUEST",
        "ANDROID_TRIAL_UNAVAILABLE",
        "ANDROID_TRIAL_NOT_SELECTED",
        "ANDROID_TRIAL_DEVICE_CHANGED",
        "ANDROID_TRIAL_CANDIDATE_CHANGED",
        "ANDROID_TRIAL_SELECTION_CHANGED",
        "ANDROID_TRIAL_CLOSED",
        "ANDROID_TRIAL_STORAGE_CHANGED",
        "ANDROID_TRIAL_OPERATION_CHANGED",
        "ANDROID_TRIAL_CONFIGURATION_REQUIRED",
        "ANDROID_TRIAL_CLIENT_FORMATS_REQUIRED",
        "ANDROID_INSTALL_RECORD_INVALID",
        "ANDROID_INSTALL_RECORD_UNAVAILABLE",
        "ANDROID_INSTALL_STORAGE_CHANGED",
        "ANDROID_INSTALL_DEVICE_CHANGED",
        "ANDROID_INSTALL_FORMATS_CHANGED",
        "ANDROID_INSTALL_OBSERVATION_UNAVAILABLE",
        "ANDROID_INSTALL_RESTART_REQUIRED",
        "ANDROID_INSTALL_PREVIOUS_VERSION",
        "ANDROID_INSTALL_SIGNER_CHANGED",
        "ANDROID_INSTALL_APK_CHANGED",
        "ANDROID_INSTALL_CANDIDATE_OBSERVED",
        "ANDROID_UPDATE_UNAVAILABLE",
        "ANDROID_UPDATE_FAILED",
        "ANDROID_UPDATE_PACKAGE_MISMATCH",
        "ANDROID_UPDATE_VERSION_INVALID",
        "ANDROID_UPDATE_SIGNER_MISMATCH",
        "ANDROID_UPDATE_HASH_MISMATCH",
        "ANDROID_UPDATE_CHUNK_INVALID",
        "ANDROID_UPDATE_INSTALL_PERMISSION_REQUIRED",
        "SYNC_PUSH_FAILED",
        "SYNC_PULL_FAILED",
        "SYNC_QUEUE_FAILED",
        "SYNC_QUEUE_SCOPE_MISMATCH",
        "SYNC_QUEUE_STORAGE_AUTH_FAILED",
        "SYNC_QUEUE_STORAGE_FAILED",
        "SYNC_QUEUE_STORAGE_INVALID",
        "SYNC_QUEUE_CAPACITY_REACHED",
        "INVALID_RECEIPTS",
        "INVALID_ACK",
        "OPERATION_ID_REUSED",
        "OPERATION_IMMUTABLE_MISMATCH",
        "INVALID_ENVELOPE",
        "INVALID_PAYLOAD_HASH",
        "PAYLOAD_HASH_MISMATCH",
        "INVALID_PAYLOAD",
        "INVALID_OPERATION_ID",
        "INVALID_ACTOR_GRANT",
        "INVALID_TRANSACTION",
        "INVALID_REVISION",
        "INVALID_TOMBSTONE",
        "UNKNOWN_FIELD",
        "STORE_NOT_ALLOWED",
        "OPERATION_NOT_ALLOWED",
        "UNSIGNED_SYNTHETIC_ONLY",
        "TOO_MANY_OPERATIONS",
        "VOICE_START_FAILED",
        "VOICE_STOP_FAILED",
        "VOICE_FLUSH_FAILED",
        "VOICE_LIST_FAILED",
        "VOICE_SYNC_FAILED",
        "VOICE_PLAYBACK_FAILED",
        "VOICE_UPDATE_FAILED",
        "VOICE_POLICY_FAILED",
        "VOICE_DELETE_FAILED",
        "VOICE_BIND_FAILED",
        "VOICE_FOREGROUND_REQUIRED",
        "VOICE_FOREGROUND_START_FAILED",
        "MICROPHONE_PERMISSION_REQUIRED",
        "VOICE_AUDIO_FORMAT_UNAVAILABLE",
        "VOICE_AUDIO_DELETED",
        "VOICE_CAPTURE_START_FAILED",
        "VOICE_CAPTURE_READ_FAILED",
        "VOICE_MICROPHONE_LOST",
        "VOICE_RECORDING_ACTIVE",
        "VOICE_RECORDING_NOT_ACTIVE",
        "VOICE_RECORDING_NOT_FOUND",
        "VOICE_SEGMENT_NOT_FOUND",
        "VOICE_SCOPE_INVALID",
        "VOICE_SCOPE_ALREADY_BOUND",
        "VOICE_SCOPE_NOT_BOUND",
        "VOICE_STORAGE_FAILED",
        "VOICE_STORAGE_UNAVAILABLE",
        "VOICE_STORAGE_AUTH_FAILED",
        "VOICE_RETENTION_POLICY_INVALID",
        "VOICE_DELETE_NOT_ALLOWED",
        "VOICE_DELETE_CONFIRMATION_REQUIRED",
        "VOICE_DELETE_PREVIEW_EXPIRED",
        "VOICE_DELETE_PREVIEW_INVALID",
        "VOICE_DELETE_PREVIEW_NOT_FOUND",
        "VOICE_DELETE_RECEIPT_INVALID",
        "VOICE_SEGMENT_PROTECTED",
        "INVALID_AUDIO_REQUEST",
        "AUDIO_SCOPE_MISMATCH",
        "AUDIO_IDENTITY_MISMATCH",
        "AUDIO_UPLOAD_CONFLICT",
        "AUDIO_CHUNK_TOO_LARGE",
        "AUDIO_SEGMENT_TOO_LARGE",
        "AUDIO_HASH_MISMATCH",
        "AUDIO_INCOMPLETE",
        "AUTHOR_AUTHORIZATION_REVIEW_REQUIRED",
        "AUTHORITY_RECOVERY_REVIEW_REQUIRED",
        "RECOVERY_PROFILE_INVALID",
        "REVISION_CONFLICT",
        "WORKROOM_AUTH_REQUIRED",
        "WORKROOM_STORE_MISMATCH",
        "WORKROOM_DRAFT_ACTOR_MISMATCH",
        "WORKROOM_INVALID_INPUT",
        "WORKROOM_UNKNOWN_FIELD",
        "WORKROOM_PAYMENT_PROJECTION_REQUIRED",
        "WORKROOM_OPERATION_IMMUTABLE_MISMATCH",
        "WORKROOM_STALE_REVISION",
        "WORKROOM_CONFLICT",
        "WORKROOM_TRANSPORT_UNAVAILABLE",
        "WORKROOM_PC_RESULT_UNKNOWN",
        "WORKROOM_PUSH_FAILED",
        "WORKROOM_PULL_FAILED",
        "ENGINE_REQUIRED",
        "AUTH_GRANT_EXPIRED",
        "INVALID_OFFLINE_AUTHORIZATION",
        "LOCAL_CREDENTIAL_UNAVAILABLE",
        "LOCAL_AUTH_FAILED",
        "LOCAL_AUTH_REQUIRED",
        "LOCAL_RESUME_FAILED",
        "EMERGENCY_PROOF_REVIEW_REQUIRED",
        "EMERGENCY_PROOF_INVALID",
        "EMERGENCY_PROVISIONING_UNAVAILABLE",
        "EMERGENCY_REQUEST_EXPIRED",
        "EMERGENCY_REQUEST_CONSUMED",
        "EMERGENCY_REQUEST_MISSING",
        "EMERGENCY_APPROVER_NOT_READY",
        "EMERGENCY_PIN_MISMATCH",
        "EMERGENCY_FILE_CANCELLED",
        "EMERGENCY_FILE_INVALID",
        "EMERGENCY_FILE_TOO_LARGE",
        "EMERGENCY_FILE_UNAVAILABLE",
        "EMERGENCY_REQUEST_PENDING",
        "EMERGENCY_APPROVAL_REQUIRED",
        "EMERGENCY_ACTION_INVALID",
        "REASON_REQUIRED",
        "AUTH_SESSION_SUPERSEDED",
        "LOGOUT_PENDING",
        "ROLE_NOT_ALLOWED",
        "PIN_LOCKED",
        "INVALID_PIN",
        "INVALID_PAIRING_CODE",
        "PAIRING_CODE_EXPIRED",
        "PAIRING_CODE_USED",
        "PAIRING_CODE_LOCKED",
        "PAIRING_CODE_CANCELLED",
        "QR_SCAN_CANCELLED",
        "QR_SCANNER_UNAVAILABLE",
        "QR_PAYLOAD_INVALID",
        "QR_PAYLOAD_TOO_LARGE",
        "PAIRING_IN_PROGRESS",
        "STORE_WIFI_INVALID",
        "STORE_WIFI_PERMISSION_REQUIRED",
        "STORE_WIFI_PERMISSION_DENIED",
        "STORE_WIFI_PERMISSION_PERMANENTLY_DENIED",
        "STORE_WIFI_MANIFEST_PERMISSION_MISSING",
        "STORE_WIFI_RUNTIME_PERMISSION_MISSING",
        "STORE_WIFI_PLATFORM_RESTRICTED",
        "STORE_WIFI_SECURITY",
        "STORE_WIFI_UNSUPPORTED",
        "STORE_WIFI_REQUEST_FAILED",
        "STORE_WIFI_AUTOJOIN_REJECTED",
        "STORE_WIFI_SUGGESTION_CLEANUP_FAILED",
        "STORE_WIFI_POLICY_CLEANUP_PENDING",
        "STORE_WIFI_TIMEOUT",
        "STORE_WIFI_REJECTED",
        "INTERNET_PRESERVATION_REQUIRED",
        "LAN_APPROVAL_FAILED",
        "LAN_APPROVAL_ADDRESS_INVALID",
        "LAN_APPROVAL_INVALID_ACTION",
        "LAN_APPROVAL_INVALID_REQUEST",
        "LAN_APPROVAL_INVALID_RESPONSE",
        "LAN_APPROVAL_NOT_OPEN",
        "LAN_APPROVAL_IN_PROGRESS",
        "LAN_APPROVAL_CANDIDATE_NOT_FOUND",
        "LAN_APPROVAL_SESSION_NOT_FOUND",
        "LAN_APPROVAL_SESSION_MISMATCH",
        "LAN_APPROVAL_ATTEMPT_SUPERSEDED",
        "LAN_APPROVAL_PROTOCOL_MISMATCH",
        "LAN_APPROVAL_ENDPOINT_MISMATCH",
        "LAN_APPROVAL_REALM_MISMATCH",
        "LAN_APPROVAL_SPKI_MISMATCH",
        "LAN_APPROVAL_COMMIT_MISMATCH",
        "LAN_APPROVAL_TRANSCRIPT_MISMATCH",
        "LAN_APPROVAL_INVALID_TRANSCRIPT",
        "LAN_APPROVAL_INVALID_NONCE",
        "LAN_APPROVAL_INVALID_SIGNATURE",
        "LAN_APPROVAL_INVALID_KEY",
        "LAN_APPROVAL_INVALID_MODE",
        "LAN_APPROVAL_INVALID_STATE",
        "LAN_APPROVAL_SECRET_EARLY",
        "LAN_APPROVAL_COMPARISON_REJECTED",
        "LAN_APPROVAL_CANCELLED",
        "LAN_APPROVAL_REJECTED",
        "LAN_APPROVAL_EXPIRED",
        "LAN_APPROVAL_NOT_READY",
        "LAN_APPROVAL_ALREADY_COMPLETED",
        "LAN_APPROVAL_BOOTSTRAP_MISMATCH",
        "WIFI_DISABLED",
        "RECONNECT_FAILED",
        "UNPAIR_CONFIRMATION_PENDING",
        "BLUETOOTH_PERMISSION_REQUIRED",
        "BLUETOOTH_ADAPTER_NOT_FOUND",
        "BLUETOOTH_OFF",
        "BLUETOOTH_SCANNER_UNAVAILABLE",
        "BLUETOOTH_PC_NOT_FOUND",
        "BLUETOOTH_SCAN_FAILED",
        "BLUETOOTH_SCAN_CANCELLED",
        "BLUETOOTH_BOOTSTRAP_INVALID",
        "PAIRING_PERMISSION_DENIED",
        "PAIRING_PERMISSION_PERMANENTLY_DENIED",
        "PAIRING_PERMISSION_SECURITY",
        "PERMISSION_SETTINGS_UNAVAILABLE",
        "BLUETOOTH_GATT_CONNECT_FAILED",
        "BLUETOOTH_GATT_SERVICE_FAILED",
        "BLUETOOTH_GATT_PAYLOAD_FAILED",
        "BLUETOOTH_GATT_PAYLOAD_INVALID",
        "BLUETOOTH_GATT_AUTHENTICATION_REQUIRED",
        "BLUETOOTH_GATT_AUTHENTICATION_FAILED_AFTER_BOND",
        "BLUETOOTH_BOND_START_FAILED",
        "BLUETOOTH_BOND_CANCELLED",
        "BLUETOOTH_BOND_TIMEOUT",
        "WIFI_REQUIRED",
        "HUB_UNREACHABLE",
        "LOCAL_NETWORK_PERMISSION_REQUIRED",
        "DEVICE_SECURITY_FAILED",
        "PROFILE_INCOMPLETE",
        "INVALID_REQUEST",
        "FINGERPRINT_MISMATCH",
        "DEVICE_NOT_FOUND",
        "DEVICE_SESSION_MISMATCH",
        "REQUEST_EXPIRED",
        "SESSION_EXPIRED",
        "INVALID_SESSION",
        "INVALID_AUTH_GRANT",
        "REALM_MISMATCH",
        "SIGNATURE_INVALID",
    ];
    // Preserve the historical list priority, including authority change between
    // Forbidden and Revoked, when a legacy rejection contains several codes.
    KNOWN_CODES.iter().copied()
        .chain(crate::work_public_error::WorkPublicError::ALL[..4].iter().map(|code| code.as_str()))
        .chain(KNOWN_CODES_AFTER_WORK[..1].iter().copied())
        .chain(crate::work_public_error::WorkPublicError::ALL[4..].iter().map(|code| code.as_str()))
        .chain(KNOWN_CODES_AFTER_WORK[1..].iter().copied()).find(|code| {
        message
            .split(|ch: char| !ch.is_ascii_uppercase() && !ch.is_ascii_digit() && ch != '_')
            .any(|token| token == *code)
    })
}

fn require_non_empty(field: &str, value: &str) -> Result<(), Value> {
    if value.trim().is_empty() {
        return Err(paired_error(
            "INVALID_ARGUMENT",
            &format!("{field} is required"),
        ));
    }
    Ok(())
}

fn non_empty_optional(value: Option<String>) -> Option<String> {
    value.and_then(|inner| {
        let trimmed = inner.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    })
}

fn require_optional_non_empty(field: &str, value: Option<String>) -> Result<String, Value> {
    let value = value.unwrap_or_default();
    require_non_empty(field, &value)?;
    Ok(value)
}

fn require_pairing_code(value: &str) -> Result<(), Value> {
    if value.len() != 8 || !value.chars().all(|char| char.is_ascii_digit()) {
        return Err(paired_error(
            "INVALID_PAIRING_CODE",
            "pairingCode must be exactly 8 digits",
        ));
    }
    Ok(())
}

fn pairing_payload(
    pairing_offer: Option<String>,
    pairing_code: Option<String>,
    displayed_fingerprint: Option<String>,
    qr_payload: Option<String>,
    scan_qr: Option<bool>,
) -> Result<Value, Value> {
    let qr_payload = non_empty_optional(qr_payload);
    let scan_qr = scan_qr.unwrap_or(false);
    let has_manual_input = non_empty_optional(pairing_offer.clone()).is_some()
        || non_empty_optional(pairing_code.clone()).is_some()
        || non_empty_optional(displayed_fingerprint.clone()).is_some();

    if (scan_qr || qr_payload.is_some()) && has_manual_input {
        return Err(paired_error(
            "PAIRING_INPUT_CONFLICT",
            "QR pairing and manual pairing fields cannot be used together",
        ));
    }
    if scan_qr && qr_payload.is_some() {
        return Err(paired_error(
            "PAIRING_INPUT_CONFLICT",
            "scanQr and qrPayload cannot be used together",
        ));
    }
    if scan_qr {
        return Ok(json!({ "scanQr": true }));
    }
    if let Some(qr_payload) = qr_payload {
        if qr_payload.len() > MAX_PAIRING_QR_CHARS {
            return Err(paired_error(
                "QR_PAYLOAD_TOO_LARGE",
                "qrPayload exceeds the allowed size",
            ));
        }
        return Ok(json!({ "qrPayload": qr_payload }));
    }

    let pairing_offer = require_optional_non_empty("pairingOffer", pairing_offer)?;
    let pairing_code = require_optional_non_empty("pairingCode", pairing_code)?;
    let displayed_fingerprint =
        require_optional_non_empty("displayedFingerprint", displayed_fingerprint)?;
    require_pairing_code(&pairing_code)?;
    Ok(json!({
        "pairingOffer": pairing_offer,
        "pairingCode": pairing_code,
        "displayedFingerprint": displayed_fingerprint
    }))
}

fn require_pin(value: &str) -> Result<(), Value> {
    if value.len() != 6 || !value.chars().all(|char| char.is_ascii_digit()) {
        return Err(paired_error("INVALID_PIN", "pin must be exactly 6 digits"));
    }
    Ok(())
}

fn clamp_pull_limit(limit: Option<u32>) -> u32 {
    limit.unwrap_or(200).clamp(1, MAX_SYNC_PULL_LIMIT)
}

fn validate_synthetic_sync_operation(operation: &Value) -> Result<(), Value> {
    let store_name = operation.get("storeName").and_then(Value::as_str);
    let payload = operation.get("payload").unwrap_or(&Value::Null);
    if payload.get("synthetic").and_then(Value::as_bool) != Some(true) {
        return Err(paired_error(
            "INVALID_PAYLOAD",
            "sync_push only accepts payload.synthetic=true",
        ));
    }
    match store_name {
        Some("programs") => Ok(()),
        Some("customerWorkspaces") => validate_synthetic_customer_workspace(operation, payload),
        _ => Err(paired_error(
            "STORE_NOT_ALLOWED",
            "sync_push only accepts synthetic programs or customerWorkspaces operations",
        )),
    }
}

fn validate_synthetic_customer_workspace(operation: &Value, payload: &Value) -> Result<(), Value> {
    let record_id = operation
        .get("recordId")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let payload_id = payload
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if (!is_synthetic_customer_workspace_id(record_id)
        && !is_enrolled_demo_customer_workspace(record_id, payload))
        || payload_id != record_id
    {
        return Err(paired_error(
            "INVALID_PAYLOAD",
            "customerWorkspaces requires a matching synthetic ID or explicitly enrolled demo customer",
        ));
    }
    Ok(())
}

fn is_enrolled_demo_customer_workspace(record_id: &str, payload: &Value) -> bool {
    let Some(rest) = record_id.strip_prefix("BC-") else {
        return false;
    };
    let Some((date, suffix)) = rest.split_once('-') else {
        return false;
    };
    if date.len() != 6
        || !date.bytes().all(|b| b.is_ascii_digit())
        || suffix.is_empty()
        || suffix.len() > 80
        || !suffix
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return false;
    }
    let customer = &payload["customer"];
    let Some(marker) = customer["syncEnrollment"].as_object() else {
        return false;
    };
    let fields = [
        "kind",
        "version",
        "actorId",
        "deviceId",
        "confirmedAt",
        "sourceCustomerId",
    ];
    customer["id"].as_str() == Some(record_id)
        && customer["synthetic"].as_bool() == Some(true)
        && customer["syncScope"].as_str() == Some("customerWorkspaces")
        && marker.len() == fields.len()
        && fields.iter().all(|key| marker.contains_key(*key))
        && marker["kind"].as_str() == Some("confirmed-demo")
        && marker["version"].as_u64() == Some(1)
        && marker["sourceCustomerId"].as_str() == Some(record_id)
        && ["actorId", "deviceId"].iter().all(|key| {
            marker[*key]
                .as_str()
                .map(|value| {
                    !value.is_empty()
                        && value.encode_utf16().count() <= 128
                        && value.trim() == value
                })
                .unwrap_or(false)
        })
        && marker["confirmedAt"]
            .as_str()
            .map(is_enrollment_timestamp)
            .unwrap_or(false)
}

// Match the shared enrollment contract without accepting a rolled-over calendar
// date (for example, February 30) or coercing a malformed timestamp into one.
fn is_enrollment_timestamp(value: &str) -> bool {
    let bytes = value.as_bytes();
    if !(20..=29).contains(&bytes.len()) || !value.is_ascii() {
        return false;
    }
    if bytes[4] != b'-'
        || bytes[7] != b'-'
        || bytes[10] != b'T'
        || bytes[13] != b':'
        || bytes[16] != b':'
    {
        return false;
    }
    let digits = |start: usize, end: usize| -> Option<u32> {
        let slice = &bytes[start..end];
        if !slice.iter().all(u8::is_ascii_digit) {
            return None;
        }
        Some(
            slice
                .iter()
                .fold(0, |number, digit| number * 10 + u32::from(digit - b'0')),
        )
    };
    let (Some(year), Some(month), Some(day), Some(hour), Some(minute), Some(second)) = (
        digits(0, 4),
        digits(5, 7),
        digits(8, 10),
        digits(11, 13),
        digits(14, 16),
        digits(17, 19),
    ) else {
        return false;
    };
    let max_day = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) => 29,
        2 => 28,
        _ => return false,
    };
    if day == 0 || day > max_day || hour > 23 || minute > 59 || second > 59 {
        return false;
    }
    let mut offset = 19;
    if bytes[offset] == b'.' {
        offset += 1;
        let start = offset;
        while offset < bytes.len() && bytes[offset].is_ascii_digit() {
            offset += 1;
        }
        if !(1..=3).contains(&(offset - start)) {
            return false;
        }
    }
    if offset >= bytes.len() {
        return false;
    }
    if bytes[offset] == b'Z' {
        return offset + 1 == bytes.len();
    }
    if !matches!(bytes[offset], b'+' | b'-')
        || offset + 6 != bytes.len()
        || bytes[offset + 3] != b':'
    {
        return false;
    }
    matches!((digits(offset + 1, offset + 3), digits(offset + 4, offset + 6)),
        (Some(hours), Some(minutes)) if hours <= 23 && minutes <= 59)
}

fn is_synthetic_customer_workspace_id(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 45 || !value.starts_with("BC-SYNTH-") {
        return false;
    }
    let uuid = &value[9..];
    for (index, byte) in uuid.bytes().enumerate() {
        match index {
            8 | 13 | 18 | 23 => {
                if byte != b'-' {
                    return false;
                }
            }
            14 => {
                if byte != b'4' {
                    return false;
                }
            }
            19 => {
                if !matches!(byte, b'8' | b'9' | b'a' | b'b' | b'A' | b'B') {
                    return false;
                }
            }
            _ => {
                if !byte.is_ascii_hexdigit() {
                    return false;
                }
            }
        }
    }
    true
}

fn validate_manage_staff_input(input: &Value) -> Result<(), Value> {
    let action = input
        .get("action")
        .and_then(Value::as_str)
        .ok_or_else(|| paired_error("INVALID_ARGUMENT", "manage staff action is required"))?;
    if !matches!(action, "create" | "update" | "reset-pin") {
        return Err(paired_error(
            "INVALID_ARGUMENT",
            "manage staff action must be create, update, or reset-pin",
        ));
    }
    if matches!(action, "update" | "reset-pin") {
        let staff_id = input
            .get("staffId")
            .and_then(Value::as_str)
            .unwrap_or_default();
        require_non_empty("staffId", staff_id)?;
    }
    if !input.is_object() {
        return Err(paired_error(
            "INVALID_ARGUMENT",
            "manage staff input must be an object",
        ));
    }
    Ok(())
}

#[cfg(windows)]
fn validate_desktop_manage_staff_input(input: &Value) -> Result<(), Value> {
    let action = input
        .get("action")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if matches!(action, "recovery-approve" | "recovery-complete" | "recovery-cancel"
        | "director-recovery-status" | "director-recovery-request" | "director-recovery-cancel" | "director-recovery-complete"
        | "director-recovery-email-preview" | "director-recovery-email-send" | "director-recovery-email-verify") {
        let object = input.as_object().ok_or_else(|| paired_error("INVALID_ARGUMENT", "Recovery input is required"))?;
        if object.len() != 2 || !object.contains_key("input") {
            return Err(paired_error("INVALID_ARGUMENT", "Recovery accepts action and input only"));
        }
        let values = input["input"].as_object().ok_or_else(|| paired_error("INVALID_ARGUMENT", "Recovery fields are required"))?;
        let names: &[&str] = match action {
            "recovery-approve" => &["actorStaffId", "targetStaffId", "managerPin"],
            "recovery-complete" => &["approvalId", "token", "newPin"],
            "director-recovery-status" | "director-recovery-request" => &["staffId"],
            "director-recovery-cancel" => &["staffId", "requestId"],
            "director-recovery-complete" => &["staffId", "requestId", "newPin"],
            "director-recovery-email-preview" | "director-recovery-email-send" => &["staffId", "requestId"],
            "director-recovery-email-verify" => &["staffId", "requestId", "challengeId", "code"],
            _ => &["approvalId", "token"],
        };
        if values.len() != names.len() || names.iter().any(|name| values.get(*name).and_then(Value::as_str).map_or(true, |v| v.is_empty() || v.len() > 256)) {
            return Err(paired_error("INVALID_ARGUMENT", "Invalid recovery fields"));
        }
        for name in ["managerPin", "newPin", "code"] {
            if let Some(value) = values.get(name).and_then(Value::as_str) {
                if value.len() != 6 || !value.bytes().all(|b| b.is_ascii_digit()) {
                    return Err(paired_error("INVALID_ARGUMENT", "PIN must be six digits"));
                }
            }
        }
        return Ok(());
    }
    if !matches!(action, "bootstrap-hq-status" | "bootstrap-hq") {
        return validate_manage_staff_input(input);
    }
    let object = input
        .as_object()
        .ok_or_else(|| paired_error("INVALID_ARGUMENT", "manage staff input must be an object"))?;
    if action == "bootstrap-hq-status" {
        return if object.len() == 1 {
            Ok(())
        } else {
            Err(paired_error(
                "INVALID_ARGUMENT",
                "HQ status accepts only action",
            ))
        };
    }
    if object.len() != 2 || !object.contains_key("input") {
        return Err(paired_error(
            "INVALID_ARGUMENT",
            "HQ setup accepts action and input only",
        ));
    }
    let fields = input["input"]
        .as_object()
        .ok_or_else(|| paired_error("INVALID_ARGUMENT", "HQ setup input is required"))?;
    if fields.len() != 4
        || fields.keys().any(|key| {
            !matches!(
                key.as_str(),
                "displayName" | "managerPin" | "pin" | "confirmed"
            )
        })
    {
        return Err(paired_error(
            "INVALID_ARGUMENT",
            "HQ setup contains unsupported fields",
        ));
    }
    let name = fields["displayName"].as_str().unwrap_or_default().trim();
    if name.is_empty() || name.chars().count() > 80 || fields["confirmed"] != true {
        return Err(paired_error(
            "INVALID_ARGUMENT",
            "HQ setup requires a name and explicit confirmation",
        ));
    }
    for key in ["managerPin", "pin"] {
        let pin = fields[key].as_str().unwrap_or_default();
        if pin.len() != 6 || !pin.bytes().all(|byte| byte.is_ascii_digit()) {
            return Err(paired_error(
                "PIN_INVALID",
                "HQ setup requires six digit PINs",
            ));
        }
    }
    Ok(())
}

fn validate_edit_session_request(request: &Value) -> Result<(), Value> {
    let object = request.as_object().ok_or_else(|| {
        paired_error("INVALID_ARGUMENT", "edit session request must be an object")
    })?;
    for key in object.keys() {
        if !matches!(
            key.as_str(),
            "action"
                | "customerId"
                | "recordKind"
                | "recordId"
                | "leaseId"
                | "generation"
                | "acknowledgedOperationId"
        ) {
            return Err(paired_error(
                "INVALID_ARGUMENT",
                "edit session request contains unsupported fields",
            ));
        }
    }
    let action = object
        .get("action")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if !matches!(
        action,
        "presence" | "acquire" | "heartbeat" | "request-handoff" | "release"
    ) {
        return Err(paired_error(
            "INVALID_ARGUMENT",
            "edit session action is not supported",
        ));
    }
    require_json_string(object.get("customerId"), "customerId")?;
    require_json_string(object.get("recordId"), "recordId")?;
    let record_kind = object
        .get("recordKind")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if !matches!(record_kind, "careRecord" | "chartSession") {
        return Err(paired_error(
            "INVALID_ARGUMENT",
            "edit session recordKind must be careRecord or chartSession",
        ));
    }
    if matches!(action, "heartbeat" | "request-handoff" | "release") {
        require_json_string(object.get("leaseId"), "leaseId")?;
    }
    if let Some(generation) = object.get("generation") {
        if generation.as_u64().is_none() {
            return Err(paired_error(
                "INVALID_ARGUMENT",
                "edit session generation must be an unsigned integer",
            ));
        }
    }
    Ok(())
}

fn require_json_string(value: Option<&Value>, field: &str) -> Result<(), Value> {
    if value
        .and_then(Value::as_str)
        .map(|text| !text.trim().is_empty() && text.len() <= 256)
        == Some(true)
    {
        return Ok(());
    }
    Err(paired_error(
        "INVALID_ARGUMENT",
        &format!("{field} is required"),
    ))
}

fn valid_sync_request_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 160
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-._~".contains(&c))
}

fn attach_sync_request_id(mut payload: Value, request_id: Option<String>) -> Result<Value, Value> {
    if let Some(id) = request_id {
        if !valid_sync_request_id(&id) {
            return Err(paired_error("INVALID_REQUEST", "Invalid sync request ID"));
        }
        payload["syncRequestId"] = Value::String(id);
    }
    Ok(payload)
}

fn attach_sync_request_progress(
    mut payload: Value,
    progress: Option<Value>,
) -> Result<Value, Value> {
    if let Some(progress) = progress.filter(|value| !value.is_null()) {
        let invalid = || paired_error("INVALID_REQUEST", "Invalid sync request progress");
        let object = progress.as_object().ok_or_else(invalid)?;
        if object.keys().any(|key| {
            !matches!(
                key.as_str(),
                "requestId"
                    | "phase"
                    | "pendingCount"
                    | "failedCount"
                    | "receivedCount"
                    | "appliedThroughServerSeq"
                    | "applyStatus"
            )
        }) || !progress
            .get("requestId")
            .and_then(Value::as_str)
            .is_some_and(valid_sync_request_id)
            || !matches!(
                progress.get("phase").and_then(Value::as_str),
                Some("received" | "completed")
            )
        {
            return Err(invalid());
        }
        for key in [
            "pendingCount",
            "failedCount",
            "receivedCount",
            "appliedThroughServerSeq",
        ] {
            if object.contains_key(key)
                && !progress
                    .get(key)
                    .and_then(Value::as_u64)
                    .is_some_and(|value| value <= 9_007_199_254_740_991)
            {
                return Err(invalid());
            }
        }
        if object.contains_key("applyStatus")
            && !matches!(
                progress.get("applyStatus").and_then(Value::as_str),
                Some("success" | "failed")
            )
        {
            return Err(invalid());
        }
        payload["syncRequestProgress"] = progress;
    }
    Ok(payload)
}

fn sync_push_payload(operations: Vec<Value>, last_pulled_server_seq: Option<u64>) -> Value {
    json!({
        "operations": operations,
        "lastPulledServerSeq": last_pulled_server_seq.unwrap_or(0)
    })
}

#[cfg(test)]
pub(crate) fn canonical_json(value: &Value) -> String {
    match value {
        Value::Null => "null".to_string(),
        Value::Bool(value) => value.to_string(),
        Value::Number(value) => value.to_string(),
        Value::String(value) => serde_json::to_string(value).expect("string serialization failed"),
        Value::Array(items) => {
            let body = items
                .iter()
                .map(canonical_json)
                .collect::<Vec<_>>()
                .join(",");
            format!("[{body}]")
        }
        Value::Object(object) => {
            let mut sorted = Map::new();
            let mut keys = object.keys().collect::<Vec<_>>();
            keys.sort();
            for key in keys {
                sorted.insert(key.clone(), object.get(key).cloned().unwrap_or(Value::Null));
            }
            let body = sorted
                .iter()
                .map(|(key, value)| {
                    format!(
                        "{}:{}",
                        serde_json::to_string(key).expect("key serialization failed"),
                        canonical_json(value)
                    )
                })
                .collect::<Vec<_>>()
                .join(",");
            format!("{{{body}}}")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mobile_workspace_only_accepts_opaque_handles_and_a_single_confirmed_review() {
        let id = "85e2405a-8254-4459-a651-f49ce179fb9d";
        let member = json!({"action":"begin","sessionId":id});
        assert!(validate_mobile_workspace(&member).is_ok());
        for field in ["subject","role","mode","ownerKey","endpoint","approval","accountProof"] {
            let mut changed = member.clone();
            changed[field] = json!("client-value");
            assert!(validate_mobile_workspace(&changed).is_err());
        }
        let mut entry = json!({"action":"open","sessionId":id,"workspaceId":id,"local":false,
            "staffId":"직원","pin":"123456"});
        assert!(validate_staff_field(&entry).is_ok());
        let roster = json!({"action":"roster","sessionId":id});
        assert!(validate_staff_field(&roster).is_ok());
        for key in ["staffId", "pin", "storeId", "viaRelay", "local"] {
            let mut extra = roster.clone();
            extra[key] = json!(true);
            assert!(validate_staff_field(&extra).is_err());
        }
        let mut external = json!({"action":"open","sessionId":id,"local":false,"viaRelay":true,
            "staffId":"직원","pin":"123456"});
        assert!(validate_staff_field(&external).is_ok());
        external["local"] = json!(true);
        assert!(validate_staff_field(&external).is_err());
        external["local"] = json!(false);
        external["viaRelay"] = json!("host");
        assert!(validate_staff_field(&external).is_err());
        external["viaRelay"] = json!(true);
        external["workspaceId"] = json!(id);
        assert!(validate_staff_field(&external).is_err());
        entry["workspaceId"] = json!("user");
        assert!(validate_staff_field(&entry).is_err());
        let mut chart = json!({"action":"vault","sessionId":id,"request":{"action":"save","id":id,
            "expectedRevision":0,"title":"","date":"2026-12-21","blocks":[],
            "annotationsByView":{},"pendingDrawingText":""}});
        assert!(validate_mobile_workspace(&chart).is_ok());
        chart["action"] = json!("archive");
        assert!(validate_staff_field(&chart).is_err());
        chart["request"] = json!({"action":"read","id":id});
        assert!(validate_staff_field(&chart).is_ok());
        let mut send = json!({"action":"transfer","sessionId":id,"request":{"action":"review","source":"personal",
            "customerId":"C","visitId":"V","id":id,"revision":1}});
        assert!(validate_staff_field(&send).is_ok());
        send["request"]["document"] = json!({});
        assert!(validate_staff_field(&send).is_err());
        send["request"] = json!({"action":"commit","reviewId":id,"confirmed":false});
        assert!(validate_staff_field(&send).is_err());
        send["request"]["confirmed"] = json!(true);
        assert!(validate_staff_field(&send).is_ok());
        send["request"]["transferId"] = json!(id);
        assert!(validate_staff_field(&send).is_err());
        send["action"] = json!("exchange");
        send["request"] = json!({"scope":"assigned-import-v1","sessionId":id,"customerId":"C","sequence":1,"version":1});
        assert!(validate_staff_field(&send).is_err());
        assert_eq!(native_plugin_error("[FIELD_MEMBER_MISMATCH] - FIELD_MEMBER_MISMATCH")["code"],"FIELD_MEMBER_MISMATCH");
        assert_eq!(native_plugin_error("[PERSONAL_CONFLICT] - PERSONAL_CONFLICT")["code"],"PERSONAL_CONFLICT");
    }

    #[test]
    fn staff_field_uses_separate_commands_and_never_forwards_an_identity_override() {
        let id = "85e2405a-8254-4459-a651-f49ce179fb9d";
        let open = json!({"action":"open","staffId":"검수 직원","pin":"012345","local":true,"sessionId":id});
        assert!(validate_staff_field(&open).is_ok());
        for (k, value) in [("sessionId", json!("")), ("role", json!("director")), ("pin", json!(123456)),
            ("local", json!("false")), ("action", json!("sync")), ("ticket", json!("test"))] {
            let mut bad = open.clone();
            bad[k] = value;
            assert!(validate_staff_field(&bad).is_err());
        }
        let mut exchange = json!({"action":"exchange","sessionId":id,"request":{
            "scope":"assigned-charts-v1","customerId":"assigned","sequence":1,"version":1,"sessionId":id}});
        assert!(validate_staff_field(&exchange).is_ok());
        exchange["request"]["scope"] = json!("assigned-preview-v1");
        exchange["request"]["customerId"] = json!("synthetic");
        exchange["request"]["records"] = json!([]);
        assert!(validate_staff_field(&exchange).is_ok());
        exchange["request"]["endpoint"] = json!("invalid");
        assert!(validate_staff_field(&exchange).is_err());
        let mut read = json!({"action":"vault","sessionId":id,"request":{"action":"read","expected":{
            "staffId":"employee","storeId":"trial","deviceId":"tablet","realmId":"demo"}}});
        assert!(validate_staff_field(&read).is_ok());
        read["request"]["action"] = json!("clear");
        assert!(validate_staff_field(&read).is_err());
        assert_eq!(native_plugin_error("[FIELD_NOT_PREPARED] - FIELD_NOT_PREPARED")["code"], "FIELD_NOT_PREPARED");
        for reason in ["FIELD_LOCK_REQUIRED", "[FIELD_LOCK_REQUIRED] - FIELD_LOCK_REQUIRED"] {
            assert_eq!(native_plugin_error(reason)["code"], "FIELD_LOCK_REQUIRED");
        }
        assert_eq!(native_plugin_error("FIELD_LOCK_REQUIRED_OTHER")["code"], "NATIVE_PLUGIN_ERROR");
        assert_eq!(native_plugin_error("[ASSIGNED_TOO_LARGE] - ASSIGNED_TOO_LARGE")["code"], "ASSIGNED_TOO_LARGE");
    }

    #[cfg(windows)]
    #[test]
    fn direct_office_input_is_store_development_desktop_only() {
        let old = json!({"expected": {}});
        for enabled in [false, true] {
            assert!(validate_desktop_work_status(&old, enabled).is_ok());
        }
        for action in ["status", "verify"] {
            let input = json!({"expected": {}, "directOffice": {"action": action,
                "requestId": "ba8e61a3-c924-4a71-a6c7-e9162ee36699"}});
            assert!(validate_store_work_entitlement_status_input(&input).is_err());
            assert!(validate_desktop_work_status(&input, false).is_err());
            assert!(validate_desktop_work_status(&input, true).is_ok());
            for (path, value) in [("/directOffice/action", json!("grant")),
                ("/directOffice/requestId", json!("ba8e61a3-c924-1a71-a6c7-e9162ee36699")),
                ("/directOffice", Value::Null), ("/expected", Value::Null)] {
                let mut invalid = input.clone();
                *invalid.pointer_mut(path).unwrap() = value;
                assert!(validate_desktop_work_status(&invalid, true).is_err());
            }
            let mut extra = input.clone();
            extra["directOffice"]["storeId"] = json!("other");
            assert!(validate_desktop_work_status(&extra, true).is_err());
            let mut extra = input.clone();
            extra["source"] = json!("other");
            assert!(validate_desktop_work_status(&extra, true).is_err());
        }
    }

    #[test]
    fn customer_terminal_ledger_bridge_keeps_employee_and_customer_ids_out_of_mobile_input() {
        for request in [
            json!({"action":"terminal-request","requestId":"r","operation":"overview","payload":{}}),
            json!({"action":"terminal-request","requestId":"r","operation":"overview","payload":{"offset":50,"revision":"a".repeat(64)}}),
            json!({"action":"terminal-request","requestId":"r","operation":"prepare","payload":{"rowId":"charge:one","revision":"a".repeat(64)}}),
            json!({"action":"terminal-request","requestId":"r","operation":"signature-read","payload":{"id":"one"}}),
            json!({"action":"terminal-status","requestId":"r"}),json!({"action":"terminal-end","requestId":"r"}),
            json!({"action":"terminal-cancel","requestId":"r","id":"one"})
        ] {
            assert!(validate_customer_signature_input(&json!({"request":request}),true).is_ok());
            assert!(validate_customer_signature_input(&json!({"request":request}),false).is_err());
            for key in ["actorId","customerId","authGrantId","deviceId"] {
                let mut forged=request.clone();forged[key]=json!("foreign");
                assert!(validate_customer_signature_input(&json!({"request":forged}),true).is_err());
                if request["payload"].is_object() {let mut nested=request.clone();nested["payload"][key]=json!("foreign");assert!(validate_customer_signature_input(&json!({"request":nested}),true).is_err());}
            }
        }
        for payload in [json!({"offset":-1}),json!({"offset":1.5}),json!({"revision":"bad"})] {
            assert!(validate_customer_signature_input(&json!({"request":{"action":"terminal-request","requestId":"r","operation":"overview","payload":payload}}),true).is_err());
        }
    }

    #[test]
    fn customer_terminal_bridge_limits_standby_home_and_next_requests_to_mobile() {
        for request in [json!({"action":"customer-home","id":"assigned","requestId":"home"}), json!({"action":"customer-next","requestId":"next"}), json!({"action":"customer-standby","requestId":"standby"}), json!({"action":"customer-lobby","requestId":"lobby"})] {
            assert!(validate_customer_signature_input(&json!({"request":request}), true).is_ok());
            assert!(validate_customer_signature_input(&json!({"request":request}), false).is_err());
            for key in ["actorId", "deviceId", "customerId", "expected"] {
                let mut changed=request.clone();changed[key]=json!("forged");
                assert!(validate_customer_signature_input(&json!({"request":changed}), true).is_err());
            }
            let mut missing=request.clone();missing.as_object_mut().unwrap().remove("requestId");
            assert!(validate_customer_signature_input(&json!({"request":missing}), true).is_err());
        }
    }

    #[test]
    fn customer_terminal_search_and_selection_keep_store_and_staff_claims_out() {
        for (operation,payload) in [
            ("search",json!({"query":"가상","unsignedOnly":true})),
            ("select",json!({"customerId":"chosen-customer"})),
        ] {
            let request=json!({"action":"terminal-request","requestId":"r","operation":operation,"payload":payload});
            assert!(validate_customer_signature_input(&json!({"request":request}),true).is_ok());
            assert!(validate_customer_signature_input(&json!({"request":request}),false).is_err());
            for key in ["storeId","staffId","authGrantId","deviceId"] {
                let mut changed=request.clone();changed["payload"][key]=json!("forged");
                assert!(validate_customer_signature_input(&json!({"request":changed}),true).is_err());
            }
        }
        for payload in [json!({"query":"김"}),json!({"query":"가상","unsignedOnly":"true"}),json!({"customerId":""})] {
            let operation=if payload.get("query").is_some(){"search"}else{"select"};
            assert!(validate_customer_signature_input(&json!({"request":{"action":"terminal-request","requestId":"r","operation":operation,"payload":payload}}),true).is_err());
        }
    }

    #[test]
    fn customer_signature_bridge_separates_pc_authority_and_mobile_handoff() {
        let expected = json!({"realmId":"demo-store", "storeId":"store-1", "deviceId":"pc-1",
            "actorId":"staff-1", "authorizationId":"grant-1", "generation":2});
        let pc = json!({"expected":expected, "request":{"action":"devices"}});
        assert!(validate_customer_signature_input(&pc, false).is_ok());
        assert!(validate_customer_signature_input(&pc, true).is_err());
        let pc_intake = json!({"expected":pc["expected"],"request":{"action":"submit-pc-intake","id":"pc-form","requestId":"pc-request","storeName":"sample","form":{"version":2}}});
        assert!(validate_customer_signature_input(&pc_intake, false).is_ok());
        assert!(validate_customer_signature_input(&json!({"request":pc_intake["request"]}), true).is_err());
        let status = json!({"request":{"action":"status"}});
        assert!(validate_customer_signature_input(&status, true).is_ok());
        assert!(validate_customer_signature_input(&status, false).is_err());
        let begin = json!({"request":{"action":"begin", "id":"handoff-1"}});
        assert!(validate_customer_signature_input(&begin, true).is_ok());
        for action in ["devices", "prepare", "list", "read", "end"] {
            assert!(validate_customer_signature_input(&json!({"request":{"action":action}}), true).is_err());
        }
        let mut submit = json!({"request":{"action":"submit", "id":"handoff-1", "requestId":"request-1",
            "signaturePng":"data:image/png;base64,AAAAAAAAAAAAAAAA", "choices":{"consent":"agree"},
            "signer":{"role":"customer", "name":"Synthetic"}}});
        assert!(validate_customer_signature_input(&submit, true).is_ok());
        let mut declined = submit.clone();
        declined["request"]["signaturePng"] = Value::Null;
        declined["request"]["signer"] = Value::Null;
        declined["request"]["decision"] = json!("declined");
        assert!(validate_customer_signature_input(&declined, true).is_ok());
        declined["request"].as_object_mut().unwrap().remove("decision");
        assert!(validate_customer_signature_input(&declined, true).is_err());
        submit["request"]["deviceId"] = json!("another-phone");
        assert!(validate_customer_signature_input(&submit, true).is_err());
    }

    #[test]
    fn terminal_ledger_approval_and_work_stay_on_their_separate_native_paths() {
        let expected = json!({"realmId":"realm", "storeId":"store", "deviceId":"store-pc",
            "actorId":"manager", "authorizationId":"grant", "generation":2});
        let approval = json!({"expected":expected, "request":{"action":"terminal-ledger-approve", "targetDeviceId":"tablet"}});
        assert!(validate_customer_signature_input(&approval, false).is_ok());
        assert!(validate_customer_signature_input(&json!({"request":approval["request"]}), true).is_err());
        let mut missing_target = approval.clone();
        missing_target["request"]["targetDeviceId"] = Value::Null;
        assert!(validate_customer_signature_input(&missing_target, false).is_err());
        let work = json!({"request":{"action":"terminal-ledger-work","requestId":"operation-id",
            "operation":"staff-ledger-save","payload":{"token":"temporary-permit","input":{}}}});
        assert!(validate_customer_signature_input(&work, true).is_ok());
        assert!(validate_customer_signature_input(&json!({"expected":expected,"request":work["request"]}), false).is_err());
        let mut unrelated = work.clone();
        unrelated["request"]["operation"] = json!("intake-list");
        assert!(validate_customer_signature_input(&unrelated, true).is_err());
        let mut attributed = work;
        attributed["request"]["actorId"] = json!("claimed-director");
        assert!(validate_customer_signature_input(&attributed, true).is_err());
        let mut password = json!({"expected":expected,"request":{"action":"terminal-ledger-password","targetDeviceId":"tablet",
            "operation":"set","password":"01358972"}});
        assert!(validate_customer_signature_input(&password, false).is_ok());
        assert!(validate_customer_signature_input(&json!({"request":password["request"]}), true).is_err());
        password["request"]["password"] = json!("123456");
        assert!(validate_customer_signature_input(&password, false).is_err());
    }

    #[test]
    fn work_entitlement_accepts_legacy_and_explicit_pc_master_capabilities() {
        let legacy = json!({ "expected": {}, "request": { "action": "issue", "requestId": "123e4567-e89b-42d3-a456-426614174000" } });
        assert!(validate_store_work_entitlement_input(&legacy).is_ok());
        let mut current = legacy.clone(); current["request"]["supportsFreeLight"] = json!(true);
        assert!(validate_store_work_entitlement_input(&current).is_ok());
        let mut reuse = current.clone(); reuse["preferCurrentProof"] = json!(true);
        assert_eq!(validate_store_work_entitlement_input(&reuse).is_ok(), cfg!(windows));
        for value in [json!(false), json!(null), json!("true")] {
            reuse["preferCurrentProof"] = value;
            assert!(validate_store_work_entitlement_input(&reuse).is_err());
        }
        for base in [&legacy, &current] {
            let mut master = base.clone(); master["request"]["supportsMasterOverride"] = json!(true);
            assert_eq!(validate_store_work_entitlement_input(&master).is_ok(), cfg!(windows));
            let mut extra = master.clone(); extra["request"]["planId"] = json!("hard");
            assert!(validate_store_work_entitlement_input(&extra).is_err());
        }
        let mut role_access = current.clone(); role_access["request"]["supportsRoleFeatureAccess"] = json!(true);
        assert!(validate_store_work_entitlement_input(&role_access).is_ok());
        for flag in ["supportsFreeLight", "supportsMasterOverride", "supportsRoleFeatureAccess"] {
            for value in [json!(false), json!(null), json!("true"), json!(1)] {
                let mut invalid = legacy.clone(); invalid["request"][flag] = value;
                assert!(validate_store_work_entitlement_input(&invalid).is_err());
            }
        }
        let mut extra = current.clone(); extra["request"]["planId"] = json!("hard");
        assert!(validate_store_work_entitlement_input(&extra).is_err());
        let mut unknown = legacy.clone(); unknown["request"]["supportsPaid"] = json!(true);
        assert!(validate_store_work_entitlement_input(&unknown).is_err());
    }

    #[test]
    fn subscription_site_only_opens_the_fixed_https_entry_with_a_bounded_handoff() {
        let port = crate::desktop_channel::STORE_BRIDGE_PORT.to_string();
        let valid = format!("https://bodyconditioner.kr/charting/subscription#handoff={}&bridgePort={port}", "a".repeat(43));
        assert_eq!(strict_store_subscription_site_url(&json!({ "data": { "state": "opened", "url": valid } })).unwrap(), valid);
        for url in [valid.replace("https://", "http://"), valid.replace("bodyconditioner.kr/", "bodyconditioner.kr.evil/"),
            valid.replace("/charting/subscription#", "/other#"), format!("{}&redirect=https://evil.invalid", valid),
            valid.replace(&port, "0"), valid.replace(&port, "65536"), valid.replace("#handoff=", "?handoff=")] {
            assert!(strict_store_subscription_site_url(&json!({ "data": { "state": "opened", "url": url } })).is_err());
        }
        assert!(validate_store_subscription_site_input(&json!({ "expected": {}, "request": { "action": "start" } })).is_ok());
        assert!(validate_store_subscription_site_input(&json!({ "expected": {}, "request": { "action": "start", "url": "https://evil.invalid" } })).is_err());
        assert!(validate_store_subscription_site_input(&json!({ "expected": {}, "request": { "action": "exchange" } })).is_err());
    }
    #[test]
    fn support_site_only_opens_the_fixed_https_entry_with_a_bounded_handoff() {
        let port = crate::desktop_channel::STORE_BRIDGE_PORT.to_string();
        let valid = format!("https://bodyconditioner.kr/charting/support/send#handoff={}&bridgePort={port}", "a".repeat(43));
        assert_eq!(strict_store_support_site_url(&json!({ "data": { "state": "opened", "url": valid } })).unwrap(), valid);
        for url in [valid.replace("https://", "http://"), valid.replace("bodyconditioner.kr/", "bodyconditioner.kr.evil/"),
            valid.replace("/charting/support/send#", "/other#"), format!("{}&redirect=https://evil.invalid", valid),
            valid.replace(&port, "43185"), valid.replace(&port, "0"), valid.replace(&port, "65536"), valid.replace("#handoff=", "?handoff=")] {
            assert!(strict_store_support_site_url(&json!({ "data": { "state": "opened", "url": url } })).is_err());
        }
        assert!(validate_store_support_site_input(&json!({ "expected": {}, "request": { "action": "start" } })).is_ok());
        assert!(validate_store_support_site_input(&json!({ "expected": {}, "request": { "action": "start", "url": "https://evil.invalid" } })).is_err());
        assert!(validate_store_support_site_input(&json!({ "expected": {}, "request": { "action": "exchange" } })).is_err());
    }
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::thread;

    #[test]
    fn customer_device_result_command_rejects_renderer_native_inventory() {
        let input = json!({
            "expected": { "realmId":"realm", "storeId":"store", "deviceId":"pc",
                "actorId":"manager", "authorizationId":"grant", "generation":1 },
            "request": { "action":"status", "storeId":"store" },
            "inventory": { "inspectionComplete":true, "items":[] }
        });
        assert!(validate_customer_data_request_input(&input).is_err());
        let mut action = input.clone(); action.as_object_mut().unwrap().remove("inventory");
        action["action"] = json!("customer-data-request-native-result");
        assert!(validate_customer_data_request_input(&action).is_err());
    }

    #[test]
    fn customer_data_request_bridge_rejects_cross_store_and_uncaptured_identity() {
        let input = json!({
            "expected": { "realmId": "realm", "storeId": "store", "deviceId": "pc",
                "actorId": "manager", "authorizationId": "grant", "generation": 1 },
            "request": { "action": "status", "storeId": "store" }
        });
        assert!(validate_customer_data_request_input(&input).is_ok());
        let mut other_store = input.clone();
        other_store["request"]["storeId"] = json!("another-store");
        assert!(validate_customer_data_request_input(&other_store).is_err());
        let mut missing_session = input.clone();
        missing_session["expected"].as_object_mut().unwrap().remove("authorizationId");
        assert!(validate_customer_data_request_input(&missing_session).is_err());
        let mut extra_claim = input.clone();
        extra_claim["authorized"] = json!(true);
        assert!(validate_customer_data_request_input(&extra_claim).is_err());
        let mut oversized = input.clone();
        oversized["request"]["payload"] = json!("가".repeat(400_000));
        assert!(validate_customer_data_request_input(&oversized).is_err());
    }


    #[test]
    fn store_subscription_refund_requires_exact_confirmation_and_original_request() {
        let expected = json!({ "organizationId": "org", "storeId": "store" });
        let preview = json!({ "expected": expected, "request": { "action": "previewRefund", "requestId": "123e4567-e89b-42d3-a456-426614174000", "subscriptionId": "subscription-1", "confirmed": true }});
        assert!(validate_store_subscription_input(&preview).is_ok());
        let mut with_order = preview.clone();
        with_order["request"]["orderId"] = json!("original-order");
        assert!(validate_store_subscription_input(&with_order).is_ok());
        let confirm = json!({ "expected": expected, "request": { "action": "confirmRefund", "requestId": "123e4567-e89b-42d3-a456-426614174001",
            "previewRequestId": "123e4567-e89b-42d3-a456-426614174000", "previewHash": "a".repeat(64), "subscriptionId": "subscription-1", "orderId": "original-order", "refundAmount": 32000, "confirmed": true }});
        assert!(validate_store_subscription_input(&confirm).is_ok());
        for (key, value) in [("confirmed", json!(false)), ("refundAmount", json!(0)), ("refundAmount", json!(-1)), ("refundAmount", json!(1.5)), ("refundAmount", json!(9007199254740992_u64)), ("previewHash", json!("x".repeat(64))), ("previewRequestId", json!("other")), ("orderId", json!(""))] {
            let mut bad = confirm.clone(); bad["request"][key] = value;
            assert!(validate_store_subscription_input(&bad).is_err(), "accepted {key}");
        }
        let mut extra = confirm.clone(); extra["request"]["providerPaymentId"] = json!("private");
        assert!(validate_store_subscription_input(&extra).is_err());
        let recover = json!({ "expected": expected, "request": { "action": "reconcileRefund", "requestId": "123e4567-e89b-42d3-a456-426614174002", "refundRequestId": "123e4567-e89b-42d3-a456-426614174001", "confirmed": true }});
        assert!(validate_store_subscription_input(&recover).is_ok());
        let mut bad = recover.clone(); bad["request"].as_object_mut().unwrap().remove("refundRequestId");
        assert!(validate_store_subscription_input(&bad).is_err());
        let mut extra_preview = preview.clone(); extra_preview["request"]["amountOverride"] = json!(1);
        assert!(validate_store_subscription_input(&extra_preview).is_err());
    }

    #[test]
    fn store_subscription_validator_accepts_condition_and_accumulated_billing_consent_only_when_explicit_true() {
        let expected = json!({ "organizationId": "org", "storeId": "store" });
        let condition = json!({ "expected": expected, "request": {
            "action": "preparePaidSubscriptionApplicationCondition",
            "requestId": "123e4567-e89b-42d3-a456-426614174000",
            "planId": "middle2",
            "confirmed": true
        }});
        assert!(validate_store_subscription_input(&condition).is_ok());

        let resume = json!({ "expected": expected, "request": {
            "action": "resumeRenewal",
            "requestId": "123e4567-e89b-42d3-a456-426614174000",
            "subscriptionId": "subscription-1",
            "confirmed": true
        }});
        assert!(validate_store_subscription_input(&resume).is_ok());
        let forged_resume = json!({ "expected": expected, "request": {
            "action": "resumeRenewal",
            "requestId": "123e4567-e89b-42d3-a456-426614174000",
            "subscriptionId": "subscription-1",
            "confirmed": true,
            "resumeOverride": true
        }});
        assert!(validate_store_subscription_input(&forged_resume).is_err());

        let base_confirm = json!({ "expected": expected, "request": {
            "action": "confirmPaidSubscriptionApplication",
            "requestId": "123e4567-e89b-42d3-a456-426614174000",
            "quoteRequestId": "123e4567-e89b-42d3-a456-426614174001",
            "quoteHash": "a".repeat(64),
            "noticeVersion": "notice-v1",
            "noticeHash": "b".repeat(64),
            "automaticBillingConsent": true,
            "confirmed": true
        }});
        assert!(validate_store_subscription_input(&base_confirm).is_ok());

        let with_consent = json!({ "expected": expected, "request": {
            "action": "confirmPaidSubscriptionApplication",
            "requestId": "123e4567-e89b-42d3-a456-426614174000",
            "quoteRequestId": "123e4567-e89b-42d3-a456-426614174001",
            "quoteHash": "a".repeat(64),
            "noticeVersion": "notice-v1",
            "noticeHash": "b".repeat(64),
            "automaticBillingConsent": true,
            "accumulatedBillingConsent": true,
            "confirmed": true
        }});
        assert!(validate_store_subscription_input(&with_consent).is_ok());

        let false_consent = json!({ "expected": expected, "request": {
            "action": "confirmPaidSubscriptionApplication",
            "requestId": "123e4567-e89b-42d3-a456-426614174000",
            "quoteRequestId": "123e4567-e89b-42d3-a456-426614174001",
            "quoteHash": "a".repeat(64),
            "noticeVersion": "notice-v1",
            "noticeHash": "b".repeat(64),
            "automaticBillingConsent": true,
            "accumulatedBillingConsent": false,
            "confirmed": true
        }});
        assert!(validate_store_subscription_input(&false_consent).is_err());
    }


    #[test]
    fn store_payment_method_registration_validator_allows_only_start_and_confirm() {
        let expected = json!({ "organizationId": "org", "storeId": "store" });
        let start = json!({ "expected": expected, "request": { "action": "start", "registration": {
            "provider": "toss-billing",
            "requestId": "123e4567-e89b-42d3-a456-426614174000",
            "customerKey": "123e4567-e89b-42d3-a456-426614174001",
            "clientKey": "test_ck_public"
        }}});
        assert!(validate_store_payment_method_registration_input(&start).is_ok());
        let secret_key = json!({ "expected": expected, "request": { "action": "start", "registration": {
            "provider": "toss-billing",
            "requestId": "123e4567-e89b-42d3-a456-426614174000",
            "customerKey": "123e4567-e89b-42d3-a456-426614174001",
            "clientKey": "test_sk_secret"
        }}});
        assert!(validate_store_payment_method_registration_input(&secret_key).is_err());

        let mut portone = json!({ "expected": expected, "request": { "action": "start", "registration": {
            "provider": "portone-billing", "requestId": "123e4567-e89b-42d3-a456-426614174000",
            "customerKey": "123e4567-e89b-42d3-a456-426614174001",
            "storeId": "store-123e4567-e89b-42d3-a456-426614174000",
            "channelKey": "channel-key-123e4567-e89b-42d3-a456-426614174001", "liveMode": false
        }}});
        assert!(validate_store_payment_method_registration_input(&portone).is_ok());
        portone["request"]["registration"]["apiSecret"] = json!("must-not-cross-native");
        assert!(validate_store_payment_method_registration_input(&portone).is_err());
        portone["request"]["registration"].as_object_mut().unwrap().remove("apiSecret");
        portone["request"]["registration"]["channelKey"] = json!("https://unrelated.invalid");
        assert!(validate_store_payment_method_registration_input(&portone).is_err());

        let confirm = json!({ "expected": expected, "request": {
            "action": "confirm",
            "sessionId": "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123456789_-",
            "requestId": "123e4567-e89b-42d3-a456-426614174000"
        }});
        assert!(validate_store_payment_method_registration_input(&confirm).is_ok());

        let leaked = json!({ "expected": expected, "request": {
            "action": "confirm",
            "sessionId": "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123456789_-",
            "requestId": "123e4567-e89b-42d3-a456-426614174000",
            "authKey": "must-not-cross-native"
        }});
        assert!(validate_store_payment_method_registration_input(&leaked).is_err());
    }

    #[test]
    fn lan_approval_payload_and_native_error_boundary_is_finite() {
        assert!(validate_lan_approval_payload(Some(json!({"sessionId":"lan_test"}))).is_ok());
        assert!(validate_lan_approval_payload(Some(Value::String("bad".into()))).is_err());
        assert!(validate_lan_approval_payload(Some(json!({"value":"x".repeat(16_385)}))).is_err());
        assert_eq!(
            windows_lan_approval_action("lan-approval-start").unwrap(),
            "lan-approval-start"
        );
        assert!(windows_lan_approval_action("start").is_err());
        for code in [
            "LAN_APPROVAL_INVALID_ACTION",
            "LAN_APPROVAL_COMMIT_MISMATCH",
            "LAN_APPROVAL_ATTEMPT_SUPERSEDED",
            "LAN_APPROVAL_BOOTSTRAP_MISMATCH",
        ] {
            assert_eq!(known_native_error_code(code), Some(code));
        }
    }

    #[test]
    fn windows_lan_approval_public_mapping_reaches_the_private_bridge() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).expect("test server bind");
        let address = listener.local_addr().expect("test server address");
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("test server accept");
            let mut request = Vec::new();
            let mut buffer = [0_u8; 4096];
            loop {
                let read = stream.read(&mut buffer).expect("test server read");
                request.extend_from_slice(&buffer[..read]);
                let Some(separator) = request.windows(4).position(|part| part == b"\r\n\r\n")
                else {
                    continue;
                };
                let headers = String::from_utf8_lossy(&request[..separator]);
                let content_length = headers
                    .lines()
                    .find_map(|line| {
                        let (name, value) = line.split_once(':')?;
                        name.eq_ignore_ascii_case("content-length")
                            .then(|| value.trim().parse::<usize>().ok())
                            .flatten()
                    })
                    .expect("content length");
                if request.len() >= separator + 4 + content_length {
                    break;
                }
            }
            let text = String::from_utf8_lossy(&request);
            assert!(text.contains("X-BC-Desktop-Token: 5656565656565656"));
            let body: Value =
                serde_json::from_str(text.split("\r\n\r\n").nth(1).expect("private bridge body"))
                    .expect("valid private bridge JSON");
            assert_eq!(body["action"], "lan-approval-status");
            assert_eq!(body["payload"], json!({}));
            let response_body =
                r#"{"ok":true,"result":{"state":"comparison","sessionId":"lan_public_fixture"}}"#;
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                response_body.len(),
                response_body
            );
            stream
                .write_all(response.as_bytes())
                .expect("test server write");
        });

        let bridge_action = windows_lan_approval_action("lan-approval-status")
            .expect("public Windows LAN action must map exactly");
        let result = crate::desktop_paired_hub::post_bridge_rpc_to_for_test(
            address,
            bridge_action,
            json!({}),
            "5656565656565656565656565656565656565656565656565656565656565656",
        )
        .expect("mapped public action must reach the actual private bridge transport");
        server.join().expect("test server join");
        assert_eq!(result["state"], "comparison");
        assert_eq!(result["sessionId"], "lan_public_fixture");
    }

    #[test]
    fn emergency_commands_keep_central_and_local_actions_separate() {
        assert!(validate_emergency_input(&json!({"action":"status"}), true).is_ok());
        assert!(validate_emergency_input(&json!({"action":"designate"}), true).is_ok());
        assert!(validate_emergency_input(&json!({"action":"designate"}), false).is_err());
        assert!(validate_emergency_input(&json!({"action":"apply-approval"}), false).is_ok());
        assert!(validate_emergency_input(&json!({"action":"apply-approval"}), true).is_err());
        assert!(validate_emergency_input(&json!({"action":"create-staff"}), false).is_err());
        assert!(validate_emergency_input(
            &json!({"action":"status", "file":"x".repeat(4096)}),
            false
        )
        .is_err());
        assert!(validate_emergency_input(&Value::Null, false).is_err());
        for code in [
            "EMERGENCY_PROOF_INVALID",
            "EMERGENCY_REQUEST_EXPIRED",
            "EMERGENCY_FILE_CANCELLED",
        ] {
            assert_eq!(known_native_error_code(code), Some(code));
        }
    }

    #[test]
    fn queue_receipts_are_bounded_native_uuid4_ids() {
        let id = "01020304-1234-4abc-8abc-0123456789ab".to_string();
        assert!(validate_receipt_ids(&[id.clone()]).is_ok());
        assert!(validate_receipt_ids(&[]).is_ok());
        assert!(validate_receipt_ids(&vec![id; 101]).is_err());
        for bad in [
            "",
            "../../secrets",
            "01020304-1234-1abc-8abc-0123456789ab",
            "01020304-1234-4abc-7abc-0123456789ab",
        ] {
            assert!(validate_receipt_ids(&[bad.to_string()]).is_err());
        }
    }

    #[test]
    fn native_json_roundtrip_keeps_every_node_binary64_fixture_bit() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../tests/fixtures/native-canonical-v1.json"
        ))
        .unwrap();
        let vectors = fixture["numbers"].as_array().unwrap();
        assert!(vectors.len() >= 8000);
        for vector in vectors {
            let text = vector["expected"].as_str().unwrap();
            let expected_bits = if text == "0" {
                0
            } else {
                u64::from_str_radix(vector["bits"].as_str().unwrap(), 16).unwrap()
            };
            // These are the actual Value parsing/serialization boundaries used
            // by Android plugin IPC and Windows bridge push AND pull responses.
            let parsed: Value = serde_json::from_str(text).unwrap();
            assert_eq!(parsed.as_f64().unwrap().to_bits(), expected_bits, "{text}");
            let forwarded = serde_json::to_vec(&parsed).unwrap();
            let reparsed: Value = serde_json::from_slice(&forwarded).unwrap();
            assert_eq!(
                reparsed.as_f64().unwrap().to_bits(),
                expected_bits,
                "{text}"
            );
        }
    }

    #[test]
    fn native_roundtrip_preserves_dated_document_and_originals() {
        let text = include_str!("../../tests/fixtures/chart-document-native.json");
        let parsed: Value = serde_json::from_str(text).unwrap();
        let forwarded: Value =
            serde_json::from_slice(&serde_json::to_vec(&parsed).unwrap()).unwrap();
        assert_eq!(parsed, forwarded);
        let document = &forwarded["payload"]["payload"]["document"];
        assert_eq!(document["origin"], "mobile");
        assert_eq!(document["blocks"][0]["size"], 19);
        assert_eq!(document["originals"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn native_json_roundtrip_preserves_actual_canvas_payload() {
        let text = include_str!("../../tests/fixtures/chart-native-sync.json");
        let parsed: Value = serde_json::from_str(text).unwrap();
        let first = &parsed["chartDraft"]["annotationsByView"]["front"][0]["points"][0];
        assert_eq!(
            first["x"].as_f64().unwrap().to_bits(),
            0.010214622525513339_f64.to_bits()
        );
        assert_eq!(
            first["y"].as_f64().unwrap().to_bits(),
            0.020189271124489358_f64.to_bits()
        );
        let forwarded: Value =
            serde_json::from_slice(&serde_json::to_vec(&parsed).unwrap()).unwrap();
        assert_eq!(parsed, forwarded);
        for view in ["front", "back", "sides"] {
            let marks = forwarded["chartDraft"]["annotationsByView"][view]
                .as_array()
                .unwrap();
            assert_eq!(marks.len(), 4);
            assert!(marks.iter().any(|mark| mark["tool"] == "brush"));
            assert!(marks.iter().any(|mark| mark["tool"] == "text"));
        }
    }

    #[cfg(windows)]
    #[test]
    fn hq_bootstrap_is_explicit_and_desktop_only() {
        let status = json!({ "action": "bootstrap-hq-status" });
        let create = json!({ "action": "bootstrap-hq", "input": { "displayName": "Test HQ", "managerPin": "123456", "pin": "654321", "confirmed": true } });
        assert!(validate_desktop_manage_staff_input(&status).is_ok());
        assert!(validate_desktop_manage_staff_input(&create).is_ok());
        assert!(validate_manage_staff_input(&status).is_err());
        assert!(validate_manage_staff_input(&create).is_err());
        for key in ["displayName", "managerPin", "pin", "confirmed"] {
            let mut missing = create.clone();
            missing["input"].as_object_mut().unwrap().remove(key);
            assert!(validate_desktop_manage_staff_input(&missing).is_err());
        }
        for (key, value) in [
            ("confirmed", json!(false)),
            ("pin", json!("short")),
            ("managerPin", json!(123456)),
            ("role", json!("hq")),
        ] {
            let mut invalid = create.clone();
            invalid["input"][key] = value;
            assert!(validate_desktop_manage_staff_input(&invalid).is_err());
        }
        assert!(validate_desktop_manage_staff_input(
            &json!({"action":"bootstrap-hq-status", "staffId":"other"})
        )
        .is_err());
        assert!(
            validate_desktop_manage_staff_input(&json!({"action":"create", "input":{}})).is_ok()
        );
    }

    #[cfg(windows)]
    #[test]
    fn manager_pin_recovery_is_explicit_desktop_only_and_rejects_extra_scope() {
        let approval = json!({"action":"recovery-approve", "input":{"actorStaffId":"manager", "targetStaffId":"employee", "managerPin":"123456"}});
        let complete = json!({"action":"recovery-complete", "input":{"approvalId":"test", "token":"test", "newPin":"654321"}});
        let cancel = json!({"action":"recovery-cancel", "input":{"approvalId":"test", "token":"test"}});
        for value in [&approval, &complete, &cancel] {
            assert!(validate_desktop_manage_staff_input(value).is_ok());
            assert!(validate_manage_staff_input(value).is_err());
            let mut extra = value.clone();
            extra["input"]["role"] = json!("hq");
            assert!(validate_desktop_manage_staff_input(&extra).is_err());
        }
        let mut invalid = approval;
        invalid["input"]["managerPin"] = json!(123456);
        assert!(validate_desktop_manage_staff_input(&invalid).is_err());
        invalid["input"]["managerPin"] = json!("12345a");
        assert!(validate_desktop_manage_staff_input(&invalid).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn director_pin_recovery_is_pc_only_and_cannot_choose_scope_or_endpoint() {
        for (action, fields) in [
            ("director-recovery-status", json!({"staffId":"manager"})),
            ("director-recovery-request", json!({"staffId":"manager"})),
            ("director-recovery-cancel", json!({"staffId":"manager", "requestId":"request"})),
            ("director-recovery-complete", json!({"staffId":"manager", "requestId":"request", "newPin":"654321"})),
            ("director-recovery-email-preview", json!({"staffId":"manager", "requestId":"request"})),
            ("director-recovery-email-send", json!({"staffId":"manager", "requestId":"request"})),
            ("director-recovery-email-verify", json!({"staffId":"manager", "requestId":"request", "challengeId":"challenge", "code":"654321"})),
        ] {
            let value = json!({"action":action, "input":fields});
            assert!(validate_desktop_manage_staff_input(&value).is_ok());
            assert!(validate_manage_staff_input(&value).is_err());
            for field in ["storeId", "endpoint", "role", "approvedBy"] {
                let mut extra = value.clone(); extra["input"][field] = json!("forged");
                assert!(validate_desktop_manage_staff_input(&extra).is_err());
            }
            if action == "director-recovery-email-verify" {
                let mut invalid = value.clone(); invalid["input"]["code"] = json!("12345a");
                assert!(validate_desktop_manage_staff_input(&invalid).is_err());
            }
        }
    }

    #[test]
    fn pull_limit_is_clamped() {
        assert_eq!(clamp_pull_limit(None), 200);
        assert_eq!(clamp_pull_limit(Some(0)), 1);
        assert_eq!(clamp_pull_limit(Some(999)), 500);
    }

    #[test]
    fn synthetic_programs_and_customer_workspaces_are_sync_push_stores() {
        let allowed = json!({
            "storeName": "programs",
            "payload": { "synthetic": true }
        });
        assert!(validate_synthetic_sync_operation(&allowed).is_ok());

        let workspace_id = "BC-SYNTH-550e8400-e29b-41d4-a716-446655440000";
        let customer_workspace = json!({
            "storeName": "customerWorkspaces",
            "recordId": workspace_id,
            "payload": { "id": workspace_id, "synthetic": true }
        });
        assert!(validate_synthetic_sync_operation(&customer_workspace).is_ok());

        let denied = json!({
            "storeName": "customers",
            "payload": { "synthetic": true }
        });
        assert_eq!(
            validate_synthetic_sync_operation(&denied).unwrap_err()["code"],
            "STORE_NOT_ALLOWED"
        );

        let ordinary_customer = json!({
            "storeName": "customerWorkspaces",
            "recordId": "BC-260823-01",
            "payload": { "id": "BC-260823-01", "synthetic": true }
        });
        assert_eq!(
            validate_synthetic_sync_operation(&ordinary_customer).unwrap_err()["code"],
            "INVALID_PAYLOAD"
        );

        let mismatched_workspace = json!({
            "storeName": "customerWorkspaces",
            "recordId": workspace_id,
            "payload": { "id": "BC-SYNTH-550e8400-e29b-41d4-a716-446655440001", "synthetic": true }
        });
        assert_eq!(
            validate_synthetic_sync_operation(&mismatched_workspace).unwrap_err()["code"],
            "INVALID_PAYLOAD"
        );
    }

    #[test]
    fn legacy_workspace_requires_exact_confirmed_demo_enrollment() {
        let id = "BC-260823-01";
        let operation = json!({
            "storeName": "customerWorkspaces", "recordId": id,
            "payload": {
                "id": id, "synthetic": true,
                "customer": {
                    "id": id, "synthetic": true, "syncScope": "customerWorkspaces",
                    "syncEnrollment": {
                        "kind": "confirmed-demo", "version": 1,
                        "actorId": "STAFF-1", "deviceId": "device-fold",
                        "confirmedAt": "2026-09-05T12:30:40.123+09:00", "sourceCustomerId": id
                    }
                }
            }
        });
        assert!(validate_synthetic_sync_operation(&operation).is_ok());
        for (key, value) in [
            ("kind", json!("automatic")),
            ("version", json!("1")),
            ("actorId", json!(" staff-1")),
            ("deviceId", json!("")),
            ("deviceId", json!("x".repeat(129))),
            ("sourceCustomerId", json!("BC-260823-02")),
            ("confirmedAt", json!("2026-02-30T12:30:40Z")),
            ("confirmedAt", json!("2026-09-05 12:30:40")),
            ("extra", json!(true)),
        ] {
            let mut invalid = operation.clone();
            invalid["payload"]["customer"]["syncEnrollment"][key] = value;
            assert!(
                validate_synthetic_sync_operation(&invalid).is_err(),
                "{key}"
            );
        }
        for (key, value) in [
            ("id", json!("BC-260823-02")),
            ("synthetic", json!(false)),
            ("syncScope", json!(null)),
            ("syncEnrollment", json!(null)),
        ] {
            let mut invalid = operation.clone();
            invalid["payload"]["customer"][key] = value;
            assert!(
                validate_synthetic_sync_operation(&invalid).is_err(),
                "{key}"
            );
        }
        let mut mismatched = operation.clone();
        mismatched["payload"]["id"] = json!("BC-260823-02");
        assert!(validate_synthetic_sync_operation(&mismatched).is_err());
    }

    #[test]
    fn enrollment_timestamp_rejects_calendar_rollover_and_non_iso_shapes() {
        for value in [
            "2024-02-29T23:59:59Z",
            "2000-02-29T00:00:00.1Z",
            "2026-09-05T12:30:00.123-23:59",
        ] {
            assert!(is_enrollment_timestamp(value), "{value}");
        }
        for value in [
            "2026-02-29T00:00:00Z",
            "1900-02-29T00:00:00Z",
            "2026-04-31T00:00:00Z",
            "2026-00-01T00:00:00Z",
            "2026-12-00T00:00:00Z",
            "2026-13-01T00:00:00Z",
            "2026-12-01T24:00:00Z",
            "2026-12-01T00:60:00Z",
            "2026-12-01T00:00:60Z",
            "2026-12-01T00:00:00.1234Z",
            "2026-12-01T00:00:00.Z",
            "2026-12-01T00:00:00+24:00",
            "2026-12-01T00:00:00+09:60",
            "2026-12-01T00:00:00Z ",
            "2026-12-01T00:00:00.",
            "2026-12-01T00:00:00",
            "2026-12-01T00:00:00Zjunk",
        ] {
            assert!(!is_enrollment_timestamp(value), "{value}");
        }
    }

    #[test]
    fn sync_push_payload_preserves_last_pulled_server_seq() {
        let payload = sync_push_payload(
            vec![json!({
                "storeName": "programs",
                "payload": { "synthetic": true }
            })],
            Some(42),
        );

        assert_eq!(payload["lastPulledServerSeq"], 42);
        assert_eq!(payload["operations"][0]["storeName"], "programs");
    }

    #[test]
    fn sync_request_fields_are_additive_and_fail_closed() {
        let base = sync_push_payload(vec![], Some(17));
        assert_eq!(attach_sync_request_id(base.clone(), None).unwrap(), base);
        let scoped = attach_sync_request_id(base, Some("REQUEST-1".into())).unwrap();
        assert_eq!(scoped["lastPulledServerSeq"], 17);
        assert_eq!(scoped["operations"], json!([]));
        assert_eq!(scoped["syncRequestId"], "REQUEST-1");
        let progress = json!({"requestId":"REQUEST-1","phase":"completed","pendingCount":0,"failedCount":0,"receivedCount":2,"appliedThroughServerSeq":17,"applyStatus":"success"});
        assert_eq!(
            attach_sync_request_progress(json!({"limit":100}), Some(progress.clone())).unwrap()
                ["syncRequestProgress"],
            progress
        );
        for invalid in [
            json!({"requestId":"REQUEST-1","phase":"completed","grant":"SECRET"}),
            json!({"requestId":"REQUEST-1","phase":"complete"}),
            json!({"requestId":"REQUEST-1","phase":"received","pendingCount":-1}),
        ] {
            assert_eq!(
                attach_sync_request_progress(json!({}), Some(invalid)).unwrap_err()["code"],
                "INVALID_REQUEST"
            );
        }
    }

    #[test]
    fn device_sync_command_is_bounded_and_never_accepts_actor_or_auth_overrides() {
        assert_eq!(
            validate_device_sync_input(&json!({"action":"status"})).unwrap(),
            "device-sync-status"
        );
        assert_eq!(validate_device_sync_input(&json!({"action":"request","deviceId":"DEVICE-FOLD-1","idempotencyKey":"request-123"})).unwrap(), "device-sync-request");
        for input in [
            Value::Null,
            json!({"action":"unknown"}),
            json!({"action":"status","actorId":"HQ"}),
            json!({"action":"request","deviceId":"DEVICE-1","idempotencyKey":"short"}),
            json!({"action":"request","deviceId":"../../secret","idempotencyKey":"request-123"}),
            json!({"action":"status","idempotencyKey":"request-123"}),
        ] {
            assert_eq!(
                validate_device_sync_input(&input).unwrap_err()["code"],
                "INVALID_REQUEST"
            );
        }
    }

    #[test]
    fn workroom_transport_batches_and_pull_watermarks_are_bounded() {
        let operation = json!({
            "operationId": "op-1", "deviceId": "device-1", "storeName": "reservation",
            "entityId": "reservation-1", "operation": "upsert", "baseRevision": 0,
            "clientRevision": 1, "author": {"staffId":"staff-1"},
            "authoredAt": "2026-09-13T00:00:00Z", "payloadHash": "a".repeat(64),
            "payload": {"kind":"reservation"}
        });
        assert!(validate_workroom_operations(&[operation.clone()]).is_ok());
        let mut incomplete = operation;
        incomplete.as_object_mut().unwrap().remove("payloadHash");
        assert!(validate_workroom_operations(&[incomplete]).is_err());
        assert!(validate_workroom_operations(&[]).is_err());
        assert!(validate_workroom_pull_input(
            &json!({"afterServerSeq":10,"highWatermarkServerSeq":12,"limit":200})
        )
        .is_ok());
        assert!(validate_workroom_pull_input(
            &json!({"afterServerSeq":12,"highWatermarkServerSeq":10,"limit":100})
        )
        .is_err());
        assert_eq!(
            native_plugin_error("WORKROOM_CONFLICT")["code"],
            "WORKROOM_CONFLICT"
        );
    }

    #[test]
    fn pc_current_native_error_codes_are_preserved_without_private_details() {
        for code in [
            "HQ_PC_CURRENT_SESSION_CHANGED",
            "HQ_AUTH_BUSY",
            "HQ_EMAIL_SESSION_INVALID",
            "HQ_MOBILE_ACCOUNT_APPROVAL_INVALID",
        ] {
            let result = native_plugin_error(&format!("native rejected {code}: private token/path"));
            assert_eq!(result["code"], code);
            assert_eq!(result["message"], code);
        }
    }

    #[test]
    fn native_work_queue_status_removes_private_transport_before_javascript() {
        for command in ["syncQueueStatus", "syncEnqueue", "syncQueueRetry"] {
            let status = json!({"operations":[{"state":"awaiting_network","lastErrorCode":"__bcNativeWorkHttpError:1:409:HQ_STORE_WORK_ENTITLEMENT_UNKNOWN"}]});
            let input = if command == "syncQueueStatus" { status } else { json!({"queueStatus":status}) };
            let result = native_command_result(command, input).unwrap();
            let status = if command == "syncQueueStatus" { &result } else { &result["queueStatus"] };
            assert_eq!(status["operations"][0]["lastErrorCode"], "HTTP_409");
            assert!(!result.to_string().contains("__bcNative"));
            assert!(!result.to_string().contains("HQ_STORE_WORK_ENTITLEMENT_UNKNOWN"));
        }
    }

    #[test]
    fn native_work_error_result_is_rejected_before_any_javascript_success() {
        let success = json!({"ok":true,"data":{"freshness":"current"}});
        assert_eq!(native_plugin_result(success.clone()), Ok(success));
        for code in crate::work_public_error::WorkPublicError::ALL {
            let result = json!({"__bcNativePublicError":{"version":1,"family":"store-work","code":code.as_str()}});
            let error = native_plugin_result(result).unwrap_err();
            assert_eq!(error["code"], code.as_str());
            assert_eq!(error["message"], code.as_str());
            assert!(error.get(crate::work_public_error::NATIVE_PUBLIC_ERROR_KEY).is_none());
            assert!(!error.to_string().contains("store-work"));
        }
        for candidate in ["HQ_STORE_WORK_ENTITLEMENT_UNKNOWN", "hq_store_work_entitlement_revoked", " HQ_STORE_WORK_ENTITLEMENT_REVOKED", "prefix_HQ_STORE_WORK_ENTITLEMENT_REVOKED_suffix", "한HQ_STORE_WORK_ENTITLEMENT_REVOKED", "HQ_STORE_WORK_ENTITLEMENT_REVOKED HQ_STORE_WORK_ENTITLEMENT_REQUIRED", "private token/path"] {
            let error = native_plugin_result(json!({"__bcNativePublicError":{"version":1,"family":"store-work","code":candidate}})).unwrap_err();
            assert_eq!(error["code"], "NATIVE_PLUGIN_ERROR");
            assert!(!error.to_string().contains("private token/path"));
        }
        for result in [
            json!({"__bcNativePublicError":null}),
            json!({"__bcNativePublicError":{"version":"1","family":"store-work","code":"HQ_STORE_WORK_ENTITLEMENT_REVOKED"}}),
            json!({"__bcNativePublicError":{"version":1,"family":"store-work","code":"HQ_STORE_WORK_ENTITLEMENT_REVOKED","detail":"private token/path"}}),
        ] {
            let serialized = result.to_string();
            let error = native_plugin_result(result).unwrap_err();
            assert_eq!(error["code"], "NATIVE_PLUGIN_ERROR");
            assert!(error.get(crate::work_public_error::NATIVE_PUBLIC_ERROR_KEY).is_none());
            assert!(!error.to_string().contains("private token/path"));
            assert_eq!(native_plugin_error(&serialized)["code"], "NATIVE_PLUGIN_ERROR");
        }
    }

    #[test]
    fn legacy_work_rejections_keep_the_original_multi_code_priority() {
        for (input, expected) in [
            ("HQ_STORE_WORK_ENTITLEMENT_REVOKED HQ_STORE_WORK_ENTITLEMENT_REQUIRED", "HQ_STORE_WORK_ENTITLEMENT_REQUIRED"),
            ("HQ_STORE_WORK_ENTITLEMENT_REVOKED HQ_SOURCE_AUTHORITY_CHANGED", "HQ_SOURCE_AUTHORITY_CHANGED"),
            ("HQ_SOURCE_AUTHORITY_CHANGED HQ_STORE_WORK_ENTITLEMENT_FORBIDDEN", "HQ_STORE_WORK_ENTITLEMENT_FORBIDDEN"),
            ("AUTH_REQUIRED HQ_STORE_WORK_ENTITLEMENT_REVOKED", "HQ_STORE_WORK_ENTITLEMENT_REVOKED"),
            ("HQ_STORE_WORK_ENTITLEMENT_REVOKED HQ_DIRECTORY_NOT_CONFIGURED", "HQ_DIRECTORY_NOT_CONFIGURED"),
        ] {
            assert_eq!(known_native_error_code(input), Some(expected));
        }
    }

    #[test]
    fn work_entitlement_native_errors_survive_json_wrapping_without_private_details() {
        for code in [
            "HQ_STORE_WORK_ENTITLEMENT_REQUIRED", "HQ_STORE_BUSINESS_VERIFICATION_REQUIRED",
            "HQ_STORE_WORK_ENTITLEMENT_DENIED", "HQ_STORE_WORK_ENTITLEMENT_FORBIDDEN", "HQ_SOURCE_AUTHORITY_CHANGED",
            "HQ_STORE_WORK_ENTITLEMENT_REVOKED", "HQ_STORE_WORK_ENTITLEMENT_SCOPE_CHANGED",
            "HQ_STORE_WORK_ENTITLEMENT_SIGNATURE_INVALID", "HQ_STORE_WORK_ENTITLEMENT_STALE",
            "HQ_STORE_WORK_ENTITLEMENT_TRUST_REQUIRED", "HQ_STORE_WORK_ENTITLEMENT_PROOF_EXPIRED",
            "HQ_STORE_WORK_ENTITLEMENT_ISSUER_REQUIRED", "HQ_STORE_WORK_ENTITLEMENT_ISSUER_INVALID",
            "HQ_STORE_WORK_ENTITLEMENT_INVALID", "HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE",
            "HQ_STORE_WORK_ENTITLEMENT_CLOCK_UNCERTAIN", "HQ_STORE_DEVICE_LIMIT_EXCEEDED", "HQ_STORE_DEVICE_LIMIT_REQUIRED",
        ] {
            let wrapped = json!({ "code": code, "message": code, "detail": "private token/path" });
            let sanitized = native_plugin_error(&wrapped.to_string());
            assert_eq!(sanitized["code"], code);
            assert_eq!(sanitized["message"], code);
            assert!(!sanitized.to_string().contains("private token/path"));
        }
        for unknown in [
            "HQ_STORE_WORK_ENTITLEMENT_UNKNOWN",
            "prefix_HQ_STORE_WORK_ENTITLEMENT_SCOPE_CHANGED_suffix",
            "raw server details with private token/path",
        ] {
            let wrapped = json!({ "code": unknown, "message": "private token/path" });
            let sanitized = native_plugin_error(&wrapped.to_string());
            assert_eq!(sanitized["code"], "NATIVE_PLUGIN_ERROR");
            assert_eq!(sanitized["message"], "PC 허브 통신을 완료하지 못했습니다.");
            assert!(!sanitized.to_string().contains("private token/path"));
        }
    }

    #[test]
    fn native_plugin_error_preserves_only_known_recovery_codes() {
        for code in [
            "WIFI_DISABLED",
            "INTERNET_PRESERVATION_REQUIRED",
            "SYNC_QUEUE_STORAGE_FAILED",
            "SYNC_QUEUE_CAPACITY_REACHED",
            "SYNC_QUEUE_SCOPE_MISMATCH",
            "AUTH_REQUIRED",
            "LOCAL_AUTH_REQUIRED",
            "LOCAL_AUTH_FAILED",
            "INVALID_PAYLOAD_HASH",
            "INVALID_ENVELOPE",
            "OPERATION_ID_REUSED",
            "CUSTOMER_SIGNATURE_HANDOFF_REQUIRED",
        ] {
            let sanitized =
                native_plugin_error(&format!("native rejected {code}: private path/token"));
            assert_eq!(sanitized["code"], code);
            assert_eq!(sanitized["message"], code);
        }
        let expired = native_plugin_error("native reject: AUTH_GRANT_EXPIRED");
        assert_eq!(expired["code"], "AUTH_GRANT_EXPIRED");
        assert_eq!(expired["message"], "AUTH_GRANT_EXPIRED");
        assert_eq!(
            native_plugin_error("prefix_LOCAL_AUTH_FAILED_suffix")["code"],
            "NATIVE_PLUGIN_ERROR"
        );

        let pin_locked = native_plugin_error("server errorCode PIN_LOCKED after retry");
        assert_eq!(pin_locked["code"], "PIN_LOCKED");
        assert_eq!(pin_locked["message"], "PIN_LOCKED");

        let voice_storage = native_plugin_error("VOICE_STORAGE_UNAVAILABLE: private/key/path");
        assert_eq!(voice_storage["code"], "VOICE_STORAGE_UNAVAILABLE");
        assert_eq!(voice_storage["message"], "VOICE_STORAGE_UNAVAILABLE");

        let unknown = native_plugin_error("raw tls stacktrace with token secret");
        assert_eq!(unknown["code"], "NATIVE_PLUGIN_ERROR");
        assert_eq!(unknown["message"], "PC 허브 통신을 완료하지 못했습니다.");
        assert!(!unknown["message"]
            .as_str()
            .unwrap_or_default()
            .contains("secret"));
    }

    #[test]
    fn qr_pairing_payload_is_forwarded_without_public_parsing() {
        let payload = pairing_payload(
            None,
            None,
            None,
            Some("bc-pair-v1.synthetic".to_string()),
            None,
        )
        .expect("QR payload should be forwarded to the Android plugin");
        assert_eq!(payload["qrPayload"], "bc-pair-v1.synthetic");

        let scanner = pairing_payload(None, None, None, None, Some(true))
            .expect("native scanner request should not require manual fields");
        assert_eq!(scanner["scanQr"], true);

        let conflict = pairing_payload(
            Some("bc-hub-v1.manual".to_string()),
            None,
            None,
            None,
            Some(true),
        )
        .unwrap_err();
        assert_eq!(conflict["code"], "PAIRING_INPUT_CONFLICT");
    }

    #[test]
    fn canonical_json_sorts_object_keys_and_preserves_array_order() {
        let value = json!({
            "z": [2, 1],
            "a": { "b": true, "a": "가" }
        });
        assert_eq!(
            canonical_json(&value),
            r#"{"a":{"a":"가","b":true},"z":[2,1]}"#
        );
    }
}
