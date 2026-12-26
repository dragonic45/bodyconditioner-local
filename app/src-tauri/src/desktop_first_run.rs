use serde_json::{json, Value};

#[cfg(windows)]
fn open_first_run_browser(url: &str, failure_code: &str) -> Result<(), Value> {
    use windows::core::{w, PCWSTR};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE};
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    // Shell handlers may activate COM objects. Tauri's blocking worker does
    // not initialize a COM apartment for us (especially on a new PC profile).
    unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE).ok() }
        .map_err(|error| json!({"code":failure_code,"stage":"browser-initialization","windowsCode":error.code().0}))?;
    struct Apartment;
    impl Drop for Apartment { fn drop(&mut self) { unsafe { CoUninitialize(); } } }
    let _apartment = Apartment;
    let wide: Vec<u16> = url.encode_utf16().chain(std::iter::once(0)).collect();
    let opened = unsafe { ShellExecuteW(Some(HWND(std::ptr::null_mut())), w!("open"), PCWSTR(wide.as_ptr()), PCWSTR::null(), PCWSTR::null(), SW_SHOWNORMAL) };
    let result = opened.0 as isize;
    finish_first_run_browser_open(result, failure_code)
}

#[cfg(any(windows, test))]
fn finish_first_run_browser_open(shell_result: isize, failure_code: &str) -> Result<(), Value> {
    if shell_result > 32 { return Ok(()); }
    // Respect this Windows user's URL association. A missing default browser
    // is not permission to launch a different browser or create a new profile.
    // Never expose the authorization URL, provider state, executable path,
    // or an OS error message (which can contain arguments) to the renderer.
    Err(json!({"code":failure_code,"stage":"browser-open","windowsCode":shell_result}))
}

// Opening the public sign-up page does not create a PC session. A later
// sign-in still has to finish the original, signed first-PC protocol.
#[cfg(any(windows, test))]
fn pc_site_signup_url(identifier: &str, input: &Value) -> Result<&'static str, Value> {
    if !crate::desktop_channel::STORE_DEVELOPMENT || !crate::desktop_channel::is_store(identifier)
        || !input.as_object().is_some_and(|fields| fields.is_empty())
    {
        return Err(json!({"code":"PC_SITE_SIGNUP_INVALID"}));
    }
    Ok("https://bodyconditioner.kr/member/signup")
}

#[cfg(any(windows, test))]
fn pc_policy_url(input: &Value) -> Result<&'static str, Value> {
    let invalid = || json!({"code":"PC_POLICY_DOCUMENT_INVALID"});
    let fields = input.as_object().ok_or_else(invalid)?;
    if fields.len() != 1 { return Err(invalid()); }
    match fields.get("document").and_then(Value::as_str) {
        Some("privacy") => Ok("https://bodyconditioner.kr/charting/privacy"),
        Some("terms") => Ok("https://bodyconditioner.kr/charting/terms"),
        _ => Err(invalid()),
    }
}

#[cfg(any(windows, test))]
fn empty_social_return_input(input: &Value) -> Result<(), Value> {
    if input.as_object().is_some_and(|fields| fields.is_empty()) { return Ok(()); }
    Err(json!({"code":"PC_SOCIAL_RETURN_INPUT_INVALID"}))
}

#[cfg(any(windows, test))]
fn pc_login_support(identifier: &str, version: &str, input: &Value) -> Result<(String, Value), Value> {
    let invalid = || json!({"code":"PC_LOGIN_SUPPORT_INPUT_INVALID"});
    let fields = input.as_object().ok_or_else(invalid)?;
    if fields.len() != 1 || !fields.get("open").is_some_and(Value::is_boolean) { return Err(invalid()); }
    let kind = if crate::desktop_channel::is_store(identifier) { "store" }
        else if crate::desktop_channel::is_headquarters(identifier) { "hq" }
        else { return Err(invalid()); };
    // Only the executing package's public version is accepted. No renderer
    // text, authentication parameters or arbitrary destination enter this URL.
    let parts: Vec<_> = version.split('.').collect();
    let valid_version = parts.len() == 3 && parts.iter().all(|part| !part.is_empty() && part.len() <= 3
        && part.bytes().all(|c| c.is_ascii_digit()) && (part.len() == 1 || !part.starts_with('0')));
    let mut url = format!("https://bodyconditioner.kr/charting/support?example=network-check&kind={kind}");
    if valid_version { url.push_str("&version="); url.push_str(version); }
    Ok((url, json!({"kind":kind,"version":if valid_version { Some(version) } else { None }})))
}

#[cfg(any(windows, test))]
fn self_registration_open_url(value: &Value, bridge_port: u16) -> Result<String, Value> {
    let url = value["nativeOpenUrl"].as_str().ok_or_else(|| json!({"code":"HQ_SELF_REGISTRATION_BROWSER_INVALID"}))?;
    let prefix = format!("http://127.0.0.1:{bridge_port}/desktop/v1/store-self-registration/identity?token=");
    let token = url.strip_prefix(&prefix).ok_or_else(|| json!({"code":"HQ_SELF_REGISTRATION_BROWSER_INVALID"}))?;
    if bridge_port == 0 || token.len() != 43 || !token.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
        || value["identityOpened"] != true || value["state"] != "pending" {
        return Err(json!({"code":"HQ_SELF_REGISTRATION_BROWSER_INVALID"}));
    }
    Ok(url.to_owned())
}

#[cfg(any(windows, test))]
fn social_login_open_url(value: &Value) -> Result<String, Value> {
    let invalid = || json!({"code":"HQ_CENTRAL_SOCIAL_BROWSER_INVALID"});
    let raw = value["nativeOpenUrl"].as_str().ok_or_else(invalid)?;
    let provider = value["provider"].as_str().ok_or_else(invalid)?;
    let (host, path) = match provider {
        "google" => ("accounts.google.com", "/o/oauth2/v2/auth"),
        "naver" => ("nid.naver.com", "/oauth2/authorize"),
        "bodyconditioner" => ("offline-e8410ff1.invalid", "/auth/v1/oauth/authorize"),
        _ => return Err(invalid()),
    };
    let url = tauri::Url::parse(raw).map_err(|_| invalid())?;
    if raw.len() > 4096 || value["state"] != "pending" || url.scheme() != "https"
        || url.host_str() != Some(host) || url.path() != path || url.port().is_some()
        || !url.username().is_empty() || url.password().is_some() || url.fragment().is_some() {
        return Err(invalid());
    }
    let mut fields = std::collections::HashMap::new();
    for (key, val) in url.query_pairs() {
        if !matches!(key.as_ref(), "client_id" | "redirect_uri" | "response_type" | "scope" | "state" | "nonce"
            | "code_challenge" | "code_challenge_method" | "prompt" | "auth_type" | "access_type")
            || fields.insert(key.to_string(), val.to_string()).is_some() { return Err(invalid()); }
    }
    let field = |key: &str| fields.get(key).map(String::as_str);
    if field("response_type") != Some("code") || field("code_challenge_method") != Some("S256")
        || field("scope") != Some(if provider == "naver" { "openid" } else { "openid email" })
        || field("client_id").map_or(true, |id| id.is_empty())
        || provider == "google" && (field("prompt") != Some("select_account") || field("access_type") != Some("online") || field("auth_type").is_some())
        || provider == "naver" && (field("auth_type") != Some("reauthenticate") || field("prompt").is_some() || field("access_type").is_some())
        || provider == "bodyconditioner" && (field("auth_type").is_some() || field("prompt").is_some() || field("access_type").is_some()) { return Err(invalid()); }
    for key in ["state", "nonce", "code_challenge"] {
        if field(key).map_or(true, |val| val.len() != 43 || !val.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')) {
            return Err(invalid());
        }
    }
    let redirect = tauri::Url::parse(field("redirect_uri").ok_or_else(invalid)?).map_err(|_| invalid())?;
    let function = if crate::desktop_channel::VALIDATION { "headquarters-pc-validation" } else { "headquarters-pc" };
    if redirect.scheme() != "https" || !redirect.username().is_empty() || redirect.password().is_some()
        || redirect.query().is_some() || redirect.fragment().is_some()
        || redirect.path() != format!("/functions/v1/{function}/hq/v1/social-login/callback/{provider}") { return Err(invalid()); }
    Ok(raw.to_owned())
}

#[cfg(any(windows, test))]
fn social_login_browser_target(
    value: &Value,
    action: &str,
    make_close_context: impl FnOnce() -> Result<(String, u64), Value>,
) -> Result<String, Value> {
    let invalid = || json!({"code":"HQ_CENTRAL_SOCIAL_BROWSER_INVALID"});
    // Keep the existing broker/provider validation first. The optional tab
    // helper can never turn a rejected authorization request into navigation.
    let authorization = social_login_open_url(value)?;
    if action == "open-browser" { return Ok(authorization); }
    if action != "begin" { return Err(invalid()); }
    let Ok(parsed) = tauri::Url::parse(&authorization) else { return Ok(authorization); };
    let Some(redirect) = parsed.query_pairs().find(|(key, _)| key == "redirect_uri")
        .map(|(_, value)| value.into_owned()) else { return Ok(authorization); };
    let Ok(redirect) = tauri::Url::parse(&redirect) else { return Ok(authorization); };
    // The original, authenticated broker may use a legitimate development
    // origin. Such requests retain their direct default-browser path and do
    // not acquire the public helper's close-only capability.
    if redirect.origin().ascii_serialization() != "https://offline-db2b2f5b.invalid" {
        return Ok(authorization);
    }
    // Failure of this optional capability must not block the already verified
    // authentication. Never navigate a URL that failed the original gate above.
    let Ok((close_id, now_ms)) = make_close_context() else { return Ok(authorization); };
    if close_id.len() != 43 || !close_id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
        || now_ms == 0 { return Ok(authorization); }
    let Some(expires_at) = now_ms.checked_add(600_000).filter(|value| *value <= 9_007_199_254_740_991) else { return Ok(authorization); };
    let Ok(mut target) = tauri::Url::parse("https://bodyconditioner.kr/charting/auth-start") else { return Ok(authorization); };
    target.query_pairs_mut().append_pair("v", "1").append_pair("closeId", &close_id)
        .append_pair("expiresAt", &expires_at.to_string()).append_pair("authorize", &authorization);
    let Some(fragment) = target.query().map(str::to_owned) else { return Ok(authorization); };
    target.set_query(None);
    target.set_fragment(Some(&fragment));
    if target.as_str().len() > 16_384 { return Ok(authorization); }
    Ok(target.to_string())
}

#[cfg(windows)]
fn new_login_tab_close_context() -> Result<(String, u64), Value> {
    use base64::Engine;
    use std::time::{SystemTime, UNIX_EPOCH};
    let invalid = || json!({"code":"HQ_CENTRAL_SOCIAL_BROWSER_INVALID"});
    let mut bytes = [0_u8; 32];
    getrandom::fill(&mut bytes).map_err(|_| invalid())?;
    let now_ms = u64::try_from(SystemTime::now().duration_since(UNIX_EPOCH).map_err(|_| invalid())?.as_millis())
        .map_err(|_| invalid())?;
    Ok((base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes), now_ms))
}

#[tauri::command]
pub async fn desktop_first_run(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    action: String,
    input: Option<Value>,
) -> Result<Value, Value> {
    #[cfg(windows)]
    {
        use tauri::Manager;
        if window.label() != "main" { return Err(json!({"code":"FIRST_OWNER_MAIN_REQUIRED"})); }
        if crate::desktop_channel::LOCAL_ONLY && !matches!(action.as_str(), "status" | "create" | "recovery") {
            return Err(json!({"code":"EDITION_ACTION_UNAVAILABLE"}));
        }
        if action == "social-return" {
            empty_social_return_input(&input.unwrap_or_else(|| json!({})))?;
            // Called only after the renderer's current, validated result is
            // accepted. This fixed main-window action never grants a session,
            // selects an account, invokes the hub or controls a browser/tab.
            let shown = window.show().is_ok();
            let restored = window.unminimize().is_ok();
            let focused = window.set_focus().is_ok();
            return if shown && restored && focused { Ok(json!({"restored":true})) }
                else { Err(json!({"code":"PC_SOCIAL_RETURN_FAILED"})) };
        }
        if action == "pc-login-support" {
            let request = input.unwrap_or_else(|| json!({}));
            let (url, mut context) = pc_login_support(&app.config().identifier, &app.package_info().version.to_string(), &request)?;
            return tauri::async_runtime::spawn_blocking(move || {
                let opened = request["open"] == true && open_first_run_browser(&url, "PC_LOGIN_SUPPORT_BROWSER_FAILED").is_ok();
                context["opened"] = json!(opened);
                Ok(context)
            }).await.map_err(|_| json!({"code":"PC_LOGIN_SUPPORT_TASK_FAILED"}))?;
        }
        if action == "pc-site-signup" {
            let url = pc_site_signup_url(&app.config().identifier, &input.unwrap_or_else(|| json!({})))?;
            return tauri::async_runtime::spawn_blocking(move || {
                open_first_run_browser(url, "PC_SITE_SIGNUP_BROWSER_OPEN_FAILED")?;
                Ok(json!({"opened":true}))
            }).await.map_err(|_| json!({"code":"PC_SITE_SIGNUP_BROWSER_OPEN_FAILED"}))?;
        }
        if action == "pc-policy" {
            // Fixed public documents only. Opening a policy must not start or
            // restart the local hub or inspect any account/customer data.
            let url = pc_policy_url(&input.unwrap_or_else(|| json!({})))?;
            return tauri::async_runtime::spawn_blocking(move || {
                open_first_run_browser(url, "PC_POLICY_BROWSER_OPEN_FAILED")?;
                Ok(json!({"opened":true}))
            }).await.map_err(|_| json!({"code":"PC_POLICY_BROWSER_OPEN_FAILED"}))?;
        }
        let rpc = match action.as_str() {
            "status" => "first-owner-status",
            "create" => "create-first-owner",
            "recovery" => "first-run-recovery",
            "self-registration" => "store-self-registration",
            "email-entry" => "central-email-entry",
            "social-login" => "social-login",
            "social-entry" => "social-entry",
            "account-closure" => "account-closure",
            _ => return Err(json!({"code":"FIRST_OWNER_INVALID_ACTION"})),
        };
        tauri::async_runtime::spawn_blocking(move || {
            let runtime = app.state::<crate::paired_fold_hub_runtime::PairedFoldHubRuntime>();
            let request = input.unwrap_or_else(|| json!({}));
            let open_identity = rpc == "store-self-registration" && request["action"] == "open-identity";
            let open_social = matches!(rpc, "social-login" | "social-entry") && matches!(request["action"].as_str(), Some("begin" | "open-browser"));
            let social_action = if request["action"] == "begin" { "begin" } else { "open-browser" };
            let mut result = crate::desktop_paired_hub::invoke_bridge(
                &runtime,
                rpc,
                request,
            )?;
            if (open_identity || open_social) && result.get("nativeOpenUrl").is_some() {
                let url = if open_social { social_login_browser_target(&result, social_action, new_login_tab_close_context)? }
                    else { self_registration_open_url(&result, runtime.bridge_port())? };
                open_first_run_browser(&url, if open_social { "HQ_CENTRAL_SOCIAL_BROWSER_OPEN_FAILED" } else { "HQ_SELF_REGISTRATION_BROWSER_OPEN_FAILED" })?;
            }
            // Even the short-lived loopback URL stays native. Provider parameters,
            // central credentials and PC keys never enter the app renderer.
            if let Some(fields) = result.as_object_mut() { fields.remove("nativeOpenUrl"); }
            Ok(result)
        })
        .await
        .map_err(|_| json!({"code":"FIRST_OWNER_TASK_FAILED"}))?
    }
    #[cfg(not(windows))]
    {
        let _ = (app, window, action, input);
        Err(json!({"code":"PLATFORM_NOT_SUPPORTED"}))
    }
}

#[cfg(test)]
mod self_registration_tests {
    use super::*;
    #[test]
    fn site_signup_only_opens_the_fixed_page_on_store_development() {
        let id = crate::desktop_channel::STORE_IDENTIFIER;
        assert_eq!(pc_site_signup_url(id, &json!({})).ok(),
            crate::desktop_channel::STORE_DEVELOPMENT.then_some("https://bodyconditioner.kr/member/signup"));
        for data in [json!(null), json!([]), json!(false), json!({"redirect":"unused"}), json!({"email":"unused"})] {
            assert!(pc_site_signup_url(id, &data).is_err());
        }
        assert!(pc_site_signup_url("other", &json!({})).is_err());
        assert!(pc_site_signup_url(crate::desktop_channel::HQ_IDENTIFIER, &json!({})).is_err());
    }
    fn login_helper_fixture(provider: &str, callback_origin: &str) -> Value {
        let (origin, path, scope) = match provider {
            "google" => ("https://accounts.google.com", "/o/oauth2/v2/auth", "openid email"),
            "naver" => ("https://nid.naver.com", "/oauth2/authorize", "openid"),
            _ => ("https://offline-e8410ff1.invalid", "/auth/v1/oauth/authorize", "openid email"),
        };
        let function = if crate::desktop_channel::VALIDATION { "headquarters-pc-validation" } else { "headquarters-pc" };
        let mut url = tauri::Url::parse(&format!("{origin}{path}")).unwrap();
        url.query_pairs_mut().append_pair("client_id", "synthetic-helper-client").append_pair("response_type", "code")
            .append_pair("scope", scope).append_pair("state", &"A".repeat(43)).append_pair("nonce", &"B".repeat(43))
            .append_pair("code_challenge", &"C".repeat(43)).append_pair("code_challenge_method", "S256")
            .append_pair("redirect_uri", &format!("{callback_origin}/functions/v1/{function}/hq/v1/social-login/callback/{provider}"));
        if provider == "google" { url.query_pairs_mut().append_pair("prompt", "select_account").append_pair("access_type", "online"); }
        if provider == "naver" { url.query_pairs_mut().append_pair("auth_type", "reauthenticate"); }
        json!({"state":"pending","provider":provider,"nativeOpenUrl":url.to_string()})
    }
    fn login_helper_fragment(url: &str) -> Vec<(String, String)> {
        let parsed = tauri::Url::parse(url).unwrap();
        tauri::Url::parse(&format!("https://synthetic.invalid/?{}", parsed.fragment().unwrap())).unwrap()
            .query_pairs().map(|(key, value)| (key.into_owned(), value.into_owned())).collect()
    }
    #[test]
    fn login_tab_start_wraps_three_providers_without_changing_authorization() {
        let now = 1_795_750_000_000_u64;
        for provider in ["google", "naver", "bodyconditioner"] {
            let input = login_helper_fixture(provider, "https://offline-db2b2f5b.invalid");
            let output = social_login_browser_target(&input, "begin", || Ok(("Z".repeat(43), now))).unwrap();
            let target = tauri::Url::parse(&output).unwrap();
            assert_eq!(target.origin().ascii_serialization(), "https://bodyconditioner.kr");
            assert_eq!(target.path(), "/charting/auth-start"); assert!(target.query().is_none());
            assert!(target.username().is_empty()); assert!(target.password().is_none());
            assert!(output.len() <= 16_384);
            assert_eq!(login_helper_fragment(&output), vec![
                ("v".into(), "1".into()), ("closeId".into(), "Z".repeat(43)),
                ("expiresAt".into(), (now + 600_000).to_string()),
                ("authorize".into(), input["nativeOpenUrl"].as_str().unwrap().into()),
            ]);
        }
    }
    #[test]
    fn login_tab_start_keeps_direct_reopen_and_legal_development_callbacks() {
        for provider in ["google", "naver", "bodyconditioner"] {
            for origin in ["https://offline-db2b2f5b.invalid", "https://synthetic-development.invalid"] {
                let input = login_helper_fixture(provider, origin);
                let output = social_login_browser_target(&input, "open-browser", || panic!("direct reopen must not need randomness")).unwrap();
                assert_eq!(output, input["nativeOpenUrl"].as_str().unwrap());
                if origin != "https://offline-db2b2f5b.invalid" {
                    assert_eq!(social_login_browser_target(&input, "begin", || panic!("development origin must remain direct")).unwrap(), output);
                }
            }
        }
        let input = login_helper_fixture("google", "https://offline-db2b2f5b.invalid");
        assert!(social_login_browser_target(&input, "status", || panic!("non-browser action")).is_err());
    }
    #[test]
    fn login_tab_start_rejects_invalid_authorization_before_close_context() {
        let good = login_helper_fixture("google", "https://offline-db2b2f5b.invalid");
        let raw = good["nativeOpenUrl"].as_str().unwrap();
        let mut bad_state = good.clone(); bad_state["state"] = json!("ready");
        assert!(social_login_browser_target(&bad_state, "begin", || panic!("invalid state")).is_err());
        for invalid in [raw.replace("https://accounts.google.com", "http://accounts.google.com"),
            raw.replace("accounts.google.com", "accounts.google.com:444"), raw.replace("accounts.google.com", "user@accounts.google.com"),
            format!("{raw}&state={}", "D".repeat(43)), format!("{raw}&client_secret=PRIVATE_SYNTHETIC"),
            format!("{raw}#fragment"), raw.replace("code_challenge_method=S256", "code_challenge_method=plain"),
            raw.replace("scope=openid+email", "scope=openid"),
            raw.replace("%2Fcallback%2Fgoogle", "%2Fcallback%2Fnaver"),
            raw.replace("%2Fcallback%2Fgoogle", "%2Fcallback%2Fgoogle%3Fcode%3Dsynthetic"),
            format!("{raw}{}", "x".repeat(4097))] {
            let input = json!({"state":"pending","provider":"google","nativeOpenUrl":invalid});
            for action in ["begin", "open-browser"] {
                assert!(social_login_browser_target(&input, action, || panic!("invalid URL must never prepare or open a target")).is_err());
            }
        }
    }
    #[test]
    fn login_tab_start_falls_back_on_close_context_failure_without_changing_authorization() {
        let input = login_helper_fixture("google", "https://offline-db2b2f5b.invalid");
        let direct = input["nativeOpenUrl"].as_str().unwrap().to_owned();
        for close_id in [String::new(), "Z".repeat(42), "Z".repeat(44), format!("{}=", "Z".repeat(42)), format!("{}+", "Z".repeat(42))] {
            assert_eq!(social_login_browser_target(&input, "begin", || Ok((close_id, 1_795_750_000_000))), Ok(direct.clone()));
        }
        for now in [0, 9_007_199_254_740_991, u64::MAX] {
            assert_eq!(social_login_browser_target(&input, "begin", || Ok(("Z".repeat(43), now))), Ok(direct.clone()));
        }
        assert_eq!(social_login_browser_target(&input, "begin", || Err(json!({"private":"PRIVATE_RANDOM_OR_CLOCK_ERROR"}))), Ok(direct));
    }
    #[test]
    fn login_tab_start_encoding_does_not_promote_authorization_fields_to_fragment_keys() {
        let mut input = login_helper_fixture("google", "https://offline-db2b2f5b.invalid");
        let raw = input["nativeOpenUrl"].as_str().unwrap().replace("synthetic-helper-client", "synthetic%26closeId%3DOTHER%23section%2520");
        input["nativeOpenUrl"] = json!(raw);
        let output = social_login_browser_target(&input, "begin", || Ok(("Z".repeat(43), 1_795_750_000_000))).unwrap();
        let fields = login_helper_fragment(&output);
        assert_eq!(fields.len(), 4); assert_eq!(fields[1], ("closeId".into(), "Z".repeat(43)));
        assert_eq!(fields[3], ("authorize".into(), raw));
    }
    #[cfg(windows)]
    #[test]
    fn login_tab_start_uses_fresh_32_byte_unpadded_random_context() {
        use base64::Engine;
        let first = new_login_tab_close_context().unwrap(); let second = new_login_tab_close_context().unwrap();
        for (close_id, now) in [&first, &second] {
            assert_eq!(close_id.len(), 43);
            assert_eq!(base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(close_id).unwrap().len(), 32);
            assert!(close_id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-'));
            assert!(*now > 0 && *now < 9_007_199_254_140_991);
        }
        assert_ne!(first.0, second.0);
    }
    #[test]
    fn social_return_accepts_only_an_empty_main_action_payload() {
        assert!(empty_social_return_input(&json!({})).is_ok());
        for value in [json!(null), json!([]), json!({"window":"other"}), json!({"state":"ready"})] {
            assert!(empty_social_return_input(&value).is_err());
        }
    }
    #[test]
    fn login_support_uses_only_package_identity_version_and_fixed_destination() {
        let (url, context) = pc_login_support(crate::desktop_channel::STORE_IDENTIFIER, "0.3.96", &json!({"open":true})).unwrap();
        assert_eq!(url, "https://bodyconditioner.kr/charting/support?example=network-check&kind=store&version=0.3.96");
        assert_eq!(context, json!({"kind":"store","version":"0.3.96"}));
        let (url, context) = pc_login_support(crate::desktop_channel::HQ_IDENTIFIER, "0.3.97", &json!({"open":false})).unwrap();
        assert!(url.ends_with("kind=hq&version=0.3.97"));
        assert_eq!(context["kind"], "hq");
        for version in ["01.3.96", "0.3.96?token=secret", "0.3.96-beta", "1.2", "1000.1.1", "１.2.3"] {
            let (url, context) = pc_login_support(crate::desktop_channel::STORE_IDENTIFIER, version, &json!({"open":false})).unwrap();
            assert!(!url.contains("version=")); assert_eq!(context["version"], Value::Null);
        }
        for input in [json!({}), json!({"open":"true"}), json!({"open":true,"url":"https://foreign.invalid"}),
            json!({"open":false,"state":"secret"}), json!({"open":true,"kind":"hq"})] {
            assert!(pc_login_support(crate::desktop_channel::STORE_IDENTIFIER, "0.3.96", &input).is_err());
        }
        assert!(pc_login_support("foreign", "0.3.96", &json!({"open":true})).is_err());
    }
    #[test]
    fn default_browser_success_is_accepted() {
        for result in [33, 42, isize::MAX] {
            assert_eq!(finish_first_run_browser_open(result, "BROWSER_FAILED"), Ok(()));
        }
    }
    #[test]
    fn every_shell_failure_remains_a_failure_including_missing_association() {
        for result in 0..=32 {
            assert_eq!(finish_first_run_browser_open(result, "BROWSER_FAILED"),
                Err(json!({"code":"BROWSER_FAILED","stage":"browser-open","windowsCode":result})));
        }
    }
    #[test]
    fn pc_policy_accepts_only_two_fixed_public_documents() {
        assert_eq!(pc_policy_url(&json!({"document":"privacy"})).unwrap(), "https://bodyconditioner.kr/charting/privacy");
        assert_eq!(pc_policy_url(&json!({"document":"terms"})).unwrap(), "https://bodyconditioner.kr/charting/terms");
        for input in [json!({}), json!({"document":"https://outside.invalid"}), json!({"document":"privacy","url":"https://outside.invalid"}), json!({"document":null})] {
            assert!(pc_policy_url(&input).is_err());
        }
    }
    #[test]
    fn self_registration_browser_is_the_current_loopback_path_only() {
        let token = "A".repeat(43);
        let valid = format!("http://127.0.0.1:43184/desktop/v1/store-self-registration/identity?token={token}");
        assert_eq!(self_registration_open_url(&json!({"state":"pending","identityOpened":true,"nativeOpenUrl":valid}), 43184).unwrap(), valid);
        for url in [valid.replace("43184", "43185"), valid.replace("127.0.0.1", "localhost"), format!("{valid}&extra=true"),
            format!("{valid}#other"), valid.replace("http:", "https:"), valid.replace("/identity?", "/other?")] {
            assert!(self_registration_open_url(&json!({"state":"pending","identityOpened":true,"nativeOpenUrl":url}), 43184).is_err());
        }
    }
    #[test]
    fn social_browser_only_opens_fixed_providers_with_bound_code_flow() {
        let token = "A".repeat(43);
        let function = if crate::desktop_channel::VALIDATION { "headquarters-pc-validation" } else { "headquarters-pc" };
        let valid = format!("https://accounts.google.com/o/oauth2/v2/auth?client_id=synthetic&response_type=code&scope=openid%20email&state={token}&nonce={token}&code_challenge={token}&code_challenge_method=S256&prompt=select_account&access_type=online&redirect_uri=https%3A%2F%2Fsynthetic.invalid%2Ffunctions%2Fv1%2F{function}%2Fhq%2Fv1%2Fsocial-login%2Fcallback%2Fgoogle");
        let data = |url: String| json!({"state":"pending","provider":"google","nativeOpenUrl":url});
        assert_eq!(social_login_open_url(&data(valid.clone())).unwrap(), valid);
        for url in [valid.replace("accounts.google.com", "accounts.google.com.evil.invalid"), valid.replace("/v2/auth?", "/other?"),
            format!("{valid}&state={token}"), format!("{valid}#fragment"), valid.replace("response_type=code", "response_type=token"),
            valid.replace("code_challenge_method=S256", "code_challenge_method=plain")] {
            assert!(social_login_open_url(&data(url)).is_err());
        }
    }
    #[test]
    fn website_account_browser_accepts_only_the_fixed_issuer_and_bound_code_flow() {
        let token = "A".repeat(43);
        let function = if crate::desktop_channel::VALIDATION { "headquarters-pc-validation" } else { "headquarters-pc" };
        let valid = format!("https://offline-e8410ff1.invalid/auth/v1/oauth/authorize?client_id=synthetic&response_type=code&scope=openid%20email&state={token}&nonce={token}&code_challenge={token}&code_challenge_method=S256&redirect_uri=https%3A%2F%offline-8f108873.invalid%2Ffunctions%2Fv1%2F{function}%2Fhq%2Fv1%2Fsocial-login%2Fcallback%2Fbodyconditioner");
        let data = |url: String| json!({"state":"pending","provider":"bodyconditioner","nativeOpenUrl":url});
        assert_eq!(social_login_open_url(&data(valid.clone())).unwrap(), valid);
        for url in [valid.replace("qdtoyfnwnjmewkyhbijt", "aaaaaaaaaaaaaaaaaaaa"), valid.replace("/oauth/authorize?", "/authorize?"),
            valid.replace("scope=openid%20email", "scope=openid%20email%20admin"), format!("{valid}&prompt=consent"),
            format!("{valid}&auth_type=reauthenticate"), format!("{valid}&access_type=offline"), format!("{valid}&state={token}"),
            valid.replace("response_type=code", "response_type=token"), valid.replace("code_challenge_method=S256", "code_challenge_method=plain"),
            valid.replace("%2Fcallback%2Fbodyconditioner", "%2Fcallback%2Fgoogle")] {
            assert!(social_login_open_url(&data(url)).is_err());
        }
    }
}
