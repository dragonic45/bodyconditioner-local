//! Select the same HQ workspace for Explorer and packaged launchers. Selection
//! is read-only: old workspaces are never moved, merged, or initialized here.
use std::collections::BTreeMap;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use serde::{Deserialize, Serialize};

pub(crate) struct HeadquartersProfile(pub PathBuf);

fn fail(detail: &str) -> String {
    format!("본사 자료 위치를 확인하지 못했습니다. 기존 자료와 PIN은 보존되어 있습니다. 새 계정을 만들거나 폴더를 지우지 말고 본사 자료 위치의 복구 확인을 요청해 주세요. ({detail})")
}

fn reject_links(path: &Path) -> Result<(), String> {
    for ancestor in path.ancestors() {
        let metadata = match fs::symlink_metadata(ancestor) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(_) => return Err(fail("HQ_PROFILE_UNREADABLE")),
        };
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 || metadata.file_type().is_symlink() {
            return Err(fail("HQ_PROFILE_LINK_NOT_ALLOWED"));
        }
    }
    Ok(())
}

fn occupied(path: &Path) -> Result<Option<PathBuf>, String> {
    match fs::symlink_metadata(path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(fail("HQ_PROFILE_UNREADABLE")),
        Ok(metadata) => {
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if metadata.file_attributes() & 0x400 != 0 {
                    return Err(fail("HQ_PROFILE_LINK_NOT_ALLOWED"));
                }
            }
            if !metadata.is_dir() || metadata.file_type().is_symlink() {
                return Err(fail("HQ_PROFILE_INVALID"));
            }
        }
    }
    // A junction in an ancestor must not redirect one edition's profile into
    // another workspace merely because its final folder has the right name.
    reject_links(path)?;
    let mut entries = fs::read_dir(path).map_err(|_| fail("HQ_PROFILE_UNREADABLE"))?;
    match entries.next() {
        None => Ok(None),
        Some(Err(_)) => Err(fail("HQ_PROFILE_UNREADABLE")),
        Some(Ok(_)) => fs::canonicalize(path).map(Some).map_err(|_| fail("HQ_PROFILE_UNREADABLE")),
    }
}

// The identifier is native build-bound; never accept a renderer path, an
// inherited environment override, or another edition's installation identity.
fn candidates(local: &Path, identifier: &str) -> Result<Vec<PathBuf>, String> {
    if !["kr.co.bodyconditioner.headquarters", "kr.co.bodyconditioner.headquarters.validation"].contains(&identifier)
        || !local.is_absolute()
    {
        return Err(fail("HQ_PROFILE_IDENTIFIER_INVALID"));
    }
    let ordinary = local.join(identifier);
    let mut existing = BTreeMap::new();
    if let Some(path) = occupied(&ordinary)? { existing.insert(directory_identity(&path)?, path); }
    let packages = local.join("Packages");
    let entries = match fs::read_dir(&packages) {
        Ok(entries) => Some(entries),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(_) => return Err(fail("HQ_PROFILE_PACKAGES_UNREADABLE")),
    };
    if let Some(entries) = entries {
        for entry in entries {
            let entry = entry.map_err(|_| fail("HQ_PROFILE_PACKAGES_UNREADABLE"))?;
            let kind = entry.file_type().map_err(|_| fail("HQ_PROFILE_PACKAGES_UNREADABLE"))?;
            if !kind.is_dir() || kind.is_symlink() { continue; }
            // Probe only this app's exact legacy workspace, not other apps'
            // databases or package trees. No recursive enumeration is needed.
            let candidate = entry.path().join("LocalCache").join("Local").join(identifier);
            if let Some(path) = occupied(&candidate)? { existing.insert(directory_identity(&path)?, path); }
        }
    }
    Ok(existing.into_values().collect())
}

fn directory_identity(path: &Path) -> Result<(u32, u64), String> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION};
    // Directory handles identify the actual volume/file after Windows has
    // applied a launcher's filter redirection. A string path comparison alone
    // can report the same physical directory as two workspaces.
    let handle = fs::OpenOptions::new().access_mode(0).share_mode(7).custom_flags(0x0200_0000)
        .open(path).map_err(|_| fail("HQ_PROFILE_IDENTITY_UNAVAILABLE"))?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    unsafe { GetFileInformationByHandle(HANDLE(handle.as_raw_handle()), &mut info) }
        .map_err(|_| fail("HQ_PROFILE_IDENTITY_UNAVAILABLE"))?;
    Ok((info.dwVolumeSerialNumber, (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow)))
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProfileSelection { schema: String, identifier: String, root: PathBuf }

fn load_selection(file: &Path, identifier: &str, existing: &[PathBuf]) -> Result<Option<PathBuf>, String> {
    reject_links(file)?;
    let mut input = match fs::File::open(file) {
        Ok(input) => input,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(fail("HQ_PROFILE_SELECTION_UNREADABLE")),
    };
    let mut bytes = Vec::new();
    Read::by_ref(&mut input).take(65_537).read_to_end(&mut bytes).map_err(|_| fail("HQ_PROFILE_SELECTION_UNREADABLE"))?;
    if bytes.len() > 65_536 { return Err(fail("HQ_PROFILE_SELECTION_INVALID")); }
    let selected: ProfileSelection = serde_json::from_slice(&bytes).map_err(|_| fail("HQ_PROFILE_SELECTION_INVALID"))?;
    if selected.schema != "BC-HQ-PROFILE-1" || selected.identifier != identifier || !selected.root.is_absolute() {
        return Err(fail("HQ_PROFILE_SELECTION_INVALID"));
    }
    // Never follow a saved pointer to a different user, a foreign edition,
    // an unavailable workspace, or a path supplied through the environment.
    reject_links(&selected.root)?;
    let selected = fs::canonicalize(selected.root).map_err(|_| fail("HQ_PROFILE_SELECTED_UNAVAILABLE"))?;
    existing.iter().find(|candidate| **candidate == selected).cloned().map(Some)
        .ok_or_else(|| fail("HQ_PROFILE_SELECTED_UNAVAILABLE"))
}

fn save_selection(file: &Path, identifier: &str, root: &Path) -> Result<(), String> {
    let parent = file.parent().ok_or_else(|| fail("HQ_PROFILE_SELECTION_INVALID"))?;
    // Route metadata is held outside AppData in the current user's profile.
    // It contains a workspace location only, never PINs or account records.
    reject_links(parent)?;
    fs::create_dir_all(parent).map_err(|_| fail("HQ_PROFILE_SELECTION_UNWRITABLE"))?;
    reject_links(parent)?;
    let nonce = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| fail("HQ_PROFILE_SELECTION_UNWRITABLE"))?.as_nanos();
    let temporary = parent.join(format!("selection-{}-{nonce}.tmp", std::process::id()));
    let selection = ProfileSelection { schema: "BC-HQ-PROFILE-1".into(), identifier: identifier.into(), root: root.into() };
    let bytes = serde_json::to_vec(&selection).map_err(|_| fail("HQ_PROFILE_SELECTION_INVALID"))?;
    let result = (|| {
        let mut output = fs::OpenOptions::new().write(true).create_new(true).open(&temporary)
            .map_err(|_| fail("HQ_PROFILE_SELECTION_UNWRITABLE"))?;
        output.write_all(&bytes).and_then(|_| output.sync_all()).map_err(|_| fail("HQ_PROFILE_SELECTION_UNWRITABLE"))?;
        drop(output);
        // No replace: a simultaneous first launch cannot overwrite another
        // choice. The next launch reads the winner's complete atomic record.
        use std::os::windows::ffi::OsStrExt;
        use windows::core::PCWSTR;
        use windows::Win32::Storage::FileSystem::{MoveFileExW, MOVE_FILE_FLAGS};
        let source: Vec<u16> = temporary.as_os_str().encode_wide().chain(Some(0)).collect();
        let destination: Vec<u16> = file.as_os_str().encode_wide().chain(Some(0)).collect();
        unsafe { MoveFileExW(PCWSTR(source.as_ptr()), PCWSTR(destination.as_ptr()), MOVE_FILE_FLAGS(0)) }
            .map_err(|_| fail("HQ_PROFILE_SELECTION_UNWRITABLE"))
    })();
    if result.is_err() { let _ = fs::remove_file(&temporary); }
    result
}

fn select_with(
    local: &Path, identifier: &str, selection_file: &Path,
    choose: impl FnOnce(&[PathBuf]) -> Result<Option<PathBuf>, String>,
) -> Result<PathBuf, String> {
    let existing = candidates(local, identifier)?;
    if let Some(selected) = load_selection(selection_file, identifier, &existing)? { return Ok(selected); }
    if existing.len() < 2 { return Ok(existing.into_iter().next().unwrap_or_else(|| local.join(identifier))); }
    let selected = choose(&existing)?.ok_or_else(|| fail("HQ_PROFILE_SELECTION_CANCELLED"))?;
    if !existing.contains(&selected) { return Err(fail("HQ_PROFILE_SELECTION_INVALID")); }
    save_selection(selection_file, identifier, &selected)?;
    Ok(selected)
}

fn choose_existing(existing: &[PathBuf]) -> Result<Option<PathBuf>, String> {
    use windows::core::{w, PCWSTR};
    use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, IDCANCEL, IDYES, MB_ICONQUESTION, MB_YESNOCANCEL};
    for (index, path) in existing.iter().enumerate() {
        let modified = fs::metadata(path).and_then(|m| m.modified()).map(|time| {
            chrono::DateTime::<chrono::Local>::from(time).format("%Y-%m-%d %H:%M").to_string()
        }).unwrap_or_else(|_| "확인할 수 없음".into());
        let message = format!("기존 본사 자료 위치가 {}곳 있습니다. 사용할 위치를 한 번 선택해 주세요.\n\n위치 {}/{}\n{}\n폴더 수정 시각: {}\n\n이 위치의 기존 자료를 사용할까요? 자료와 PIN을 이동하거나 합치지 않고 다음 실행에도 같은 위치를 사용합니다.\n\n예: 이 위치 사용 · 아니요: 다음 위치 · 취소: 앱 종료", existing.len(), index + 1, existing.len(), path.display(), modified);
        let text: Vec<u16> = message.encode_utf16().chain(Some(0)).collect();
        let result = unsafe { MessageBoxW(None, PCWSTR(text.as_ptr()), w!("바디컨디셔너 · 기존 본사 자료 선택"), MB_YESNOCANCEL | MB_ICONQUESTION) };
        if result.0 == 0 { return Err(fail("HQ_PROFILE_SELECTION_DIALOG_UNAVAILABLE")); }
        if result == IDYES { return Ok(Some(path.clone())); }
        if result == IDCANCEL { return Ok(None); }
    }
    Ok(None)
}

pub(crate) fn resolve(identifier: &str) -> Result<HeadquartersProfile, String> {
    use windows::Win32::System::Com::CoTaskMemFree;
    use windows::Win32::UI::Shell::{SHGetKnownFolderPath, FOLDERID_LocalAppData, FOLDERID_Profile, KF_FLAG_NO_PACKAGE_REDIRECTION};
    use std::os::windows::ffi::OsStringExt;
    // This flag returns the real current Windows user's location, independent
    // of a packaged parent. Do not use LOCALAPPDATA/USERPROFILE environment
    // values, which a launcher can override.
    let known_folder = |folder: &windows::core::GUID| -> Result<PathBuf, String> { unsafe {
        let raw = SHGetKnownFolderPath(folder, KF_FLAG_NO_PACKAGE_REDIRECTION, None)
            .map_err(|_| fail("HQ_PROFILE_LOCAL_PATH_UNAVAILABLE"))?;
        let value = std::ffi::OsString::from_wide(raw.as_wide());
        CoTaskMemFree(Some(raw.0.cast()));
        Ok(PathBuf::from(value))
    }};
    let local = known_folder(&FOLDERID_LocalAppData)?;
    let user = known_folder(&FOLDERID_Profile)?;
    let selection = user.join(".bodyconditioner").join("desktop-profiles").join(format!("{identifier}.json"));
    select_with(&local, identifier, &selection, choose_existing).map(HeadquartersProfile)
}

pub(crate) fn show_failure(message: &str) {
    use windows::core::{w, PCWSTR};
    use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONWARNING, MB_OK};
    let wide: Vec<u16> = message.encode_utf16().chain(Some(0)).collect();
    unsafe { MessageBoxW(None, PCWSTR(wide.as_ptr()), w!("바디컨디셔너 · 본사 자료 위치 확인"), MB_OK | MB_ICONWARNING); }
}

#[cfg(test)]
mod tests {
    use super::*;
    const HQ: &str = "kr.co.bodyconditioner.headquarters";
    const VALIDATION: &str = "kr.co.bodyconditioner.headquarters.validation";
    struct Fixture(PathBuf);
    fn select(local: &Path, identifier: &str) -> Result<PathBuf, String> {
        select_with(local, identifier, &local.join("test-selection.json"), |_| Err(fail("HQ_PROFILE_MULTIPLE_WORKSPACES")))
    }
    impl Fixture {
        fn new() -> Self {
            let nonce = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
            let root = std::env::temp_dir().join(format!("bc-hq-profile-test-{}-{nonce}", std::process::id()));
            fs::create_dir(&root).unwrap(); Self(root)
        }
        fn populated(&self, path: &Path) {
            fs::create_dir_all(path.join("headquarters-helper/db")).unwrap();
            fs::write(path.join("headquarters-helper/db/paired-fold-security.sqlite"), b"synthetic preserved identity").unwrap();
        }
        fn packaged(&self, name: &str, id: &str) -> PathBuf {
            self.0.join("Packages").join(name).join("LocalCache/Local").join(id)
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            assert!(self.0.file_name().unwrap().to_string_lossy().starts_with("bc-hq-profile-test-"));
            assert_eq!(self.0.parent().unwrap(), std::env::temp_dir());
            fs::remove_dir_all(&self.0).unwrap();
        }
    }
    #[test]
    fn fresh_install_selects_the_same_user_root_without_creating_files() {
        let f = Fixture::new();
        assert_eq!(select(&f.0, HQ).unwrap(), f.0.join(HQ));
        assert_eq!(fs::read_dir(&f.0).unwrap().count(), 0);
        assert!(select(&f.0, "../another").is_err());
        assert!(select(Path::new("relative"), HQ).is_err());
    }
    #[test]
    fn unique_legacy_workspace_is_reused_without_copying_or_resetting_it() {
        let f = Fixture::new(); let legacy = f.packaged("Synthetic.Launcher", HQ);
        f.populated(&legacy); fs::create_dir(f.0.join(HQ)).unwrap();
        let selected = select(&f.0, HQ).unwrap();
        assert_eq!(selected, fs::canonicalize(&legacy).unwrap());
        assert_eq!(select(&f.0, HQ).unwrap(), selected);
        assert_eq!(fs::read(selected.join("headquarters-helper/db/paired-fold-security.sqlite")).unwrap(), b"synthetic preserved identity");
        assert_eq!(fs::read_dir(f.0.join(HQ)).unwrap().count(), 0);
    }
    #[test]
    fn validation_and_other_app_workspaces_never_replace_stable_data() {
        let f = Fixture::new(); f.populated(&f.0.join(HQ));
        f.populated(&f.packaged("Synthetic.Launcher", VALIDATION));
        f.populated(&f.packaged("Other.Launcher", "unrelated.app"));
        assert_eq!(select(&f.0, HQ).unwrap(), fs::canonicalize(f.0.join(HQ)).unwrap());
        assert_eq!(select(&f.0, VALIDATION).unwrap(), fs::canonicalize(f.packaged("Synthetic.Launcher", VALIDATION)).unwrap());
    }
    #[test]
    fn ambiguous_workspaces_are_preserved_and_never_become_a_new_account() {
        let f = Fixture::new(); let normal = f.0.join(HQ); let legacy = f.packaged("Synthetic.Launcher", HQ);
        f.populated(&normal); f.populated(&legacy);
        assert!(select(&f.0, HQ).unwrap_err().contains("HQ_PROFILE_MULTIPLE_WORKSPACES"));
        for path in [&normal, &legacy] {
            assert_eq!(fs::read(path.join("headquarters-helper/db/paired-fold-security.sqlite")).unwrap(), b"synthetic preserved identity");
        }
        // An explicit recovery decision can remove ambiguity later; no stale
        // in-memory choice forces the other workspace on the next launch.
        fs::rename(&normal, f.0.join("synthetic-preserved-recovery")).unwrap();
        assert_eq!(select(&f.0, HQ).unwrap(), fs::canonicalize(legacy).unwrap());
    }
    #[test]
    fn a_file_at_the_expected_workspace_is_an_error_not_an_empty_profile() {
        let f = Fixture::new(); fs::write(f.0.join(HQ), b"synthetic invalid route").unwrap();
        assert!(select(&f.0, HQ).unwrap_err().contains("HQ_PROFILE_INVALID"));
        assert_eq!(fs::read(f.0.join(HQ)).unwrap(), b"synthetic invalid route");
    }
    #[test]
    fn explicit_existing_choice_is_kept_on_restart_without_moving_either_database() {
        let f = Fixture::new(); let normal = f.0.join(HQ); let legacy = f.packaged("Synthetic.Launcher", HQ);
        f.populated(&normal); f.populated(&legacy);
        let chosen = fs::canonicalize(&legacy).unwrap();
        let settings = f.0.join("synthetic-user-settings").join("profile.json");
        assert_eq!(select_with(&f.0, HQ, &settings, |_| Ok(Some(chosen.clone()))).unwrap(), chosen);
        assert_eq!(select_with(&f.0, HQ, &settings, |_| panic!("a completed choice must survive restart")).unwrap(), chosen);
        for root in [&normal, &legacy] {
            assert_eq!(fs::read(root.join("headquarters-helper/db/paired-fold-security.sqlite")).unwrap(), b"synthetic preserved identity");
        }
    }
    #[test]
    fn cancelling_a_choice_never_saves_a_route_or_modifies_existing_workspaces() {
        let f = Fixture::new(); f.populated(&f.0.join(HQ)); f.populated(&f.packaged("Synthetic.Launcher", HQ));
        let settings = f.0.join("synthetic-user-settings").join("profile.json");
        assert!(select_with(&f.0, HQ, &settings, |_| Ok(None)).unwrap_err().contains("HQ_PROFILE_SELECTION_CANCELLED"));
        assert!(!settings.parent().unwrap().exists());
        assert_eq!(candidates(&f.0, HQ).unwrap().len(), 2);
    }
    #[test]
    fn corrupt_or_missing_selected_workspace_never_falls_back_to_first_run() {
        let f = Fixture::new(); let original = f.0.join(HQ); f.populated(&original);
        let settings = f.0.join("synthetic-user-settings").join("profile.json");
        save_selection(&settings, HQ, &original).unwrap();
        fs::write(&settings, b"{broken").unwrap();
        assert!(select_with(&f.0, HQ, &settings, |_| panic!()).unwrap_err().contains("HQ_PROFILE_SELECTION_INVALID"));
        fs::remove_file(&settings).unwrap();
        save_selection(&settings, HQ, &f.0.join("absent-workspace")).unwrap();
        assert!(select_with(&f.0, HQ, &settings, |_| panic!()).unwrap_err().contains("HQ_PROFILE_SELECTED_UNAVAILABLE"));
        assert!(original.join("headquarters-helper/db/paired-fold-security.sqlite").is_file());
    }
    #[test]
    fn foreign_edition_pointer_and_unlisted_choice_are_rejected() {
        let f = Fixture::new(); f.populated(&f.0.join(HQ)); f.populated(&f.packaged("Synthetic.Launcher", HQ));
        let validation = f.0.join(VALIDATION); f.populated(&validation);
        let settings = f.0.join("synthetic-user-settings").join("profile.json");
        save_selection(&settings, VALIDATION, &validation).unwrap();
        assert!(select_with(&f.0, HQ, &settings, |_| panic!()).unwrap_err().contains("HQ_PROFILE_SELECTION_INVALID"));
        fs::remove_file(&settings).unwrap();
        assert!(select_with(&f.0, HQ, &settings, |_| Ok(Some(validation))).unwrap_err().contains("HQ_PROFILE_SELECTION_INVALID"));
        assert!(!settings.exists());
    }
    #[test]
    fn native_directory_handles_deduplicate_equivalent_paths() {
        let f = Fixture::new(); let original = f.0.join(HQ); f.populated(&original);
        assert_eq!(directory_identity(&original).unwrap(), directory_identity(&fs::canonicalize(&original).unwrap()).unwrap());
        let other = f.packaged("Synthetic.Launcher", HQ); f.populated(&other);
        assert_ne!(directory_identity(&original).unwrap(), directory_identity(&other).unwrap());
    }
    #[test]
    fn a_simultaneous_choice_cannot_overwrite_an_existing_complete_selection() {
        let f = Fixture::new(); let first = f.0.join(HQ); let second = f.packaged("Synthetic.Launcher", HQ);
        f.populated(&first); f.populated(&second);
        let settings = f.0.join("synthetic-user-settings").join("profile.json");
        save_selection(&settings, HQ, &first).unwrap();
        let previous = fs::read(&settings).unwrap();
        assert!(save_selection(&settings, HQ, &second).is_err());
        assert_eq!(fs::read(&settings).unwrap(), previous);
        assert_eq!(fs::read_dir(settings.parent().unwrap()).unwrap().count(), 1);
        assert_eq!(select_with(&f.0, HQ, &settings, |_| panic!()).unwrap(), fs::canonicalize(first).unwrap());
    }
}
