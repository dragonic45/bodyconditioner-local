use serde::Serialize;
use serde_json::{json, Value};
use tauri::AppHandle;

#[derive(Clone, Eq, PartialEq)]
pub(crate) struct HotspotSettingsValues {
    pub ssid: String,
    pub passphrase: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreHotspotSettingsSnapshot {
    pub ssid: String,
    pub passphrase: String,
    pub revision: String,
    pub ready: bool,
    pub connected_clients: Option<u32>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreHotspotSettingsUpdateResult {
    #[serde(flatten, skip_serializing_if = "Option::is_none")]
    pub settings: Option<StoreHotspotSettingsSnapshot>,
    pub changed: bool,
    pub hub_ready: bool,
    pub settings_read_required: bool,
}

pub(crate) struct HotspotSettingsState {
    pub values: HotspotSettingsValues,
    pub revision: String,
    pub running: bool,
    pub wpa2: bool,
    pub ready: bool,
    pub connected_clients: Option<u32>,
}

impl HotspotSettingsState {
    pub(crate) fn snapshot(self) -> StoreHotspotSettingsSnapshot {
        StoreHotspotSettingsSnapshot {
            ssid: self.values.ssid,
            passphrase: self.values.passphrase,
            revision: self.revision,
            ready: self.ready,
            connected_clients: self.connected_clients,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct HotspotSettingsError {
    pub code: &'static str,
    pub rolled_back: bool,
    pub outcome_unknown: bool,
}

impl HotspotSettingsError {
    pub(crate) fn new(code: &'static str) -> Self {
        Self {
            code,
            rolled_back: false,
            outcome_unknown: false,
        }
    }

    pub(crate) fn unknown() -> Self {
        Self {
            code: "HOTSPOT_SETTINGS_OUTCOME_UNKNOWN",
            rolled_back: false,
            outcome_unknown: true,
        }
    }

    pub(crate) fn public(self) -> Value {
        let message = match self.code {
            "AUTH_REQUIRED" => "PC 앱에서 실장·원장 계정으로 로그인한 뒤 확인해 주세요.",
            "ROLE_NOT_ALLOWED" => "전용 Wi-Fi 설정은 실장·원장 또는 본사 관리자만 확인·변경할 수 있습니다.",
            "HOTSPOT_SETTINGS_INVALID_SSID" => "Wi-Fi 이름은 제어문자 없이 1~32바이트로 입력해 주세요.",
            "HOTSPOT_SETTINGS_INVALID_PASSPHRASE" => "비밀번호는 영문·숫자·기호·공백으로 8~63자 입력해 주세요.",
            "HOTSPOT_SETTINGS_CONFLICT" => "Windows의 Wi-Fi 설정이 바뀌었습니다. 현재 설정을 다시 확인해 주세요.",
            "HOTSPOT_SETTINGS_BUSY" => "전용 Wi-Fi 설정 작업이 진행 중입니다. 잠시 후 다시 확인해 주세요.",
            "HOTSPOT_SETTINGS_OUTCOME_UNKNOWN" => "Windows의 변경 결과를 아직 확인하지 못했습니다. 다시 저장하지 말고 현재 설정을 확인해 주세요.",
            "HOTSPOT_SETTINGS_ROLLBACK_FAILED" => "Wi-Fi 설정을 복원했는지 확인하지 못했습니다. 현재 설정을 다시 확인해 주세요.",
            "HOTSPOT_SETTINGS_STOP_FAILED" => "Wi-Fi를 잠시 중지하지 못해 설정을 변경하지 못했습니다.",
            "HOTSPOT_SETTINGS_CONFIGURE_FAILED" => "Windows가 새 Wi-Fi 설정을 저장하지 못했습니다.",
            "HOTSPOT_SETTINGS_START_FAILED" => "변경한 Wi-Fi를 시작하지 못했습니다.",
            "HOTSPOT_SETTINGS_READBACK_FAILED" => "Windows에서 저장된 Wi-Fi 설정을 확인하지 못했습니다.",
            "HOTSPOT_SETTINGS_WPA2_UNSUPPORTED" => "이 PC는 필요한 WPA2 전용 Wi-Fi 설정을 지원하지 않습니다.",
            "PLATFORM_NOT_SUPPORTED" => "전용 Wi-Fi 설정은 Windows PC 앱에서 사용할 수 있습니다.",
            _ => "Windows의 전용 Wi-Fi 설정을 읽지 못했습니다. 잠시 후 다시 확인해 주세요.",
        };
        json!({
            "code": self.code,
            "message": message,
            "rolledBack": self.rolled_back,
            "outcomeUnknown": self.outcome_unknown,
        })
    }
}

pub(crate) fn valid_hotspot_ssid(ssid: &str) -> bool {
    (1..=32).contains(&ssid.len()) && !ssid.trim().is_empty() && !ssid.chars().any(char::is_control)
}

pub(crate) fn valid_hotspot_passphrase(passphrase: &str) -> bool {
    (8..=63).contains(&passphrase.len())
        && passphrase.bytes().all(|byte| (0x20..=0x7e).contains(&byte))
}

pub(crate) fn validate_hotspot_settings(
    values: &HotspotSettingsValues,
) -> Result<(), HotspotSettingsError> {
    if !valid_hotspot_ssid(&values.ssid) {
        return Err(HotspotSettingsError::new("HOTSPOT_SETTINGS_INVALID_SSID"));
    }
    if !valid_hotspot_passphrase(&values.passphrase) {
        return Err(HotspotSettingsError::new(
            "HOTSPOT_SETTINGS_INVALID_PASSPHRASE",
        ));
    }
    Ok(())
}

pub(crate) fn require_hotspot_settings_manager(status: &Value) -> Result<(), HotspotSettingsError> {
    if status.get("authenticated").and_then(Value::as_bool) != Some(true)
        || status
            .get("actorId")
            .and_then(Value::as_str)
            .map_or(true, str::is_empty)
    {
        return Err(HotspotSettingsError::new("AUTH_REQUIRED"));
    }
    if !matches!(
        status.get("actorRole").and_then(Value::as_str),
        Some("director" | "hq")
    ) {
        return Err(HotspotSettingsError::new("ROLE_NOT_ALLOWED"));
    }
    Ok(())
}

pub(crate) trait HotspotSettingsAdapter {
    fn read(&mut self) -> Result<HotspotSettingsState, HotspotSettingsError>;
    fn before_change(&mut self) -> Result<(), HotspotSettingsError> {
        Ok(())
    }
    fn stop(&mut self) -> Result<(), HotspotSettingsError>;
    fn configure(&mut self, values: &HotspotSettingsValues) -> Result<(), HotspotSettingsError>;
    fn restore_original(&mut self) -> Result<(), HotspotSettingsError>;
    fn start(&mut self) -> Result<(), HotspotSettingsError>;
}

pub(crate) struct AppliedHotspotSettings {
    pub settings: StoreHotspotSettingsSnapshot,
    pub changed: bool,
}

fn settings_update_result(
    applied: AppliedHotspotSettings,
    hub_ready: bool,
    current_status: Option<&Value>,
) -> StoreHotspotSettingsUpdateResult {
    let can_disclose =
        current_status.is_some_and(|status| require_hotspot_settings_manager(status).is_ok());
    StoreHotspotSettingsUpdateResult {
        settings: can_disclose.then_some(applied.settings),
        changed: applied.changed,
        hub_ready,
        settings_read_required: !can_disclose,
    }
}

fn restore_previous_settings<A: HotspotSettingsAdapter>(
    adapter: &mut A,
    previous: &HotspotSettingsState,
) -> Result<(), HotspotSettingsError> {
    if let Ok(current) = adapter.read() {
        if current.values == previous.values
            && current.running == previous.running
            && current.wpa2 == previous.wpa2
        {
            return Ok(());
        }
    }
    adapter.stop()?;
    adapter.restore_original()?;
    if previous.running {
        adapter.start()?;
    }
    let restored = adapter.read()?;
    if restored.values != previous.values
        || restored.running != previous.running
        || restored.wpa2 != previous.wpa2
    {
        return Err(HotspotSettingsError::new(
            "HOTSPOT_SETTINGS_ROLLBACK_FAILED",
        ));
    }
    Ok(())
}

pub(crate) fn apply_hotspot_settings<A: HotspotSettingsAdapter>(
    adapter: &mut A,
    desired: &HotspotSettingsValues,
    expected_revision: &str,
) -> Result<AppliedHotspotSettings, HotspotSettingsError> {
    validate_hotspot_settings(desired)?;
    let previous = adapter.read()?;
    if expected_revision.is_empty() || previous.revision != expected_revision {
        return Err(HotspotSettingsError::new("HOTSPOT_SETTINGS_CONFLICT"));
    }
    if previous.values == *desired && previous.wpa2 {
        return Ok(AppliedHotspotSettings {
            settings: previous.snapshot(),
            changed: false,
        });
    }
    adapter.before_change()?;
    let result = (|| {
        if previous.running {
            adapter.stop()?;
        }
        adapter.configure(desired)?;
        adapter.start()?;
        let applied = adapter.read()?;
        if applied.values != *desired || !applied.wpa2 || !applied.running {
            return Err(HotspotSettingsError::new(
                "HOTSPOT_SETTINGS_READBACK_FAILED",
            ));
        }
        Ok(AppliedHotspotSettings {
            settings: applied.snapshot(),
            changed: true,
        })
    })();
    match result {
        Ok(applied) => Ok(applied),
        Err(error) => match restore_previous_settings(adapter, &previous) {
            Ok(()) => Err(HotspotSettingsError {
                rolled_back: true,
                ..error
            }),
            Err(_) => Err(HotspotSettingsError {
                code: "HOTSPOT_SETTINGS_ROLLBACK_FAILED",
                rolled_back: false,
                outcome_unknown: true,
            }),
        },
    }
}

#[tauri::command]
pub async fn store_hotspot_read_settings(
    app: AppHandle,
) -> Result<StoreHotspotSettingsSnapshot, Value> {
    #[cfg(windows)]
    {
        use tauri::Manager;
        return tauri::async_runtime::spawn_blocking(move || {
            let _session = crate::desktop_pairing_qr::begin_connection_session()?;
            let runtime = app.state::<crate::paired_fold_hub_runtime::PairedFoldHubRuntime>();
            authorize_settings(&runtime)?;
            let settings = crate::store_hotspot::read_store_hotspot_settings()
                .map_err(HotspotSettingsError::public)?;
            // Do not disclose credentials if a logout completed while Windows was being read.
            authorize_settings(&runtime)?;
            Ok(settings)
        })
        .await
        .map_err(|_| HotspotSettingsError::new("HOTSPOT_SETTINGS_READ_FAILED").public())?;
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Err(HotspotSettingsError::new("PLATFORM_NOT_SUPPORTED").public())
    }
}

#[tauri::command]
pub async fn store_hotspot_update_settings(
    app: AppHandle,
    ssid: String,
    passphrase: String,
    expected_revision: String,
) -> Result<StoreHotspotSettingsUpdateResult, Value> {
    #[cfg(windows)]
    {
        use tauri::Manager;
        return tauri::async_runtime::spawn_blocking(move || {
            let _session = crate::desktop_pairing_qr::begin_connection_session()?;
            let runtime = app.state::<crate::paired_fold_hub_runtime::PairedFoldHubRuntime>();
            authorize_settings(&runtime)?;
            let desired = HotspotSettingsValues { ssid, passphrase };
            validate_hotspot_settings(&desired).map_err(HotspotSettingsError::public)?;
            let applied =
                crate::store_hotspot::update_store_hotspot_settings(desired, expected_revision)
                    .map_err(HotspotSettingsError::public)?;
            let credentials = crate::store_hotspot::StoreHotspotCredentials {
                ssid: applied.settings.ssid.clone(),
                passphrase: applied.settings.passphrase.clone(),
            };
            // The existing helper owns persistent identity and databases; this only refreshes
            // its advertised Wi-Fi settings. A helper failure is not a settings success claim.
            let hub_ready = runtime
                .ensure_running_for_store_network(applied.changed, credentials)
                .is_ok();
            // Saving and disclosing credentials are separate decisions. A logout,
            // role change, or the intended helper restart must neither leak the
            // settings nor turn a verified OS save into an apparent save failure.
            let current_status =
                crate::desktop_paired_hub::invoke_bridge(&runtime, "status", json!({})).ok();
            Ok(settings_update_result(
                applied,
                hub_ready,
                current_status.as_ref(),
            ))
        })
        .await
        .map_err(|_| HotspotSettingsError::unknown().public())?;
    }
    #[cfg(not(windows))]
    {
        let _ = (app, ssid, passphrase, expected_revision);
        Err(HotspotSettingsError::new("PLATFORM_NOT_SUPPORTED").public())
    }
}

#[cfg(windows)]
fn authorize_settings(
    runtime: &crate::paired_fold_hub_runtime::PairedFoldHubRuntime,
) -> Result<(), Value> {
    let status = crate::desktop_paired_hub::invoke_bridge(runtime, "status", json!({}))
        .map_err(|_| HotspotSettingsError::new("AUTH_REQUIRED").public())?;
    require_hotspot_settings_manager(&status).map_err(HotspotSettingsError::public)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;

    fn values(ssid: &str, passphrase: &str) -> HotspotSettingsValues {
        HotspotSettingsValues {
            ssid: ssid.into(),
            passphrase: passphrase.into(),
        }
    }

    struct FakeAdapter {
        current: HotspotSettingsValues,
        original: HotspotSettingsValues,
        running: bool,
        wpa2: bool,
        revision: u32,
        calls: Vec<&'static str>,
        fail: VecDeque<&'static str>,
        replace_passphrase_on_start: bool,
    }

    impl FakeAdapter {
        fn new(fail: &[&'static str]) -> Self {
            let original = values("Original Wi-Fi", "Original Pass 1");
            Self {
                current: original.clone(),
                original,
                running: true,
                wpa2: true,
                revision: 1,
                calls: vec![],
                fail: fail.iter().copied().collect(),
                replace_passphrase_on_start: false,
            }
        }
        fn action(
            &mut self,
            action: &'static str,
            code: &'static str,
        ) -> Result<(), HotspotSettingsError> {
            self.calls.push(action);
            if self.fail.front().copied() == Some(action) {
                self.fail.pop_front();
                return Err(HotspotSettingsError::new(code));
            }
            Ok(())
        }
    }
    impl HotspotSettingsAdapter for FakeAdapter {
        fn read(&mut self) -> Result<HotspotSettingsState, HotspotSettingsError> {
            self.action("read", "HOTSPOT_SETTINGS_READBACK_FAILED")?;
            Ok(HotspotSettingsState {
                values: self.current.clone(),
                revision: self.revision.to_string(),
                running: self.running,
                wpa2: self.wpa2,
                ready: self.running,
                connected_clients: Some(1),
            })
        }
        fn stop(&mut self) -> Result<(), HotspotSettingsError> {
            self.action("stop", "HOTSPOT_SETTINGS_STOP_FAILED")?;
            self.running = false;
            Ok(())
        }
        fn configure(
            &mut self,
            values: &HotspotSettingsValues,
        ) -> Result<(), HotspotSettingsError> {
            self.action("configure", "HOTSPOT_SETTINGS_CONFIGURE_FAILED")?;
            self.current = values.clone();
            self.wpa2 = true;
            self.revision += 1;
            Ok(())
        }
        fn restore_original(&mut self) -> Result<(), HotspotSettingsError> {
            self.action("restore", "HOTSPOT_SETTINGS_ROLLBACK_FAILED")?;
            self.current = self.original.clone();
            self.revision += 1;
            Ok(())
        }
        fn start(&mut self) -> Result<(), HotspotSettingsError> {
            self.action("start", "HOTSPOT_SETTINGS_START_FAILED")?;
            self.running = true;
            if self.replace_passphrase_on_start {
                self.replace_passphrase_on_start = false;
                self.current.passphrase = "Unexpected OS Value".into();
            }
            Ok(())
        }
    }

    #[test]
    fn settings_validate_utf8_bytes_and_printable_ascii_without_trimming() {
        assert!(valid_hotspot_ssid(&"가".repeat(10)));
        assert!(!valid_hotspot_ssid(&"가".repeat(11)));
        assert!(!valid_hotspot_ssid(""));
        assert!(!valid_hotspot_ssid("   "));
        assert!(!valid_hotspot_ssid("name\n"));
        assert!(!valid_hotspot_ssid("name\u{7f}"));
        assert!(valid_hotspot_ssid(" Name "));
        assert!(valid_hotspot_passphrase(" Pass 12 "));
        assert!(valid_hotspot_passphrase(&"x".repeat(63)));
        for bad in ["short", "password\n", "비밀번호123", &"x".repeat(64)] {
            assert!(!valid_hotspot_passphrase(bad));
        }
    }

    #[test]
    fn settings_access_requires_actual_authenticated_manager_status() {
        for role in ["director", "hq"] {
            assert!(require_hotspot_settings_manager(
                &json!({"authenticated":true,"actorId":"staff","actorRole":role})
            )
            .is_ok());
        }
        for status in [
            json!({"authenticated":false,"actorRole":"director"}),
            json!({"role":"director"}),
            json!({"authenticated":true,"actorRole":"director"}),
        ] {
            assert_eq!(
                require_hotspot_settings_manager(&status).unwrap_err().code,
                "AUTH_REQUIRED"
            );
        }
        assert_eq!(require_hotspot_settings_manager(&json!({"authenticated":true,"actorId":"staff","actorRole":"therapist","role":"director"})).unwrap_err().code,"ROLE_NOT_ALLOWED");
    }

    #[test]
    fn unchanged_settings_and_stale_revision_never_restart_the_network() {
        let mut fake = FakeAdapter::new(&[]);
        let result =
            apply_hotspot_settings(&mut fake, &values("Original Wi-Fi", "Original Pass 1"), "1")
                .unwrap();
        assert!(!result.changed);
        assert_eq!(fake.calls, ["read"]);
        let error = apply_hotspot_settings(&mut fake, &values("New Wi-Fi", "New Pass 123"), "old")
            .err()
            .unwrap();
        assert_eq!(error.code, "HOTSPOT_SETTINGS_CONFLICT");
        assert_eq!(fake.calls, ["read", "read"]);
    }

    #[test]
    fn invalid_settings_never_reach_the_os_adapter() {
        let mut fake = FakeAdapter::new(&[]);
        let error = apply_hotspot_settings(&mut fake, &values("Valid", "short"), "1")
            .err()
            .unwrap();
        assert_eq!(error.code, "HOTSPOT_SETTINGS_INVALID_PASSPHRASE");
        assert!(fake.calls.is_empty());
    }

    #[test]
    fn coerced_os_readback_is_not_reported_as_saved_and_restores_previous_values() {
        let mut fake = FakeAdapter::new(&[]);
        fake.replace_passphrase_on_start = true;
        let error = apply_hotspot_settings(&mut fake, &values("New Wi-Fi", "New Pass 123"), "1")
            .err()
            .unwrap();
        assert_eq!(error.code, "HOTSPOT_SETTINGS_READBACK_FAILED");
        assert!(error.rolled_back && !error.outcome_unknown);
        assert!(fake.current == fake.original && fake.running);
    }

    #[test]
    fn successful_settings_change_reads_back_exact_values_after_restart() {
        let mut fake = FakeAdapter::new(&[]);
        let desired = values(" My Wi-Fi ", " New Pass 123 ");
        let result = apply_hotspot_settings(&mut fake, &desired, "1").unwrap();
        assert!(result.changed && result.settings.ready);
        assert_eq!(result.settings.ssid, desired.ssid);
        assert_eq!(result.settings.passphrase, desired.passphrase);
        assert_eq!(result.settings.revision, "2");
        assert_eq!(fake.calls, ["read", "stop", "configure", "start", "read"]);
    }

    #[test]
    fn stop_configure_and_start_failures_restore_the_previous_configuration() {
        for (stage, code) in [
            ("stop", "HOTSPOT_SETTINGS_STOP_FAILED"),
            ("configure", "HOTSPOT_SETTINGS_CONFIGURE_FAILED"),
            ("start", "HOTSPOT_SETTINGS_START_FAILED"),
        ] {
            let mut fake = FakeAdapter::new(&[stage]);
            let error =
                apply_hotspot_settings(&mut fake, &values("New Wi-Fi", "New Pass 123"), "1")
                    .err()
                    .unwrap();
            assert_eq!(error.code, code);
            assert!(error.rolled_back && !error.outcome_unknown);
            assert!(fake.current == fake.original && fake.running);
        }
    }

    #[test]
    fn failed_rollback_is_explicit_and_never_contains_credentials() {
        let mut fake = FakeAdapter::new(&["start", "restore"]);
        let error = apply_hotspot_settings(&mut fake, &values("New Wi-Fi", "New Secret 123"), "1")
            .err()
            .unwrap();
        assert_eq!(error.code, "HOTSPOT_SETTINGS_ROLLBACK_FAILED");
        assert!(error.outcome_unknown && !error.rolled_back);
        let public = error.public().to_string();
        assert!(!public.contains("New Secret") && !public.contains("Original Pass"));
    }

    fn applied_settings_for_response_test() -> AppliedHotspotSettings {
        AppliedHotspotSettings {
            settings: StoreHotspotSettingsSnapshot {
                ssid: "Response Test Wi-Fi".into(),
                passphrase: "Response Test Secret".into(),
                revision: "revision-after-save".into(),
                ready: true,
                connected_clients: Some(0),
            },
            changed: true,
        }
    }

    #[test]
    fn saved_settings_response_discloses_only_to_a_still_authenticated_manager() {
        let status = json!({"authenticated":true,"actorId":"staff","actorRole":"director"});
        let result =
            settings_update_result(applied_settings_for_response_test(), true, Some(&status));
        let serialized = serde_json::to_value(result).unwrap();
        assert_eq!(serialized["passphrase"], "Response Test Secret");
        assert_eq!(serialized["settingsReadRequired"], false);
        assert_eq!(serialized["changed"], true);
        assert_eq!(serialized["hubReady"], true);
    }

    #[test]
    fn completed_save_keeps_its_ack_without_secrets_after_logout_or_role_loss() {
        for status in [
            Some(json!({"authenticated":false,"actorId":null,"actorRole":null})),
            Some(json!({"authenticated":true,"actorId":"staff","actorRole":"therapist"})),
            None,
        ] {
            let result =
                settings_update_result(applied_settings_for_response_test(), true, status.as_ref());
            let serialized = serde_json::to_value(result).unwrap();
            assert_eq!(serialized["changed"], true);
            assert_eq!(serialized["hubReady"], true);
            assert_eq!(serialized["settingsReadRequired"], true);
            for credential_key in ["ssid", "passphrase", "revision"] {
                assert!(serialized.get(credential_key).is_none());
            }
            assert!(!serialized.to_string().contains("Response Test Secret"));
        }
    }
}
