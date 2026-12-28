//! Windows local distribution only. A renderer can select a checked version,
//! never an installer path, URL, executable arguments, or verification key.
use base64::{engine::general_purpose::STANDARD, Engine};
use ring::signature::{UnparsedPublicKey, ECDSA_P256_SHA256_ASN1};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    os::windows::{
        ffi::OsStrExt,
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::{Path, PathBuf},
    sync::{Arc, Mutex, atomic::{AtomicBool,Ordering}},
};
use tauri::{AppHandle, Manager};
use windows::{
    core::PCWSTR,
    Win32::{
        Foundation::{CloseHandle, HANDLE},
        Storage::FileSystem::{
            GetDiskFreeSpaceExW, GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
            FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
            FILE_SHARE_READ,
        },
        UI::{
            Shell::{
                ShellExecuteExW, SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW,
            },
            WindowsAndMessaging::SW_SHOWNORMAL,
        },
    },
};

#[path = "local_release_http.rs"]
mod http;
type UpdateResult<T> = Result<T, &'static str>;
const INVALID: &str = "UPDATE_INVALID";
const BUSY: &str = "UPDATE_BUSY";
const OFFLINE: &str = "UPDATE_OFFLINE";
const CHANGED: &str = "UPDATE_CHANGED";
const SPACE: &str = "UPDATE_SPACE";
const DOWNLOAD: &str = "UPDATE_DOWNLOAD_FAILED";
const INSTALL: &str = "UPDATE_INSTALL_FAILED";
const ID: &str = "kr.co.bodyconditioner.charting.local";
const MAX_ENVELOPE: usize = 16 * 1024;
const KEY: &str =
    "BK8yRVID8NsN2ArLrVl3NlWx0VLw4JVVdaurNmrmkVmdRpct+cnk/iTFnSWD9jK96fQc0H9SCBiKItgYCB+0Zl0=";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    payload: String,
    signature: String,
}

#[derive(Clone, Deserialize, Eq, PartialEq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Release {
    schema: u32,
    platform: String,
    app_id: String,
    version: String,
    version_code: u32,
    tag: String,
    file: String,
    bytes: u64,
    sha256: String,
}

fn version_number(s: &str) -> UpdateResult<[u32; 3]> {
    let mut parts = s.split('.');
    let mut result = [0; 3];
    for v in &mut result {
        let p = parts.next().ok_or(INVALID)?;
        if p.len()>8 || !p.bytes().all(|b| b.is_ascii_digit()) || p.len() > 1 && p.starts_with('0') {
            return Err(INVALID);
        }
        *v = p.parse().map_err(|_| INVALID)?;
    }
    if parts.next().is_some() {
        return Err(INVALID);
    }
    Ok(result)
}
fn object<T: serde::de::DeserializeOwned>(raw: &[u8]) -> UpdateResult<T> {
    if raw.iter().find(|b| !b.is_ascii_whitespace()) != Some(&b'{') {
        return Err(INVALID);
    }
    serde_json::from_slice(raw).map_err(|_| INVALID)
}
impl Release {
    fn parse(raw: &[u8]) -> UpdateResult<Self> {
        if raw.len() > MAX_ENVELOPE {
            return Err(INVALID);
        }
        let env: Envelope = object(raw)?;
        let decode = |s: &str| STANDARD.decode(s).map_err(|_| INVALID);
        let payload = decode(&env.payload)?;
        UnparsedPublicKey::new(&ECDSA_P256_SHA256_ASN1, decode(KEY)?)
            .verify(&payload, &decode(&env.signature)?)
            .map_err(|_| INVALID)?;
        let r: Self = object(&payload)?;
        r.validate()?;
        Ok(r)
    }
    fn validate(&self) -> UpdateResult<()> {
        version_number(&self.version)?;
        if self.schema != 1
            || self.platform != "windows"
            || self.app_id != ID
            || self.version_code != 0
            || self.tag != format!("v{}-local.1", self.version)
            || self.file != format!("BodyConditioner-Local-{}-x64-setup.exe", self.version)
            || !(1..=2_147_483_648).contains(&self.bytes)
            || self.sha256.len() != 64
            || !self
                .sha256
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        {
            return Err(INVALID);
        }
        Ok(())
    }
    fn newer(&self, current: &str) -> UpdateResult<bool> {
        Ok(version_number(&self.version)? > version_number(current)?)
    }
    fn require(&self, current: &str, requested: &str, fresh: &Self) -> UpdateResult<()> {
        if self.version != requested || !self.newer(current)? || self != fresh {
            return Err(CHANGED);
        }
        Ok(())
    }
    fn response(&self, current: &str, state: &str) -> Value {
        json!({"state":state,"platform":"windows","current":current,"version":self.version,"bytes":self.bytes})
    }
    fn check_file(&self, mut f: &File) -> UpdateResult<()> {
        if f.metadata().map_err(|_| INVALID)?.len() != self.bytes {
            return Err(INVALID);
        }
        let mut hash = Sha256::new();
        let mut buf = vec![0u8; 256 * 1024];
        loop {
            let n = f.read(&mut buf).map_err(|_| INVALID)?;
            if n == 0 {
                break;
            }
            hash.update(&buf[..n]);
        }
        if format!("{:x}", hash.finalize()) != self.sha256 {
            return Err(INVALID);
        }
        Ok(())
    }
}

fn disk_error(e: std::io::Error) -> &'static str {
    match e.raw_os_error() {
        Some(39 | 112) => SPACE,
        _ => DOWNLOAD,
    }
}
fn wide(p: &Path) -> Vec<u16> {
    p.as_os_str().encode_wide().chain(Some(0)).collect()
}
fn ordinary(path: &Path, directory: bool) -> UpdateResult<()> {
    let meta = fs::symlink_metadata(path).map_err(|_| INVALID)?;
    if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 || meta.is_dir() != directory {
        return Err(INVALID);
    }
    Ok(())
}

// A fresh private directory per attempt prevents an older or partial file from
// being mistaken for this download. Never remove an entire directory tree.
struct Staged {
    dir: PathBuf,
    path: PathBuf,
    launched: AtomicBool,
}
impl Drop for Staged {
    fn drop(&mut self) {
        if !self.launched.load(Ordering::Acquire) && ordinary(&self.dir, true).is_ok() {
            let _ = fs::remove_file(&self.path);
            let _ = fs::remove_dir(&self.dir);
        }
    }
}
impl Staged {
    fn download(cache: &Path, r: &Release) -> UpdateResult<Self> {
        fs::create_dir_all(cache).map_err(disk_error)?;
        ordinary(cache, true)?;
        let mut free = 0;
        unsafe { GetDiskFreeSpaceExW(PCWSTR(wide(cache).as_ptr()), Some(&mut free), None, None) }
            .map_err(|_| DOWNLOAD)?;
        if free < r.bytes {
            return Err(SPACE);
        }
        let mut nonce = [0; 16];
        getrandom::fill(&mut nonce).map_err(|_| DOWNLOAD)?;
        let dir = cache.join(format!("local-update-{:032x}", u128::from_le_bytes(nonce)));
        fs::create_dir(&dir).map_err(disk_error)?;
        let path = dir.join(&r.file);
        let mut f = OpenOptions::new()
            .write(true)
            .create_new(true)
            .share_mode(0)
            .open(&path)
            .map_err(disk_error)?;
        let stage = Self {
            dir,
            path,
            launched: AtomicBool::new(false),
        };
        let result = http::download(r, |buf| f.write_all(buf).map_err(disk_error))
            .and_then(|_| f.sync_all().map_err(disk_error));
        drop(f);
        result?;
        // Preserve the Internet zone and normal Windows security prompts.
        fs::write(
            stage.path.with_extension("exe:Zone.Identifier"),
            b"[ZoneTransfer]\r\nZoneId=3\r\n",
        )
        .map_err(disk_error)?;
        stage.lock_and_verify(cache, r)?;
        Ok(stage)
    }
    fn lock_and_verify(&self, cache: &Path, r: &Release) -> UpdateResult<(File, File, File)> {
        if self.dir.parent() != Some(cache) || self.path != self.dir.join(&r.file) {
            return Err(INVALID);
        }
        let lock = |p: &Path, is_dir: bool| -> UpdateResult<File> {
            let mut flags = FILE_FLAG_OPEN_REPARSE_POINT.0;
            if is_dir {
                flags |= FILE_FLAG_BACKUP_SEMANTICS.0;
            }
            let handle = OpenOptions::new()
                .read(true)
                .share_mode(FILE_SHARE_READ.0)
                .custom_flags(flags)
                .open(p)
                .map_err(|_| INVALID)?;
            ordinary(p, is_dir)?;
            Ok(handle)
        };
        let parent = lock(cache, true)?;
        let dir = lock(&self.dir, true)?;
        let file = lock(&self.path, false)?;
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }
            .map_err(|_| INVALID)?;
        if info.nNumberOfLinks != 1 || info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
            return Err(INVALID);
        }
        r.check_file(&file)?;
        Ok((parent, dir, file))
    }
    fn launch(&self, cache: &Path, r: &Release) -> UpdateResult<()> {
        let _guards = self.lock_and_verify(cache, r)?;
        let path = wide(&self.path);
        let mut info = SHELLEXECUTEINFOW {
            cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
            fMask: SEE_MASK_NOASYNC | SEE_MASK_NOCLOSEPROCESS,
            lpFile: PCWSTR(path.as_ptr()),
            // NSIS update mode keeps the existing installation and its data in place.
            lpParameters: windows::core::w!("/UPDATE"),
            nShow: SW_SHOWNORMAL.0,
            ..Default::default()
        };
        // Normal interactive NSIS. No elevation verb, silent flags or zone bypass.
        unsafe { ShellExecuteExW(&mut info) }.map_err(|_| INSTALL)?;
        if info.hProcess.is_invalid() {
            return Err(INSTALL);
        }
        self.launched.store(true,Ordering::Release);
        let _ = unsafe { CloseHandle(info.hProcess) };
        Ok(())
    }
}

struct Offer {
    release: Release,
    stage: Option<Arc<Staged>>,
}
static OFFER: Mutex<Option<Offer>> = Mutex::new(None);

fn run(app: AppHandle, action: &str, version: &str) -> UpdateResult<Value> {
    let current = app.package_info().version.to_string();
    let mut slot = OFFER.try_lock().map_err(|_| BUSY)?;
    if action == "check" && version.is_empty() {
        let r = Release::parse(&http::manifest()?)?;
        let newer = r.newer(&current)?;
        let result = r.response(&current, if newer { "available" } else { "current" });
        if slot.as_ref().map(|o| &o.release) != Some(&r) {
            *slot = newer.then_some(Offer {
                release: r,
                stage: None,
            });
        }
        return Ok(result);
    }
    if !matches!(action, "download" | "install") {
        return Err(INVALID);
    }
    let offer = slot.as_mut().ok_or(CHANGED)?;
    let r = &offer.release;
    r.require(&current, version, r)?;
    if action == "install" && offer.stage.is_none() {
        return Err(CHANGED);
    }
    let raw = http::manifest()?;
    r.require(&current, version, &Release::parse(&raw)?)?;
    let cache = app.path().app_cache_dir().map_err(|_| DOWNLOAD)?.join("local-release-v1");
    if action == "download" {
        if offer
            .stage
            .as_ref()
            .is_some_and(|s| s.lock_and_verify(&cache, r).is_err())
        {
            offer.stage = None;
        }
        if offer.stage.is_none() {
            offer.stage = Some(Arc::new(Staged::download(&cache, r)?));
        }
        return Ok(r.response(&current, "ready"));
    }
    let staged = offer.stage.clone().ok_or(CHANGED)?;
    if staged.launched.load(Ordering::Acquire) {return Err(BUSY);}
    staged.lock_and_verify(&cache,r)?;
    let checked = r.clone();
    let response = r.response(&current, "installing");
    // The exit coordinator owns this one-shot callback. Cancellation, a stale
    // request or unfinished work drops it without granting the next exit consent.
    let callback = Box::new(move || {
        let result = Release::parse(&raw).and_then(|latest| {
            checked.require(&current, &checked.version, &latest)?;
            staged.launch(&cache, &latest)
        });
        result.map_err(|code| json!({"code":code}))
    });
    crate::desktop_suite_windows::request_local_update_exit(&app, callback).map_err(|error|match error["code"].as_str(){
        Some(INVALID)=>INVALID,Some(CHANGED)=>CHANGED,Some(INSTALL)=>INSTALL,_=>BUSY
    })?;
    Ok(response)
}

#[tauri::command]
pub async fn local_release_update(
    app: AppHandle,
    window: tauri::WebviewWindow,
    action: String,
    version: String,
) -> Result<Value, Value> {
    if !crate::desktop_channel::LOCAL_ONLY
        || app.config().identifier != ID
        || window.label() != "main"
    {
        return Err(json!({"code":INVALID}));
    }
    tauri::async_runtime::spawn_blocking(move || run(app, &action, &version))
        .await
        .unwrap_or(Err(INSTALL))
        .map_err(|code| json!({"code":code}))
}
