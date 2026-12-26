use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Manager, WebviewWindow};
#[cfg(windows)]
use tauri::Emitter;

const PAGES: &[&str] = &["customers", "chart", "records", "appointments", "benefits", "programs", "sales"];
const PROBE_EVENT: &str = "desktop-work-exit-probe";
const RELEASE_EVENT: &str = "desktop-work-exit-release";

#[derive(Default)]
pub struct DesktopWorkWindows {
    // A confirmed full exit freezes every mounted window, then requests fresh
    // dirty/recording replies. No stale heartbeat may authorise data loss.
    probe: Mutex<Option<ExitProbe>>,
    opening: Mutex<()>,
    changing_storage: AtomicBool,
    survey_selection: Mutex<Option<Value>>,
    survey_opener: Mutex<Option<String>>,
}
struct ExitProbe {
    id: String,
    replies: BTreeMap<String, Option<bool>>,
    database_version: Option<u64>,
    database_replies: BTreeMap<String, bool>,
}
#[derive(Debug, PartialEq)]
enum ProbeDecision { Waiting, Clean, Blocked(String), DatabaseUnavailable }
impl ExitProbe {
    fn reply_with_recovery(&mut self, id: &str, label: &str, dirty: bool, recording: bool,
        version: Option<u64>, drafts_preserved: bool) -> Result<(), Value> {
        // Recovery is sufficient for a user-requested quit, never for replacing
        // the installation or changing its database format.
        let unpreserved = dirty && !(self.database_version.is_none() && drafts_preserved);
        self.reply_with_database(id, label, unpreserved, recording, version)
    }
    fn reply(&mut self, id: &str, label: &str, dirty: bool, recording: bool) -> Result<(), Value> {
        self.reply_with_database(id, label, dirty, recording, None)
    }
    fn reply_with_database(
        &mut self,
        id: &str,
        label: &str,
        dirty: bool,
        recording: bool,
        version: Option<u64>,
    ) -> Result<(), Value> {
        if self.id != id {
            return Err(failure("WORK_WINDOW_EXIT_STALE"));
        }
        let reply = self
            .replies
            .get_mut(label)
            .ok_or_else(|| failure("WORK_WINDOW_INVALID"))?;
        *reply = Some(reply.unwrap_or(true) && !dirty && !recording);
        if let Some(expected) = self.database_version {
            let valid =
                expected > 0 && expected <= 9_007_199_254_740_991 && version == Some(expected);
            let previous = self
                .database_replies
                .entry(label.to_owned())
                .or_insert(true);
            *previous &= valid;
        }
        Ok(())
    }
    fn decision(&self) -> ProbeDecision {
        if let Some((label, _)) = self
            .replies
            .iter()
            .find(|(_, reply)| **reply == Some(false))
        {
            ProbeDecision::Blocked(label.clone())
        } else if self.database_replies.values().any(|valid| !valid) {
            ProbeDecision::DatabaseUnavailable
        } else if !self.replies.is_empty()
            && self.replies.values().all(|reply| *reply == Some(true))
        {
            if self.database_version.is_none() || self.database_replies.len() == self.replies.len()
            {
                ProbeDecision::Clean
            } else {
                ProbeDecision::Waiting
            }
        } else {
            ProbeDecision::Waiting
        }
    }
}
fn known_label(label: &str) -> bool {
    label == "main" || label == "work-surveys" || label.strip_prefix("work-").is_some_and(|page| PAGES.contains(&page))
}
fn valid_context_id(value: &Option<String>) -> bool {
    value.as_ref().map_or(true, |v| !v.is_empty() && v.len() <= 160
        && v.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.:".contains(&b)))
}
fn failure(code: &str) -> Value { json!({ "code": code, "nativeAvailable": cfg!(windows) }) }

#[tauri::command]
pub fn desktop_work_window_context(app: AppHandle, window: WebviewWindow) -> Result<Value, Value> {
    if !known_label(window.label()) { return Err(failure("WORK_WINDOW_INVALID")); }
    let runtime = app.state::<DesktopWorkWindows>();
    let exit_frozen = runtime.probe.lock().map_err(|_| failure("WORK_WINDOW_BUSY"))?.is_some();
    let survey = if window.label() == "work-surveys" { runtime.survey_selection.lock().map_err(|_| failure("WORK_WINDOW_BUSY"))?.clone() } else { None };
    #[cfg(windows)]
    let survey = survey.filter(|value| {
        match crate::desktop_addons::desktop_addon_status(app.clone(), None) {
            Ok(status) if survey_selection_matches(value, &status) => true,
            Ok(_) => {
                if let Ok(mut stored) = runtime.survey_selection.lock() {
                    if stored.as_ref().is_some_and(|current| current["requestId"] == value["requestId"]) { *stored = None; }
                }
                false
            }
            Err(_) => false,
        }
    });
    Ok(json!({ "label": window.label(), "available": cfg!(windows), "exitFrozen": exit_frozen, "surveySelection": survey }))
}

fn valid_survey_request_id(id: &str) -> bool {
    id.len() == 39 && id.starts_with("survey_") && id.as_bytes()[7..].iter().all(|b| matches!(*b, b'0'..=b'9' | b'a'..=b'f'))
}
fn valid_work_request(caller: &str, page: &str, customer: &Option<String>, visit: &Option<String>, intake: &Option<String>, close: bool, expected: Option<&str>) -> bool {
    if close { return caller == "work-surveys" && page == "surveys" && customer.is_none() && visit.is_none() && intake.is_none() && expected.map_or(true, valid_survey_request_id); }
    known_label(caller) && expected.is_none() && valid_context_id(customer) && valid_context_id(visit) && valid_context_id(intake)
        && if page == "surveys" { intake.is_some() && visit.is_none() } else { PAGES.contains(&page) && intake.is_none() }
}
fn make_survey_selection(status: &Value, intake: &str, customer: &Option<String>, request_id: &str) -> Result<Value, Value> {
    let actor = &status["actor"];
    // Verified employee and store IDs are compared as-is and never added to the URL.
    let actor_id = actor["staffId"].as_str()
        .filter(|id| !id.trim().is_empty())
        .ok_or_else(|| failure("WORK_WINDOW_AUTH_REQUIRED"))?;
    let store_id = actor["storeId"].as_str().or_else(|| status["storeId"].as_str())
        .filter(|id| !id.trim().is_empty())
        .ok_or_else(|| failure("WORK_WINDOW_AUTH_REQUIRED"))?;
    if status["authenticated"] != true || status["state"] != "active" || actor["employmentState"] != "active"
        || !["therapist", "director", "hq"].contains(&actor["role"].as_str().unwrap_or(""))
        || status["storeId"].as_str().is_some_and(|other| other != store_id)
        || !valid_context_id(&Some(intake.to_owned())) || !valid_context_id(customer) || !valid_survey_request_id(request_id) {
        return Err(failure("WORK_WINDOW_AUTH_REQUIRED"));
    }
    Ok(json!({"requestId":request_id,"intakeId":intake,"customerId":customer,"actorId":actor_id,"storeId":store_id,"role":actor["role"]}))
}
fn survey_selection_matches(value: &Value, status: &Value) -> bool {
    let Some(id) = value["intakeId"].as_str() else { return false; };
    let Some(request_id) = value["requestId"].as_str() else { return false; };
    let customer = value["customerId"].as_str().map(str::to_owned);
    make_survey_selection(status, id, &customer, request_id).is_ok_and(|current| current == *value)
}
fn owns_survey_selection(value: Option<&Value>, expected: Option<&str>) -> bool {
    expected.map_or(true, |id| value.and_then(|value| value["requestId"].as_str()) == Some(id))
}

#[cfg(windows)]
fn new_survey_request_id() -> Result<String, Value> {
    let mut bytes = [0_u8; 16];
    getrandom::fill(&mut bytes).map_err(|_| failure("WORK_WINDOW_OPEN_FAILED"))?;
    Ok(format!("survey_{}", bytes.iter().map(|b| format!("{b:02x}")).collect::<String>()))
}

#[cfg(windows)]
fn close_survey_viewer(app: &AppHandle, window: &WebviewWindow, expected: Option<&str>) -> Result<Value, Value> {
    let runtime = app.state::<DesktopWorkWindows>();
    {
        let mut selection = runtime.survey_selection.lock().map_err(|_| failure("WORK_WINDOW_BUSY"))?;
        if !owns_survey_selection(selection.as_ref(), expected) { return Ok(json!({"state":"stale","label":"work-surveys"})); }
        *selection = None;
    }
    let opener = runtime.survey_opener.lock().map_err(|_| failure("WORK_WINDOW_BUSY"))?.take();
    let _ = window.emit("desktop-survey-closed", json!({}));
    window.hide().map_err(|_| failure("WORK_WINDOW_OPEN_FAILED"))?;
    if let Some(owner) = opener.and_then(|label| app.get_webview_window(&label)) {
        let _ = owner.show(); let _ = owner.unminimize(); let _ = owner.set_focus();
    }
    Ok(json!({"state":"closed","label":"work-surveys"}))
}

#[tauri::command]
pub async fn desktop_work_window_open(app: AppHandle, window: WebviewWindow, page: String,
    customer_id: Option<String>, visit_id: Option<String>, intake_id: Option<String>, close_viewer: Option<bool>, survey_request_id: Option<String>) -> Result<Value, Value> {
    #[cfg(windows)]
    {
        if !valid_work_request(window.label(), &page, &customer_id, &visit_id, &intake_id, close_viewer.unwrap_or(false), survey_request_id.as_deref()) { return Err(failure("WORK_WINDOW_INVALID")); }
        if close_viewer.unwrap_or(false) {
            if window.label() != "work-surveys" || page != "surveys" || customer_id.is_some() || visit_id.is_some() || intake_id.is_some() { return Err(failure("WORK_WINDOW_INVALID")); }
            return close_survey_viewer(&app, &window, survey_request_id.as_deref());
        }
        if survey_request_id.is_some() { return Err(failure("WORK_WINDOW_INVALID")); }
        let survey = page == "surveys";
        if !known_label(window.label()) || (!PAGES.contains(&page.as_str()) && !survey)
            || !valid_context_id(&customer_id) || !valid_context_id(&visit_id) || !valid_context_id(&intake_id)
            || (survey && (intake_id.is_none() || visit_id.is_some())) || (!survey && intake_id.is_some())
            || crate::desktop_channel::is_headquarters(&app.config().identifier) {
            return Err(failure("WORK_WINDOW_INVALID"));
        }
        // A UI flag or forwarded launch argument is never login authority.
        let status = crate::desktop_addons::desktop_addon_status(app.clone(), None)?;
        if status["authenticated"] != true || status["state"] != "active"
            || status["actor"]["employmentState"] != "active"
            || !["therapist", "director", "hq"].contains(&status["actor"]["role"].as_str().unwrap_or(""))
            || (page == "sales" && !["director", "hq"].contains(&status["actor"]["role"].as_str().unwrap_or(""))) {
            return Err(failure("WORK_WINDOW_AUTH_REQUIRED"));
        }
        if crate::desktop_channel::PUBLIC && matches!(page.as_str(), "surveys" | "appointments" | "benefits" | "sales")
            && status["publicSubscriptionActive"] != true {
            return Err(failure("WORK_WINDOW_AUTH_REQUIRED"));
        }
        let runtime = app.state::<DesktopWorkWindows>();
        let _opening = runtime.opening.lock().map_err(|_| failure("WORK_WINDOW_BUSY"))?;
        if runtime.changing_storage.load(Ordering::SeqCst)
            || runtime.probe.lock().map_err(|_| failure("WORK_WINDOW_BUSY"))?.is_some() {
            return Err(failure("WORK_WINDOW_BUSY"));
        }
        let selection = if survey {
            Some(make_survey_selection(&status, intake_id.as_deref().unwrap_or(""), &customer_id, &new_survey_request_id()?)?)
        } else { None };
        if survey {
            *runtime.survey_selection.lock().map_err(|_| failure("WORK_WINDOW_BUSY"))? = selection.clone();
            *runtime.survey_opener.lock().map_err(|_| failure("WORK_WINDOW_BUSY"))? = Some(window.label().to_owned());
        }
        let label = format!("work-{page}");
        if let Some(existing) = app.get_webview_window(&label) {
            existing.show().map_err(|_| failure("WORK_WINDOW_OPEN_FAILED"))?;
            let _ = existing.unminimize(); let _ = existing.set_focus();
            if let Some(selection) = selection {
                existing.emit("desktop-survey-selection", selection).map_err(|_| failure("WORK_WINDOW_OPEN_FAILED"))?;
            }
            // Reopening never navigates an existing independent editing workspace.
            return Ok(json!({ "state": "existing", "label": label }));
        }
        let mut url = tauri::Url::parse("http://tauri.localhost/index.html").map_err(|_| failure("WORK_WINDOW_INVALID"))?;
        url.query_pairs_mut().append_pair("mode", "staff").append_pair("page", &page);
        if let Some(id) = customer_id { url.query_pairs_mut().append_pair("customer", &id); }
        if let Some(id) = intake_id { url.query_pairs_mut().append_pair("intake", &id); }
        if let Some(id) = visit_id { url.query_pairs_mut().append_pair("visit", &id); }
        let mut config = app.config().app.windows.iter().find(|c| c.label == "main")
            .cloned().ok_or_else(|| failure("WORK_WINDOW_INVALID"))?;
        config.label = label.clone();
        config.url = tauri::WebviewUrl::App(format!("index.html?{}", url.query().unwrap_or("")).into());
        config.title = if survey { "바디컨디셔너 · 설문 조회".into() } else { crate::desktop_channel::work_window_title().into() };
        if let Some(storage) = app.try_state::<std::sync::Arc<crate::clinic_storage::ActiveStorage>>() {
            config.data_directory = Some(storage.data_root().map_err(|code| json!({"code":code}))?);
        }
        config.width = 1160.; config.height = 820.; config.min_width = Some(840.); config.min_height = Some(600.);
        let created = tauri::WebviewWindowBuilder::from_config(&app, &config)
            .map_err(|_| failure("WORK_WINDOW_OPEN_FAILED"))?.build().map_err(|_| failure("WORK_WINDOW_OPEN_FAILED"))?;
        let retained = created.clone();
        let viewer_app = app.clone();
        created.on_window_event(move |event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                if retained.label() == "work-surveys" { let _ = close_survey_viewer(&viewer_app, &retained, None); }
                else { let _ = retained.hide(); }
            }
        });
        Ok(json!({ "state": "created", "label": label }))
    }
    #[cfg(not(windows))]
    { let _ = (app, window, page, customer_id, visit_id, intake_id, close_viewer, survey_request_id); Err(failure("PLATFORM_NOT_SUPPORTED")) }
}

pub fn has_work_windows(app: &AppHandle) -> bool {
    app.webview_windows().keys().any(|label| label != "main" && known_label(label))
}

pub struct MainStorageChange<'a>(&'a AtomicBool);
impl Drop for MainStorageChange<'_> { fn drop(&mut self) { self.0.store(false, Ordering::SeqCst); } }
pub fn reserve_storage_change<'a>(app: &AppHandle, runtime: &'a DesktopWorkWindows, window: &WebviewWindow) -> Result<MainStorageChange<'a>, Value> {
    let _opening = runtime.opening.lock().map_err(|_| failure("WORK_WINDOW_BUSY"))?;
    if window.label() != "main" || has_work_windows(app)
        || runtime.probe.lock().map_err(|_| failure("WORK_WINDOW_BUSY"))?.is_some()
        || runtime.changing_storage.swap(true, Ordering::SeqCst) {
        return Err(json!({ "code": "WORK_WINDOWS_STORAGE_BUSY", "message": "추가 업무 창의 작성을 저장한 뒤 프로그램을 전체 종료하고, 본체 창만 다시 열어 자료 전환을 진행해주세요." }));
    }
    Ok(MainStorageChange(&runtime.changing_storage))
}

#[tauri::command]
pub fn desktop_work_window_exit_reply(
    app: AppHandle,
    window: WebviewWindow,
    request_id: String,
    dirty: bool,
    recording: bool,
    clinic_database_version: Option<u64>,
    drafts_preserved: Option<bool>,
) -> Result<(), Value> {
    let runtime = app.state::<DesktopWorkWindows>();
    let mut probe = runtime
        .probe
        .lock()
        .map_err(|_| failure("WORK_WINDOW_BUSY"))?;
    let probe = probe
        .as_mut()
        .ok_or_else(|| failure("WORK_WINDOW_EXIT_STALE"))?;
    // This is a renderer observation bound to its actual native window, not an
    // independent native inspection of IndexedDB or renderer-supplied authority.
    probe.reply_with_recovery(
        &request_id,
        window.label(),
        dirty,
        recording,
        clinic_database_version,
        drafts_preserved == Some(true),
    )
}

pub fn release_exit(app: &AppHandle) {
    if let Ok(mut probe) = app.state::<DesktopWorkWindows>().probe.lock() { *probe = None; }
    #[cfg(windows)]
    let _ = app.emit(RELEASE_EVENT, ());
}

fn release_probe(probe: &mut Option<ExitProbe>, request_id: &str) -> bool {
    if probe.as_ref().is_some_and(|probe| probe.id == request_id) {
        *probe = None;
        true
    } else { false }
}

// A cancelled native preparation must not unfreeze a newer exit request.
#[cfg(windows)]
pub(crate) fn release_exit_request(app: &AppHandle, request_id: &str) {
    let released = app.state::<DesktopWorkWindows>().probe.lock()
        .map(|mut probe| release_probe(&mut probe, request_id)).unwrap_or(false);
    if released { let _ = app.emit(RELEASE_EVENT, ()); }
}

#[cfg(windows)]
pub async fn prepare_exit(app: AppHandle, request_id: String) -> Result<(), Value> {
    prepare_exit_probe(app, request_id, None).await
}
#[cfg(windows)]
pub(crate) async fn prepare_update_exit(
    app: AppHandle,
    request_id: String,
    clinic_database: u64,
) -> Result<(), Value> {
    if clinic_database == 0 || clinic_database > 9_007_199_254_740_991 {
        return Err(failure("WORK_WINDOW_DATABASE_FORMAT_UNAVAILABLE"));
    }
    prepare_exit_probe(app, request_id, Some(clinic_database)).await
}
#[cfg(windows)]
async fn prepare_exit_probe(app: AppHandle, request_id: String, database_version: Option<u64>) -> Result<(), Value> {
    let labels = {
        let runtime = app.state::<DesktopWorkWindows>();
        let _opening = runtime.opening.lock().map_err(|_| failure("WORK_WINDOW_BUSY"))?;
        let labels: Vec<String> = app.webview_windows().keys().filter(|label| known_label(label)).cloned().collect();
        let mut probe = runtime.probe.lock().map_err(|_| failure("WORK_WINDOW_BUSY"))?;
        if runtime.changing_storage.load(Ordering::SeqCst) || probe.is_some() { return Err(failure("WORK_WINDOW_BUSY")); }
        *probe = Some(ExitProbe { id: request_id.clone(), replies: labels.iter().cloned().map(|label| (label, None)).collect(), database_version, database_replies:BTreeMap::new() });
        labels
    };
    for label in &labels {
        if app.emit_to(label.as_str(), PROBE_EVENT, json!({ "requestId": request_id, "reason": if database_version.is_some() { "update_install" } else { "full_exit" } })).is_err() {
            if database_version.is_some() {
                release_exit_request(&app, &request_id); return Err(failure("DESKTOP_HOST_EXIT_WORK_WINDOWS_OPEN"));
            }
            // A missing full-exit reply is shown as unconfirmed recovery below.
        }
    }
    let checking_app = app.clone();
    let checking_request_id = request_id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(if database_version.is_some() { 3 } else { 5 });
        loop {
            let runtime = checking_app.state::<DesktopWorkWindows>();
            let guard = runtime.probe.lock().map_err(|_| failure("WORK_WINDOW_BUSY"))?;
            let probe = guard.as_ref().filter(|p| p.id == checking_request_id).ok_or_else(|| failure("WORK_WINDOW_EXIT_STALE"))?;
            let decision = probe.decision();
            let all_replied = !probe.replies.is_empty() && probe.replies.values().all(Option::is_some);
            drop(guard);
            match decision {
                ProbeDecision::Blocked(label) => {
                    if database_version.is_some() {
                        if let Some(window) = checking_app.get_webview_window(&label) { let _ = window.show(); let _ = window.set_focus(); }
                        return Err(failure("DESKTOP_HOST_EXIT_WORK_WINDOWS_OPEN"));
                    }
                }
                ProbeDecision::Clean => return Ok(()),
                ProbeDecision::DatabaseUnavailable => return Err(failure("WORK_WINDOW_DATABASE_FORMAT_UNAVAILABLE")),
                ProbeDecision::Waiting => {}
            }
            if database_version.is_none() && (all_replied || std::time::Instant::now() >= deadline) {
                // Input stays frozen while the owner decides. This dialog is
                // native: a renderer cannot forge confirmation of data loss.
                return if confirm_unpreserved_exit(&checking_app) { Ok(()) }
                    else { Err(failure("DESKTOP_HOST_EXIT_CANCELLED")) };
            }
            if std::time::Instant::now() >= deadline { return Err(failure("WORK_WINDOW_DATABASE_FORMAT_UNAVAILABLE")); }
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
    }).await.map_err(|_| failure("WORK_WINDOW_BUSY")).and_then(|value| value);
    if result.is_err() { release_exit_request(&app, &request_id); }
    result
}

#[cfg(windows)]
fn confirm_unpreserved_exit(app: &AppHandle) -> bool {
    use windows::core::PCWSTR;
    use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_YESNO, MB_ICONWARNING, MB_DEFBUTTON2, MB_SETFOREGROUND, IDYES};
    let owner = app.get_webview_window("main").and_then(|w| w.hwnd().ok())
        .map(|hwnd| windows::Win32::Foundation::HWND(hwnd.0));
    let text: Vec<u16> = "일부 창의 입력·녹음은 임시 보관을 확인하지 못했습니다.\n\n지금 종료하면 보관되지 않은 입력이나 진행 중 녹음의 마지막 부분은 복구하지 못할 수 있습니다. 이미 저장한 차트·정산·명세서와 보관된 초안은 유지합니다.\n\n그래도 프로그램을 전체 종료할까요?\n\n예: 보관되지 않은 입력을 남기지 않고 종료\n아니요: 현재 창에서 계속 작업"
        .encode_utf16().chain(Some(0)).collect();
    let title: Vec<u16> = "바디컨디셔너 · 보관되지 않은 입력 확인".encode_utf16().chain(Some(0)).collect();
    unsafe { MessageBoxW(owner, PCWSTR(text.as_ptr()), PCWSTR(title.as_ptr()),
        MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2 | MB_SETFOREGROUND) == IDYES }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserved_drafts_allow_full_exit_but_not_installation_or_unfinished_recording() {
        let make = |database_version| ExitProbe { id: "current".into(),
            replies: [("main".into(), None)].into_iter().collect(), database_version, database_replies: BTreeMap::new() };
        let mut quit = make(None);
        quit.reply_with_recovery("current", "main", true, false, None, true).unwrap();
        assert_eq!(quit.decision(), ProbeDecision::Clean);
        for (version, recording, preserved) in [(Some(14), false, true), (None, true, true), (None, false, false)] {
            let mut probe = make(version);
            probe.reply_with_recovery("current", "main", true, recording, version, preserved).unwrap();
            assert_eq!(probe.decision(), ProbeDecision::Blocked("main".into()));
        }
    }

    #[test]
    fn update_exit_cancel_only_releases_its_own_all_window_probe() {
        let mut current = Some(ExitProbe { id: "new".into(), replies: ["main", "work-chart"].into_iter().map(|label| (label.into(), None)).collect(), database_version:None, database_replies:BTreeMap::new() });
        assert!(!release_probe(&mut current, "old"));
        let probe = current.as_mut().unwrap();
        probe.reply("new", "main", false, false).unwrap();
        assert_eq!(probe.decision(), ProbeDecision::Waiting, "a hidden/no-response window must block preparation");
        probe.reply("new", "work-chart", true, false).unwrap();
        probe.reply("new", "work-chart", false, false).unwrap();
        assert_eq!(probe.decision(), ProbeDecision::Blocked("work-chart".into()));
        assert!(release_probe(&mut current, "new"));
        assert!(current.is_none());
        assert!(!release_probe(&mut current, "new"));
    }
    #[test]
    fn window_labels_and_route_context_are_bounded() {
        assert!(known_label("main")); assert!(known_label("work-chart"));
        assert!(!known_label("work-settings")); assert!(!known_label("work-../../main"));
        assert!(valid_context_id(&Some("BC-260926-123".into())));
        assert!(!valid_context_id(&Some("customer&role=hq".into())));
        assert!(!valid_context_id(&Some("../key".into())));
    }
    #[test]
    fn fresh_all_window_exit_replies_are_required_and_dirty_is_monotonic() {
        let mut probe = ExitProbe { id: "current".into(), replies: ["main", "work-chart"].into_iter().map(|v| (v.into(), None)).collect(), database_version:None, database_replies:BTreeMap::new() };
        assert_eq!(probe.decision(), ProbeDecision::Waiting);
        assert!(probe.reply("old", "main", false, false).is_err());
        assert!(probe.reply("current", "unknown", false, false).is_err());
        probe.reply("current", "main", false, false).unwrap();
        assert_eq!(probe.decision(), ProbeDecision::Waiting);
        probe.reply("current", "work-chart", false, true).unwrap();
        probe.reply("current", "work-chart", false, false).unwrap();
        assert_eq!(probe.decision(), ProbeDecision::Blocked("work-chart".into()));
        let mut clean = ExitProbe { id: "new".into(), replies: ["main", "work-chart"].into_iter().map(|v| (v.into(), None)).collect(), database_version:None, database_replies:BTreeMap::new() };
        for label in ["main", "work-chart"] { clean.reply("new", label, false, false).unwrap(); }
        assert_eq!(clean.decision(), ProbeDecision::Clean);
        assert_eq!(ExitProbe { id: "empty".into(), replies: BTreeMap::new(), database_version:None, database_replies:BTreeMap::new() }.decision(), ProbeDecision::Waiting);
    }
    #[test]
    fn only_update_requires_all_window_versions_bound_to_request_and_native_labels() {
        let make = || ExitProbe {
            id: "current".into(),
            replies: ["main", "work-chart"]
                .into_iter()
                .map(|s| (s.into(), None))
                .collect(),
            database_version: Some(14),
            database_replies: BTreeMap::new(),
        };
        let mut probe = make();
        assert!(probe
            .reply_with_database("old", "main", false, false, Some(14))
            .is_err());
        assert!(probe
            .reply_with_database("current", "forged-label", false, false, Some(14))
            .is_err());
        probe
            .reply_with_database("current", "main", false, false, Some(14))
            .unwrap();
        assert_eq!(probe.decision(), ProbeDecision::Waiting);
        probe
            .reply_with_database("current", "work-chart", false, false, Some(15))
            .unwrap();
        assert_eq!(probe.decision(), ProbeDecision::DatabaseUnavailable);
        probe
            .reply_with_database("current", "work-chart", false, false, Some(14))
            .unwrap();
        assert_eq!(probe.decision(), ProbeDecision::DatabaseUnavailable);
        let mut missing = make();
        missing
            .reply_with_database("current", "main", false, false, None)
            .unwrap();
        assert_eq!(missing.decision(), ProbeDecision::DatabaseUnavailable);
        let mut clean = make();
        for label in ["main", "work-chart"] {
            clean
                .reply_with_database("current", label, false, false, Some(14))
                .unwrap();
        }
        assert_eq!(clean.decision(), ProbeDecision::Clean);
        let mut ordinary = make();
        ordinary.database_version = None;
        for label in ["main", "work-chart"] {
            ordinary
                .reply_with_database("current", label, false, false, None)
                .unwrap();
        }
        assert_eq!(ordinary.decision(), ProbeDecision::Clean);
    }
    #[test]
    fn survey_window_accepts_only_bounded_read_context_without_changing_original_work_pages() {
        let customer = Some("CUSTOMER-A".into());
        let intake = Some("intake-A".into());
        assert!(known_label("work-surveys"));
        assert_eq!(PAGES, ["customers", "chart", "records", "appointments", "benefits", "programs", "sales"]);
        assert!(valid_work_request("main", "surveys", &customer, &None, &intake, false, None));
        assert!(!valid_work_request("external", "surveys", &customer, &None, &intake, false, None));
        assert!(!valid_work_request("main", "surveys", &customer, &Some("visit-A".into()), &intake, false, None));
        assert!(!valid_work_request("main", "surveys", &customer, &None, &None, false, None));
        assert!(!valid_work_request("main", "surveys", &customer, &None, &Some("intake&token=secret".into()), false, None));
        for page in PAGES { assert!(valid_work_request("main", page, &customer, &Some("visit-A".into()), &None, false, None)); }
        assert!(!valid_work_request("main", "chart", &customer, &None, &intake, false, None));
    }
    #[test]
    fn survey_reopen_uses_explicit_metadata_and_late_close_cannot_clear_a_new_selection() {
        let status = json!({"authenticated":true,"state":"active","actor":{"staffId":"STAFF-A","role":"therapist","storeId":"STORE-A","employmentState":"active"}});
        let first = make_survey_selection(&status, "intake-A", &Some("CUSTOMER-A".into()), &format!("survey_{}", "a".repeat(32))).unwrap();
        let second = make_survey_selection(&status, "intake-B", &Some("CUSTOMER-B".into()), &format!("survey_{}", "b".repeat(32))).unwrap();
        assert_eq!(first.as_object().unwrap().len(), 6);
        assert_eq!(second["intakeId"], "intake-B"); assert_eq!(second["customerId"], "CUSTOMER-B");
        assert!(!owns_survey_selection(Some(&second), first["requestId"].as_str()));
        assert!(owns_survey_selection(Some(&second), second["requestId"].as_str()));
        assert!(owns_survey_selection(Some(&second), None), "the current native X closes this viewer only");
        assert!(!owns_survey_selection(None, second["requestId"].as_str()));
        assert!(!valid_work_request("main", "surveys", &None, &None, &None, true, second["requestId"].as_str()));
        assert!(valid_work_request("work-surveys", "surveys", &None, &None, &None, true, second["requestId"].as_str()));
        assert!(!valid_work_request("work-surveys", "surveys", &None, &None, &None, true, Some("forged")));
    }
    #[test]
    fn survey_selection_is_revalidated_against_current_employee_store_role_and_lock() {
        let status = json!({"authenticated":true,"state":"active","storeId":"STORE-A","actor":{"staffId":"STAFF-A","role":"director","storeId":"STORE-A","employmentState":"active"}});
        let selection = make_survey_selection(&status, "intake-A", &None, &format!("survey_{}", "c".repeat(32))).unwrap();
        assert!(survey_selection_matches(&selection, &status));
        for (field, value) in [("staffId", "STAFF-B"), ("role", "therapist"), ("storeId", "STORE-B"), ("employmentState", "inactive")] {
            let mut changed = status.clone(); changed["actor"][field] = json!(value);
            assert!(!survey_selection_matches(&selection, &changed), "{field} invalidates the previous selection");
        }
        let mut locked = status.clone(); locked["authenticated"] = json!(false);
        assert!(!survey_selection_matches(&selection, &locked));
        let mut extras = selection.clone(); extras["original"] = json!("forged original");
        assert!(!survey_selection_matches(&extras, &status));
        assert!(make_survey_selection(&status, "intake-A", &None, "survey_invalid").is_err());
        assert_eq!(selection["customerId"], Value::Null);
    }

    #[test]
    fn survey_selection_accepts_real_suite_status_staff_id_and_keeps_current_authority_guards() {
        // Exact synthetic output of the existing desktopAppSessions.suiteStatus producer.
        let status: Value = serde_json::from_str(r#"{"authenticated":true,"state":"active","generation":7,"actor":{"staffId":"STAFF-A","displayName":"Synthetic input staff","role":"director","storeId":"STORE-A","employmentState":"active"},"lastActivityAt":null,"idleDeadline":"2026-11-28T12:00:00.000Z","activeApps":[],"appId":null,"appState":null}"#).unwrap();
        assert!(status["actor"].get("id").is_none());
        assert_eq!(status["actor"]["staffId"], "STAFF-A");
        let selection = make_survey_selection(&status, "intake-A", &Some("CUSTOMER-A".into()), &format!("survey_{}", "d".repeat(32))).unwrap();
        assert_eq!(selection["actorId"], status["actor"]["staffId"]);
        assert!(survey_selection_matches(&selection, &status));
        for (field, value) in [("staffId", "STAFF-B"), ("storeId", "STORE-B"), ("role", "therapist"), ("employmentState", "inactive")] {
            let mut changed = status.clone(); changed["actor"][field] = json!(value);
            assert!(!survey_selection_matches(&selection, &changed), "{field} invalidates the current selection");
        }
        let mut locked = status.clone(); locked["authenticated"] = json!(false);
        assert!(!survey_selection_matches(&selection, &locked));
        let mut inactive = status.clone(); inactive["state"] = json!("locked");
        assert!(!survey_selection_matches(&selection, &inactive));
        let mut id_only = status.clone(); id_only["actor"].as_object_mut().unwrap().remove("staffId"); id_only["actor"]["id"] = json!("STAFF-A");
        assert!(make_survey_selection(&id_only, "intake-A", &None, &format!("survey_{}", "d".repeat(32))).is_err());
        let mut invalid = status.clone(); invalid["actor"]["staffId"] = json!(" \t");
        assert!(make_survey_selection(&invalid, "intake-A", &None, &format!("survey_{}", "d".repeat(32))).is_err());
    }

    #[test]
    fn survey_selection_preserves_authority_identifiers_and_keeps_route_and_scope_guards() {
        // Exact synthetic outputs produced by desktopAppSessions.suiteStatus.
        let statuses: Vec<Value> = serde_json::from_str(r#"[{"authenticated":true,"state":"active","generation":7,"actor":{"staffId":"QA-STAFF","displayName":"Synthetic operator","role":"director","storeId":"QA-STORE","employmentState":"active"},"lastActivityAt":null,"idleDeadline":"2026-11-28T14:00:00.000Z","activeApps":[],"appId":null,"appState":null},{"authenticated":true,"state":"active","generation":7,"actor":{"staffId":"QA-직원-A","displayName":"Synthetic operator","role":"director","storeId":"QA-STORE","employmentState":"active"},"lastActivityAt":null,"idleDeadline":"2026-11-28T14:00:00.000Z","activeApps":[],"appId":null,"appState":null},{"authenticated":true,"state":"active","generation":7,"actor":{"staffId":"QA-STAFF","displayName":"Synthetic operator","role":"director","storeId":"QA-매장-A","employmentState":"active"},"lastActivityAt":null,"idleDeadline":"2026-11-28T14:00:00.000Z","activeApps":[],"appId":null,"appState":null}]"#).unwrap();
        let customer = Some("QA-CUSTOMER".into());
        let request = "survey_0123456789abcdef0123456789abcdef";
        let accepted: Vec<_> = statuses.iter()
            .map(|status| make_survey_selection(status, "QA-INTAKE", &customer, request))
            .collect();
        let codes: Vec<_> = accepted.iter().map(|result| match result {
            Ok(_) => None,
            Err(error) => error["code"].as_str(),
        }).collect();
        assert_eq!(codes, vec![None, None, None]);
        for (status, result) in statuses.iter().zip(accepted) {
            let selection = result.unwrap();
            assert_eq!(selection["actorId"], status["actor"]["staffId"]);
            assert_eq!(selection["storeId"], status["actor"]["storeId"]);
            assert!(survey_selection_matches(&selection, status));
            for (field, value) in [("staffId", "OTHER-STAFF"), ("storeId", "OTHER-STORE"),
                ("role", "therapist"), ("employmentState", "inactive")] {
                let mut changed = status.clone();
                changed["actor"][field] = json!(value);
                assert!(!survey_selection_matches(&selection, &changed));
            }
            let mut locked = status.clone();
            locked["authenticated"] = json!(false);
            assert!(!survey_selection_matches(&selection, &locked));
            let mut wrong_store = status.clone();
            wrong_store["storeId"] = json!("UNMATCHED-STORE");
            assert!(!survey_selection_matches(&selection, &wrong_store));
            assert!(make_survey_selection(status, "../intake", &customer, request).is_err());
            assert!(make_survey_selection(status, "QA-INTAKE", &Some("../customer".into()), request).is_err());
            assert!(make_survey_selection(status, "QA-INTAKE", &customer, "survey_invalid").is_err());
        }
    }

}
