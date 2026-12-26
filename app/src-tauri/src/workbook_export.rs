use serde_json::{json, Value};
#[cfg(any(target_os = "android",windows))]
use tauri::Manager;
#[cfg(windows)]
use std::{collections::HashMap, sync::Mutex, path::PathBuf};

const MAX_BYTES: usize = 32 * 1024 * 1024;
#[cfg(all(test,windows))]
static MANUAL_NEW_ONLY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
fn failure(code: &str) -> Value { json!({"code":code}) }
fn valid_filename(filename: &str) -> bool {
    !filename.is_empty() && filename.chars().count() <= 180 && filename.ends_with(".xlsx")
        && !filename.chars().any(|c| c.is_control() || "\\/:*?\"<>|".contains(c))
        && !filename.starts_with('.') && !filename.ends_with(' ') && filename.trim() == filename
}
fn validate(filename: &str, bytes: &[u8]) -> Result<(), Value> {
    if !valid_filename(filename) || bytes.len() < 22 || bytes.len() > MAX_BYTES
        || !bytes.starts_with(b"PK\x03\x04") || bytes[bytes.len()-22..bytes.len()-18] != *b"PK\x05\x06" {
        return Err(failure("WORKBOOK_INPUT_INVALID"));
    }
    Ok(())
}

#[cfg(target_os = "android")]
pub struct WorkbookExportMobile(tauri::plugin::PluginHandle<tauri::Wry>);
#[cfg(windows)]
struct PendingWorkbook { ticket:String, path:PathBuf, bytes:Vec<u8>, scope:Value }
#[cfg(windows)]
#[derive(Default)]
struct WorkbookSelections(Mutex<HashMap<String,Option<PendingWorkbook>>>);
pub fn init() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new("workbookExport").setup(|app, api| {
        #[cfg(target_os = "android")]
        app.manage(WorkbookExportMobile(api.register_android_plugin("kr.co.bodyconditioner.charting.demo", "WorkbookExportPlugin")?));
        #[cfg(windows)]
        app.manage(WorkbookSelections::default());
        #[cfg(not(target_os = "android"))]
        let _ = (app,api);
        Ok(())
    }).build()
}

#[tauri::command]
pub async fn save_workbook_file(window: tauri::WebviewWindow, app: tauri::AppHandle, action:String, filename:Option<String>, bytes:Option<Vec<u8>>, ticket:Option<String>) -> Result<Value, Value> {
    if !["select","write","cancel"].contains(&action.as_str()) { return Err(failure("WORKBOOK_INPUT_INVALID")); }
    if action=="select" { validate(filename.as_deref().ok_or_else(||failure("WORKBOOK_INPUT_INVALID"))?,bytes.as_deref().ok_or_else(||failure("WORKBOOK_INPUT_INVALID"))?)?; }
    if window.label() != "main" && !window.label().starts_with("work-") { return Err(failure("WORKBOOK_WINDOW_INVALID")); }
    #[cfg(target_os = "android")]
    {
        let state = app.state::<WorkbookExportMobile>();
        return state.0.run_mobile_plugin_async("saveWorkbook",json!({"action":action,"filename":filename,"bytes":bytes,"ticket":ticket})).await.map_err(|_|failure("WORKBOOK_SAVE_FAILED"));
    }
    #[cfg(windows)]
    {
        let label=window.label().to_owned();
        if action=="cancel" {
            let state=app.state::<WorkbookSelections>(); let mut pending=state.0.lock().map_err(|_|failure("WORKBOOK_BUSY"))?;
            if pending.get(&label).and_then(|p|p.as_ref()).is_some_and(|p|Some(&p.ticket)==ticket.as_ref()) { pending.remove(&label); }
            return Ok(json!({"status":"cancelled"}));
        }
        if action=="write" {
            let selected={ let state=app.state::<WorkbookSelections>(); let mut pending=state.0.lock().map_err(|_|failure("WORKBOOK_BUSY"))?;
                let selected=pending.remove(&label).flatten().ok_or_else(||failure("WORKBOOK_SCOPE_CHANGED"))?;
                if Some(&selected.ticket)!=ticket.as_ref() { pending.insert(label,Some(selected)); return Err(failure("WORKBOOK_SCOPE_CHANGED")); }
                selected };
            return tauri::async_runtime::spawn_blocking(move || {
                atomic_write_checked(&selected.path,&selected.bytes,|| {
                    if windows_scope(&app).ok().as_ref()!=Some(&selected.scope) { return Err(std::io::Error::other("WORKBOOK_SCOPE_CHANGED")); } Ok(())
                }).map_err(|_|failure("WORKBOOK_SAVE_FAILED"))?;
                Ok(json!({"status":"saved"}))
            }).await.map_err(|_|failure("WORKBOOK_SAVE_FAILED"))?;
        }
        let scope=windows_scope(&app)?;
        let owner=window.hwnd().map_err(|_|failure("WORKBOOK_PICKER_UNAVAILABLE"))?.0 as usize;
        { let state=app.state::<WorkbookSelections>(); let mut pending=state.0.lock().map_err(|_|failure("WORKBOOK_BUSY"))?;
          if pending.get(&label).is_some_and(|p|p.is_none()) { return Err(failure("WORKBOOK_BUSY")); } pending.insert(label.clone(),None); }
        let selected=tauri::async_runtime::spawn_blocking(move || std::thread::spawn(move ||pick_windows_path(owner,filename.as_deref().unwrap_or(""))).join()
            .map_err(|_|failure("WORKBOOK_SAVE_FAILED"))?).await.unwrap_or_else(|_|Err(failure("WORKBOOK_SAVE_FAILED")));
        let state=app.state::<WorkbookSelections>(); let mut pending=state.0.lock().map_err(|_|failure("WORKBOOK_BUSY"))?;
        pending.remove(&label);
        let Some(path)=selected? else { return Ok(json!({"status":"cancelled"})); };
        if windows_scope(&app)?!=scope { return Err(failure("WORKBOOK_SCOPE_CHANGED")); }
        let mut random=[0u8;16]; getrandom::fill(&mut random).map_err(|_|failure("WORKBOOK_SAVE_FAILED"))?;
        let ticket:String=random.iter().map(|v|format!("{v:02x}")).collect();
        pending.insert(label,Some(PendingWorkbook{ticket:ticket.clone(),path,bytes:bytes.unwrap_or_default(),scope}));
        return Ok(json!({"status":"selected","ticket":ticket}));
    }
    #[cfg(not(any(windows,target_os = "android")))]
    { let _ = (window,app,filename,bytes,ticket); Err(failure("WORKBOOK_PLATFORM_UNSUPPORTED")) }
}

#[cfg(windows)]
fn windows_scope(app:&tauri::AppHandle) -> Result<Value,Value> {
    let status=crate::desktop_addons::desktop_addon_status(app.clone(),None)?;
    let actor=&status["actor"];
    if status["authenticated"]!=true || status["state"]!="active" || actor["employmentState"]!="active"
        || !["director","hq"].contains(&actor["role"].as_str().unwrap_or("")) || status["generation"].as_u64().unwrap_or(0)==0
        || actor["staffId"].as_str().unwrap_or("").is_empty() || actor["storeId"].as_str().unwrap_or("").is_empty() {
        return Err(failure("WORKBOOK_SCOPE_CHANGED"));
    }
    Ok(json!([status["generation"],actor["staffId"],actor["storeId"],actor["role"]]))
}

#[cfg(windows)]
fn pick_windows_path(owner: usize, filename: &str) -> Result<Option<PathBuf>,Value> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::{w, PCWSTR};
    use windows::Win32::System::Com::{CoInitializeEx,CoUninitialize,CoCreateInstance,CoTaskMemFree,COINIT_APARTMENTTHREADED,CLSCTX_INPROC_SERVER};
    use windows::Win32::UI::Shell::{IFileSaveDialog,FileSaveDialog,FOS_FORCEFILESYSTEM,FOS_PATHMUSTEXIST,FOS_NOCHANGEDIR,FOS_OVERWRITEPROMPT,SIGDN_FILESYSPATH};
    unsafe { CoInitializeEx(None,COINIT_APARTMENTTHREADED).ok().map_err(|_|failure("WORKBOOK_PICKER_UNAVAILABLE"))?; }
    struct Apartment; impl Drop for Apartment { fn drop(&mut self) { unsafe { CoUninitialize(); } } }
    let _apartment=Apartment;
    let path = unsafe {
        let dialog:IFileSaveDialog=CoCreateInstance(&FileSaveDialog,None,CLSCTX_INPROC_SERVER).map_err(|_|failure("WORKBOOK_PICKER_UNAVAILABLE"))?;
        dialog.SetOptions(FOS_FORCEFILESYSTEM|FOS_PATHMUSTEXIST|FOS_NOCHANGEDIR|FOS_OVERWRITEPROMPT).map_err(|_|failure("WORKBOOK_PICKER_UNAVAILABLE"))?;
        dialog.SetTitle(w!("Excel 파일 저장 · 보관·분석용 사본")).map_err(|_|failure("WORKBOOK_PICKER_UNAVAILABLE"))?;
        dialog.SetDefaultExtension(w!("xlsx")).map_err(|_|failure("WORKBOOK_PICKER_UNAVAILABLE"))?;
        let name:Vec<u16>=std::ffi::OsStr::new(filename).encode_wide().chain(Some(0)).collect();
        dialog.SetFileName(PCWSTR(name.as_ptr())).map_err(|_|failure("WORKBOOK_PICKER_UNAVAILABLE"))?;
        if let Err(error)=dialog.Show(Some(windows::Win32::Foundation::HWND(owner as *mut std::ffi::c_void))) {
            return if error.code().0==0x800704c7_u32 as i32 { Ok(None) } else { Err(failure("WORKBOOK_PICKER_UNAVAILABLE")) };
        }
        let item=dialog.GetResult().map_err(|_|failure("WORKBOOK_PICKER_UNAVAILABLE"))?;
        let value=item.GetDisplayName(SIGDN_FILESYSPATH).map_err(|_|failure("WORKBOOK_PICKER_UNAVAILABLE"))?;
        let selected=value.to_string().map_err(|_|failure("WORKBOOK_PATH_INVALID")); CoTaskMemFree(Some(value.0.cast()));
        std::path::PathBuf::from(selected?)
    };
    Ok(Some(path))
}

#[cfg(all(windows,test))]
fn windows_save(owner:usize,filename:&str,bytes:&[u8])->Result<Value,Value> {
    let Some(path)=pick_windows_path(owner,filename)? else { return Ok(json!({"status":"cancelled"})); };
    if MANUAL_NEW_ONLY.load(std::sync::atomic::Ordering::SeqCst) {
        let allowed=std::path::Path::new("c:/bodyconditionertest/excel-export/manual-save").canonicalize();
        let parent=path.parent().map(|p|p.canonicalize());
        let safe=path.to_string_lossy().replace('\\',"/").to_ascii_lowercase().starts_with("c:/bodyconditionertest/excel-export/")
            || path.to_string_lossy().replace('\\',"/").to_ascii_lowercase().starts_with("//?/c:/bodyconditionertest/excel-export/");
        eprintln!("WORKBOOK_MANUAL_DIAGNOSTIC {}",json!({"selectedPath":if safe {path.to_string_lossy().into_owned()} else {"outside-permitted-evidence-scope".into()},
            "allowedCanonical":allowed.as_ref().ok().map(|p|p.to_string_lossy().into_owned()),
            "parentCanonical":if safe {parent.as_ref().and_then(|r|r.as_ref().ok()).map(|p|p.to_string_lossy().into_owned())} else {None},
            "parentCanonicalError":parent.as_ref().and_then(|r|r.as_ref().err()).map(|e|format!("{:?}:{}",e.kind(),e.raw_os_error().unwrap_or(0))),
            "targetExists":path.exists(),"validBasename":path.file_name().and_then(|p|p.to_str()).is_some_and(valid_filename),"bytes":bytes.len()}));
    }
    atomic_write(&path,bytes).map_err(|error| {
        if MANUAL_NEW_ONLY.load(std::sync::atomic::Ordering::SeqCst) { eprintln!("WORKBOOK_MANUAL_IO_ERROR {}",json!({"kind":format!("{:?}",error.kind()),"osError":error.raw_os_error(),"detail":error.to_string()})); }
        failure("WORKBOOK_SAVE_FAILED")
    })?; Ok(json!({"status":"saved"}))
}

#[cfg(windows)]
fn atomic_write(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    atomic_write_checked(path,bytes,||Ok(()))
}
#[cfg(windows)]
fn atomic_write_checked(path: &std::path::Path, bytes: &[u8], assert_current:impl Fn()->std::io::Result<()>) -> std::io::Result<()> {
    use std::io::Write;
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{MoveFileExW,MOVEFILE_REPLACE_EXISTING,MOVEFILE_WRITE_THROUGH};
    assert_current()?;
    #[cfg(test)]
    if MANUAL_NEW_ONLY.load(std::sync::atomic::Ordering::SeqCst) {
        let allowed=std::path::Path::new("c:/bodyconditionertest/excel-export/manual-save").canonicalize()?;
        if path.exists() || path.parent().and_then(|p|p.canonicalize().ok()).as_ref()!=Some(&allowed) {
            return Err(std::io::Error::other("WORKBOOK_MANUAL_NEW_E_FILE_REQUIRED"));
        }
    }
    if !path.file_name().and_then(|n|n.to_str()).is_some_and(valid_filename) {
        return Err(std::io::Error::other("WORKBOOK_PATH_INVALID"));
    }
    if let Ok(meta)=std::fs::symlink_metadata(path) { if !meta.is_file() || meta.file_type().is_symlink() { return Err(std::io::Error::other("WORKBOOK_PATH_INVALID")); } }
    let mut random=[0u8;16]; getrandom::fill(&mut random).map_err(|_|std::io::Error::other("WORKBOOK_TEMP_UNAVAILABLE"))?;
    let token:String=random.iter().map(|v|format!("{v:02x}")).collect();
    let temp=path.with_file_name(format!(".bc-workbook-{token}.tmp"));
    struct Cleanup(std::path::PathBuf); impl Drop for Cleanup { fn drop(&mut self) { let _=std::fs::remove_file(&self.0); } }
    let mut file=std::fs::OpenOptions::new().create_new(true).write(true).open(&temp)?;
    let _cleanup=Cleanup(temp.clone());
    assert_current()?; file.write_all(bytes)?; file.sync_all()?; drop(file);
    let source:Vec<u16>=temp.as_os_str().encode_wide().chain(Some(0)).collect();
    let dest:Vec<u16>=path.as_os_str().encode_wide().chain(Some(0)).collect();
    // Same-directory replacement only after the complete temporary file is
    // closed and flushed. Failure before replacement leaves the prior file.
    assert_current()?;
    unsafe { MoveFileExW(PCWSTR(source.as_ptr()),PCWSTR(dest.as_ptr()),MOVEFILE_REPLACE_EXISTING|MOVEFILE_WRITE_THROUGH) }.map_err(std::io::Error::other)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn filenames_and_bounded_xlsx_are_required() {
        for name in ["../a.xlsx","C:\\a.xlsx",".hidden.xlsx","bad.xlsm","a.xlsx\n","a.txt","a/b.xlsx"] { assert!(!valid_filename(name)); }
        assert!(valid_filename("고객-2026-11-11.xlsx"));
        assert!(validate("a.xlsx",b"not a workbook").is_err());
        assert!(validate("a.xlsx",&vec![0;MAX_BYTES+1]).is_err());
    }
    #[cfg(windows)]
    #[test]
    #[ignore = "manual OS picker; requires BC_WORKBOOK_MANUAL_SMOKE=1 and an E manual-save new file"]
    fn manual_os_save_or_cancel_synthetic_only() {
        assert_eq!(std::env::var("BC_WORKBOOK_MANUAL_SMOKE").as_deref(),Ok("1"));
        let root=std::path::Path::new("c:/bodyconditionertest/excel-export");
        let bytes=std::fs::read(root.join("browser-downloads/programs.xlsx")).unwrap();
        validate("합성-Excel-저장검수.xlsx",&bytes).unwrap();
        std::fs::create_dir_all(root.join("manual-save")).unwrap();
        MANUAL_NEW_ONLY.store(true,std::sync::atomic::Ordering::SeqCst);
        struct Reset; impl Drop for Reset { fn drop(&mut self) { MANUAL_NEW_ONLY.store(false,std::sync::atomic::Ordering::SeqCst); } }
        let _reset=Reset;
        let result=windows_save(0,"합성-Excel-저장검수.xlsx",&bytes).unwrap();
        assert!(matches!(result["status"].as_str(),Some("saved"|"cancelled")));
        println!("{result}");
    }
    #[cfg(windows)]
    #[test] fn session_change_after_picker_prevents_any_file_write() {
        use std::sync::atomic::{AtomicUsize,Ordering};
        let root=std::env::temp_dir().join(format!("bc-workbook-fence-test-{}",std::process::id())); std::fs::create_dir_all(&root).unwrap();
        let path=root.join("synthetic.xlsx");
        let generation=AtomicUsize::new(5); let selected_generation=generation.load(Ordering::SeqCst);
        generation.store(6,Ordering::SeqCst);
        assert!(atomic_write_checked(&path,b"must not be written",|| {
            if generation.load(Ordering::SeqCst)!=selected_generation { return Err(std::io::Error::other("WORKBOOK_SCOPE_CHANGED")); } Ok(())
        }).is_err());
        assert!(!path.exists()); assert_eq!(std::fs::read_dir(&root).unwrap().count(),0); std::fs::remove_dir(root).unwrap();
    }
    #[cfg(windows)]
    #[test] fn atomic_replacement_and_failed_destination_preserve_originals() {
        use std::os::windows::fs::OpenOptionsExt;
        let root=std::env::temp_dir().join(format!("bc-workbook-test-{}",std::process::id())); std::fs::create_dir_all(&root).unwrap();
        let path=root.join("synthetic.xlsx"); std::fs::write(&path,b"old").unwrap(); atomic_write(&path,b"new bytes").unwrap(); assert_eq!(std::fs::read(&path).unwrap(),b"new bytes");
        let directory=root.join("directory.xlsx"); std::fs::create_dir_all(&directory).unwrap(); assert!(atomic_write(&directory,b"fail").is_err());
        let lock=std::fs::OpenOptions::new().read(true).share_mode(0).open(&path).unwrap();
        assert!(atomic_write(&path,b"must not replace locked original").is_err()); drop(lock);
        assert_eq!(std::fs::read(&path).unwrap(),b"new bytes"); assert_eq!(std::fs::read_dir(&root).unwrap().count(),2);
        std::fs::remove_file(path).unwrap(); std::fs::remove_dir(directory).unwrap(); std::fs::remove_dir(root).unwrap();
    }
}
