//! Internal Windows installer verification. No renderer command, trust-store
//! change, catalog fallback, unsigned exception or process launch is exposed.
#![allow(dead_code)]

use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::mem::size_of;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle};
use std::path::{Component, Path, PathBuf, Prefix};
use windows::core::{BOOL, GUID, PCSTR, PCWSTR};
use windows::Win32::Foundation::{FreeLibrary, HANDLE, HMODULE, HWND};
use windows::Win32::Globalization::{CompareStringOrdinal, CSTR_EQUAL};
use windows::Win32::Security::WinTrust::*;
use windows::Win32::Storage::FileSystem::*;
use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryExW, LOAD_LIBRARY_SEARCH_SYSTEM32};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum WindowsInstallerTrustError {
    InvalidInput, UnsafePath, FileUnavailable, FileChanged, HashMismatch,
    SignatureUnavailable, SignatureUntrusted, SignerMismatch,
}
impl WindowsInstallerTrustError {
    pub(crate) fn code(self) -> &'static str {
        match self {
            Self::InvalidInput => "WINDOWS_INSTALLER_INPUT_INVALID",
            Self::UnsafePath => "WINDOWS_INSTALLER_PATH_UNSAFE",
            Self::FileUnavailable => "WINDOWS_INSTALLER_FILE_UNAVAILABLE",
            Self::FileChanged => "WINDOWS_INSTALLER_FILE_CHANGED",
            Self::HashMismatch => "WINDOWS_INSTALLER_HASH_MISMATCH",
            Self::SignatureUnavailable => "WINDOWS_INSTALLER_SIGNATURE_UNAVAILABLE",
            Self::SignatureUntrusted => "WINDOWS_INSTALLER_SIGNATURE_UNTRUSTED",
            Self::SignerMismatch => "WINDOWS_INSTALLER_SIGNER_MISMATCH",
        }
    }
}
impl std::fmt::Display for WindowsInstallerTrustError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { f.write_str(self.code()) }
}
impl std::error::Error for WindowsInstallerTrustError {}
type Result<T> = std::result::Result<T, WindowsInstallerTrustError>;

fn digest_input(value: &str) -> Result<[u8; 32]> {
    if value.len() != 64 || !value.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c)) {
        return Err(WindowsInstallerTrustError::InvalidInput);
    }
    let mut bytes = [0; 32];
    for (i, pair) in value.as_bytes().chunks_exact(2).enumerate() {
        let digit = |v: u8| if v.is_ascii_digit() { v - b'0' } else { v - b'a' + 10 };
        bytes[i] = digit(pair[0]) * 16 + digit(pair[1]);
    }
    Ok(bytes)
}
fn wide(path: &Path) -> Result<Vec<u16>> {
    let mut text: Vec<u16> = path.as_os_str().encode_wide().collect();
    if text.is_empty() || text.contains(&0) || text.len() >= 32767 { return Err(WindowsInstallerTrustError::UnsafePath); }
    text.push(0); Ok(text)
}
fn checked_path(path: &Path) -> Result<PathBuf> {
    let text = path.to_str().ok_or(WindowsInstallerTrustError::UnsafePath)?;
    let plain = text.strip_prefix(r"\\?\").unwrap_or(text);
    if !path.is_absolute() || plain.len() < 4 || !plain.as_bytes()[0].is_ascii_alphabetic()
        || &plain.as_bytes()[1..3] != b":\\" || plain.contains('/') || plain.ends_with('\\') {
        return Err(WindowsInstallerTrustError::UnsafePath);
    }
    for component in path.components() {
        match component {
            Component::Prefix(prefix) if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)) => (),
            Component::RootDir => (),
            Component::Normal(name) => {
                let name = name.to_str().ok_or(WindowsInstallerTrustError::UnsafePath)?;
                let stem = name.split('.').next().unwrap_or("").to_ascii_uppercase();
                if name.is_empty() || name.trim() != name || name.ends_with('.') || name.chars().any(|c| c.is_control() || "<>:\"|?*".contains(c))
                    || ["CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$"].contains(&stem.as_str())
                    || ["COM", "LPT"].iter().any(|p| stem.strip_prefix(p).is_some_and(|v| matches!(v, "1"|"2"|"3"|"4"|"5"|"6"|"7"|"8"|"9"|"¹"|"²"|"³"))) {
                    return Err(WindowsInstallerTrustError::UnsafePath);
                }
            }
            _ => return Err(WindowsInstallerTrustError::UnsafePath),
        }
    }
    // Components normalise some aliases; keep the original spelling for the
    // handle's long-name comparison, which also rejects 8.3 and SUBST aliases.
    Ok(PathBuf::from(plain))
}
fn handle(file: &File) -> HANDLE { HANDLE(file.as_raw_handle()) }
fn information(file: &File) -> Result<BY_HANDLE_FILE_INFORMATION> {
    let mut value = BY_HANDLE_FILE_INFORMATION::default();
    unsafe { GetFileInformationByHandle(handle(file), &mut value) }.map_err(|_| WindowsInstallerTrustError::FileUnavailable)?;
    Ok(value)
}
fn open_locked(path: &Path, directory: bool) -> Result<File> {
    let name = wide(path)?;
    let access = if directory { FILE_READ_ATTRIBUTES.0 } else { FILE_GENERIC_READ.0 };
    let raw = unsafe { CreateFileW(PCWSTR(name.as_ptr()), access, FILE_SHARE_READ, None, OPEN_EXISTING,
        FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS, None) }.map_err(|_| WindowsInstallerTrustError::FileUnavailable)?;
    // File owns exactly the newly opened handle, including all error paths.
    let file = unsafe { File::from_raw_handle(raw.0) };
    let info = information(&file)?;
    if unsafe { GetFileType(raw) } != FILE_TYPE_DISK || info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0
        || (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY.0 != 0) != directory
        || !directory && info.nNumberOfLinks != 1 { return Err(WindowsInstallerTrustError::UnsafePath); }
    Ok(file)
}
fn final_path(file: &File, flags: GETFINALPATHNAMEBYHANDLE_FLAGS) -> Result<PathBuf> {
    let mut text = vec![0u16; 32768];
    let length = unsafe { GetFinalPathNameByHandleW(handle(file), &mut text, GETFINALPATHNAMEBYHANDLE_FLAGS(FILE_NAME_NORMALIZED.0 | flags.0)) } as usize;
    if length == 0 || length >= text.len() { return Err(WindowsInstallerTrustError::UnsafePath); }
    let value = String::from_utf16(&text[..length]).map_err(|_| WindowsInstallerTrustError::UnsafePath)?;
    Ok(PathBuf::from(value))
}
fn same_long_name(file: &File, expected: &Path) -> Result<()> {
    let actual = final_path(file, VOLUME_NAME_DOS)?;
    let text = actual.to_str().ok_or(WindowsInstallerTrustError::UnsafePath)?;
    let actual: Vec<u16> = text.strip_prefix(r"\\?\").unwrap_or(text).encode_utf16().collect();
    let expected: Vec<u16> = expected.as_os_str().encode_wide().collect();
    if unsafe { CompareStringOrdinal(&actual, &expected, true) } != CSTR_EQUAL { return Err(WindowsInstallerTrustError::UnsafePath); }
    Ok(())
}

struct LockedFile {
    file: File,
    parents: Vec<File>,
    info: BY_HANDLE_FILE_INFORMATION,
    // Volume GUID spelling is independent of a mutable drive-letter mapping.
    path: PathBuf,
}
impl LockedFile {
    fn acquire(path: &Path) -> Result<Self> {
        let path = checked_path(path)?;
        let mut ancestors: Vec<_> = path.ancestors().skip(1).map(Path::to_path_buf).collect();
        ancestors.reverse();
        let mut parents = Vec::with_capacity(ancestors.len());
        // Lock from root down before resolving/opening each child component.
        for parent in ancestors {
            let directory = open_locked(&parent, true)?;
            same_long_name(&directory, &parent)?;
            parents.push(directory);
        }
        let file = open_locked(&path, false)?;
        same_long_name(&file, &path)?;
        let info = information(&file)?;
        let path = final_path(&file, VOLUME_NAME_GUID)?;
        Ok(Self { file, parents, info, path })
    }
    fn unchanged(&self) -> Result<()> {
        let now = information(&self.file)?;
        if now.nNumberOfLinks != 1 || now.dwFileAttributes & (FILE_ATTRIBUTE_REPARSE_POINT.0 | FILE_ATTRIBUTE_DIRECTORY.0) != 0
            || now.dwVolumeSerialNumber != self.info.dwVolumeSerialNumber || now.nFileIndexHigh != self.info.nFileIndexHigh
            || now.nFileIndexLow != self.info.nFileIndexLow || now.nFileSizeHigh != self.info.nFileSizeHigh || now.nFileSizeLow != self.info.nFileSizeLow
            || final_path(&self.file, VOLUME_NAME_GUID)? != self.path { return Err(WindowsInstallerTrustError::FileChanged); }
        Ok(())
    }
    fn hash(&mut self, expected_bytes: u64, expected: &[u8; 32]) -> Result<()> {
        let size = ((self.info.nFileSizeHigh as u64) << 32) | self.info.nFileSizeLow as u64;
        if size != expected_bytes { return Err(WindowsInstallerTrustError::HashMismatch); }
        self.file.seek(SeekFrom::Start(0)).map_err(|_| WindowsInstallerTrustError::FileUnavailable)?;
        let mut hash = Sha256::new(); let mut bytes = 0u64; let mut buffer = [0u8; 64 * 1024];
        loop {
            let count = self.file.read(&mut buffer).map_err(|_| WindowsInstallerTrustError::FileUnavailable)?;
            if count == 0 { break; }
            bytes = bytes.checked_add(count as u64).ok_or(WindowsInstallerTrustError::HashMismatch)?;
            if bytes > expected_bytes { return Err(WindowsInstallerTrustError::HashMismatch); }
            hash.update(&buffer[..count]);
        }
        if bytes != expected_bytes || hash.finalize().as_slice() != expected { return Err(WindowsInstallerTrustError::HashMismatch); }
        self.unchanged()
    }
}

// A PE installer must contain an embedded PKCS#7 WIN_CERTIFICATE. A catalog-
// signed file cannot enter WinVerifyTrust through this path.
fn embedded_pe_signature(file: &mut File, length: u64) -> Result<()> {
    let invalid = WindowsInstallerTrustError::SignatureUntrusted;
    let read = |file: &mut File, at: u64, size: usize| -> Result<Vec<u8>> {
        if at.checked_add(size as u64).map_or(true, |end| end > length) { return Err(invalid); }
        file.seek(SeekFrom::Start(at)).map_err(|_| invalid)?;
        let mut data = vec![0; size]; file.read_exact(&mut data).map_err(|_| invalid)?; Ok(data)
    };
    let dos = read(file, 0, 64)?;
    if &dos[..2] != b"MZ" { return Err(invalid); }
    let offset = u32::from_le_bytes(dos[60..64].try_into().unwrap()) as u64;
    let header = read(file, offset, 24)?;
    if &header[..4] != b"PE\0\0" { return Err(invalid); }
    let optional_size = u16::from_le_bytes(header[20..22].try_into().unwrap()) as usize;
    let optional = read(file, offset + 24, optional_size)?;
    if optional.len() < 2 { return Err(invalid); }
    let (count, security) = match u16::from_le_bytes(optional[..2].try_into().unwrap()) { 0x10b => (92, 128), 0x20b => (108, 144), _ => return Err(invalid) };
    if optional.len() < security + 8 || u32::from_le_bytes(optional[count..count + 4].try_into().unwrap()) < 5 { return Err(invalid); }
    let certificate_at = u32::from_le_bytes(optional[security..security + 4].try_into().unwrap()) as u64;
    let certificate_length = u32::from_le_bytes(optional[security + 4..security + 8].try_into().unwrap()) as u64;
    if certificate_at == 0 || certificate_at % 8 != 0 || certificate_length <= 8
        || certificate_at.checked_add(certificate_length).map_or(true, |end| end > length) { return Err(invalid); }
    let certificate = read(file, certificate_at, 8)?;
    let declared = u32::from_le_bytes(certificate[..4].try_into().unwrap()) as u64;
    if declared <= 8 || declared > certificate_length || u16::from_le_bytes(certificate[4..6].try_into().unwrap()) != 0x200
        || u16::from_le_bytes(certificate[6..8].try_into().unwrap()) != 2 { return Err(invalid); }
    file.seek(SeekFrom::Start(0)).map_err(|_| invalid)?; Ok(())
}

struct WintrustLibrary(HMODULE);
impl Drop for WintrustLibrary { fn drop(&mut self) { unsafe { let _ = FreeLibrary(self.0); } } }
type Provider = unsafe extern "system" fn(HANDLE) -> *mut CRYPT_PROVIDER_DATA;
type Signer = unsafe extern "system" fn(*mut CRYPT_PROVIDER_DATA, u32, BOOL, u32) -> *mut CRYPT_PROVIDER_SGNR;
type Certificate = unsafe extern "system" fn(*mut CRYPT_PROVIDER_SGNR, u32) -> *mut CRYPT_PROVIDER_CERT;
impl WintrustLibrary {
    fn load() -> Result<Self> {
        let name: Vec<u16> = "wintrust.dll\0".encode_utf16().collect();
        unsafe { LoadLibraryExW(PCWSTR(name.as_ptr()), None, LOAD_LIBRARY_SEARCH_SYSTEM32) }
            .map(Self).map_err(|_| WindowsInstallerTrustError::SignatureUnavailable)
    }
    unsafe fn signer_digest(&self, state: HANDLE) -> Result<[u8; 32]> {
        // Microsoft requires dynamic linking for these optional helper exports.
        let provider: Provider = std::mem::transmute(GetProcAddress(self.0, PCSTR(b"WTHelperProvDataFromStateData\0".as_ptr())).ok_or(WindowsInstallerTrustError::SignatureUnavailable)?);
        let signer: Signer = std::mem::transmute(GetProcAddress(self.0, PCSTR(b"WTHelperGetProvSignerFromChain\0".as_ptr())).ok_or(WindowsInstallerTrustError::SignatureUnavailable)?);
        let certificate: Certificate = std::mem::transmute(GetProcAddress(self.0, PCSTR(b"WTHelperGetProvCertFromChain\0".as_ptr())).ok_or(WindowsInstallerTrustError::SignatureUnavailable)?);
        let data = provider(state);
        if data.is_null() || (*data).dwError != 0 || (*data).csSigners != 1 { return Err(WindowsInstallerTrustError::SignatureUntrusted); }
        let signer = signer(data, 0, BOOL(0), 0);
        if signer.is_null() || (*signer).dwError != 0 || (*signer).csCertChain == 0 { return Err(WindowsInstallerTrustError::SignatureUntrusted); }
        let certificate = certificate(signer, 0);
        if certificate.is_null() || (*certificate).dwError != 0 || (*certificate).pCert.is_null() { return Err(WindowsInstallerTrustError::SignatureUntrusted); }
        let certificate = &*(*certificate).pCert;
        if certificate.pbCertEncoded.is_null() || certificate.cbCertEncoded == 0 || certificate.cbCertEncoded > 1024 * 1024 { return Err(WindowsInstallerTrustError::SignatureUntrusted); }
        Ok(Sha256::digest(std::slice::from_raw_parts(certificate.pbCertEncoded, certificate.cbCertEncoded as usize)).into())
    }
}
struct TrustState<'a> { data: &'a mut WINTRUST_DATA, action: GUID, closed: bool }
impl TrustState<'_> {
    fn close(&mut self) -> Result<()> {
        if self.closed { return Ok(()); }
        self.closed = true; self.data.dwStateAction = WTD_STATEACTION_CLOSE;
        let status = unsafe { WinVerifyTrust(HWND(-1isize as _), &mut self.action, self.data as *mut _ as _) };
        if status == 0 { Ok(()) } else { Err(WindowsInstallerTrustError::SignatureUnavailable) }
    }
}
impl Drop for TrustState<'_> { fn drop(&mut self) { let _ = self.close(); } }
fn verified_signer(file: &File, path: &Path) -> Result<[u8; 32]> {
    let path = wide(path)?;
    let mut file_info = WINTRUST_FILE_INFO { cbStruct: size_of::<WINTRUST_FILE_INFO>() as u32,
        pcwszFilePath: PCWSTR(path.as_ptr()), hFile: handle(file), ..Default::default() };
    let mut data = WINTRUST_DATA { cbStruct: size_of::<WINTRUST_DATA>() as u32, dwUIChoice: WTD_UI_NONE,
        fdwRevocationChecks: WTD_REVOKE_WHOLECHAIN, dwUnionChoice: WTD_CHOICE_FILE,
        Anonymous: WINTRUST_DATA_0 { pFile: &mut file_info }, dwStateAction: WTD_STATEACTION_VERIFY,
        // Normal OS CRL/OCSP retrieval is allowed; failed or unavailable current
        // revocation checks never become an unsigned or trust-skip success.
        dwProvFlags: WTD_REVOCATION_CHECK_CHAIN_EXCLUDE_ROOT | WTD_DISABLE_MD2_MD4,
        ..Default::default() };
    let mut action = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    let status = unsafe { WinVerifyTrust(HWND(-1isize as _), &mut action, &mut data as *mut _ as _) };
    // Close is paired with EVERY VERIFY, including failed verification.
    let mut state = TrustState { data: &mut data, action, closed: false };
    if status != 0 {
        // Stable error category only; never expose provider diagnostics. An
        // unavailable CRL/OCSP observation means verification is still needed.
        return Err(match status as u32 {
            0x8009_2011 | 0x8009_2012 | 0x8009_2013 | 0x800b_010e => WindowsInstallerTrustError::SignatureUnavailable,
            _ => WindowsInstallerTrustError::SignatureUntrusted,
        });
    }
    let library = WintrustLibrary::load()?;
    let signer = unsafe { library.signer_digest(state.data.hWVTStateData)? };
    state.close()?; Ok(signer)
}

/// Keep this guard alive through the future installer handoff. The returned
/// path uses a volume GUID; callers must not substitute their original path.
pub(crate) struct WindowsInstallerTrustGuard { locked: LockedFile }
impl WindowsInstallerTrustGuard {
    pub(crate) fn acquire(path: &Path, expected_bytes: u64, expected_sha256: &str, expected_certificate_sha256: &str) -> Result<Self> {
        let expected = digest_input(expected_sha256)?;
        let signer = digest_input(expected_certificate_sha256)?;
        if expected_bytes == 0 { return Err(WindowsInstallerTrustError::InvalidInput); }
        let mut locked = LockedFile::acquire(path)?;
        locked.hash(expected_bytes, &expected)?;
        embedded_pe_signature(&mut locked.file, expected_bytes)?;
        if verified_signer(&locked.file, &locked.path)? != signer { return Err(WindowsInstallerTrustError::SignerMismatch); }
        // Verify the whole bytes again after the provider and validate identity.
        locked.hash(expected_bytes, &expected)?;
        Ok(Self { locked })
    }
    pub(crate) fn held_path(&self) -> Result<&Path> { self.locked.unchanged()?; Ok(&self.locked.path) }
    pub(crate) fn close(self) { drop(self); }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::{self, OpenOptions};
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{Duration, Instant};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    struct Synthetic { root: PathBuf, folder: PathBuf, file: PathBuf }
    impl Synthetic {
        fn create() -> Self {
            let root = fs::canonicalize(std::env::temp_dir()).unwrap();
            let folder = root.join(format!("bc-installer-trust-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
            fs::create_dir(&folder).unwrap(); let file = folder.join("synthetic.exe"); fs::write(&file, b"synthetic unsigned installer").unwrap(); Self { root, folder, file }
        }
    }
    impl Drop for Synthetic {
        fn drop(&mut self) {
            // Remove only the exact synthetic directory created above, after
            // resolving its absolute target and checking the fixed test root.
            if let Ok(target) = fs::canonicalize(&self.folder) {
                if target.is_absolute() && target.parent() == Some(self.root.as_path())
                    && target.file_name().is_some_and(|name| name.to_string_lossy().starts_with(&format!("bc-installer-trust-{}-", std::process::id()))) {
                    let _ = fs::remove_dir_all(target);
                }
            }
        }
    }
    // CloseHandle is synchronous for our guard, but Windows indexing/security
    // software can independently hold this synthetic directory after file
    // deletion. Retry only that documented sharing error, for a bounded time;
    // a leaked guard or any other filesystem error must still fail the test.
    fn rename_after_release(from: &Path, to: &Path, maximum_wait: Duration) -> std::io::Result<()> {
        let started = Instant::now();
        loop {
            match fs::rename(from, to) {
                Err(error) if error.raw_os_error() == Some(32) && started.elapsed() < maximum_wait => {
                    std::thread::sleep(Duration::from_millis(10));
                }
                result => return result,
            }
        }
    }
    #[test]
    fn held_file_and_parents_block_writes_renames_deletion_until_drop() {
        let sample = Synthetic::create(); let locked = LockedFile::acquire(&sample.file).unwrap();
        assert!(OpenOptions::new().write(true).open(&sample.file).is_err());
        assert!(fs::rename(&sample.file, sample.folder.join("renamed.exe")).is_err());
        assert!(fs::remove_file(&sample.file).is_err());
        let renamed = sample.folder.with_extension("renamed");
        assert!(fs::rename(&sample.folder, &renamed).is_err());
        let blocked = rename_after_release(&sample.folder, &renamed, Duration::from_millis(25)).unwrap_err();
        assert!(matches!(blocked.raw_os_error(), Some(5 | 32)));
        assert!(sample.folder.is_dir()); assert!(!renamed.exists());
        locked.unchanged().unwrap(); drop(locked);
        OpenOptions::new().write(true).open(&sample.file).unwrap();
        let new_file = sample.folder.join("renamed.exe"); fs::rename(&sample.file, &new_file).unwrap(); fs::remove_file(&new_file).unwrap();
        rename_after_release(&sample.folder, &renamed, Duration::from_secs(1)).unwrap();
        rename_after_release(&renamed, &sample.folder, Duration::from_secs(1)).unwrap();
    }
    #[test]
    fn full_hash_mismatch_and_unsigned_file_fail_without_retaining_locks() {
        let sample = Synthetic::create(); let bytes = fs::read(&sample.file).unwrap();
        let hash = format!("{:x}", Sha256::digest(&bytes)); let signer = "0".repeat(64);
        assert!(matches!(WindowsInstallerTrustGuard::acquire(&sample.file, bytes.len() as u64, &signer, &signer), Err(WindowsInstallerTrustError::HashMismatch)));
        assert!(matches!(WindowsInstallerTrustGuard::acquire(&sample.file, bytes.len() as u64, &hash, &signer), Err(WindowsInstallerTrustError::SignatureUntrusted)));
        // Also exercise VERIFY+CLOSE itself on an unsigned file, independently
        // of the embedded PE gate. No catalog retry or trust override is used.
        let locked = LockedFile::acquire(&sample.file).unwrap();
        assert_eq!(verified_signer(&locked.file, &locked.path), Err(WindowsInstallerTrustError::SignatureUntrusted));
        drop(locked); OpenOptions::new().write(true).open(&sample.file).unwrap();
    }
    #[test]
    fn hardlinks_and_input_aliases_are_rejected() {
        let sample = Synthetic::create(); let alias = sample.folder.join("hardlink.exe"); fs::hard_link(&sample.file, &alias).unwrap();
        assert!(matches!(LockedFile::acquire(&sample.file), Err(WindowsInstallerTrustError::UnsafePath)));
        fs::remove_file(&alias).unwrap();
        for value in [r"relative.exe", r"C:relative.exe", r"C:\dir\..\file.exe", r"\\server\share\file.exe", r"\\.\C:\file.exe", r"C:\dir\file.exe:stream", r"C:\dir\CON.exe", r"C:\dir\trailing."] {
            assert!(checked_path(Path::new(value)).is_err());
        }
        assert_eq!(digest_input(&"A".repeat(64)), Err(WindowsInstallerTrustError::InvalidInput));
    }
    #[test]
    #[ignore = "explicit signed OS-tool path and independently observed DER signer hash required"]
    fn signed_windows_tool_accepts_exact_signer_and_rejects_another() {
        let path = PathBuf::from(std::env::var_os("BC_WINDOWS_INSTALLER_TRUST_TEST_TOOL").expect("explicit existing signed OS tool"));
        let expected_signer = std::env::var("BC_WINDOWS_INSTALLER_TRUST_TEST_SIGNER").expect("independent public DER SHA256 observation");
        // OS executables may be WinSxS hardlinks. Preserve the signed bytes in
        // our tiny synthetic directory; never run or change the installed tool.
        assert!(fs::metadata(&path).unwrap().len() <= 16 * 1024 * 1024);
        let sample = Synthetic::create(); let bytes = fs::read(&path).unwrap(); fs::write(&sample.file, &bytes).unwrap();
        let path = &sample.file; let hash = format!("{:x}", Sha256::digest(&bytes));
        let mut locked = LockedFile::acquire(path).unwrap(); embedded_pe_signature(&mut locked.file, bytes.len() as u64).unwrap();
        let signer = verified_signer(&locked.file, &locked.path).expect("OS embedded signature needs current revocation/trust evidence");
        assert_eq!(signer, digest_input(&expected_signer).unwrap());
        drop(locked); let signer = expected_signer;
        let guard = WindowsInstallerTrustGuard::acquire(path, bytes.len() as u64, &hash, &signer).unwrap(); guard.held_path().unwrap(); guard.close();
        assert!(matches!(WindowsInstallerTrustGuard::acquire(path, bytes.len() as u64, &hash, &"0".repeat(64)), Err(WindowsInstallerTrustError::SignerMismatch)));
    }
}
