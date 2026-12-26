use serde_json::{json, Value};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

pub(crate) struct RecoveryBoot {
    pub root: PathBuf,
    pub selected_dir: PathBuf,
    pub set_id: String,
    pub trial_id: String,
    edition: String,
    selection: Value,
    mutation: Mutex<()>,
}

#[cfg(test)]
mod tests {
    use super::*;
    fn root() -> PathBuf {
        let nonce = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let path = std::env::temp_dir().join(format!("bc-recovery-test-{}-{nonce}", std::process::id()));
        fs::create_dir(&path).unwrap(); path
    }
    fn selection() -> Value {
        json!({"id":"11111111-1111-4111-a111-111111111111","edition":"store","storeId":"STORE-DEFAULT","realmId":"demo-paired-fold","deviceId":"desktop_test",
          "client":{"name":"body-conditioner-recovery-22222222-2222-4222-a222-222222222222","digest":"a".repeat(64),"version":13,"storeId":"STORE-DEFAULT","realmId":"demo-paired-fold","deviceId":"desktop_test"}})
    }
    fn pending(root: &Path) -> Value {
        let mut state = read_state(root, "store").unwrap();
        state["pending"] = json!({"id":"33333333-3333-4333-a333-333333333333","selection":selection(),"verifyClient":true,"clientVerified":false});
        write_state(root, &mut state).unwrap(); state
    }
    fn cleanup(root: PathBuf) {
        assert_eq!(root.parent().unwrap(), std::env::temp_dir().as_path());
        assert!(root.file_name().unwrap().to_string_lossy().starts_with("bc-recovery-test-"));
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn trial_verification_and_cancel_preserve_previous_pointer() {
        let root = root(); pending(&root);
        let boot = RecoveryBoot::load(root.clone(), false).unwrap();
        assert_eq!(boot.public_status().unwrap()["phase"], "trial");
        assert!(boot.check_required_files().is_err()); // Never manufacture empty DBs.
        assert!(boot.verify_client(&boot.trial_id, &"b".repeat(64)).is_err());
        assert_eq!(read_state(&root, "store").unwrap()["pending"]["clientVerified"], false);
        boot.verify_client(&boot.trial_id, &"a".repeat(64)).unwrap();
        assert_eq!(boot.public_status().unwrap()["verifyClient"], false);
        assert!(boot.cancel_trial("00000000-0000-4000-a000-000000000000").is_err());
        boot.cancel_trial(&boot.trial_id).unwrap();
        assert!(read_state(&root, "store").unwrap()["pending"].is_null());
        assert_eq!(boot.public_status().unwrap()["restartRequired"], true);
        let original = RecoveryBoot::load(root.clone(), false).unwrap();
        assert_eq!(original.selected_dir, root); assert!(original.cancel_trial("").is_err());
        cleanup(root);
    }
    #[test]
    fn committed_workspace_cannot_be_rolled_back_with_old_unauthenticated_trial() {
        let root = root(); let mut state = pending(&root);
        let boot = RecoveryBoot::load(root.clone(), false).unwrap();
        state["active"] = state["pending"]["selection"].clone(); state["pending"] = Value::Null;
        write_state(&root, &mut state).unwrap();
        assert!(boot.cancel_trial(&boot.trial_id).is_err());
        assert!(boot.verify_client(&boot.trial_id, &"a".repeat(64)).is_err());
        let active = RecoveryBoot::load(root.clone(), false).unwrap();
        assert_eq!(active.public_status().unwrap()["phase"], "active");
        assert!(active.selected_dir.starts_with(root.join("recovery-data")));
        cleanup(root);
    }
    #[test]
    fn invalid_path_or_edition_never_falls_back_to_a_new_empty_workspace() {
        let root = root(); let mut state = pending(&root);
        state["pending"]["selection"]["id"] = json!("../../old-data"); write_state(&root, &mut state).unwrap();
        assert!(RecoveryBoot::load(root.clone(), false).is_err());
        assert!(read_state(&root, "store").is_err());
        state["pending"]["selection"] = selection(); write_state(&root, &mut state).unwrap();
        assert!(RecoveryBoot::load(root.clone(), true).is_err());
        cleanup(root);
    }
}
fn uuid(value: &str) -> bool {
    value.len() == 36 && value.bytes().enumerate().all(|(i, b)| {
        if [8, 13, 18, 23].contains(&i) { b == b'-' } else { b.is_ascii_hexdigit() && !b.is_ascii_uppercase() }
    })
}
fn validate_selection(value: &Value, edition: &str) -> Result<(), String> {
    if value.is_null() { return Ok(()); }
    let name = value["client"]["name"].as_str().unwrap_or_default();
    let valid_name = name.strip_prefix("body-conditioner-recovery-").is_some_and(uuid);
    let digest = value["client"]["digest"].as_str().unwrap_or_default();
    if !uuid(value["id"].as_str().unwrap_or_default()) || value["edition"] != edition || !valid_name
        || digest.len() != 64 || !digest.bytes().all(|b| b.is_ascii_hexdigit())
        || value["client"]["version"].as_u64().filter(|v| *v > 0).is_none()
        || ["storeId", "deviceId", "realmId"].iter().any(|key| !value[*key].is_string() || value[*key] != value["client"][*key]) {
        return Err("복구 자료 선택 정보가 손상되었습니다. 기존 파일을 지우지 말고 지원을 요청해주세요.".into());
    }
    Ok(())
}
fn read_state(root: &Path, edition: &str) -> Result<Value, String> {
    let path = root.join("recovery-selection.json");
    if !path.exists() { return Ok(json!({"schema":"BC-RECOVERY-SELECTION-1","edition":edition,"revision":0,"active":null,"previous":null,"pending":null,"hasPrevious":false})); }
    let bytes = fs::read(&path).map_err(|_| "복구 선택 파일을 읽지 못했습니다.")?;
    if bytes.len() > 1_048_576 { return Err("복구 선택 파일 크기가 올바르지 않습니다.".into()); }
    let state: Value = serde_json::from_slice(&bytes).map_err(|_| "복구 선택 파일을 확인하지 못했습니다.")?;
    if state["schema"] != "BC-RECOVERY-SELECTION-1" || state["edition"] != edition || !state["revision"].is_u64() {
        return Err("복구 선택 정보가 맞지 않습니다.".into());
    }
    validate_selection(&state["active"], edition)?;
    validate_selection(&state["previous"], edition)?;
    if !state["pending"].is_null() {
        if !uuid(state["pending"]["id"].as_str().unwrap_or_default()) { return Err("복구 대기 정보가 맞지 않습니다.".into()); }
        validate_selection(&state["pending"]["selection"], edition)?;
    }
    Ok(state)
}
fn write_state(root: &Path, state: &mut Value) -> Result<(), String> {
    state["revision"] = json!(state["revision"].as_u64().unwrap_or(0) + 1);
    let suffix = SystemTime::now().duration_since(UNIX_EPOCH).map_err(|_| "시각 확인 실패")?.as_nanos();
    let temporary = root.join(format!("recovery-selection.{}.{suffix}.tmp", std::process::id()));
    let mut file = OpenOptions::new().write(true).create_new(true).open(&temporary).map_err(|_| "복구 상태 저장 실패")?;
    file.write_all(&serde_json::to_vec(state).map_err(|_| "복구 상태 변환 실패")?).map_err(|_| "복구 상태 쓰기 실패")?;
    file.sync_all().map_err(|_| "복구 상태 보관 실패")?;
    drop(file);
    fs::rename(&temporary, root.join("recovery-selection.json")).map_err(|_| "복구 상태 전환 실패".to_string())
}
impl RecoveryBoot {
    pub fn load(root: PathBuf, headquarters: bool) -> Result<Self, String> {
        let edition = if headquarters { "headquarters" } else { "store" }.to_string();
        let state = read_state(&root, &edition)?;
        let trial_id = state["pending"]["id"].as_str().unwrap_or_default().to_string();
        let selection = if trial_id.is_empty() { state["active"].clone() } else { state["pending"]["selection"].clone() };
        let set_id = selection["id"].as_str().unwrap_or_default().to_string();
        let selected_dir = if set_id.is_empty() { root.clone() } else { root.join("recovery-data").join(&set_id) };
        Ok(Self { root, selected_dir, set_id, trial_id, edition, selection, mutation: Mutex::new(()) })
    }
    pub fn public_status(&self) -> Result<Value, String> {
        let state = read_state(&self.root, &self.edition)?;
        let trial = !self.trial_id.is_empty();
        let current = trial && state["pending"]["id"] == self.trial_id;
        Ok(json!({"phase":if trial {"trial"} else if self.set_id.is_empty() {"original"} else {"active"},
            "trialId":self.trial_id,"selection":self.selection,"canReturn":state["hasPrevious"] == true,
            "verifyClient":current && state["pending"]["verifyClient"] == true && state["pending"]["clientVerified"] != true,
            "restartRequired":trial && !current }))
    }
    pub fn verify_client(&self, trial_id: &str, digest: &str) -> Result<Value, String> {
        let _guard = self.mutation.lock().map_err(|_| "복구 상태 사용 중")?;
        let mut state = read_state(&self.root, &self.edition)?;
        if self.trial_id.is_empty() || self.trial_id != trial_id || state["pending"]["id"] != trial_id {
            return Err("복구 실행이 바뀌었습니다. 다시 시작해주세요.".into());
        }
        if state["pending"]["verifyClient"] == true && self.selection["client"]["digest"] != digest {
            return Err("복구 사본의 내용이 일치하지 않습니다. 원래 자료로 돌아가주세요.".into());
        }
        state["pending"]["clientVerified"] = json!(true);
        write_state(&self.root, &mut state)?;
        self.public_status()
    }
    // Only an uncommitted trial can be cancelled without a manager PIN. This
    // cannot select arbitrary data or roll back an already active workspace.
    pub fn cancel_trial(&self, trial_id: &str) -> Result<Value, String> {
        let _guard = self.mutation.lock().map_err(|_| "복구 상태 사용 중")?;
        let mut state = read_state(&self.root, &self.edition)?;
        if self.trial_id.is_empty() || self.trial_id != trial_id || state["pending"]["id"] != trial_id {
            return Err("이미 확정되었거나 다른 복구 작업입니다.".into());
        }
        state["pending"] = Value::Null;
        write_state(&self.root, &mut state)?;
        Ok(json!({"restartRequired":true,"originalPreserved":true}))
    }
    pub fn check_required_files(&self) -> Result<(), String> {
        if self.set_id.is_empty() && self.trial_id.is_empty() { return Ok(()); }
        for name in ["db/paired-fold-hub.sqlite", "db/paired-fold-security.sqlite", "db/paired-fold-security.sqlite.desktop-device.json", "secrets/security-pepper.bin"] {
            if !self.selected_dir.join(name).is_file() { return Err("복구 자료 일부를 찾지 못했습니다. 빈 자료로 시작하지 않습니다.".into()); }
        }
        if self.edition == "store" && !self.selected_dir.join("certificates/paired-hub-stable-key.pem").is_file() {
            return Err("기존 기기 연결 키를 찾지 못했습니다. 원래 자료로 돌아가주세요.".into());
        }
        Ok(())
    }
}
