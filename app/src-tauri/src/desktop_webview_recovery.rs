use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU8, Ordering};
use tauri::{Manager, Runtime};
use webview2_com::{
    ClearBrowsingDataCompletedHandler,
    Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Profile2, ICoreWebView2_13, COREWEBVIEW2_BROWSING_DATA_KINDS_CACHE_STORAGE,
        COREWEBVIEW2_BROWSING_DATA_KINDS_SERVICE_WORKERS,
    },
};
use windows::core::Interface;

const RECOVERY_MARKER_NAME: &str = "packaged-shell-cache-recovery-v2.complete";
const RECOVERY_IDLE: u8 = 0;
const RECOVERY_CLEARING: u8 = 1;
const RECOVERY_AWAITING_RELOAD: u8 = 2;
const RECOVERY_DONE: u8 = 3;
static RECOVERY_PHASE: AtomicU8 = AtomicU8::new(RECOVERY_IDLE);

fn recovery_marker<R: Runtime>(webview: &tauri::Webview<R>) -> Option<PathBuf> {
    webview
        .app_handle()
        .path()
        .app_cache_dir()
        .ok()
        .map(|directory| directory.join(RECOVERY_MARKER_NAME))
}

/// Packaged Windows clients do not need the browser/PWA service worker.
///
/// Old WebView profiles can retain a cached HTML shell that points at assets
/// from an earlier installer. Clear only service-worker-owned caches, then
/// reload the embedded page. IndexedDB and localStorage are deliberately not
/// included because they contain the device-local clinic workspace.
pub fn clear_stale_packaged_web_cache<R: Runtime>(
    webview: &tauri::Webview<R>,
) -> tauri::Result<()> {
    if webview.label() != "main" {
        return Ok(());
    }
    let marker = recovery_marker(webview);
    if marker.as_ref().is_some_and(|path| path.is_file()) {
        RECOVERY_PHASE.store(RECOVERY_DONE, Ordering::SeqCst);
        return Ok(());
    }
    match RECOVERY_PHASE.load(Ordering::SeqCst) {
        RECOVERY_AWAITING_RELOAD => {
            let wrote_marker = marker.as_ref().is_some_and(|path| {
                if let Some(parent) = path.parent() {
                    let _ = fs::create_dir_all(parent);
                }
                fs::write(path, b"completed\n").is_ok()
            });
            RECOVERY_PHASE.store(
                if wrote_marker {
                    RECOVERY_DONE
                } else {
                    RECOVERY_IDLE
                },
                Ordering::SeqCst,
            );
            return Ok(());
        }
        RECOVERY_CLEARING | RECOVERY_DONE => return Ok(()),
        _ => {}
    }
    if RECOVERY_PHASE
        .compare_exchange(
            RECOVERY_IDLE,
            RECOVERY_CLEARING,
            Ordering::SeqCst,
            Ordering::SeqCst,
        )
        .is_err()
    {
        return Ok(());
    }

    let result = webview.with_webview(move |platform_webview| {
        let controller = platform_webview.controller();
        let Ok(webview) = (unsafe { controller.CoreWebView2() }) else {
            RECOVERY_PHASE.store(RECOVERY_IDLE, Ordering::SeqCst);
            return;
        };
        let reload_webview = webview.clone();

        let clear_result = (|| -> windows::core::Result<()> {
            let profile = unsafe {
                webview
                    .cast::<ICoreWebView2_13>()?
                    .Profile()?
                    .cast::<ICoreWebView2Profile2>()?
            };
            let cache_kinds = COREWEBVIEW2_BROWSING_DATA_KINDS_SERVICE_WORKERS
                | COREWEBVIEW2_BROWSING_DATA_KINDS_CACHE_STORAGE;
            let completed = ClearBrowsingDataCompletedHandler::create(Box::new(move |_| {
                RECOVERY_PHASE.store(RECOVERY_AWAITING_RELOAD, Ordering::SeqCst);
                if unsafe { reload_webview.Reload() }.is_err() {
                    RECOVERY_PHASE.store(RECOVERY_IDLE, Ordering::SeqCst);
                }
                Ok(())
            }));
            unsafe { profile.ClearBrowsingData(cache_kinds, &completed) }
        })();

        if clear_result.is_err() {
            // A reload is still safer than leaving a permanently blank shell;
            // no browsing data is removed on this fallback path.
            RECOVERY_PHASE.store(RECOVERY_AWAITING_RELOAD, Ordering::SeqCst);
            if unsafe { webview.Reload() }.is_err() {
                RECOVERY_PHASE.store(RECOVERY_IDLE, Ordering::SeqCst);
            }
        }
    });
    if result.is_err() {
        RECOVERY_PHASE.store(RECOVERY_IDLE, Ordering::SeqCst);
    }
    result
}
