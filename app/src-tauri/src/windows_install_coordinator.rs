//! Private handoff of one authenticated, explicitly chosen installation.
//! This is not registered as a renderer command: device/data compatibility and
//! the product's final installation confirmation must precede that UI wiring.
#![allow(dead_code)]

use crate::embedded_client_formats::{EmbeddedClientFormats, Formats};
use crate::windows_install_helper::{self, InstallPlan, PrecommitJournal};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Manager};

static INSTALLATION_ACTIVE: AtomicBool = AtomicBool::new(false);
struct InstallationClaim<'a> {
    active: &'a AtomicBool,
    release: bool,
}
impl InstallationClaim<'_> {
    fn commit(mut self) {
        self.release = false;
    }
}
impl Drop for InstallationClaim<'_> {
    fn drop(&mut self) {
        if self.release {
            self.active.store(false, Ordering::Release);
        }
    }
}
fn error(code: &str) -> Value {
    json!({"code":code,"installation":"not_started"})
}
fn hash(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}
fn id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 160
        && value.as_bytes()[0].is_ascii_alphanumeric()
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_.:-".contains(&c))
}
fn request_payload(input: &Value) -> Result<Value, Value> {
    let fields = input
        .as_object()
        .ok_or_else(|| error("WINDOWS_INSTALL_REQUEST_INVALID"))?;
    let expected = [
        "confirmed",
        "expected",
        "expectedDirectory",
        "jobId",
        "operationId",
        "storeId",
    ];
    if fields.len() != expected.len()
        || fields.keys().any(|key| !expected.contains(&key.as_str()))
        || input["confirmed"] != true
        || !hash(input["jobId"].as_str().unwrap_or(""))
        || !id(input["operationId"].as_str().unwrap_or(""))
        || !input["expected"].is_object()
        || !input["expectedDirectory"].is_object()
        || !input["storeId"].is_string()
    {
        return Err(error("WINDOWS_INSTALL_REQUEST_INVALID"));
    }
    let mut result = input.clone();
    result.as_object_mut().unwrap().remove("confirmed");
    Ok(result)
}
fn plan(value: &Value, request: &Value) -> Result<InstallPlan, Value> {
    let evidence = &value["evidence"];
    if value["schema"] != "BC-HQ-WINDOWS-INSTALL-PREPARATION-1"
        || value["jobId"] != request["jobId"]
        || value["operationId"] != request["operationId"]
        || evidence["jobId"] != request["jobId"]
        || evidence["product"]["edition"] != "store"
        || evidence["product"]["platform"] != "windows"
        || evidence["product"]["id"] != "bodyconditioner-charting-demo"
        || evidence["installationProtocol"]["protocol"] != "BC-WINDOWS-CONTROLLED-UPDATE-1"
        || evidence["installationProtocol"]["option"] != "/BC-CONTROLLED-UPDATE-v1"
        || evidence["installationProtocol"]["installerSha256"]
            != evidence["installerFile"]["sha256"]
        || !hash(value["preparationId"].as_str().unwrap_or(""))
        || !hash(value["evidenceHash"].as_str().unwrap_or(""))
    {
        return Err(error("WINDOWS_INSTALL_PREPARATION_CHANGED"));
    }
    serde_json::from_value(json!({
        "preparationId":value["preparationId"],"jobId":value["jobId"],"operationId":value["operationId"],
        "evidenceHash":value["evidenceHash"],"workDirectory":value["workDirectory"],"installerPath":value["installerPath"],
        "expectedBytes":evidence["installerFile"]["bytes"],"expectedSha256":evidence["installerFile"]["sha256"],
        "expectedSignerSha256":evidence["expectedSignerSha256"],"installedFiles":evidence["installedRelativeFiles"],
        "version":evidence["product"]["version"],"controlledUpdateProtocol":evidence["installationProtocol"]["protocol"],
    })).map_err(|_| error("WINDOWS_INSTALL_PREPARATION_CHANGED"))
}
fn same_preparation(first: &Value, current: &Value) -> Result<(), Value> {
    if [
        "schema",
        "preparationId",
        "jobId",
        "operationId",
        "preparedAt",
        "installerPath",
        "workDirectory",
        "evidenceHash",
    ]
    .iter()
    .any(|key| first.get(key).is_none() || first.get(key) != current.get(key))
    {
        return Err(error("WINDOWS_INSTALL_PREPARATION_CHANGED"));
    }
    Ok(())
}
fn prepare(app: &AppHandle, payload: Value) -> Result<Value, Value> {
    let runtime = app.state::<crate::paired_fold_hub_runtime::PairedFoldHubRuntime>();
    crate::desktop_paired_hub::invoke_bridge(&runtime, "update-install-prepare", payload)
}
fn precommit_failure(journal: &mut PrecommitJournal, mut failure: Value) -> Value {
    let saved = journal.not_started().is_ok();
    if !failure.is_object() {
        failure = error("WINDOWS_INSTALL_PREPARATION_FAILED");
    }
    failure["installation"] = json!(if saved { "not_started" } else { "unconfirmed" });
    failure["resultSaved"] = json!(saved);
    failure
}

// Even a failed startup observation follows creation of the durable pre-COMMIT
// writer. create_new preserves any previous result or uncertain attempt.
fn bound_journal(
    plan: &mut InstallPlan,
    startup: Result<crate::windows_install_startup::Bindings, Value>,
) -> Result<(PrecommitJournal, crate::windows_install_startup::Bindings), Value> {
    plan.startup = startup.as_ref().ok().cloned();
    let mut journal = PrecommitJournal::create(plan).map_err(|e| {
        let mut failure = error(e.0);
        failure["installation"] = json!("unconfirmed");
        failure["resultSaved"] = json!(false);
        failure
    })?;
    match startup {
        Ok(binding) => Ok((journal, binding)),
        Err(failure) => Err(precommit_failure(&mut journal, failure)),
    }
}

#[derive(Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RuntimeFormats {
    device_sync: u64,
    customer_workspace: u64,
    local_hub: u64,
    security: u64,
    workroom: u64,
    benefit: u64,
    audio: u64,
}
impl RuntimeFormats {
    fn valid(&self) -> bool {
        [
            self.device_sync,
            self.customer_workspace,
            self.local_hub,
            self.security,
            self.workroom,
            self.benefit,
            self.audio,
        ]
        .into_iter()
        .all(|v| v > 0 && v <= 9_007_199_254_740_991)
    }
}
fn same_formats(embedded: Option<Formats>, prepared: &Value) -> Result<Formats, Value> {
    let embedded = embedded.ok_or_else(|| error("HQ_RELEASE_INSTALL_FORMATS_UNAVAILABLE"))?;
    if prepared["evidence"].get("clientFormats").is_none()
        || prepared["evidence"].get("formatDeclarations").is_none()
    {
        return Err(error("HQ_RELEASE_INSTALL_FORMATS_REQUIRED"));
    }
    let client: Formats = serde_json::from_value(prepared["evidence"]["clientFormats"].clone())
        .map_err(|_| error("HQ_RELEASE_INSTALL_FORMATS_UNAVAILABLE"))?;
    let candidate: RuntimeFormats =
        serde_json::from_value(prepared["evidence"]["formatDeclarations"].clone())
            .map_err(|_| error("HQ_RELEASE_INSTALL_FORMATS_UNAVAILABLE"))?;
    let runtime: RuntimeFormats = serde_json::from_value(prepared["runtimeFormats"].clone())
        .map_err(|_| error("HQ_RELEASE_INSTALL_FORMATS_UNAVAILABLE"))?;
    if !runtime.valid()
        || !candidate.valid()
        || client != embedded
        || runtime != candidate
        || embedded.device_sync != runtime.device_sync
        || embedded.customer_workspace != runtime.customer_workspace
    {
        return Err(error("WINDOWS_INSTALL_FORMAT_CONVERSION_REQUIRED"));
    }
    Ok(embedded)
}

pub(crate) async fn prepare_and_handoff(app: AppHandle, input: Value) -> Result<Value, Value> {
    if app.config().identifier != "kr.co.bodyconditioner.charting.demo" {
        return Err(error("WINDOWS_INSTALL_UNAVAILABLE"));
    }
    let payload = request_payload(&input)?;
    if INSTALLATION_ACTIVE
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return Err(error("WINDOWS_INSTALL_IN_PROGRESS"));
    }
    let claim = InstallationClaim {
        active: &INSTALLATION_ACTIVE,
        release: true,
    };
    let initial_app = app.clone();
    let initial_payload = payload.clone();
    let (prepared, mut helper, formats, mut journal, original_startup) =
        tauri::async_runtime::spawn_blocking(move || {
            let prepared = prepare(&initial_app, initial_payload.clone())?;
            let mut plan = plan(&prepared, &initial_payload).map_err(|mut failure| {
                failure["installation"] = json!("unconfirmed");
                failure
            })?;
            let startup =
                crate::windows_install_startup::bindings(&initial_app, &prepared, &initial_payload);
            let (mut journal, original_startup) = bound_journal(&mut plan, startup)?;
            let formats = match same_formats(
                initial_app.state::<EmbeddedClientFormats>().formats,
                &prepared,
            ) {
                Ok(formats) => formats,
                Err(failure) => return Err(precommit_failure(&mut journal, failure)),
            };
            let helper = match windows_install_helper::spawn(plan, &journal) {
                Ok(helper) => helper,
                Err(e) => return Err(precommit_failure(&mut journal, error(e.0))),
            };
            Ok::<_, Value>((prepared, helper, formats, journal, original_startup))
        })
        .await
        .map_err(|_| {
            let mut failure = error("WINDOWS_INSTALL_PREPARATION_FAILED");
            failure["installation"] = json!("unconfirmed");
            failure["resultSaved"] = json!(false);
            failure
        })??;
    let current_app = app.clone();
    let shutdown = match crate::desktop_suite_windows::prepare_update_exit(
        app,
        formats.clinic_database,
        move || {
            let current = prepare(&current_app, payload.clone())?;
            same_formats(
                current_app.state::<EmbeddedClientFormats>().formats,
                &current,
            )?;
            if crate::windows_install_startup::bindings(&current_app, &current, &payload)?
                != original_startup
            {
                return Err(error("INSTALL_STARTUP_BINDING_CHANGED"));
            }
            same_preparation(&prepared, &current)
        },
    )
    .await
    {
        Ok(shutdown) => shutdown,
        Err(failure) => {
            drop(helper);
            return Err(precommit_failure(&mut journal, failure));
        }
    };
    // If commit or handoff fails, dropping shutdown restores the hub and all
    // frozen windows. The helper cannot install while this exact parent lives.
    if let Err(failure) = helper
        .commit(&mut journal)
        .and_then(|()| helper.detach_until_exit())
    {
        let restored = shutdown.cancel();
        let mut result = error(failure.0);
        // COMMIT may have reached the helper. No ACK is not proof of non-execution.
        result["installation"] = json!("unconfirmed");
        result["recoveryState"] = json!(if restored.is_ok() {
            "restored"
        } else {
            "pending"
        });
        return Err(result);
    }
    // app.exit requests shutdown; it does not synchronously end this process.
    // Keep the single-install claim until actual process termination.
    claim.commit();
    shutdown.commit_exit();
    Ok(json!({"state":"exiting","installation":"not_confirmed"}))
}

fn public_context_allowed(identifier: &str, label: &str) -> bool {
    identifier == "kr.co.bodyconditioner.charting.demo" && label == "main"
}
#[tauri::command]
pub(crate) async fn windows_install_received_release(
    app: AppHandle,
    window: tauri::WebviewWindow,
    payload: Value,
) -> Result<Value, Value> {
    if !public_context_allowed(&app.config().identifier, window.label()) {
        return Err(error("WINDOWS_INSTALL_UNAVAILABLE"));
    }
    // Window identity is native-provided. Current actor/PC/store/receipt authority
    // remains in the authenticated preparation RPC and its post-freeze recheck.
    prepare_and_handoff(app, payload).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn public_install_entry_requires_actual_main_store_window() {
        assert!(public_context_allowed(
            "kr.co.bodyconditioner.charting.demo",
            "main"
        ));
        assert!(!public_context_allowed(
            "kr.co.bodyconditioner.charting.demo",
            "work-chart"
        ));
        assert!(!public_context_allowed(
            "kr.co.bodyconditioner.headquarters",
            "main"
        ));
        assert!(!public_context_allowed("other", "main"));
    }
    #[test]
    fn unavailable_startup_observation_is_durable_without_overwriting_uncertainty() {
        let temp = std::fs::canonicalize(std::env::temp_dir()).unwrap();
        let temp = std::path::PathBuf::from(temp.to_string_lossy().trim_start_matches(r"\\?\"));
        let root = temp.join(format!(
            "bc-install-precommit-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap()
        ));
        let work = root.join(format!("installation-{}", "a".repeat(64)));
        std::fs::create_dir_all(&work).unwrap();
        let mut plan: InstallPlan = serde_json::from_value(json!({
            "preparationId":"a".repeat(64),"jobId":"b".repeat(64),"operationId":"op",
            "evidenceHash":"c".repeat(64),"workDirectory":work,"installerPath":root.join(format!("{}.exe","b".repeat(64))),
            "expectedBytes":1,"expectedSha256":"d".repeat(64),"expectedSignerSha256":"e".repeat(64),
            "installedFiles":[{"path":"bodyconditioner-charting-demo.exe","bytes":1,"sha256":"f".repeat(64)}],
            "version":"0.3.0","controlledUpdateProtocol":"BC-WINDOWS-CONTROLLED-UPDATE-1"
        })).unwrap();
        let failure = bound_journal(&mut plan, Err(error("INSTALL_STARTUP_STORAGE_UNAVAILABLE")))
            .err()
            .unwrap();
        assert_eq!(failure["installation"], "not_started");
        assert_eq!(failure["resultSaved"], true);
        let result = work.join("installation-result.json");
        let record: Value = serde_json::from_slice(&std::fs::read(&result).unwrap()).unwrap();
        assert_eq!(record["state"], "not_started");
        assert_eq!(record["code"], "INSTALL_PRECOMMIT_FAILED");
        let previous = br#"{"state":"unknown","code":"INSTALL_COMMIT_REQUESTED"}"#;
        std::fs::write(&result, previous).unwrap();
        let failure = bound_journal(&mut plan, Err(error("INSTALL_STARTUP_STORAGE_UNAVAILABLE")))
            .err()
            .unwrap();
        assert_eq!(failure["installation"], "unconfirmed");
        assert_eq!(failure["resultSaved"], false);
        assert_eq!(std::fs::read(&result).unwrap(), previous);
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn successful_handoff_keeps_claim_until_process_exit_but_failures_release_it() {
        let active = AtomicBool::new(true);
        InstallationClaim {
            active: &active,
            release: true,
        }
        .commit();
        assert!(active.load(Ordering::Acquire));
        drop(InstallationClaim {
            active: &active,
            release: true,
        });
        assert!(!active.load(Ordering::Acquire));
    }
    #[test]
    fn identical_embedded_and_runtime_formats_are_required_before_and_after_freeze() {
        let formats = Formats {
            clinic_database: 14,
            device_sync: 1,
            customer_workspace: 1,
        };
        let declarations = json!({"deviceSync":1,"customerWorkspace":1,"localHub":3,"security":2,"workroom":1,"benefit":1,"audio":1});
        let prepared = json!({"evidence":{"clientFormats":formats,"formatDeclarations":declarations},"runtimeFormats":declarations});
        assert_eq!(same_formats(Some(formats), &prepared).unwrap(), formats);
        assert_eq!(
            same_formats(None, &prepared).unwrap_err()["code"],
            "HQ_RELEASE_INSTALL_FORMATS_UNAVAILABLE"
        );
        let mut missing = prepared.clone();
        missing["evidence"]
            .as_object_mut()
            .unwrap()
            .remove("clientFormats");
        assert_eq!(
            same_formats(Some(formats), &missing).unwrap_err()["code"],
            "HQ_RELEASE_INSTALL_FORMATS_REQUIRED"
        );
        let mut unavailable = prepared.clone();
        unavailable
            .as_object_mut()
            .unwrap()
            .remove("runtimeFormats");
        assert!(same_formats(Some(formats), &unavailable).is_err());
        for key in [
            "deviceSync",
            "customerWorkspace",
            "localHub",
            "security",
            "workroom",
            "benefit",
            "audio",
        ] {
            let mut changed = prepared.clone();
            changed["runtimeFormats"][key] = json!(99);
            assert_eq!(
                same_formats(Some(formats), &changed).unwrap_err()["code"],
                "WINDOWS_INSTALL_FORMAT_CONVERSION_REQUIRED"
            );
        }
        let mut db = prepared.clone();
        db["evidence"]["clientFormats"]["clinicDatabase"] = json!(15);
        assert!(same_formats(Some(formats), &db).is_err());
        // Even two internally matching sets cannot override the running binary's common formats.
        let mut common = prepared.clone();
        common["runtimeFormats"]["deviceSync"] = json!(2);
        common["evidence"]["formatDeclarations"]["deviceSync"] = json!(2);
        assert!(same_formats(Some(formats), &common).is_err());
        let mut extra = prepared.clone();
        extra["runtimeFormats"]["extra"] = json!(1);
        assert!(same_formats(Some(formats), &extra).is_err());
    }
    #[test]
    fn handoff_requires_explicit_confirmation_and_never_accepts_renderer_paths() {
        let input = json!({"confirmed":true,"expected":{},"expectedDirectory":{},"storeId":"STORE","jobId":"a".repeat(64),"operationId":"INSTALL:one"});
        assert!(request_payload(&input).is_ok());
        let mut no = input.clone();
        no["confirmed"] = json!(false);
        assert!(request_payload(&no).is_err());
        for field in [
            "installerPath",
            "workDirectory",
            "expectedSignerSha256",
            "internal",
        ] {
            let mut injected = input.clone();
            injected[field] = json!("injected");
            assert!(request_payload(&injected).is_err());
        }
    }
    #[test]
    fn fresh_observation_may_advance_but_exact_custody_and_evidence_cannot_change() {
        let first = json!({"schema":"S","preparationId":"P","jobId":"J","operationId":"O","preparedAt":"T","installerPath":"I","workDirectory":"W","evidenceHash":"H","evidence":{"observedAt":"before"}});
        let mut current = first.clone();
        current["evidence"]["observedAt"] = json!("after");
        assert!(same_preparation(&first, &current).is_ok());
        for field in [
            "jobId",
            "operationId",
            "evidenceHash",
            "installerPath",
            "workDirectory",
        ] {
            let mut changed = current.clone();
            changed[field] = json!("other");
            assert!(same_preparation(&first, &changed).is_err());
        }
        assert!(same_preparation(&json!({}), &json!({})).is_err());
    }
}
