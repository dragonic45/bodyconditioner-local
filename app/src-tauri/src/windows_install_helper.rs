//! Private controlled-update handoff. Not a renderer command or an installation permission.
#![allow(dead_code)]
use crate::windows_installer_trust::WindowsInstallerTrustGuard;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs::{File, OpenOptions},
    io::{BufReader, Read, Seek, SeekFrom, Write},
    mem::size_of,
    os::windows::{fs::OpenOptionsExt, io::AsRawHandle, process::CommandExt},
    path::{Component, Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::mpsc::{self, Receiver, RecvTimeoutError},
    thread,
    time::{Duration, Instant},
};
use windows::{
    core::{PCWSTR, PWSTR},
    Win32::{
        Foundation::{CloseHandle, FILETIME, HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT},
        Storage::FileSystem::{
            GetFileInformationByHandle, GetFinalPathNameByHandleW, BY_HANDLE_FILE_INFORMATION,
            FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS,
            FILE_FLAG_OPEN_REPARSE_POINT, FILE_NAME_NORMALIZED, FILE_SHARE_READ, VOLUME_NAME_DOS,
        },
        System::{Diagnostics::ToolHelp::*, Registry::*, Threading::*},
    },
};

const FLAG: &str = "--bc-controlled-install-helper-v1";
const PROTOCOL: &str = "BC-WINDOWS-CONTROLLED-UPDATE-1";
const IPC: &str = "BC-WINDOWS-INSTALL-IPC-1";
const MAX_PLAN: usize = 8 * 1024 * 1024;
const PARENT_TIMEOUT: Duration = Duration::from_secs(30);
type Result<T> = std::result::Result<T, InstallHelperError>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct InstallHelperError(pub(crate) &'static str);
impl std::fmt::Display for InstallHelperError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.0)
    }
}
impl std::error::Error for InstallHelperError {}
fn error(code: &'static str) -> InstallHelperError {
    InstallHelperError(code)
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct InstalledFile {
    pub(crate) path: String,
    pub(crate) bytes: u64,
    pub(crate) sha256: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct InstallPlan {
    pub(crate) preparation_id: String,
    pub(crate) job_id: String,
    pub(crate) operation_id: String,
    pub(crate) evidence_hash: String,
    pub(crate) work_directory: PathBuf,
    pub(crate) installer_path: PathBuf,
    pub(crate) expected_bytes: u64,
    pub(crate) expected_sha256: String,
    pub(crate) expected_signer_sha256: String,
    pub(crate) installed_files: Vec<InstalledFile>,
    pub(crate) version: String,
    pub(crate) controlled_update_protocol: String,
    #[serde(default)]
    pub(crate) startup: Option<crate::windows_install_startup::Bindings>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ParentIdentity {
    pub(crate) pid: u32,
    pub(crate) created: u64,
    pub(crate) image: PathBuf,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    schema: String,
    nonce: String,
    parent: ParentIdentity,
    plan: InstallPlan,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Signal {
    schema: String,
    nonce: String,
    kind: String,
}
fn digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|v| v.is_ascii_digit() || (b'a'..=b'f').contains(&v))
}
fn text(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 256
        && value.trim() == value
        && !value.chars().any(char::is_control)
}
fn relative(value: &str) -> bool {
    if value.is_empty() || value.len() > 1024 || value.contains('\\') {
        return false;
    }
    value.split('/').all(|part| {
        let stem = part.split('.').next().unwrap_or("").to_ascii_uppercase();
        !part.is_empty()
            && part != "."
            && part != ".."
            && part.trim() == part
            && !part.ends_with('.')
            && !part
                .chars()
                .any(|v| v.is_control() || "<>:\"|?*".contains(v))
            && !["CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$"].contains(&stem.as_str())
            && !["COM", "LPT"].iter().any(|p| {
                stem.strip_prefix(p).is_some_and(|v| {
                    matches!(
                        v,
                        "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                    )
                })
            })
    })
}
pub(crate) fn validate(plan: &InstallPlan) -> Result<()> {
    let mut names = HashSet::new();
    let operation = &plan.operation_id;
    if !text(&plan.version)
        || operation.is_empty()
        || operation.len() > 160
        || !operation.as_bytes()[0].is_ascii_alphanumeric()
        || !operation
            .bytes()
            .all(|v| v.is_ascii_alphanumeric() || b"_.:-".contains(&v))
        || ![
            &plan.preparation_id,
            &plan.job_id,
            &plan.evidence_hash,
            &plan.expected_sha256,
            &plan.expected_signer_sha256,
        ]
        .into_iter()
        .all(|s| digest(s))
        || plan.expected_bytes == 0
        || plan.controlled_update_protocol != PROTOCOL
        || plan.installed_files.is_empty()
        || !plan.work_directory.is_absolute()
        || !plan.installer_path.is_absolute()
        || plan.work_directory.file_name().and_then(|s| s.to_str())
            != Some(format!("installation-{}", plan.preparation_id).as_str())
        || plan.installer_path.file_name().and_then(|s| s.to_str())
            != Some(format!("{}.exe", plan.job_id).as_str())
        || plan.work_directory.parent() != plan.installer_path.parent()
        || plan.installed_files.iter().any(|f| {
            !relative(&f.path) || !digest(&f.sha256) || !names.insert(f.path.to_lowercase())
        })
    {
        return Err(error("INSTALL_PLAN_INVALID"));
    }
    Ok(())
}

pub(crate) struct Handle(HANDLE);
impl Drop for Handle {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}
pub(crate) fn creation(handle: HANDLE) -> Result<u64> {
    let (mut c, mut e, mut k, mut u) = (
        FILETIME::default(),
        FILETIME::default(),
        FILETIME::default(),
        FILETIME::default(),
    );
    unsafe { GetProcessTimes(handle, &mut c, &mut e, &mut k, &mut u) }
        .map_err(|_| error("INSTALL_PARENT_UNKNOWN"))?;
    Ok((u64::from(c.dwHighDateTime) << 32) | u64::from(c.dwLowDateTime))
}
pub(crate) fn image(handle: HANDLE) -> Result<PathBuf> {
    let mut buffer = vec![0u16; 32768];
    let mut length = buffer.len() as u32;
    unsafe {
        QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_WIN32,
            PWSTR(buffer.as_mut_ptr()),
            &mut length,
        )
    }
    .map_err(|_| error("INSTALL_PARENT_UNKNOWN"))?;
    Ok(PathBuf::from(
        String::from_utf16(&buffer[..length as usize])
            .map_err(|_| error("INSTALL_PARENT_UNKNOWN"))?,
    ))
}
fn actual_parent() -> Result<u32> {
    let snapshot = Handle(
        unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }
            .map_err(|_| error("INSTALL_PARENT_UNKNOWN"))?,
    );
    let mut entry = PROCESSENTRY32W {
        dwSize: size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    unsafe { Process32FirstW(snapshot.0, &mut entry) }
        .map_err(|_| error("INSTALL_PARENT_UNKNOWN"))?;
    loop {
        if entry.th32ProcessID == std::process::id() {
            return Ok(entry.th32ParentProcessID);
        }
        if unsafe { Process32NextW(snapshot.0, &mut entry) }.is_err() {
            return Err(error("INSTALL_PARENT_UNKNOWN"));
        }
    }
}
pub(crate) fn parent_handle(parent: &ParentIdentity) -> Result<Handle> {
    if parent.pid == 0 || parent.pid != actual_parent()? {
        return Err(error("INSTALL_PARENT_MISMATCH"));
    }
    let handle = Handle(
        unsafe {
            OpenProcess(
                PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
                false,
                parent.pid,
            )
        }
        .map_err(|_| error("INSTALL_PARENT_UNKNOWN"))?,
    );
    if creation(handle.0)? != parent.created || image(handle.0)? != parent.image {
        return Err(error("INSTALL_PARENT_MISMATCH"));
    }
    if unsafe { WaitForSingleObject(handle.0, 0) } != WAIT_TIMEOUT {
        return Err(error("INSTALL_PARENT_UNKNOWN"));
    }
    Ok(handle)
}
fn reserve_attempt(plan: &InstallPlan) -> Result<()> {
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .share_mode(FILE_SHARE_READ.0)
        .open(plan.work_directory.join("installation-started.json"))
        .map_err(|_| error("INSTALL_ATTEMPT_EXISTS"))?;
    send(
        &mut file,
        &serde_json::json!({"schema":"BC-WINDOWS-INSTALL-STARTED-1","preparationId":plan.preparation_id,
        "jobId":plan.job_id,"operationId":plan.operation_id,"evidenceHash":plan.evidence_hash}),
    )?;
    file.sync_all().map_err(|_| error("INSTALL_JOURNAL_FAILED"))
}

// All path components stay held while checking/copying. No write/delete sharing,
// reparse points or multi-link files; input is a drive-absolute long spelling.
pub(crate) struct LockedPath {
    file: File,
    _parents: Vec<File>,
}
fn lock(path: &Path, directory: bool) -> Result<LockedPath> {
    let spelling = path.to_str().ok_or(error("INSTALL_PATH_UNSAFE"))?;
    if spelling.len() < 4
        || !spelling.as_bytes()[0].is_ascii_alphabetic()
        || &spelling.as_bytes()[1..3] != b":\\"
        || spelling.contains('/')
        || spelling.contains('"')
        || spelling.chars().any(char::is_control)
    {
        return Err(error("INSTALL_PATH_UNSAFE"));
    }
    let mut built = PathBuf::new();
    let mut held = Vec::new();
    let components: Vec<_> = path.components().collect();
    for (index, component) in components.iter().enumerate() {
        match component {
            Component::Prefix(_) | Component::RootDir => {
                built.push(component.as_os_str());
                if !built.has_root() {
                    continue;
                }
            }
            Component::Normal(part) => {
                if !relative(part.to_str().ok_or(error("INSTALL_PATH_UNSAFE"))?) {
                    return Err(error("INSTALL_PATH_UNSAFE"));
                }
                built.push(part);
            }
            _ => return Err(error("INSTALL_PATH_UNSAFE")),
        }
        let last = index + 1 == components.len();
        let dir = !last || directory;
        let file = OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ.0)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS.0 | FILE_FLAG_OPEN_REPARSE_POINT.0)
            .open(&built)
            .map_err(|_| error("INSTALL_FILE_UNAVAILABLE"))?;
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }
            .map_err(|_| error("INSTALL_FILE_UNAVAILABLE"))?;
        if info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0
            || (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY.0 != 0) != dir
            || (!dir && info.nNumberOfLinks != 1)
        {
            return Err(error("INSTALL_PATH_UNSAFE"));
        }
        let mut resolved = vec![0u16; 32768];
        let length = unsafe {
            GetFinalPathNameByHandleW(
                HANDLE(file.as_raw_handle()),
                &mut resolved,
                windows::Win32::Storage::FileSystem::GETFINALPATHNAMEBYHANDLE_FLAGS(
                    FILE_NAME_NORMALIZED.0 | VOLUME_NAME_DOS.0,
                ),
            )
        } as usize;
        if length == 0 || length >= resolved.len() {
            return Err(error("INSTALL_PATH_UNSAFE"));
        }
        let resolved =
            String::from_utf16(&resolved[..length]).map_err(|_| error("INSTALL_PATH_UNSAFE"))?;
        if resolved
            .strip_prefix(r"\\?\")
            .unwrap_or(&resolved)
            .to_lowercase()
            != built.to_string_lossy().to_lowercase()
        {
            return Err(error("INSTALL_PATH_UNSAFE"));
        }
        held.push(file);
    }
    let file = held.pop().ok_or(error("INSTALL_PATH_UNSAFE"))?;
    Ok(LockedPath {
        file,
        _parents: held,
    })
}
fn file_hash(file: &mut File, bytes: u64, expected: &str) -> Result<()> {
    let mut hash = Sha256::new();
    let mut count = 0u64;
    let mut buffer = [0u8; 65536];
    loop {
        let n = file
            .read(&mut buffer)
            .map_err(|_| error("INSTALL_FILE_UNAVAILABLE"))?;
        if n == 0 {
            break;
        }
        count = count
            .checked_add(n as u64)
            .ok_or(error("INSTALL_FILE_MISMATCH"))?;
        if count > bytes {
            return Err(error("INSTALL_FILE_MISMATCH"));
        }
        hash.update(&buffer[..n]);
    }
    if count != bytes || format!("{:x}", hash.finalize()) != expected {
        return Err(error("INSTALL_FILE_MISMATCH"));
    }
    Ok(())
}
fn registry_value(identifier: &str, name: &str) -> Result<String> {
    if identifier != "kr.co.bodyconditioner.charting.demo" {
        return Err(error("INSTALL_PRODUCT_INVALID"));
    }
    let key: Vec<u16> =
        "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\바디컨디셔너 차팅 데모\0"
            .encode_utf16()
            .collect();
    let value: Vec<u16> = format!("{name}\0").encode_utf16().collect();
    let mut buffer = vec![0u16; 32768];
    let mut bytes = (buffer.len() * 2) as u32;
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            PCWSTR(key.as_ptr()),
            PCWSTR(value.as_ptr()),
            RRF_RT_REG_SZ | RRF_SUBKEY_WOW6464KEY,
            None,
            Some(buffer.as_mut_ptr().cast()),
            Some(&mut bytes),
        )
    };
    if status.0 != 0 || bytes < 4 || bytes as usize > buffer.len() * 2 || bytes % 2 != 0 {
        return Err(error("INSTALL_REGISTRATION_REQUIRED"));
    }
    let length = bytes as usize / 2;
    if buffer[length - 1] != 0 || buffer[..length - 1].contains(&0) {
        return Err(error("INSTALL_REGISTRATION_REQUIRED"));
    }
    String::from_utf16(&buffer[..length - 1]).map_err(|_| error("INSTALL_REGISTRATION_REQUIRED"))
}
fn registry_location(identifier: &str) -> Result<PathBuf> {
    if registry_value(identifier, "MainBinaryName")? != "bodyconditioner-charting-demo.exe" {
        return Err(error("INSTALL_REGISTRATION_MISMATCH"));
    }
    let value = registry_value(identifier, "InstallLocation")?;
    let value = value
        .strip_prefix('"')
        .and_then(|v| v.strip_suffix('"'))
        .filter(|v| !v.is_empty() && !v.contains('"'))
        .ok_or(error("INSTALL_REGISTRATION_REQUIRED"))?;
    Ok(PathBuf::from(value))
}
fn installed_root(
    parent: &ParentIdentity,
    plan: &InstallPlan,
    identifier: &str,
) -> Result<PathBuf> {
    let root = registry_location(identifier)?;
    if parent.image.parent() != Some(root.as_path())
        || root == plan.work_directory
        || plan.work_directory.starts_with(&root)
    {
        return Err(error("INSTALL_REGISTRATION_MISMATCH"));
    }
    let executable = parent
        .image
        .file_name()
        .and_then(|v| v.to_str())
        .ok_or(error("INSTALL_REGISTRATION_MISMATCH"))?;
    if executable != "bodyconditioner-charting-demo.exe" {
        return Err(error("INSTALL_REGISTRATION_MISMATCH"));
    }
    if !plan.installed_files.iter().any(|f| f.path == executable) {
        return Err(error("INSTALL_EXECUTABLE_MISSING"));
    }
    let _ = lock(&root, true)?;
    let _ = lock(&parent.image, false)?;
    Ok(root)
}

pub(crate) enum Input {
    Line(Vec<u8>),
    Lost,
}
pub(crate) fn lines<R: Read + Send + 'static>(reader: R, limit: usize) -> Receiver<Input> {
    let (send, receive) = mpsc::sync_channel(4);
    thread::spawn(move || {
        let mut reader = BufReader::new(reader);
        loop {
            let mut line = Vec::new();
            let mut byte = [0];
            loop {
                match reader.read(&mut byte) {
                    Ok(1) if byte[0] == b'\n' => break,
                    Ok(1) if line.len() < limit => line.push(byte[0]),
                    _ => {
                        let _ = send.send(Input::Lost);
                        return;
                    }
                }
            }
            if send.send(Input::Line(line)).is_err() {
                return;
            }
        }
    });
    receive
}
pub(crate) fn send<T: Serialize>(writer: &mut impl Write, value: &T) -> Result<()> {
    let line = serde_json::to_vec(value).map_err(|_| error("INSTALL_IPC_INVALID"))?;
    if line.len() > MAX_PLAN {
        return Err(error("INSTALL_IPC_INVALID"));
    }
    writer
        .write_all(&line)
        .and_then(|_| writer.write_all(b"\n"))
        .and_then(|_| writer.flush())
        .map_err(|_| error("INSTALL_IPC_LOST"))
}
fn signal(nonce: &str, kind: &str) -> Signal {
    Signal {
        schema: IPC.into(),
        nonce: nonce.into(),
        kind: kind.into(),
    }
}
fn parse_signal(data: &[u8], nonce: &str, kind: &str) -> Result<()> {
    let s: Signal = serde_json::from_slice(data).map_err(|_| error("INSTALL_IPC_INVALID"))?;
    if s.schema != IPC || s.nonce != nonce || s.kind != kind {
        return Err(error("INSTALL_IPC_INVALID"));
    }
    Ok(())
}
fn receive_signal(receiver: &Receiver<Input>, nonce: &str, kind: &str) -> Result<()> {
    match receiver.recv_timeout(PARENT_TIMEOUT) {
        Ok(Input::Line(line)) => parse_signal(&line, nonce, kind),
        _ => Err(error("INSTALL_IPC_LOST")),
    }
}
pub(crate) struct PendingInstall {
    child: Option<Child>,
    input: Option<ChildStdin>,
    output: Receiver<Input>,
    nonce: String,
    committed: bool,
}
impl PendingInstall {
    pub(crate) fn commit(&mut self, journal: &mut PrecommitJournal) -> Result<()> {
        if self.committed {
            return Err(error("INSTALL_COMMIT_REPLAY"));
        }
        // Durable uncertainty precedes even the first possible COMMIT byte.
        journal.commit_requested()?;
        send(
            self.input.as_mut().ok_or(error("INSTALL_IPC_LOST"))?,
            &signal(&self.nonce, "COMMIT"),
        )?;
        receive_signal(&self.output, &self.nonce, "ACK")?;
        self.committed = true;
        Ok(())
    }
    pub(crate) fn detach_until_exit(mut self) -> Result<()> {
        if !self.committed {
            return Err(error("INSTALL_NOT_COMMITTED"));
        }
        let mut child = self.child.take().ok_or(error("INSTALL_IPC_LOST"))?;
        let input = self.input.take();
        thread::spawn(move || {
            let _keepalive = input;
            let _ = child.wait();
        });
        Ok(())
    }
}
impl Drop for PendingInstall {
    fn drop(&mut self) {
        if let Some(mut input) = self.input.take() {
            let _ = send(&mut input, &signal(&self.nonce, "CANCEL"));
        }
        // Never kill the helper or any other process. EOF cancels while the parent lives.
    }
}
pub(crate) fn spawn(plan: InstallPlan, journal: &PrecommitJournal) -> Result<PendingInstall> {
    validate(&plan)?;
    if !journal.matches(&plan) {
        return Err(error("INSTALL_JOURNAL_FAILED"));
    }
    if plan.startup.is_none() {
        return Err(error("INSTALL_STARTUP_BINDING_REQUIRED"));
    }
    let source = image(unsafe { GetCurrentProcess() })?;
    let parent = ParentIdentity {
        pid: std::process::id(),
        created: creation(unsafe { GetCurrentProcess() })?,
        image: source.clone(),
    };
    let _root = installed_root(&parent, &plan, "kr.co.bodyconditioner.charting.demo")?;
    let _work = lock(&plan.work_directory, true)?;
    for name in ["installation-started.json", "bc-update-helper.exe"] {
        if plan
            .work_directory
            .join(name)
            .try_exists()
            .map_err(|_| error("INSTALL_FILE_UNAVAILABLE"))?
        {
            return Err(error("INSTALL_ATTEMPT_EXISTS"));
        }
    }
    let mut source_lock = lock(&source, false)?;
    let destination = plan.work_directory.join("bc-update-helper.exe");
    let mut copy = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&destination)
        .map_err(|_| error("INSTALL_HELPER_COPY_FAILED"))?;
    let mut hash = Sha256::new();
    let mut bytes = 0u64;
    let mut buffer = [0u8; 65536];
    loop {
        let n = source_lock
            .file
            .read(&mut buffer)
            .map_err(|_| error("INSTALL_HELPER_COPY_FAILED"))?;
        if n == 0 {
            break;
        }
        copy.write_all(&buffer[..n])
            .map_err(|_| error("INSTALL_HELPER_COPY_FAILED"))?;
        hash.update(&buffer[..n]);
        bytes += n as u64;
    }
    copy.sync_all()
        .map_err(|_| error("INSTALL_HELPER_COPY_FAILED"))?;
    drop(copy);
    let mut helper_lock = lock(&destination, false)?;
    file_hash(
        &mut helper_lock.file,
        bytes,
        &format!("{:x}", hash.finalize()),
    )?;
    let mut random = [0u8; 32];
    getrandom::fill(&mut random).map_err(|_| error("INSTALL_RANDOM_UNAVAILABLE"))?;
    let nonce = random
        .iter()
        .map(|v| format!("{v:02x}"))
        .collect::<String>();
    let envelope = Envelope {
        schema: IPC.into(),
        nonce: nonce.clone(),
        parent,
        plan,
    };
    let mut child = Command::new(&destination)
        .arg(FLAG)
        .creation_flags(0x08000000)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| error("INSTALL_HELPER_START_FAILED"))?;
    let input = child.stdin.take().ok_or(error("INSTALL_IPC_LOST"))?;
    let output = lines(child.stdout.take().ok_or(error("INSTALL_IPC_LOST"))?, 512);
    let mut pending = PendingInstall {
        child: Some(child),
        input: Some(input),
        output,
        nonce,
        committed: false,
    };
    send(pending.input.as_mut().unwrap(), &envelope)?;
    receive_signal(&pending.output, &pending.nonce, "READY")?;
    Ok(pending)
}

struct Journal<'a> {
    plan: &'a InstallPlan,
    file: File,
}
impl<'a> Journal<'a> {
    fn create(plan: &'a InstallPlan) -> Result<Self> {
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .share_mode(FILE_SHARE_READ.0)
            .open(plan.work_directory.join("installation-result.json"))
            .map_err(|_| error("INSTALL_JOURNAL_FAILED"))?;
        Ok(Self { plan, file })
    }
    fn receive(plan: &'a InstallPlan) -> Result<Self> {
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .share_mode(FILE_SHARE_READ.0)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
            .open(plan.work_directory.join("installation-result.json"))
            .map_err(|_| error("INSTALL_JOURNAL_FAILED"))?;
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }
            .map_err(|_| error("INSTALL_JOURNAL_FAILED"))?;
        if info.dwFileAttributes & (FILE_ATTRIBUTE_REPARSE_POINT.0 | FILE_ATTRIBUTE_DIRECTORY.0)
            != 0
            || info.nNumberOfLinks != 1
        {
            return Err(error("INSTALL_JOURNAL_FAILED"));
        }
        let mut journal = Self { plan, file };
        let mut data = Vec::new();
        (&mut journal.file)
            .take(16385)
            .read_to_end(&mut data)
            .map_err(|_| error("INSTALL_JOURNAL_FAILED"))?;
        let value: serde_json::Value =
            serde_json::from_slice(&data).map_err(|_| error("INSTALL_JOURNAL_FAILED"))?;
        let expected = result_value(
            plan,
            "unknown",
            "INSTALL_COMMIT_REQUESTED",
            value["updatedAt"].clone(),
        );
        if data.len() > 16384
            || value != expected
            || value["updatedAt"]
                .as_str()
                .and_then(|v| chrono::DateTime::parse_from_rfc3339(v).ok())
                .is_none()
        {
            return Err(error("INSTALL_JOURNAL_FAILED"));
        }
        Ok(journal)
    }
    fn record(&mut self, state: &str, code: &str) -> Result<()> {
        write_result(self.plan, &mut self.file, state, code)
    }
}
fn result_value(
    plan: &InstallPlan,
    state: &str,
    code: &str,
    updated_at: serde_json::Value,
) -> serde_json::Value {
    serde_json::json!({"schema":"BC-WINDOWS-INSTALL-RESULT-1", "preparationId":plan.preparation_id,
        "jobId":plan.job_id,"operationId":plan.operation_id,"evidenceHash":plan.evidence_hash,"version":plan.version,
        "state":state,"code":code,"updatedAt":updated_at})
}
fn write_result(plan: &InstallPlan, file: &mut File, state: &str, code: &str) -> Result<()> {
    let value = result_value(
        plan,
        state,
        code,
        serde_json::json!(chrono::Utc::now().to_rfc3339()),
    );
    let mut data = serde_json::to_vec(&value).map_err(|_| error("INSTALL_JOURNAL_FAILED"))?;
    data.push(b'\n');
    // One exclusively created handle owns the result throughout this attempt.
    // Concurrent readers may see an incomplete write and must report pending/unknown.
    file.seek(SeekFrom::Start(0))
        .and_then(|_| file.write_all(&data))
        .and_then(|_| file.set_len(data.len() as u64))
        .and_then(|_| file.sync_all())
        .map_err(|_| error("INSTALL_JOURNAL_FAILED"))
}
// The host owns this writer before COMMIT. Once uncertainty is persisted it
// closes the writer, allowing only the authenticated helper to receive custody.
#[derive(PartialEq, Eq)]
enum JournalPhase {
    Preparing,
    NotStarted,
    CommitRequested,
}
pub(crate) struct PrecommitJournal {
    plan: InstallPlan,
    file: Option<File>,
    _work: LockedPath,
    phase: JournalPhase,
}
impl PrecommitJournal {
    pub(crate) fn create(plan: &InstallPlan) -> Result<Self> {
        validate(plan)?;
        let work = lock(&plan.work_directory, true)?;
        for name in ["installation-started.json", "bc-update-helper.exe"] {
            if plan
                .work_directory
                .join(name)
                .try_exists()
                .map_err(|_| error("INSTALL_FILE_UNAVAILABLE"))?
            {
                return Err(error("INSTALL_ATTEMPT_EXISTS"));
            }
        }
        let mut journal = Journal::create(plan)?;
        journal.record("preparing", "INSTALL_PRECOMMIT")?;
        Ok(Self {
            plan: plan.clone(),
            file: Some(journal.file),
            _work: work,
            phase: JournalPhase::Preparing,
        })
    }
    fn matches(&self, plan: &InstallPlan) -> bool {
        self.phase == JournalPhase::Preparing
            && self.file.is_some()
            && matches!((serde_json::to_value(&self.plan),serde_json::to_value(plan)), (Ok(own),Ok(requested)) if own==requested)
    }
    pub(crate) fn not_started(&mut self) -> Result<()> {
        if self.phase != JournalPhase::Preparing {
            return Err(error("INSTALL_COMMIT_REPLAY"));
        }
        self.phase = JournalPhase::NotStarted;
        write_result(
            &self.plan,
            self.file.as_mut().ok_or(error("INSTALL_JOURNAL_FAILED"))?,
            "not_started",
            "INSTALL_PRECOMMIT_FAILED",
        )
    }
    fn commit_requested(&mut self) -> Result<()> {
        if self.phase != JournalPhase::Preparing {
            return Err(error("INSTALL_COMMIT_REPLAY"));
        }
        self.phase = JournalPhase::CommitRequested;
        write_result(
            &self.plan,
            self.file.as_mut().ok_or(error("INSTALL_JOURNAL_FAILED"))?,
            "unknown",
            "INSTALL_COMMIT_REQUESTED",
        )?;
        drop(self.file.take());
        Ok(())
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ParentState {
    Alive,
    Exited,
    Unknown,
}
fn observed_parent(parent: &Handle) -> ParentState {
    match unsafe { WaitForSingleObject(parent.0, 0) } {
        WAIT_OBJECT_0 => {
            let mut code = 0;
            if unsafe { GetExitCodeProcess(parent.0, &mut code) }.is_err() {
                ParentState::Unknown
            } else {
                normal_exit(code)
            }
        }
        WAIT_TIMEOUT => ParentState::Alive,
        _ => ParentState::Unknown,
    }
}
fn normal_exit(code: u32) -> ParentState {
    if code == 0 {
        ParentState::Exited
    } else {
        ParentState::Unknown
    }
}
fn wait_parent(
    receiver: &Receiver<Input>,
    nonce: &str,
    mut observe: impl FnMut() -> ParentState,
    timeout: Duration,
) -> Result<()> {
    let start = Instant::now();
    loop {
        // CANCEL always wins over a coincident exit; EOF is accepted only after observed exit.
        let event = receiver.recv_timeout(Duration::from_millis(20));
        match event {
            Ok(Input::Line(line)) => {
                parse_signal(&line, nonce, "CANCEL")?;
                return Err(error("INSTALL_CANCELLED"));
            }
            Ok(Input::Lost) | Err(RecvTimeoutError::Disconnected) => {
                return if observe() == ParentState::Exited {
                    Ok(())
                } else {
                    Err(error("INSTALL_IPC_LOST"))
                };
            }
            Err(RecvTimeoutError::Timeout) => (),
        }
        match observe() {
            ParentState::Exited => return Ok(()),
            ParentState::Unknown => return Err(error("INSTALL_PARENT_UNKNOWN")),
            ParentState::Alive => (),
        }
        if start.elapsed() >= timeout {
            return Err(error("INSTALL_PARENT_TIMEOUT"));
        }
    }
}
pub(crate) fn verify_installed(root: &Path, files: &[InstalledFile]) -> Result<Vec<LockedPath>> {
    let mut held = Vec::new();
    for expected in files {
        let mut file = lock(&root.join(expected.path.replace('/', "\\")), false)?;
        file_hash(&mut file.file, expected.bytes, &expected.sha256)?;
        held.push(file);
    }
    Ok(held)
}
fn finish<V>(
    installer_status: bool,
    verify: impl FnOnce() -> Result<V>,
    restart: impl FnOnce() -> Result<()>,
    mut record: impl FnMut(&str, &str) -> Result<()>,
) -> Result<()> {
    if !installer_status {
        record("failed", "INSTALLER_NONZERO")?;
        return Err(error("INSTALLER_NONZERO"));
    }
    let held = match verify() {
        Ok(held) => held,
        Err(e) => {
            record("failed", e.0)?;
            return Err(e);
        }
    };
    record("installed_verified", "INSTALLED_FILES_VERIFIED")?;
    if let Err(e) = restart() {
        record("failed", e.0)?;
        return Err(e);
    }
    record("restart_requested", "RESTART_REQUESTED")?;
    drop(held);
    Ok(())
}
fn run(identifier: &str) -> Result<()> {
    let receiver = lines(std::io::stdin(), MAX_PLAN);
    let envelope: Envelope = match receiver.recv_timeout(PARENT_TIMEOUT) {
        Ok(Input::Line(line)) => {
            serde_json::from_slice(&line).map_err(|_| error("INSTALL_IPC_INVALID"))?
        }
        _ => return Err(error("INSTALL_IPC_LOST")),
    };
    if envelope.schema != IPC || !digest(&envelope.nonce) {
        return Err(error("INSTALL_IPC_INVALID"));
    }
    validate(&envelope.plan)?;
    let plan = &envelope.plan;
    let parent = parent_handle(&envelope.parent)?;
    let current = std::env::current_exe().map_err(|_| error("INSTALL_PATH_UNSAFE"))?;
    if current != plan.work_directory.join("bc-update-helper.exe") {
        return Err(error("INSTALL_HELPER_MISMATCH"));
    }
    let _work = lock(&plan.work_directory, true)?;
    let root = installed_root(&envelope.parent, plan, identifier)?;
    let _install_directory = lock(&root, true)?;
    let trust = WindowsInstallerTrustGuard::acquire(
        &plan.installer_path,
        plan.expected_bytes,
        &plan.expected_sha256,
        &plan.expected_signer_sha256,
    )
    .map_err(|e| error(e.code()))?;
    let mut output = std::io::stdout();
    send(&mut output, &signal(&envelope.nonce, "READY"))?;
    receive_signal(&receiver, &envelope.nonce, "COMMIT")?;
    reserve_attempt(plan)?;
    let mut journal = Journal::receive(plan)?;
    journal.record("parent_wait", "COMMITTED")?;
    send(&mut output, &signal(&envelope.nonce, "ACK"))?;
    if let Err(e) = wait_parent(
        &receiver,
        &envelope.nonce,
        || observed_parent(&parent),
        PARENT_TIMEOUT,
    ) {
        journal.record("failed", e.0)?;
        return Err(e);
    }
    // Registration is rechecked after the exact parent terminates; no inference from a missing PID.
    let observed_root = match registry_location(identifier) {
        Ok(root) => root,
        Err(e) => {
            journal.record("failed", e.0)?;
            return Err(e);
        }
    };
    if observed_root != root {
        journal.record("failed", "INSTALL_REGISTRATION_MISMATCH")?;
        return Err(error("INSTALL_REGISTRATION_MISMATCH"));
    }
    let installer = match trust.held_path() {
        Ok(path) => path,
        Err(e) => {
            journal.record("failed", e.code())?;
            return Err(error(e.code()));
        }
    };
    journal.record("installing", "INSTALLER_STARTING")?;
    let status = Command::new(installer)
        .args(["/P", "/UPDATE", "/BC-CONTROLLED-UPDATE-v1"])
        .raw_arg(format!(
            "/D={}",
            root.to_str().ok_or(error("INSTALL_PATH_UNSAFE"))?
        ))
        .current_dir(&root)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    let successful = match status {
        Ok(status) => status.success(),
        Err(_) => {
            journal.record("unknown", "INSTALLER_START_UNKNOWN")?;
            return Err(error("INSTALLER_START_UNKNOWN"));
        }
    };
    if !successful {
        journal.record("failed", "INSTALLER_NONZERO")?;
        return Err(error("INSTALLER_NONZERO"));
    }
    let held = match verify_installed(&root, &plan.installed_files) {
        Ok(held) => held,
        Err(e) => {
            journal.record("failed", e.0)?;
            return Err(e);
        }
    };
    journal.record("installed_verified", "INSTALLED_FILES_VERIFIED")?;
    let restart = crate::windows_install_startup::restart(plan, &envelope.parent.image, &root);
    let mut restart = match restart {
        Ok(restart) => restart,
        Err(e) => {
            journal.record("failed", e.0)?;
            return Err(e);
        }
    };
    // Persist process creation before allowing any startup acknowledgement.
    journal.record("restart_requested", "RESTART_REQUESTED")?;
    match restart.observe() {
        Ok(()) => journal.record("startup_verified", "INSTALL_STARTUP_VERIFIED")?,
        Err(e) => journal.record("restart_requested", e.0)?,
    }
    drop(held);
    Ok(())
}
pub(crate) fn maybe_run(identifier: &str) -> Option<i32> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    if !args.iter().any(|a| a == FLAG) {
        return None;
    }
    Some(
        if args.len() == 1 && args[0] == FLAG && run(identifier).is_ok() {
            0
        } else {
            1
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture(root: PathBuf) -> InstallPlan {
        InstallPlan {
            preparation_id: "a".repeat(64),
            job_id: "b".repeat(64),
            operation_id: "install-test:1".into(),
            evidence_hash: "c".repeat(64),
            work_directory: root.join(format!("installation-{}", "a".repeat(64))),
            installer_path: root.join(format!("{}.exe", "b".repeat(64))),
            expected_bytes: 3,
            expected_sha256: format!("{:x}", Sha256::digest(b"abc")),
            expected_signer_sha256: "d".repeat(64),
            installed_files: vec![InstalledFile {
                path: "app.exe".into(),
                bytes: 3,
                sha256: format!("{:x}", Sha256::digest(b"abc")),
            }],
            version: "0.3.1".into(),
            controlled_update_protocol: PROTOCOL.into(),
            startup: None,
        }
    }
    struct Temp {
        root: PathBuf,
        parent: PathBuf,
    }
    impl Temp {
        fn new() -> Self {
            static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
            let parent = std::env::temp_dir().canonicalize().unwrap();
            let parent = PathBuf::from(
                parent
                    .to_string_lossy()
                    .strip_prefix(r"\\?\")
                    .unwrap_or(&parent.to_string_lossy()),
            );
            let root = parent.join(format!(
                "bc-install-helper-test-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
            ));
            std::fs::create_dir(&root).unwrap();
            Self { root, parent }
        }
    }
    impl Drop for Temp {
        fn drop(&mut self) {
            if let Ok(resolved) = self.root.canonicalize() {
                let resolved = PathBuf::from(
                    resolved
                        .to_string_lossy()
                        .strip_prefix(r"\\?\")
                        .unwrap_or(&resolved.to_string_lossy()),
                );
                assert_eq!(resolved.parent(), Some(self.parent.as_path()));
                assert!(resolved
                    .file_name()
                    .unwrap()
                    .to_string_lossy()
                    .starts_with(&format!("bc-install-helper-test-{}-", std::process::id())));
                std::fs::remove_dir_all(resolved).unwrap();
            }
        }
    }
    #[test]
    fn nonce_and_schema_are_exact() {
        let nonce = "a".repeat(64);
        assert!(parse_signal(
            &serde_json::to_vec(&signal(&nonce, "COMMIT")).unwrap(),
            &nonce,
            "COMMIT"
        )
        .is_ok());
        assert!(parse_signal(
            &serde_json::to_vec(&signal(&nonce, "COMMIT")).unwrap(),
            &"b".repeat(64),
            "COMMIT"
        )
        .is_err());
        assert!(parse_signal(
            br#"{"schema":"bad","nonce":"x","kind":"COMMIT"}"#,
            &nonce,
            "COMMIT"
        )
        .is_err());
    }
    #[test]
    fn parent_wait_never_treats_loss_or_timeout_as_exit() {
        let (tx, rx) = mpsc::channel();
        tx.send(Input::Lost).unwrap();
        assert_eq!(
            wait_parent(&rx, "x", || ParentState::Alive, Duration::ZERO)
                .unwrap_err()
                .0,
            "INSTALL_IPC_LOST"
        );
        let (_tx, rx) = mpsc::channel();
        assert_eq!(
            wait_parent(&rx, "x", || ParentState::Alive, Duration::ZERO)
                .unwrap_err()
                .0,
            "INSTALL_PARENT_TIMEOUT"
        );
        assert_eq!(
            wait_parent(&rx, "x", || ParentState::Unknown, Duration::ZERO)
                .unwrap_err()
                .0,
            "INSTALL_PARENT_UNKNOWN"
        );
        let (tx, rx) = mpsc::channel();
        tx.send(Input::Lost).unwrap();
        assert!(wait_parent(&rx, "x", || ParentState::Exited, Duration::ZERO).is_ok());
    }
    #[test]
    fn cancel_wins_even_when_parent_exited() {
        let (tx, rx) = mpsc::channel();
        tx.send(Input::Line(
            serde_json::to_vec(&signal("x", "CANCEL")).unwrap(),
        ))
        .unwrap();
        assert_eq!(
            wait_parent(&rx, "x", || ParentState::Exited, Duration::ZERO)
                .unwrap_err()
                .0,
            "INSTALL_CANCELLED"
        );
    }
    #[test]
    fn unsafe_inventory_is_rejected() {
        for name in [
            "../x",
            "C:/x",
            "a\\b",
            "a/CON.txt",
            "a/x.",
            "a/x ",
            "a//b",
            "a/COM¹",
        ] {
            assert!(!relative(name), "{name}");
        }
        assert!(relative("paired-hub/scripts/start.mjs"));
    }
    #[test]
    fn protocol_paths_and_case_collisions_are_rejected() {
        let mut plan = fixture(PathBuf::from(r"C:\private\transfers"));
        assert!(validate(&plan).is_ok());
        plan.installed_files.push(InstalledFile {
            path: "APP.EXE".into(),
            bytes: 3,
            sha256: "0".repeat(64),
        });
        assert!(validate(&plan).is_err());
        plan.installed_files.pop();
        plan.controlled_update_protocol.clear();
        assert!(validate(&plan).is_err());
        plan.controlled_update_protocol = PROTOCOL.into();
        plan.installer_path = PathBuf::from(r"C:\other\a.exe");
        assert!(validate(&plan).is_err());
    }
    #[test]
    fn exact_parent_creation_and_image_required() {
        assert_eq!(normal_exit(0), ParentState::Exited);
        for code in [1, 259, 0xc0000005] {
            assert_eq!(normal_exit(code), ParentState::Unknown);
        }
        let pid = actual_parent().unwrap();
        let h = Handle(
            unsafe {
                OpenProcess(
                    PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
                    false,
                    pid,
                )
            }
            .unwrap(),
        );
        let mut identity = ParentIdentity {
            pid,
            created: creation(h.0).unwrap(),
            image: image(h.0).unwrap(),
        };
        assert!(parent_handle(&identity).is_ok());
        identity.created += 1;
        assert!(matches!(
            parent_handle(&identity),
            Err(InstallHelperError("INSTALL_PARENT_MISMATCH"))
        ));
        identity.created -= 1;
        identity.image = PathBuf::from(r"C:\not-the-parent.exe");
        assert!(matches!(
            parent_handle(&identity),
            Err(InstallHelperError("INSTALL_PARENT_MISMATCH"))
        ));
        identity.pid = std::process::id();
        assert!(matches!(
            parent_handle(&identity),
            Err(InstallHelperError("INSTALL_PARENT_MISMATCH"))
        ));
    }
    #[test]
    fn final_outcomes_never_restart_after_failed_evidence_or_record() {
        use std::cell::Cell;
        let restarted = Cell::new(false);
        let recorded = std::cell::RefCell::new(Vec::new());
        let verify = || Ok(());
        let restart = || {
            restarted.set(true);
            Ok(())
        };
        assert_eq!(
            finish(false, verify, restart, |s, c| {
                recorded.borrow_mut().push((s.to_owned(), c.to_owned()));
                Ok(())
            })
            .unwrap_err()
            .0,
            "INSTALLER_NONZERO"
        );
        assert!(!restarted.get());
        assert_eq!(
            finish(
                true,
                || Err::<(), _>(error("INSTALL_FILE_MISMATCH")),
                restart,
                |_, _| Ok(())
            )
            .unwrap_err()
            .0,
            "INSTALL_FILE_MISMATCH"
        );
        assert!(!restarted.get());
        assert_eq!(
            finish(true, verify, restart, |_, _| Err(error(
                "INSTALL_JOURNAL_FAILED"
            )))
            .unwrap_err()
            .0,
            "INSTALL_JOURNAL_FAILED"
        );
        assert!(!restarted.get());
        assert_eq!(
            finish(
                true,
                verify,
                || Err(error("INSTALL_RESTART_FAILED")),
                |_, _| Ok(())
            )
            .unwrap_err()
            .0,
            "INSTALL_RESTART_FAILED"
        );
        recorded.borrow_mut().clear();
        finish(true, verify, restart, |s, c| {
            recorded.borrow_mut().push((s.to_owned(), c.to_owned()));
            Ok(())
        })
        .unwrap();
        assert!(restarted.get());
        assert_eq!(recorded.borrow().last().unwrap().0, "restart_requested");
    }
    #[test]
    fn attempt_replay_file_mismatch_and_result_protection() {
        let temp = Temp::new();
        let plan = fixture(temp.root.clone());
        std::fs::create_dir(&plan.work_directory).unwrap();
        reserve_attempt(&plan).unwrap();
        assert_eq!(
            reserve_attempt(&plan).unwrap_err().0,
            "INSTALL_ATTEMPT_EXISTS"
        );
        let mut journal = Journal::create(&plan).unwrap();
        journal.record("parent_wait", "COMMITTED").unwrap();
        assert!(Journal::create(&plan).is_err());
        assert!(OpenOptions::new()
            .write(true)
            .open(plan.work_directory.join("installation-result.json"))
            .is_err());
        let app = temp.root.join("app.exe");
        std::fs::write(&app, b"abc").unwrap();
        let held = verify_installed(&temp.root, &plan.installed_files).unwrap();
        assert!(OpenOptions::new().write(true).open(&app).is_err());
        drop(held);
        std::fs::write(&app, b"abd").unwrap();
        assert!(verify_installed(&temp.root, &plan.installed_files).is_err());
        drop(journal);
    }
    #[test]
    fn precommit_failure_is_durable_but_commit_handoff_or_ack_loss_never_becomes_not_started() {
        let temp = Temp::new();
        let plan = fixture(temp.root.clone());
        std::fs::create_dir(&plan.work_directory).unwrap();
        let mut parent = PrecommitJournal::create(&plan).unwrap();
        let path = plan.work_directory.join("installation-result.json");
        let read =
            || serde_json::from_slice::<serde_json::Value>(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(read()["state"], "preparing");
        assert!(parent.matches(&plan));
        assert!(
            Journal::receive(&plan).is_err(),
            "helper cannot steal the host's live writer"
        );
        parent.not_started().unwrap();
        assert_eq!(read()["state"], "not_started");
        assert_eq!(read()["code"], "INSTALL_PRECOMMIT_FAILED");
        assert!(parent.commit_requested().is_err());
        drop(parent);
        assert_eq!(read()["state"], "not_started");
        assert!(PrecommitJournal::create(&plan).is_err());

        let next = Temp::new();
        let plan = fixture(next.root.clone());
        std::fs::create_dir(&plan.work_directory).unwrap();
        let mut parent = PrecommitJournal::create(&plan).unwrap();
        parent.commit_requested().unwrap();
        assert!(parent.not_started().is_err());
        assert!(parent.commit_requested().is_err());
        let path = plan.work_directory.join("installation-result.json");
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&std::fs::read(&path).unwrap()).unwrap()
                ["state"],
            "unknown"
        );
        let mut helper = Journal::receive(&plan).unwrap();
        reserve_attempt(&plan).unwrap();
        helper.record("parent_wait", "COMMITTED").unwrap();
        // Lost ACK cannot authorize the host to overwrite the helper's record.
        assert!(parent.not_started().is_err());
        assert!(Journal::receive(&plan).is_err());
        let (tx, rx) = mpsc::channel();
        tx.send(Input::Lost).unwrap();
        let failure = wait_parent(&rx, "nonce", || ParentState::Alive, Duration::ZERO).unwrap_err();
        helper.record("failed", failure.0).unwrap();
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&std::fs::read(&path).unwrap()).unwrap()
                ["code"],
            "INSTALL_IPC_LOST"
        );
        drop(helper);
        drop(parent);
    }
    #[test]
    fn journal_write_failure_blocks_commit_and_never_claims_a_saved_result() {
        let temp = Temp::new();
        let plan = fixture(temp.root.clone());
        std::fs::create_dir(&plan.work_directory).unwrap();
        let mut parent = PrecommitJournal::create(&plan).unwrap();
        drop(parent.file.take());
        parent.file =
            Some(File::open(plan.work_directory.join("installation-result.json")).unwrap());
        assert_eq!(
            parent.commit_requested().unwrap_err().0,
            "INSTALL_JOURNAL_FAILED"
        );
        assert!(parent.not_started().is_err());
        assert!(Journal::receive(&plan).is_err());
        let mut malformed = plan.clone();
        malformed.evidence_hash = "f".repeat(64);
        assert!(!parent.matches(&malformed));
    }
}
