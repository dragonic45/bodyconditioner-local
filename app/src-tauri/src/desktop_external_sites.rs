use serde_json::{json, Value};
use crate::paired_hub::PairedHubMobile;

#[cfg(windows)]
fn open_in_default_browser(url: &str, error_code: &str) -> Result<(), Value> {
    use windows::core::{w, PCWSTR};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    let wide: Vec<u16> = url.encode_utf16().chain(std::iter::once(0)).collect();
    let opened = unsafe { ShellExecuteW(Some(HWND(std::ptr::null_mut())), w!("open"), PCWSTR(wide.as_ptr()), PCWSTR::null(), PCWSTR::null(), SW_SHOWNORMAL) };
    if opened.0 as isize > 32 { Ok(()) } else { Err(json!({"code":error_code})) }
}

// Fixed destinations for the PC owner's help. No account or query supplied.
#[tauri::command]
pub async fn desktop_api_help(window: tauri::WebviewWindow, topic: String) -> Result<Value, Value> {
    #[cfg(windows)]
    if crate::desktop_channel::LOCAL_ONLY && window.label() == "main" {
        let url = match topic.as_str() {
            "keys" => "https://platform.openai.com/api-keys",
            "billing" => "https://platform.openai.com/settings/organization/billing/overview",
            "guide" => "https://help.openai.com/en/articles/9186755-managing-projects-in-the-api-platform",
            "usage" => "https://platform.openai.com/usage",
            _ => return Err(json!({"code":"API_HELP_UNKNOWN"})),
        };
        open_in_default_browser(url, "API_HELP_OPEN_FAILED")?;
        return Ok(json!({"state":"requested"}));
    }
    #[cfg(not(windows))]
    let _ = (window, topic);
    Err(json!({"code":"EDITION_ACTION_UNAVAILABLE"}))
}

// Public website only. Never accept a URL, command, account or customer payload.
#[cfg(any(windows, test))]
fn request_smartplace(label: &str, launch: impl FnOnce(&str) -> Result<(), Value>) -> Result<Value, Value> {
    if !matches!(label, "main" | "work-appointments") {
        return Err(json!({"code":"SMARTPLACE_WINDOW_INVALID"}));
    }
    launch("https://new.smartplace.naver.com/")?;
    // Shell acceptance does not prove that the page loaded or a user logged in.
    Ok(json!({"state":"requested"}))
}

#[tauri::command]
pub async fn desktop_open_smartplace(window: tauri::WebviewWindow) -> Result<Value, Value> {
    if crate::desktop_channel::LOCAL_ONLY { return Err(json!({"code":"EDITION_ACTION_UNAVAILABLE"})); }
    #[cfg(windows)]
    {
        let label = window.label().to_owned();
        tauri::async_runtime::spawn_blocking(move || request_smartplace(&label, |url| {
            open_in_default_browser(url, "SMARTPLACE_BROWSER_OPEN_FAILED")
        })).await.map_err(|_| json!({"code":"SMARTPLACE_BROWSER_TASK_FAILED"}))?
    }
    #[cfg(not(windows))]
    { let _ = window; Err(json!({"code":"PLATFORM_NOT_SUPPORTED"})) }
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FieldVisitPoint {
    latitude: f64,
    longitude: f64,
}

fn canonical_field_visit_naver_url(link: &str) -> Option<tauri::Url> {
    if link.len() > 512 || link.chars().any(char::is_control) { return None; }
    let url = tauri::Url::parse(link.trim()).ok()?;
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() || url.port().is_some() {
        return None;
    }
    let path = url.path().strip_suffix('/').unwrap_or(url.path());
    let place_id = match url.host_str()? {
        "map.naver.com" => path.strip_prefix("/p/entry/place/")?,
        "m.place.naver.com" | "pcmap.place.naver.com" => {
            let id_and_home = path.strip_prefix("/place/")?;
            id_and_home.strip_suffix("/home").unwrap_or(id_and_home)
        }
        _ => return None,
    };
    if place_id.is_empty() || place_id.len() > 19 || place_id.starts_with('0') || !place_id.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    tauri::Url::parse(&format!("https://map.naver.com/p/entry/place/{place_id}")).ok()
}

#[cfg(any(windows, test))]
fn field_visit_naver_short_link(link: &str) -> Option<tauri::Url> {
    if link.len() > 512 || link.chars().any(char::is_control) { return None; }
    let url = tauri::Url::parse(link.trim()).ok()?;
    let path = url.path().strip_prefix('/')?;
    let token = path.strip_suffix('/').unwrap_or(path);
    (url.scheme() == "https" && url.host_str() == Some("naver.me") && url.username().is_empty() && url.password().is_none()
        && url.port().is_none() && url.query().is_none() && url.fragment().is_none()
        && !token.is_empty() && token.len() <= 24 && token.bytes().all(|byte| byte.is_ascii_alphanumeric())).then_some(url)
}

#[cfg(windows)]
fn resolve_naver_short_place(link: &str) -> Option<tauri::Url> {
    use std::os::windows::process::CommandExt;
    use std::path::PathBuf;

    let link = field_visit_naver_short_link(link)?;
    let curl = PathBuf::from(std::env::var_os("SystemRoot")?).join("System32").join("curl.exe");
    if !curl.is_absolute() { return None; }
    // Inspect just one HTTPS redirect. The short URL itself never becomes a saved target.
    let output = std::process::Command::new(curl).creation_flags(0x0800_0000)
        .args(["-q", "--silent", "--proto", "=https", "--max-time", "5", "--head", "--output", "NUL",
            "--write-out", "%{http_code}\n%{redirect_url}", "--", link.as_str()]).output().ok()?;
    if !output.status.success() || output.stdout.len() > 550 { return None; }
    let (status, target) = std::str::from_utf8(&output.stdout).ok()?.split_once('\n')?;
    if !matches!(status, "301" | "302" | "303" | "307" | "308") { return None; }
    canonical_field_visit_naver_url(target)
}

#[tauri::command]
pub async fn resolve_field_visit_naver_link(window: tauri::WebviewWindow, link: String) -> Result<String, Value> {
    #[cfg(windows)]
    {
        let invalid = || json!({"code":"FIELD_VISIT_NAVER_LINK"});
        if !(crate::desktop_channel::FIELD_VISIT_DEVELOPMENT || crate::desktop_channel::STORE_DEVELOPMENT)
            || !matches!(window.label(), "main" | "work-appointments")
        {
            return Err(invalid());
        }
        let url = tauri::async_runtime::spawn_blocking(move || resolve_naver_short_place(&link))
            .await.map_err(|_| invalid())?.ok_or_else(invalid)?;
        Ok(url.to_string())
    }
    #[cfg(not(windows))]
    { let _ = (window, link); Err(json!({"code":"PLATFORM_NOT_SUPPORTED"})) }
}

fn field_visit_url(label: &str, action: &str, address: &str, point: Option<FieldVisitPoint>, naver_map_url: Option<&str>) -> Result<tauri::Url, Value> {
    let invalid = || json!({"code":"FIELD_VISIT_DESTINATION_INVALID"});
    if !matches!(label, "main" | "work-appointments") || !matches!(action, "map" | "directions" | "naver") {
        return Err(invalid());
    }
    if action == "naver" {
        if point.is_some() { return Err(invalid()); }
        if let Some(link) = naver_map_url {
            return canonical_field_visit_naver_url(link).filter(|url| url.as_str() == link).ok_or_else(invalid);
        }
        let address = address.trim();
        if matches!(address, "" | "." | "..") || address.chars().count() > 140 || address.chars().any(char::is_control) {
            return Err(invalid());
        }
        let mut url = tauri::Url::parse("https://map.naver.com/p/search/").map_err(|_| invalid())?;
        url.path_segments_mut().map_err(|_| invalid())?.pop_if_empty().push(address);
        return Ok(url);
    }
    if naver_map_url.is_some() { return Err(invalid()); }
    if let Some(point) = point {
        if !(-90.0..=90.0).contains(&point.latitude) || !(-180.0..=180.0).contains(&point.longitude) {
            return Err(invalid());
        }
        let pin = format!("{:.6},{:.6}", point.latitude, point.longitude);
        let (path, destination) = if action == "map" { ("map", pin) } else { ("to", format!("방문 목적지,{pin}")) };
        let mut url = tauri::Url::parse("https://map.kakao.com/link/").map_err(|_| invalid())?;
        url.path_segments_mut().map_err(|_| invalid())?.pop_if_empty().extend([path, &destination]);
        return Ok(url);
    }
    let address = address.trim();
    if address.is_empty() || address.chars().count() > 140 || address.chars().any(char::is_control) {
        return Err(invalid());
    }
    if action == "map" {
        let mut url = tauri::Url::parse("https://map.kakao.com/link/search/").map_err(|_| invalid())?;
        url.path_segments_mut().map_err(|_| invalid())?.pop_if_empty().push(address);
        Ok(url)
    } else {
        let mut url = tauri::Url::parse("https://www.google.com/maps/dir/").map_err(|_| invalid())?;
        url.query_pairs_mut().extend_pairs([("api", "1"), ("destination", address), ("travelmode", "driving"), ("dir_action", "navigate")]);
        Ok(url)
    }
}

#[tauri::command]
pub async fn open_field_visit_map(window: tauri::WebviewWindow, state: tauri::State<'_, PairedHubMobile>, action: String, address: String, point: Option<FieldVisitPoint>, naver_map_url: Option<String>) -> Result<Value, Value> {
    if crate::desktop_channel::LOCAL_ONLY { return Err(json!({"code":"EDITION_ACTION_UNAVAILABLE"})); }
    let url = field_visit_url(window.label(), &action, &address, point, naver_map_url.as_deref())?;
    #[cfg(windows)]
    {
        let _ = state;
        tauri::async_runtime::spawn_blocking(move || open_in_default_browser(url.as_str(), "FIELD_VISIT_MAP_OPEN_FAILED"))
            .await.map_err(|_| json!({"code":"FIELD_VISIT_MAP_OPEN_FAILED"}))??;
        Ok(json!({"state":"requested"}))
    }
    #[cfg(target_os = "android")]
    { state.open_field_visit_map(url.as_str()).await }
    #[cfg(not(any(windows, target_os = "android")))]
    { let _ = (url, state); Err(json!({"code":"PLATFORM_NOT_SUPPORTED"})) }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_public_target_and_request_result_preserve_shell_failures() {
        for label in ["main", "work-appointments"] {
            let result = request_smartplace(label, |url| { assert_eq!(url, "https://new.smartplace.naver.com/"); Ok(()) }).unwrap();
            assert_eq!(result, json!({"state":"requested"}));
        }
        assert!(request_smartplace("external", |_| panic!("unexpected browser request")).is_err());
        let failed = json!({"code":"SMARTPLACE_BROWSER_OPEN_FAILED"});
        assert_eq!(request_smartplace("main", |_| Err(failed.clone())).unwrap_err(), failed);
    }

    #[test]
    fn visit_links_use_only_the_destination_and_approved_providers() {
        let point = || Some(FieldVisitPoint { latitude: 35.5, longitude: 129.25 });
        let map = field_visit_url("work-appointments", "map", "address not needed", point(), None).unwrap();
        assert_eq!(map.as_str(), "https://map.kakao.com/link/map/35.500000,129.250000");
        let directions = field_visit_url("main", "directions", "address not needed", point(), None).unwrap();
        assert!(directions.as_str().starts_with("https://map.kakao.com/link/to/"));
        assert!(directions.as_str().ends_with(",35.500000,129.250000"));
        let address_only = field_visit_url("main", "directions", "가상 길 123", None, None).unwrap();
        assert_eq!(address_only.query_pairs().find(|(key, _)| key == "destination").unwrap().1, "가상 길 123");
        assert!(field_visit_url("work-chart", "map", "가상 길 123", None, None).is_err());
        assert!(field_visit_url("main", "map", "", None, None).is_err());
        assert!(field_visit_url("main", "map", "", Some(FieldVisitPoint { latitude: 37.0, longitude: 181.0 }), None).is_err());
    }

    #[test]
    fn naver_destination_keeps_only_an_official_place_or_the_entered_address() {
        let place = "https://map.naver.com/p/entry/place/11491646";
        let shared = "https://pcmap.place.naver.com/place/11491646/home?source=share#tab";
        assert_eq!(canonical_field_visit_naver_url(shared).unwrap().as_str(), place);
        assert_eq!(field_visit_url("main", "naver", "가상 길 123", None, Some(place)).unwrap().as_str(), place);
        assert!(field_visit_url("main", "naver", "가상 길 123", None, Some(shared)).is_err());
        let search = field_visit_url("main", "naver", "가상 길 123", None, None).unwrap();
        assert_eq!(search.as_str(), "https://map.naver.com/p/search/%EA%B0%80%EC%83%81%20%EA%B8%B8%20123");
        assert!(field_visit_naver_short_link("https://naver.me/GbDLPl21").is_some());
        for url in ["http://map.naver.com/p/entry/place/11491646", "https://map.naver.com.evil.test/p/entry/place/11491646",
            "https://user@map.naver.com/p/entry/place/11491646", "https://map.naver.com/p/search/11491646",
            "https://naver.me/GbDLPl21?next=elsewhere", "https://naver.me/GbDLPl21/more"] {
            assert!(field_visit_naver_short_link(url).is_none());
            assert!(canonical_field_visit_naver_url(url).is_none());
        }
    }
}
