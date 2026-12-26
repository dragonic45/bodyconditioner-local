use serde_json::{json, Value};

#[tauri::command]
pub async fn desktop_connection_preparation(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    action: String,
    confirmed: Option<bool>,
) -> Result<Value, Value> {
    if window.label() != "main" {
        return Err(json!({"code":"CONNECTION_MAIN_REQUIRED"}));
    }
    #[cfg(windows)]
    {
        use tauri::Manager;
        tauri::async_runtime::spawn_blocking(move || {
            let runtime = app.state::<crate::paired_fold_hub_runtime::PairedFoldHubRuntime>();
            windows_setup::run(&runtime, &action, confirmed == Some(true))
        })
        .await
        .map_err(|_| json!({"code":"CONNECTION_CHECK_FAILED"}))?
    }
    #[cfg(not(windows))]
    {
        let _ = (app, action, confirmed);
        Err(json!({"code":"PLATFORM_NOT_SUPPORTED"}))
    }
}

#[cfg(windows)]
mod windows_setup {
    use super::*;
    use crate::paired_fold_hub_runtime::{connection_preparation_paths, PairedFoldHubRuntime};
    use base64::{engine::general_purpose::STANDARD, Engine};
    use std::{
        io::Read,
        os::windows::process::CommandExt,
        path::PathBuf,
        process::{Command, Stdio},
        sync::Mutex,
        thread,
        time::{Duration, Instant, SystemTime, UNIX_EPOCH},
    };

    const SCRIPT: &str = include_str!("../windows/connection-preparation.ps1");
    static PREPARING: Mutex<()> = Mutex::new(());
    fn error(code: &str) -> Value {
        json!({"code":code})
    }

    pub(super) fn run(
        runtime: &PairedFoldHubRuntime,
        action: &str,
        confirmed: bool,
    ) -> Result<Value, Value> {
        if !matches!(action, "check" | "prepare" | "network-settings") {
            return Err(error("CONNECTION_INVALID_ACTION"));
        }
        if action == "prepare" && !confirmed {
            return Err(error("CONNECTION_CONFIRM_REQUIRED"));
        }
        let program = runtime.connection_preparation_program()?;
        if action == "network-settings" {
            let root = std::env::var_os("SystemRoot")
                .ok_or_else(|| error("CONNECTION_SETTINGS_FAILED"))?;
            Command::new(PathBuf::from(root).join("explorer.exe"))
                .arg("ms-settings:network-status")
                .spawn()
                .map_err(|_| error("CONNECTION_SETTINGS_FAILED"))?;
            return Ok(json!({"opened":true,"networkChanged":false}));
        }
        let paths_result = connection_preparation_paths();
        let paths = paths_result.as_ref().cloned().unwrap_or_else(|_| json!([]));
        // This is the same normal helper start/check used by first-run login;
        // no forced restart, account change, hotspot or router configuration.
        let service = crate::desktop_paired_hub::invoke_bridge(
            runtime,
            "status",
            json!({"readinessProbe":true}),
        );
        let manager = service.as_ref().is_ok_and(|s| manager_allowed(s));
        let config = json!({"program":program.to_string_lossy(), "validUntil":SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64 + 45_000, "addresses":paths.as_array().unwrap().iter().map(|p| p["address"].clone()).collect::<Vec<_>>()});
        let _preparing;
        if action == "prepare" {
            if !manager {
                return Err(error("CONNECTION_MANAGER_REQUIRED"));
            }
            if paths.as_array().unwrap().is_empty() {
                return Err(error("CONNECTION_LAN_REQUIRED"));
            }
            _preparing = PREPARING
                .try_lock()
                .map_err(|_| error("CONNECTION_PREPARATION_BUSY"))?;
            let script = script_with_config(
                &config,
                "try { Install-BcConnectionRules $bcConfig; exit 0 } catch { exit 1 }",
            );
            let encoded = encoded_command(&script);
            // Elevation occurs only for the explicit manager action above and
            // Windows consent. The command is embedded, not an editable .ps1.
            let launch = format!(
                r#"$ErrorActionPreference='Stop'; try {{ $p=Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe') -Verb RunAs -WindowStyle Hidden -ArgumentList @('-NoProfile','-NonInteractive','-EncodedCommand','{encoded}') -PassThru; $p.WaitForExit(); if($p.ExitCode -eq 0){{ '{{"state":"prepared"}}' }}else{{ '{{"state":"failed"}}' }} }} catch {{ if($_.Exception.NativeErrorCode -eq 1223){{ '{{"state":"cancelled"}}' }}else{{ '{{"state":"failed"}}' }} }}"#
            );
            // Do not base64-encode this wrapper a second time: the nested
            // command could exceed Windows' command-line length limit.
            let result = powershell_json_mode(&launch, Duration::from_secs(55), false)?;
            match result["state"].as_str() {
                Some("prepared") => {}
                Some("cancelled") => return Err(error("CONNECTION_PREPARATION_CANCELLED")),
                _ => return Err(error("CONNECTION_PREPARATION_FAILED")),
            }
        }
        let script = script_with_config(
            &config,
            "Get-BcConnectionInspection $bcConfig | ConvertTo-Json -Compress -Depth 5",
        );
        let inspection = powershell_json(&script, Duration::from_secs(12))
            .unwrap_or_else(|_| json!({"rules":"unknown","network":"unknown"}));
        Ok(json!({
            "checkedAt":SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64,
            "paths":paths,
            "adaptersChecked":paths_result.is_ok(),
            "servicesReady":service.is_ok(),
            "serviceCode":service.err().and_then(|e| e["code"].as_str().map(String::from)),
            "firewall":inspection,
            "canPrepare":manager,
            "preparedThisTime":action == "prepare",
            "phoneReachability":"unverified",
            "externalRemoteAccess":false
        }))
    }

    fn manager_allowed(status: &Value) -> bool {
        status["authenticated"] == true
            && status["appEdition"] == "store"
            && matches!(status["actorRole"].as_str(), Some("director" | "hq"))
    }

    fn script_with_config(config: &Value, operation: &str) -> String {
        let encoded = STANDARD.encode(config.to_string().as_bytes());
        format!("{SCRIPT}\n$bcConfig=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('{encoded}')) | ConvertFrom-Json\n{operation}")
    }
    fn encoded_command(script: &str) -> String {
        STANDARD.encode(
            script
                .encode_utf16()
                .flat_map(u16::to_le_bytes)
                .collect::<Vec<_>>(),
        )
    }
    fn powershell_json(script: &str, timeout: Duration) -> Result<Value, Value> {
        powershell_json_mode(script, timeout, true)
    }
    fn powershell_json_mode(script: &str, timeout: Duration, encode: bool) -> Result<Value, Value> {
        let root =
            std::env::var_os("SystemRoot").ok_or_else(|| error("CONNECTION_CHECK_FAILED"))?;
        let argument = if encode {
            encoded_command(script)
        } else {
            script.to_string()
        };
        if argument.encode_utf16().count() > 30_000 {
            return Err(error("CONNECTION_CHECK_FAILED"));
        }
        let mut process = Command::new(
            PathBuf::from(root).join("System32/WindowsPowerShell/v1.0/powershell.exe"),
        )
        .args([
            "-NoProfile",
            "-NonInteractive",
            if encode {
                "-EncodedCommand"
            } else {
                "-Command"
            },
            &argument,
        ])
        .creation_flags(0x0800_0000)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| error("CONNECTION_CHECK_FAILED"))?;
        let start = Instant::now();
        loop {
            if let Some(status) = process
                .try_wait()
                .map_err(|_| error("CONNECTION_CHECK_FAILED"))?
            {
                let mut bytes = Vec::new();
                if let Some(stdout) = process.stdout.take() {
                    let _ = stdout.take(8192).read_to_end(&mut bytes);
                }
                if !status.success() {
                    return Err(error("CONNECTION_CHECK_FAILED"));
                }
                return serde_json::from_slice(&bytes)
                    .map_err(|_| error("CONNECTION_CHECK_FAILED"));
            }
            if start.elapsed() >= timeout {
                let _ = process.kill();
                let _ = process.wait();
                // Windows may still have its approval window open. Do not
                // claim cancellation or roll back someone else's policy.
                return Err(error("CONNECTION_CHECK_TIMEOUT"));
            }
            thread::sleep(Duration::from_millis(100));
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        #[test]
        fn only_authenticated_store_managers_prepare() {
            for role in ["director", "hq"] {
                assert!(manager_allowed(
                    &json!({"authenticated":true,"appEdition":"store","actorRole":role})
                ));
            }
            for status in [
                json!({}),
                json!({"authenticated":false,"appEdition":"store","actorRole":"director"}),
                json!({"authenticated":true,"appEdition":"store","actorRole":"therapist"}),
                json!({"authenticated":true,"appEdition":"headquarters","actorRole":"hq"}),
            ] {
                assert!(!manager_allowed(&status));
            }
        }
        #[test]
        fn configuration_is_data_not_powershell_source() {
            let config = json!({"program":"C:\\매장 O'Brien $()\\bodyconditioner-paired-hub.exe","addresses":["192.168.10.2"]});
            let script = script_with_config(&config, "Get-BcConnectionInspection $bcConfig");
            assert!(encoded_command(&script).len() < 27_000);
            assert!(!script.contains("O'Brien $()"));
            assert!(script.contains(&STANDARD.encode(config.to_string().as_bytes())));
            let bytes = STANDARD.decode(encoded_command(&script)).unwrap();
            let words = bytes
                .chunks_exact(2)
                .map(|b| u16::from_le_bytes([b[0], b[1]]))
                .collect::<Vec<_>>();
            assert_eq!(String::from_utf16(&words).unwrap(), script);
        }
    }
}
