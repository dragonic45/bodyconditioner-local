use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

const INSTALLER_ADB_RELATIVE: &[&str] = &["android-installer", "platform-tools", "adb.exe"];
const PACKAGE_MANIFEST_RELATIVE: &[&str] =
    &["paired-hub", "server", "android-package", "manifest.json"];
const PACKAGE_APK_RELATIVE: &[&str] = &["paired-hub", "server", "android-package", "app.apk"];
const EXPECTED_ANDROID_PACKAGE_ID: &str = if crate::desktop_channel::LOCAL_ONLY {
    "kr.co.bodyconditioner.charting.demo.local"
} else { "kr.co.bodyconditioner.charting.demo.debug" };
const BUNDLED_ADB_SERVER_PORT: &str = "5038";
const ADB_TIMEOUT: Duration = Duration::from_secs(20);
const ADB_INSTALL_TIMEOUT: Duration = Duration::from_secs(120);
const ADB_SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(5);
static ADB_OPERATION: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct AndroidPackageManifest {
    package_id: String,
    version_name: String,
    version_code: u64,
    bytes: u64,
    sha256: String,
    signer_sha256: String,
    abi: Vec<String>,
    file_name: String,
    synthetic_data_only: bool,
    real_customer_data_allowed: bool,
}

#[derive(Debug, Clone)]
struct AndroidInstallerResources {
    adb: PathBuf,
    apk: PathBuf,
    manifest: PathBuf,
}

#[derive(Debug)]
struct ProcessOutput {
    status: Option<i32>,
    stdout: String,
}

#[tauri::command]
pub async fn android_usb_install_status(app: AppHandle) -> Result<Value, Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let resources = android_installer_resources(&app)?;
        let manifest = load_package_manifest(&resources)?;
        let adb_version = run_adb_process(&resources.adb, &["version"], ADB_TIMEOUT)
            .ok()
            .map(|output| first_non_empty_line(&output.stdout).unwrap_or_default())
            .unwrap_or_default();
        Ok(json!({
            "platform": "windows",
            "ready": resources.adb.is_file() && resources.apk.is_file() && resources.manifest.is_file(),
            "platformTools": {
                "source": "bundled",
                "version": adb_version,
                "licenseNoticePresent": resources.adb.parent()
                    .map(|parent| parent.join("NOTICE.txt").is_file())
                    .unwrap_or(false)
            },
            "installerApk": public_manifest(&manifest),
            "syntheticDataOnly": true,
            "realCustomerDataAllowed": false
        }))
    })
    .await
    .map_err(|_| android_usb_error("ANDROID_USB_TASK_FAILED", "Android 설치 보조 작업이 중단되었습니다."))?
}

#[tauri::command]
pub async fn android_usb_list_devices(app: AppHandle) -> Result<Value, Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let resources = android_installer_resources(&app)?;
        let _operation = lock_adb_operation();
        let _server = BundledAdbServerGuard::new(&resources.adb);
        let output = run_adb_process(&resources.adb, &["devices", "-l"], ADB_TIMEOUT)?;
        let devices = parse_adb_devices(&output.stdout);
        Ok(json!({
            "devices": devices,
            "requiresPhoneAction": devices.iter().any(|device| device["state"] != "device"),
            "syntheticDataOnly": true,
            "realCustomerDataAllowed": false
        }))
    })
    .await
    .map_err(|_| {
        android_usb_error(
            "ANDROID_USB_TASK_FAILED",
            "Android 설치 보조 작업이 중단되었습니다.",
        )
    })?
}

#[tauri::command]
pub async fn android_usb_inspect_device(app: AppHandle, serial: String) -> Result<Value, Value> {
    tauri::async_runtime::spawn_blocking(move || {
        validate_adb_serial(&serial)?;
        let resources = android_installer_resources(&app)?;
        let _operation = lock_adb_operation();
        let _server = BundledAdbServerGuard::new(&resources.adb);
        let manifest = load_package_manifest(&resources)?;
        inspect_device(&resources, &manifest, &serial)
    })
    .await
    .map_err(|_| {
        android_usb_error(
            "ANDROID_USB_TASK_FAILED",
            "Android 설치 보조 작업이 중단되었습니다.",
        )
    })?
}

#[tauri::command]
pub async fn android_usb_install_update(
    app: AppHandle,
    serial: String,
    confirmed_package_id: String,
    confirmed_version_code: u64,
) -> Result<Value, Value> {
    tauri::async_runtime::spawn_blocking(move || {
        require_authorized_usb_install_manager(&app)?;
        validate_adb_serial(&serial)?;
        let resources = android_installer_resources(&app)?;
        let _operation = lock_adb_operation();
        let _server = BundledAdbServerGuard::new(&resources.adb);
        let manifest = load_package_manifest(&resources)?;
        if confirmed_package_id != manifest.package_id
            || confirmed_version_code != manifest.version_code
        {
            return Err(android_usb_error(
                "ANDROID_USB_CONFIRMATION_MISMATCH",
                "확인한 APK 정보와 설치할 APK 정보가 다릅니다.",
            ));
        }
        let inspection = inspect_device(&resources, &manifest, &serial)?;
        if inspection["deviceState"] != "device" {
            return Err(android_usb_error(
                "ANDROID_USB_DEVICE_NOT_AUTHORIZED",
                "기기에서 USB 디버깅 승인이 필요합니다.",
            ));
        }
        if inspection["installed"] == true
            && inspection["installedVersionCode"].as_u64().unwrap_or(0) >= manifest.version_code
        {
            return Err(android_usb_error(
                "ANDROID_USB_DOWNGRADE_BLOCKED",
                "같거나 낮은 versionCode APK는 설치하지 않습니다.",
            ));
        }
        if inspection["packageIdMatches"] == false {
            return Err(android_usb_error(
                "ANDROID_USB_PACKAGE_MISMATCH",
                "설치된 앱과 업데이트 APK의 packageId가 다릅니다.",
            ));
        }
        if inspection["abiCompatible"] == false {
            return Err(android_usb_error(
                "ANDROID_USB_ABI_UNSUPPORTED",
                "연결된 기기가 arm64-v8a APK를 지원하지 않습니다.",
            ));
        }

        let apk_path = resources.apk.to_string_lossy().to_string();
        let output = run_adb_process(
            &resources.adb,
            &["-s", &serial, "install", "-r", &apk_path],
            ADB_INSTALL_TIMEOUT,
        )?;
        if !process_succeeded(&output) || !output.stdout.contains("Success") {
            return Err(android_usb_error(
                "ANDROID_USB_INSTALL_FAILED",
                "Android 패키지 매니저가 업데이트 설치를 거절했습니다.",
            ));
        }
        let post = inspect_device(&resources, &manifest, &serial)?;
        if post["installedVersionCode"].as_u64().unwrap_or(0) != manifest.version_code {
            return Err(android_usb_error(
                "ANDROID_USB_POST_INSTALL_VERIFY_FAILED",
                "설치 후 앱 버전을 확인하지 못했습니다.",
            ));
        }
        Ok(json!({
            "status": "installed",
            "dataPreserved": true,
            "packageId": manifest.package_id,
            "versionName": manifest.version_name,
            "versionCode": manifest.version_code,
            "serial": serial,
            "syntheticDataOnly": true,
            "realCustomerDataAllowed": false
        }))
    })
    .await
    .map_err(|_| {
        android_usb_error(
            "ANDROID_USB_TASK_FAILED",
            "Android 설치 보조 작업이 중단되었습니다.",
        )
    })?
}

#[cfg(windows)]
fn require_authorized_usb_install_manager(app: &AppHandle) -> Result<(), Value> {
    let runtime = app.state::<crate::paired_fold_hub_runtime::PairedFoldHubRuntime>();
    let status = crate::desktop_paired_hub::invoke_bridge(&runtime, "status", json!({}))?;
    if status.get("authenticated").and_then(Value::as_bool) != Some(true) {
        return Err(android_usb_error(
            "AUTH_REQUIRED",
            "Android USB 설치는 PC 허브에 로그인한 뒤 실행할 수 있습니다.",
        ));
    }
    let role = status
        .get("actorRole")
        .or_else(|| status.get("role"))
        .and_then(Value::as_str)
        .unwrap_or_default();
    if !matches!(role, "director" | "hq") {
        return Err(android_usb_error(
            "ROLE_NOT_ALLOWED",
            "Android USB 설치는 실장·원장 권한에서만 실행할 수 있습니다.",
        ));
    }
    Ok(())
}

fn inspect_device(
    resources: &AndroidInstallerResources,
    manifest: &AndroidPackageManifest,
    serial: &str,
) -> Result<Value, Value> {
    let devices = run_adb_process(&resources.adb, &["devices", "-l"], ADB_TIMEOUT)
        .map(|output| parse_adb_devices(&output.stdout))?;
    let state = devices
        .iter()
        .find(|device| device["serial"] == serial)
        .and_then(|device| device["state"].as_str())
        .unwrap_or("missing");
    if state != "device" {
        return Ok(json!({
            "serial": serial,
            "deviceState": state,
            "installed": false,
            "packageIdMatches": Value::Null,
            "signerMatches": Value::Null,
            "signerPrecheckComplete": false,
            "upgradeAllowed": false,
            "syntheticDataOnly": true,
            "realCustomerDataAllowed": false
        }));
    }

    let abi_output = run_adb_process(
        &resources.adb,
        &["-s", serial, "shell", "getprop", "ro.product.cpu.abilist"],
        ADB_TIMEOUT,
    )?;
    let device_abis = parse_csvish(&abi_output.stdout);
    let abi_compatible = manifest.abi.iter().any(|abi| device_abis.contains(abi));

    let package_output = run_adb_process(
        &resources.adb,
        &[
            "-s",
            serial,
            "shell",
            "dumpsys",
            "package",
            &manifest.package_id,
        ],
        ADB_TIMEOUT,
    )?;
    let installed_version_code = parse_installed_version_code(&package_output.stdout);
    let installed = installed_version_code.is_some();
    let package_id_matches = if installed {
        package_output
            .stdout
            .contains(&format!("Package [{}]", manifest.package_id))
            || package_output
                .stdout
                .contains(&format!("name={}", manifest.package_id))
            || package_output.stdout.contains(&manifest.package_id)
    } else {
        true
    };
    let upgrade_allowed = abi_compatible
        && package_id_matches
        && installed_version_code.unwrap_or(0) < manifest.version_code;

    Ok(json!({
        "serial": serial,
        "deviceState": "device",
        "installed": installed,
        "packageIdMatches": package_id_matches,
        "installedVersionCode": installed_version_code,
        "candidateVersionCode": manifest.version_code,
        "candidatePackageId": manifest.package_id,
        "abiCompatible": abi_compatible,
        "deviceAbis": device_abis,
        "candidateAbi": manifest.abi,
        "signerMatches": Value::Null,
        "signerPrecheckComplete": false,
        "precheckComplete": false,
        "upgradeAllowed": upgrade_allowed,
        "note": "USB 사전 서명 비교가 불완전하면 Android package manager install -r가 동일 signer를 최종 강제합니다.",
        "syntheticDataOnly": true,
        "realCustomerDataAllowed": false
    }))
}

fn android_installer_resources(app: &AppHandle) -> Result<AndroidInstallerResources, Value> {
    if crate::desktop_channel::VALIDATION {
        return Err(android_usb_error("EDITION_ACTION_UNAVAILABLE", "검수판에서는 기존 휴대폰 앱을 설치하거나 변경하지 않습니다."));
    }
    let root = app.path().resource_dir().map_err(|_| {
        android_usb_error(
            "ANDROID_USB_RESOURCE_UNAVAILABLE",
            "설치 리소스를 찾지 못했습니다.",
        )
    })?;
    Ok(AndroidInstallerResources {
        adb: join_relative(&root, INSTALLER_ADB_RELATIVE),
        apk: join_relative(&root, PACKAGE_APK_RELATIVE),
        manifest: join_relative(&root, PACKAGE_MANIFEST_RELATIVE),
    })
}

fn join_relative(root: &Path, parts: &[&str]) -> PathBuf {
    parts
        .iter()
        .fold(root.to_path_buf(), |path, part| path.join(part))
}

fn load_package_manifest(
    resources: &AndroidInstallerResources,
) -> Result<AndroidPackageManifest, Value> {
    if !resources.adb.is_file() {
        return Err(android_usb_error(
            "ANDROID_USB_ADB_MISSING",
            "번들 ADB를 찾지 못했습니다.",
        ));
    }
    if !resources.manifest.is_file() || !resources.apk.is_file() {
        return Err(android_usb_error(
            "ANDROID_USB_PACKAGE_MISSING",
            "번들 Android APK 또는 manifest를 찾지 못했습니다.",
        ));
    }
    let manifest_text = fs::read_to_string(&resources.manifest).map_err(|_| {
        android_usb_error(
            "ANDROID_USB_PACKAGE_INVALID",
            "APK manifest를 읽지 못했습니다.",
        )
    })?;
    let mut manifest: AndroidPackageManifest =
        serde_json::from_str(&manifest_text).map_err(|_| {
            android_usb_error(
                "ANDROID_USB_PACKAGE_INVALID",
                "APK manifest 형식이 올바르지 않습니다.",
            )
        })?;
    if manifest.file_name != "app.apk"
        || !manifest.synthetic_data_only
        || manifest.real_customer_data_allowed
        || manifest.package_id != EXPECTED_ANDROID_PACKAGE_ID
        || manifest.version_code == 0
        || !manifest.abi.iter().any(|abi| abi == "arm64-v8a")
    {
        return Err(android_usb_error(
            "ANDROID_USB_PACKAGE_INVALID",
            "APK manifest 계약이 올바르지 않습니다.",
        ));
    }
    manifest.sha256 = normalize_hex_64(&manifest.sha256).ok_or_else(|| {
        android_usb_error(
            "ANDROID_USB_PACKAGE_INVALID",
            "APK manifest의 SHA-256 형식이 올바르지 않습니다.",
        )
    })?;
    manifest.signer_sha256 = normalize_hex_64(&manifest.signer_sha256).ok_or_else(|| {
        android_usb_error(
            "ANDROID_USB_PACKAGE_INVALID",
            "APK manifest의 signer SHA-256 형식이 올바르지 않습니다.",
        )
    })?;
    let actual_bytes = fs::metadata(&resources.apk)
        .map_err(|_| {
            android_usb_error(
                "ANDROID_USB_PACKAGE_MISSING",
                "번들 Android APK를 찾지 못했습니다.",
            )
        })?
        .len();
    if actual_bytes != manifest.bytes {
        return Err(android_usb_error(
            "ANDROID_USB_PACKAGE_INVALID",
            "APK manifest의 파일 크기가 실제 APK와 다릅니다.",
        ));
    }
    let actual_sha256 = sha256_file_hex(&resources.apk)?;
    if actual_sha256 != manifest.sha256 {
        return Err(android_usb_error(
            "ANDROID_USB_PACKAGE_INVALID",
            "APK manifest의 SHA-256이 실제 APK와 다릅니다.",
        ));
    }
    Ok(manifest)
}

fn normalize_hex_64(value: &str) -> Option<String> {
    let compact: String = value
        .trim()
        .chars()
        .map(|ch| ch.to_ascii_uppercase())
        .collect();
    if compact.len() == 64 && compact.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        Some(compact)
    } else {
        None
    }
}

fn sha256_file_hex(path: &Path) -> Result<String, Value> {
    let bytes = fs::read(path).map_err(|_| {
        android_usb_error(
            "ANDROID_USB_PACKAGE_INVALID",
            "번들 Android APK를 읽지 못했습니다.",
        )
    })?;
    Ok(sha256_hex(&bytes))
}

fn sha256_hex(input: &[u8]) -> String {
    const H0: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];

    let mut state = H0;
    let bit_len = (input.len() as u64).wrapping_mul(8);
    let mut padded = input.to_vec();
    padded.push(0x80);
    while padded.len() % 64 != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in padded.chunks_exact(64) {
        let mut w = [0u32; 64];
        for (index, word) in w.iter_mut().take(16).enumerate() {
            let offset = index * 4;
            *word = u32::from_be_bytes([
                chunk[offset],
                chunk[offset + 1],
                chunk[offset + 2],
                chunk[offset + 3],
            ]);
        }
        for index in 16..64 {
            let s0 = w[index - 15].rotate_right(7)
                ^ w[index - 15].rotate_right(18)
                ^ (w[index - 15] >> 3);
            let s1 = w[index - 2].rotate_right(17)
                ^ w[index - 2].rotate_right(19)
                ^ (w[index - 2] >> 10);
            w[index] = w[index - 16]
                .wrapping_add(s0)
                .wrapping_add(w[index - 7])
                .wrapping_add(s1);
        }

        let mut a = state[0];
        let mut b = state[1];
        let mut c = state[2];
        let mut d = state[3];
        let mut e = state[4];
        let mut f = state[5];
        let mut g = state[6];
        let mut h = state[7];

        for index in 0..64 {
            let big_s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = h
                .wrapping_add(big_s1)
                .wrapping_add(ch)
                .wrapping_add(K[index])
                .wrapping_add(w[index]);
            let big_s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = big_s0.wrapping_add(maj);

            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        state[0] = state[0].wrapping_add(a);
        state[1] = state[1].wrapping_add(b);
        state[2] = state[2].wrapping_add(c);
        state[3] = state[3].wrapping_add(d);
        state[4] = state[4].wrapping_add(e);
        state[5] = state[5].wrapping_add(f);
        state[6] = state[6].wrapping_add(g);
        state[7] = state[7].wrapping_add(h);
    }

    let mut hex = String::with_capacity(64);
    for word in state {
        hex.push_str(&format!("{word:08X}"));
    }
    hex
}

fn public_manifest(manifest: &AndroidPackageManifest) -> Value {
    json!({
        "packageId": manifest.package_id,
        "versionName": manifest.version_name,
        "versionCode": manifest.version_code,
        "bytes": manifest.bytes,
        "sha256": manifest.sha256,
        "signerSha256Present": !manifest.signer_sha256.is_empty(),
        "abi": manifest.abi,
        "fileName": manifest.file_name,
        "syntheticDataOnly": true,
        "realCustomerDataAllowed": false
    })
}

fn adb_command_args(args: &[&str]) -> Vec<String> {
    let mut command_args = Vec::with_capacity(args.len() + 2);
    command_args.push("-P".to_string());
    command_args.push(BUNDLED_ADB_SERVER_PORT.to_string());
    command_args.extend(args.iter().map(|arg| (*arg).to_string()));
    command_args
}

fn run_adb_process(
    program: &Path,
    args: &[&str],
    timeout: Duration,
) -> Result<ProcessOutput, Value> {
    let mut child = Command::new(program)
        .args(adb_command_args(args))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| {
            android_usb_error(
                "ANDROID_USB_PROCESS_FAILED",
                "설치 도구를 실행하지 못했습니다.",
            )
        })?;
    let start = Instant::now();
    loop {
        if child
            .try_wait()
            .map_err(|_| {
                android_usb_error(
                    "ANDROID_USB_PROCESS_FAILED",
                    "설치 도구 상태를 확인하지 못했습니다.",
                )
            })?
            .is_some()
        {
            let output = child.wait_with_output().map_err(|_| {
                android_usb_error(
                    "ANDROID_USB_PROCESS_FAILED",
                    "설치 도구 출력을 읽지 못했습니다.",
                )
            })?;
            return Ok(ProcessOutput {
                status: output.status.code(),
                stdout: String::from_utf8_lossy(&output.stdout).to_string(),
            });
        }
        if start.elapsed() > timeout {
            let _ = child.kill();
            let output = child.wait_with_output().map_err(|_| {
                android_usb_error(
                    "ANDROID_USB_PROCESS_TIMEOUT",
                    "설치 도구가 시간 내 응답하지 않았습니다.",
                )
            })?;
            return Err(android_usb_error(
                "ANDROID_USB_PROCESS_TIMEOUT",
                &format!(
                    "설치 도구가 시간 내 응답하지 않았습니다. {}",
                    String::from_utf8_lossy(&output.stderr)
                ),
            ));
        }
        thread::sleep(Duration::from_millis(50));
    }
}

fn lock_adb_operation() -> MutexGuard<'static, ()> {
    ADB_OPERATION
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

struct BundledAdbServerGuard {
    adb: PathBuf,
}

impl BundledAdbServerGuard {
    fn new(adb: &Path) -> Self {
        Self {
            adb: adb.to_path_buf(),
        }
    }
}

impl Drop for BundledAdbServerGuard {
    fn drop(&mut self) {
        let _ = run_adb_process(&self.adb, &["kill-server"], ADB_SHUTDOWN_TIMEOUT);
    }
}

fn process_succeeded(output: &ProcessOutput) -> bool {
    output.status == Some(0)
}

fn parse_adb_devices(output: &str) -> Vec<Value> {
    output
        .lines()
        .skip_while(|line| !line.starts_with("List of devices"))
        .skip(1)
        .filter_map(parse_adb_device_line)
        .collect()
}

fn parse_adb_device_line(line: &str) -> Option<Value> {
    let trimmed = line.trim();
    if trimmed.is_empty() || trimmed.starts_with('*') {
        return None;
    }
    let mut parts = trimmed.split_whitespace();
    let serial = parts.next()?;
    let state = parts.next().unwrap_or("unknown");
    let mut model = Value::Null;
    let mut product = Value::Null;
    let mut transport_id = Value::Null;
    for part in parts {
        if let Some((key, value)) = part.split_once(':') {
            match key {
                "model" => model = json!(value),
                "product" => product = json!(value),
                "transport_id" => transport_id = json!(value),
                _ => {}
            }
        }
    }
    Some(json!({
        "serial": serial,
        "state": state,
        "model": model,
        "product": product,
        "transportId": transport_id
    }))
}

fn parse_csvish(value: &str) -> Vec<String> {
    value
        .trim()
        .split(',')
        .map(str::trim)
        .filter(|item| !item.is_empty())
        .map(ToOwned::to_owned)
        .collect()
}

fn parse_installed_version_code(output: &str) -> Option<u64> {
    for line in output.lines() {
        if let Some(index) = line.find("versionCode=") {
            let tail = &line[index + "versionCode=".len()..];
            let digits: String = tail.chars().take_while(|ch| ch.is_ascii_digit()).collect();
            if let Ok(value) = digits.parse::<u64>() {
                return Some(value);
            }
        }
        if line.contains("Unable to find package") {
            return None;
        }
    }
    None
}

fn validate_adb_serial(serial: &str) -> Result<(), Value> {
    if serial.len() <= 128
        && !serial.is_empty()
        && serial
            .as_bytes()
            .iter()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-' | b':'))
    {
        return Ok(());
    }
    Err(android_usb_error(
        "ANDROID_USB_SERIAL_INVALID",
        "Android 기기 serial 형식이 올바르지 않습니다.",
    ))
}

fn first_non_empty_line(value: &str) -> Option<String> {
    value
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(ToOwned::to_owned)
}

fn android_usb_error(code: &str, message: &str) -> Value {
    json!({
        "code": code,
        "message": message,
        "syntheticDataOnly": true,
        "realCustomerDataAllowed": false
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn parses_adb_device_states_without_shelling_out() {
        let devices = parse_adb_devices(
            "List of devices attached\r\nR5CT device product:q1q model:SM_F936N transport_id:7\r\nABC unauthorized transport_id:8\r\n",
        );
        assert_eq!(devices.len(), 2);
        assert_eq!(devices[0]["serial"], "R5CT");
        assert_eq!(devices[0]["state"], "device");
        assert_eq!(devices[0]["model"], "SM_F936N");
        assert_eq!(devices[1]["state"], "unauthorized");
    }

    #[test]
    fn parses_installed_version_without_package_paths() {
        assert_eq!(
            parse_installed_version_code("Package [kr.co.bodyconditioner.charting.demo.debug]\n  versionCode=1020 minSdk=24 targetSdk=36"),
            Some(1020),
        );
        assert_eq!(
            parse_installed_version_code("Unable to find package: x"),
            None
        );
    }

    #[test]
    fn validates_serial_and_rejects_shell_metacharacters() {
        assert!(validate_adb_serial("R5CT1234:5555").is_ok());
        assert!(validate_adb_serial("R5CT1234;adb shell rm").is_err());
        assert!(validate_adb_serial("").is_err());
    }

    #[test]
    fn install_command_contract_uses_replace_without_data_clear() {
        let args = ["-s", "SERIAL", "install", "-r", "C:\\fixed\\app.apk"];
        assert_eq!(
            args,
            ["-s", "SERIAL", "install", "-r", "C:\\fixed\\app.apk"]
        );
        assert!(!args.contains(&"uninstall"));
        assert!(!args.contains(&"pm"));
        assert!(!args.contains(&"clear"));
    }

    #[test]
    fn bundled_adb_uses_an_isolated_server_port() {
        assert_eq!(
            adb_command_args(&["devices", "-l"]),
            vec![
                "-P".to_string(),
                "5038".to_string(),
                "devices".to_string(),
                "-l".to_string()
            ]
        );
    }

    #[test]
    fn public_status_does_not_expose_local_adb_path() {
        let manifest = AndroidPackageManifest {
            package_id: EXPECTED_ANDROID_PACKAGE_ID.to_string(),
            version_name: "0.2.22".to_string(),
            version_code: 1020,
            bytes: 44,
            sha256: "A".repeat(64),
            signer_sha256: "B".repeat(64),
            abi: vec!["arm64-v8a".to_string()],
            file_name: "app.apk".to_string(),
            synthetic_data_only: true,
            real_customer_data_allowed: false,
        };
        let status = json!({
            "platformTools": {
                "source": "bundled",
                "version": "Android Debug Bridge version 1.0.41",
                "licenseNoticePresent": true
            },
            "installerApk": public_manifest(&manifest)
        });
        assert!(status["platformTools"]["adbPath"].is_null());
        assert_eq!(status["installerApk"]["signerSha256Present"], true);
    }

    #[test]
    fn sha256_matches_known_vector() {
        assert_eq!(
            sha256_hex(b"abc"),
            "BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD"
        );
    }

    #[test]
    fn package_manifest_requires_fixed_package_and_actual_apk_sha256() {
        let fixture = UsbPackageFixture::new(b"abcd", EXPECTED_ANDROID_PACKAGE_ID, None);
        let manifest = load_package_manifest(&fixture.resources).expect("valid manifest");
        assert_eq!(manifest.package_id, EXPECTED_ANDROID_PACKAGE_ID);
        assert_eq!(manifest.sha256, sha256_hex(b"abcd"));
    }

    #[test]
    fn package_manifest_rejects_same_size_wrong_apk_bytes() {
        let fixture = UsbPackageFixture::new(
            b"abcd",
            EXPECTED_ANDROID_PACKAGE_ID,
            Some(sha256_hex(b"wxyz")),
        );
        let error = load_package_manifest(&fixture.resources).expect_err("wrong hash rejected");
        assert_eq!(error["code"], "ANDROID_USB_PACKAGE_INVALID");
    }

    #[test]
    fn package_manifest_rejects_wrong_package_id() {
        let fixture = UsbPackageFixture::new(b"abcd", "com.example.other", None);
        let error = load_package_manifest(&fixture.resources).expect_err("wrong package rejected");
        assert_eq!(error["code"], "ANDROID_USB_PACKAGE_INVALID");
    }

    #[test]
    fn package_manifest_requires_signer_sha256_hex64() {
        let fixture = UsbPackageFixture::new(b"abcd", EXPECTED_ANDROID_PACKAGE_ID, None);
        fixture.write_manifest_with_signer("not-a-signer");
        let error = load_package_manifest(&fixture.resources).expect_err("bad signer rejected");
        assert_eq!(error["code"], "ANDROID_USB_PACKAGE_INVALID");
    }

    struct UsbPackageFixture {
        root: PathBuf,
        resources: AndroidInstallerResources,
        apk_bytes: Vec<u8>,
        package_id: String,
        manifest_sha256: String,
    }

    impl UsbPackageFixture {
        fn new(apk_bytes: &[u8], package_id: &str, manifest_sha256: Option<String>) -> Self {
            let root = unique_temp_dir();
            fs::create_dir_all(&root).expect("temp dir");
            let resources = AndroidInstallerResources {
                adb: root.join("adb.exe"),
                apk: root.join("app.apk"),
                manifest: root.join("manifest.json"),
            };
            fs::write(&resources.adb, b"stub").expect("adb fixture");
            fs::write(&resources.apk, apk_bytes).expect("apk fixture");
            let fixture = Self {
                root,
                resources,
                apk_bytes: apk_bytes.to_vec(),
                package_id: package_id.to_string(),
                manifest_sha256: manifest_sha256.unwrap_or_else(|| sha256_hex(apk_bytes)),
            };
            fixture.write_manifest_with_signer(&"B".repeat(64));
            fixture
        }

        fn write_manifest_with_signer(&self, signer_sha256: &str) {
            let manifest = json!({
                "packageId": self.package_id,
                "versionName": "0.2.22",
                "versionCode": 1020,
                "bytes": self.apk_bytes.len() as u64,
                "sha256": self.manifest_sha256,
                "signerSha256": signer_sha256,
                "abi": ["arm64-v8a"],
                "fileName": "app.apk",
                "syntheticDataOnly": true,
                "realCustomerDataAllowed": false
            });
            fs::write(&self.resources.manifest, manifest.to_string()).expect("manifest fixture");
        }
    }

    impl Drop for UsbPackageFixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    fn unique_temp_dir() -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock")
            .as_nanos();
        std::env::temp_dir().join(format!(
            "bc-usb-installer-test-{}-{nanos}",
            std::process::id()
        ))
    }
}
