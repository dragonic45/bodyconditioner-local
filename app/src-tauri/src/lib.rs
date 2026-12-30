use tauri::Manager;
mod desktop_channel;
#[cfg(windows)]
mod local_release_update;
#[cfg(not(windows))]
mod local_release_update {
    #[tauri::command]
    pub async fn local_release_update(
        window: tauri::WebviewWindow,
        state: tauri::State<'_, crate::paired_hub::PairedHubMobile>,
        action: String,
        version: String,
    ) -> Result<serde_json::Value, serde_json::Value> {
        if window.label() != "main" {
            return Err(serde_json::json!({"code":"UPDATE_INVALID"}));
        }
        state.local_update(action, version).await
    }
}
#[cfg(windows)]
mod desktop_headquarters_profile;
#[cfg(windows)]
mod local_recovery_helper;
#[cfg(windows)]
mod windows_installer_trust;
#[cfg(windows)]
mod windows_install_helper;
#[cfg(windows)]
mod windows_install_startup;
#[cfg(not(windows))]
mod windows_install_startup {
    #[tauri::command]
    pub fn windows_install_startup_probe() -> serde_json::Value { serde_json::json!({"active":false}) }
    #[tauri::command]
    pub fn windows_install_startup_respond(payload:serde_json::Value) -> serde_json::Value { let _=payload; serde_json::json!({"state":"inactive"}) }
}
#[cfg(windows)]
mod windows_install_coordinator;
#[cfg(not(windows))]
mod windows_install_coordinator {
    #[tauri::command]
    pub async fn windows_install_received_release(app: tauri::AppHandle, window: tauri::WebviewWindow, payload: serde_json::Value) -> Result<serde_json::Value, serde_json::Value> {
        let _ = (app, window, payload);
        Err(serde_json::json!({"code":"PLATFORM_NOT_SUPPORTED","installation":"not_started"}))
    }
}
mod benefit_native;
mod desktop_first_run;
#[cfg(windows)]
mod desktop_store_workspaces;
#[cfg(not(windows))]
mod desktop_store_workspaces {
    #[tauri::command]
    pub async fn desktop_store_workspace(_app: tauri::AppHandle, _window: tauri::WebviewWindow, input: serde_json::Value) -> Result<serde_json::Value, serde_json::Value> {
        let _ = input;
        Ok(serde_json::json!({"available":false}))
    }
}
mod administrator_identity;
mod desktop_connection_preparation;
#[cfg(windows)]
mod desktop_private_tunnel;
mod desktop_work_windows;
mod desktop_external_sites;
mod workbook_export;
#[cfg(any(windows, target_os = "android"))]
mod embedded_client_formats;
#[cfg(any(target_os = "android", test))]
mod android_update_runtime;
#[cfg(windows)]
mod clinic_storage;
#[cfg(windows)]
mod clinic_storage_windows;
#[cfg(windows)]
mod volume_probe_broker;
#[cfg(windows)]
mod storage_edits;
#[cfg(not(windows))]
mod clinic_storage_windows {
    use serde_json::{json, Value};
    #[tauri::command]
    pub async fn desktop_storage_status() -> Result<Value, Value> { Ok(json!({"available":false,"ready":true,"mode":"device"})) }
    #[tauri::command]
    pub async fn desktop_storage_prepare() -> Result<Value, Value> { Err(json!({"code":"PLATFORM_NOT_SUPPORTED"})) }
    #[tauri::command]
    pub async fn desktop_storage_schedule() -> Result<Value, Value> { Err(json!({"code":"PLATFORM_NOT_SUPPORTED"})) }
    #[tauri::command]
    pub async fn desktop_storage_restart() -> Result<Value, Value> { Err(json!({"code":"PLATFORM_NOT_SUPPORTED"})) }
    #[tauri::command]
    pub async fn desktop_storage_approve_probe() -> Result<Value, Value> { Err(json!({"code":"PLATFORM_NOT_SUPPORTED"})) }
    #[tauri::command]
    pub async fn desktop_storage_edit() -> Result<Value, Value> { Err(json!({"code":"PLATFORM_NOT_SUPPORTED"})) }
    #[tauri::command]
    pub async fn desktop_storage_choose_folder() -> Result<Value, Value> { Err(json!({"code":"PLATFORM_NOT_SUPPORTED"})) }
    #[tauri::command]
    pub async fn desktop_storage_finish_cleanup() -> Result<Value, Value> { Err(json!({"code":"PLATFORM_NOT_SUPPORTED"})) }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[allow(unused_mut)]
    #[cfg(not(all(target_os = "android", not(dev))))]
    let mut context = tauri::generate_context!();
    #[allow(unused_mut)]
    #[cfg(all(target_os = "android", not(dev)))]
    let mut context = include!(concat!(env!("OUT_DIR"), "/bc-android-context.rs"));
    #[cfg(all(target_os = "android", not(dev)))]
    {
        assert_eq!(context.config().identifier, "kr.co.bodyconditioner.charting.demo");
        context.config_mut().identifier = "kr.co.bodyconditioner.charting.demo.local".to_owned();
    }
    #[cfg(windows)]
    assert!(desktop_channel::identifier_matches(&context.config().identifier),
        "desktop build channel and configured installation identifier differ");
    #[cfg(any(windows, target_os = "android"))]
    let embedded_formats = embedded_client_formats::EmbeddedClientFormats::observe(&context);
    #[cfg(windows)]
    if let Some(code) = windows_install_helper::maybe_run(&context.config().identifier) {
        std::process::exit(code);
    }
    #[cfg(windows)]
    if let Some(code) = local_recovery_helper::maybe_run(&context.config().identifier) {
        std::process::exit(code);
    }
    #[cfg(windows)]
    if let Some(code) = embedded_client_formats::maybe_report(&context) {
        std::process::exit(code);
    }
    #[cfg(windows)]
    let headquarters_profile = if desktop_channel::is_headquarters(&context.config().identifier) {
        match desktop_headquarters_profile::resolve(&context.config().identifier) {
            Ok(profile) => {
                // WebView and the native helper must bind to the same existing
                // workspace before any login/first-run window is constructed.
                for window in &mut context.config_mut().app.windows {
                    window.data_directory = Some(profile.0.clone());
                }
                Some(profile)
            }
            Err(message) => { desktop_headquarters_profile::show_failure(&message); return; }
        }
    } else { None };
    #[cfg(windows)]
    if !desktop_channel::is_headquarters(&context.config().identifier) {
        // Storage is selected and checked in setup before any customer profile
        // can be opened. Android and HQ retain their existing startup path.
        for window in &mut context.config_mut().app.windows { window.create = false; }
    }
    #[cfg(windows)]
    let startup = windows_install_startup::Startup::observe(&context.config().identifier);
    let builder = tauri::Builder::default();
    #[cfg(windows)]
    let builder = if let Some(profile) = headquarters_profile { builder.manage(profile) } else { builder };
    // First plugin: a repeated launch must not start another hub or login shell.
    // Ignore forwarded arguments; launch shortcuts are not route/auth commands.
    #[cfg(windows)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
        let _ = desktop_suite_windows::desktop_charting_window_show(app.clone());
    }));
    #[cfg(windows)]
    let builder = builder.manage(embedded_formats).manage(startup);
    #[cfg(target_os = "android")]
    let builder = builder.manage(embedded_formats);
    builder
        .manage(desktop_addons::DesktopAddonsRuntime::new())
        .manage(desktop_authority_services::DesktopAuthorityServicesRuntime::new())
        .manage(desktop_suite_windows::DesktopHostExitRuntime::new())
        .manage(desktop_work_windows::DesktopWorkWindows::default())
        .plugin(paired_hub::init())
        .plugin(workbook_export::init())
        .setup(|app| {
            let headquarters = desktop_channel::is_headquarters(&app.config().identifier);
            if !headquarters { app.manage(synthetic_local_hub::start_synthetic_local_hub()); }
            #[cfg(windows)]
            {
                let mut main_config = None;
                if !headquarters {
                    let default_root = app.path().app_local_data_dir()?;
                    app.manage(desktop_store_workspaces::StoreWorkspaces::load(default_root)?);
                    let storage = clinic_storage_windows::load(app.handle())?;
                    let migration_error = storage.prepare_boot_probe(clinic_storage_windows::confirm_readonly_probe).and_then(|_| storage.apply_pending()).err();
                    let storage = std::sync::Arc::new(storage.reload());
                    if let Some(error) = migration_error { storage.record_migration_error(error); }
                    let profile = storage.profile_for_boot();
                    let temp = profile.join("native-temp");
                    std::fs::create_dir_all(&temp)?;
                    std::env::set_var("TEMP", &temp);
                    std::env::set_var("TMP", &temp);
                    app.manage(storage);
                    let mut config = app.config().app.windows.iter().find(|w| w.label == "main").cloned().ok_or("main window configuration missing")?;
                    config.data_directory = Some(profile);
                    main_config = Some(config);
                }
                if !headquarters && !desktop_channel::VALIDATION && !desktop_channel::PUBLIC { store_hotspot::start_store_hotspot_monitor()?; }
                app.manage(paired_fold_hub_runtime::PairedFoldHubRuntime::new(
                    app.handle(),
                )?);
                paired_fold_hub_runtime::start_network_monitor(app.handle().clone())?;
                if !headquarters {
                    if let Some(config) = main_config { tauri::WebviewWindowBuilder::from_config(app.handle(), &config)?.build()?; }
                    desktop_suite_windows::install_charting_close_policy(app.handle());
                    desktop_suite_windows::install_suite_tray(app.handle())?;
                }
            }
            #[cfg(windows)]
            app.state::<windows_install_startup::Startup>().setup_complete(app.handle());
            Ok(())
        })
        .on_page_load(|webview, payload| {
            #[cfg(windows)]
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished)
                && payload.url().scheme() != "about"
            {
                let _ = desktop_webview_recovery::clear_stale_packaged_web_cache(webview);
            }

            #[cfg(not(windows))]
            let _ = (webview, payload);
        })
        .invoke_handler(tauri::generate_handler![
            workbook_export::save_workbook_file,
            paired_hub::app_build_info,
            local_release_update::local_release_update,
            paired_hub::android_update_runtime_info,
            desktop_first_run::desktop_first_run,
            desktop_store_workspaces::desktop_store_workspace,
            administrator_identity::hub_administrator_identity,
            desktop_connection_preparation::desktop_connection_preparation,
            desktop_external_sites::desktop_api_help,
            desktop_external_sites::desktop_open_smartplace,
            desktop_external_sites::open_field_visit_map,
            desktop_external_sites::resolve_field_visit_naver_link,
            desktop_addons::desktop_addon_launch,
            desktop_addons::desktop_addon_status,
            desktop_addons::desktop_suite_activity,
            desktop_suite_windows::desktop_charting_window_show,
            desktop_suite_windows::desktop_host_exit_request,
            desktop_suite_windows::desktop_host_exit_respond,
            windows_install_coordinator::windows_install_received_release,
            windows_install_startup::windows_install_startup_probe,
            windows_install_startup::windows_install_startup_respond,
            desktop_work_windows::desktop_work_window_context,
            desktop_work_windows::desktop_work_window_open,
            desktop_work_windows::desktop_work_window_exit_reply,
            clinic_storage_windows::desktop_storage_status,
            clinic_storage_windows::desktop_storage_prepare,
            clinic_storage_windows::desktop_storage_schedule,
            clinic_storage_windows::desktop_storage_restart,
            clinic_storage_windows::desktop_storage_approve_probe,
            clinic_storage_windows::desktop_storage_edit,
            clinic_storage_windows::desktop_storage_choose_folder,
            clinic_storage_windows::desktop_storage_finish_cleanup,
            android_lan_installer::android_lan_install_portal_status,
            android_lan_installer::android_lan_install_portal_open,
            android_lan_installer::android_lan_install_portal_close,
            android_lan_installer::android_install_open_pc_wifi_settings,
            android_usb_installer::android_usb_install_status,
            android_usb_installer::android_usb_list_devices,
            android_usb_installer::android_usb_inspect_device,
            android_usb_installer::android_usb_install_update,
            paired_hub::hub_pair,
            paired_hub::hub_reconnect,
            paired_hub::hub_refresh_profile_from_qr,
            paired_hub::hub_pair_nearby,
            paired_hub::hub_lan_approval,
            paired_hub::hub_open_permission_settings,
            paired_hub::hub_check_app_update,
            paired_hub::hub_download_app_update,
            paired_hub::hub_install_app_update,
            paired_hub::hub_observe_selected_app_update_result,
            paired_hub::hub_open_update_settings,
            paired_hub::hub_authenticate,
            paired_hub::hub_authenticate_account,
            paired_hub::hub_email_login,
            paired_hub::hub_social_login,
            paired_hub::hub_local_authenticate,
            paired_hub::hub_status,
            paired_hub::hub_edit_session,
            paired_hub::hub_chart_live_exchange,
            #[cfg(target_os = "android")]
            paired_hub::hub_assigned_vault,
            #[cfg(target_os = "android")]
            paired_hub::hub_staff_field,
            #[cfg(target_os = "android")]
            paired_hub::hub_mobile_workspace,
            paired_hub::hub_live_caption,
            #[cfg(all(windows, feature = "pc-store-development"))]
            paired_hub::hub_booking_inbox,
            paired_hub::hub_staff_directory,
            paired_hub::hub_local_staff_directory,
            paired_hub::hub_manage_staff,
            paired_hub::hub_device_sync,
            paired_hub::hub_emergency,
            paired_hub::hub_logout,
            paired_hub::workroom_push,
            paired_hub::workroom_pull,
            paired_hub::sync_push,
            paired_hub::hub_benefit_exchange,
            paired_hub::hub_benefit_enqueue,
            paired_hub::hub_benefit_queue,
            paired_hub::hub_appointment_widget,
            paired_hub::hub_privacy,
            paired_hub::hub_staff_private,
            paired_hub::hub_appointment_exchange,
            paired_hub::hub_close_request_exchange,
            paired_hub::hub_customer_data_request_exchange,
            paired_hub::hub_customer_signature_exchange,
            paired_hub::hub_store_trial_exchange,
            paired_hub::hub_store_subscription_exchange,
            paired_hub::hub_store_subscription_site,
            paired_hub::hub_store_support_site,
            paired_hub::hub_store_payment_method_registration,
            paired_hub::hub_store_plan_exchange,
            paired_hub::hub_store_work_entitlement_exchange,
            paired_hub::hub_store_work_entitlement_status,
            paired_hub::hub_store_device_usage_status,
            paired_hub::hub_store_device_lease_renew,
            paired_hub::hub_store_device_lease_release,
            paired_hub::hub_appointment_enqueue,
            paired_hub::hub_appointment_queue,
            paired_hub::hub_business_exchange,
            paired_hub::hub_archive,
            paired_hub::hub_recovery_boot,
            paired_hub::hub_recovery_verify,
            paired_hub::hub_recovery_cancel,
            paired_hub::sync_pull,
            paired_hub::sync_enqueue,
            paired_hub::sync_queue_status,
            paired_hub::sync_queue_results,
            paired_hub::sync_queue_acknowledge,
            paired_hub::sync_queue_retry,
            paired_hub::voice_status,
            paired_hub::voice_start,
            paired_hub::voice_stop,
            paired_hub::voice_flush,
            paired_hub::voice_list,
            paired_hub::voice_sync,
            paired_hub::voice_play,
            paired_hub::voice_stop_playback,
            paired_hub::voice_update,
            paired_hub::voice_policy,
            paired_hub::voice_delete_preview,
            paired_hub::voice_delete_apply,
            paired_hub::voice_bind,
            paired_hub::voice_read_chunk,
            paired_hub::hub_unpair,
            ble_pairing_windows::ble_nearby_capability,
            ble_pairing_windows::ble_nearby_status,
            ble_pairing_windows::ble_nearby_start,
            ble_pairing_windows::ble_nearby_stop,
            desktop_pairing_qr::desktop_pairing_qr_snapshot,
            store_hotspot::store_hotspot_capability,
            store_hotspot::store_hotspot_prepare,
            store_hotspot_settings::store_hotspot_read_settings,
            store_hotspot_settings::store_hotspot_update_settings,
        ])
        .run(context)
        .expect("error while running tauri application");
}

#[cfg(windows)]
mod android_lan_installer;
#[cfg(not(windows))]
mod android_lan_installer {
    use serde_json::{json, Value};
    use tauri::AppHandle;

    #[tauri::command]
    pub fn android_install_open_pc_wifi_settings() -> Result<Value, Value> {
        Err(unsupported())
    }

    #[tauri::command]
    pub async fn android_lan_install_portal_status(_app: AppHandle) -> Result<Value, Value> {
        Err(unsupported())
    }

    #[tauri::command]
    pub async fn android_lan_install_portal_open(_app: AppHandle) -> Result<Value, Value> {
        Err(unsupported())
    }

    #[tauri::command]
    pub async fn android_lan_install_portal_close(_app: AppHandle) -> Result<Value, Value> {
        Err(unsupported())
    }

    fn unsupported() -> Value {
        json!({
            "code": "PLATFORM_NOT_SUPPORTED",
            "message": "로컬 설치 QR은 Windows PC 앱에서만 만들 수 있습니다.",
            "syntheticDataOnly": true,
            "realCustomerDataAllowed": false
        })
    }
}

#[cfg(windows)]
mod android_usb_installer;
#[cfg(not(windows))]
mod android_usb_installer {
    use serde_json::{json, Value};
    use tauri::AppHandle;

    #[tauri::command]
    pub async fn android_usb_install_status(_app: AppHandle) -> Result<Value, Value> {
        Err(unsupported())
    }

    #[tauri::command]
    pub async fn android_usb_list_devices(_app: AppHandle) -> Result<Value, Value> {
        Err(unsupported())
    }

    #[tauri::command]
    pub async fn android_usb_inspect_device(
        _app: AppHandle,
        _serial: String,
    ) -> Result<Value, Value> {
        Err(unsupported())
    }

    #[tauri::command]
    pub async fn android_usb_install_update(
        _app: AppHandle,
        _serial: String,
        _confirmed_package_id: String,
        _confirmed_version_code: u64,
    ) -> Result<Value, Value> {
        Err(unsupported())
    }

    fn unsupported() -> Value {
        json!({
            "code": "PLATFORM_NOT_SUPPORTED",
            "message": "USB Android 설치 보조는 Windows PC 앱에서만 사용할 수 있습니다.",
            "syntheticDataOnly": true,
            "realCustomerDataAllowed": false
        })
    }
}

mod ble_pairing_windows;
mod desktop_addons;
mod desktop_authority_services;
#[cfg(windows)]
mod desktop_paired_hub;
mod desktop_pairing_qr;
mod desktop_suite_windows;
#[cfg(windows)]
mod desktop_webview_recovery;
#[cfg(windows)]
mod paired_fold_hub_runtime;
#[cfg(windows)]
mod clinic_recovery;
mod paired_hub;
mod work_public_error;
pub mod store_hotspot;
mod store_hotspot_settings;

#[cfg(not(mobile))]
mod synthetic_local_hub;

#[cfg(mobile)]
mod synthetic_local_hub {
    pub struct SyntheticLocalHubRuntime;

    pub fn start_synthetic_local_hub() -> SyntheticLocalHubRuntime {
        SyntheticLocalHubRuntime
    }
}
