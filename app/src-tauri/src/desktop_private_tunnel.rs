use serde_json::{json, Value};
use std::mem::size_of;
use std::path::{Path, PathBuf};
use windows::core::{w, PCWSTR};
use windows::Win32::System::Com::CoTaskMemFree;
use windows::Win32::System::Services::{
    CloseServiceHandle, OpenSCManagerW, OpenServiceW, QueryServiceConfigW, QueryServiceStatus,
    QUERY_SERVICE_CONFIGW, SC_HANDLE, SC_MANAGER_CONNECT, SERVICE_QUERY_CONFIG, SERVICE_QUERY_STATUS,
    SERVICE_RUNNING, SERVICE_START_PENDING, SERVICE_STATUS,
};
use windows::Win32::UI::Shell::{FOLDERID_ProgramFiles, KF_FLAG_DEFAULT, SHGetKnownFolderPath};

struct ServiceHandle(SC_HANDLE);

impl Drop for ServiceHandle {
    fn drop(&mut self) {
        let _ = unsafe { CloseServiceHandle(self.0) };
    }
}

#[derive(PartialEq, Eq)]
enum TunnelEngine {
    Embedded,
    Vendor,
}

fn service_command(command: &str, programs: &Path) -> Option<TunnelEngine> {
    let (binary, arguments) = command.strip_prefix('"')?.split_once('"')?;
    let binary = Path::new(binary);
    let name = binary.file_name()?.to_str()?;
    let parent = binary.parent()?;
    if arguments.trim() == "--service" && name.eq_ignore_ascii_case("bodyconditioner-private-tunnel.exe") {
        let root = programs.join("BodyConditioner Private Tunnel");
        let slot = parent.file_name()?.to_str()?.strip_prefix("bin-")?;
        if slot.len() == 64 && slot.bytes().all(|byte| byte.is_ascii_hexdigit())
            && parent.parent()?.to_str()?.eq_ignore_ascii_case(root.to_str()?) {
            return Some(TunnelEngine::Embedded);
        }
    }
    let vendor = programs.join("WireGuard");
    let expected = vendor.join("Data").join("Configurations").join("BCStaffFold.conf.dpapi");
    let config = arguments.trim().strip_prefix("/tunnelservice ")?.trim();
    if name.eq_ignore_ascii_case("wireguard.exe") && parent.to_str()?.eq_ignore_ascii_case(vendor.to_str()?)
        && config.strip_prefix('"')?.strip_suffix('"')?.eq_ignore_ascii_case(expected.to_str()?) {
        return Some(TunnelEngine::Vendor);
    }
    None
}

fn program_files() -> Option<PathBuf> {
    let raw = unsafe { SHGetKnownFolderPath(&FOLDERID_ProgramFiles, KF_FLAG_DEFAULT, None) }.ok()?;
    let text = unsafe { raw.to_string() }.ok();
    unsafe { CoTaskMemFree(Some(raw.0.cast())) };
    text.map(PathBuf::from)
}

fn binary_command(service: &ServiceHandle) -> Option<String> {
    let mut required = 0;
    let _ = unsafe { QueryServiceConfigW(service.0, None, 0, &mut required) };
    let length = required as usize;
    if !(size_of::<QUERY_SERVICE_CONFIGW>()..=64 * 1024).contains(&length) {
        return None;
    }
    let mut buffer = vec![0usize; length.div_ceil(size_of::<usize>())];
    let config = buffer.as_mut_ptr().cast::<QUERY_SERVICE_CONFIGW>();
    unsafe {
        QueryServiceConfigW(service.0, Some(config), required, &mut required).ok()?;
        let command = (*config).lpBinaryPathName;
        if command.is_null() { return None; }
        command.to_string().ok()
    }
}

pub(crate) fn observe() -> Value {
    let Some(programs) = program_files() else { return json!({"state":"unavailable"}); };
    let Ok(manager) = (unsafe { OpenSCManagerW(PCWSTR::null(), PCWSTR::null(), SC_MANAGER_CONNECT) }) else {
        return json!({"state":"unavailable"});
    };
    let manager = ServiceHandle(manager);
    let Ok(service) = (unsafe { OpenServiceW(manager.0, w!("WireGuardTunnel$BCStaffFold"), SERVICE_QUERY_CONFIG | SERVICE_QUERY_STATUS) }) else {
        return json!({"state":"not_registered"});
    };
    let service = ServiceHandle(service);
    let engine = binary_command(&service).and_then(|command| service_command(&command, &programs));
    let mut status = SERVICE_STATUS::default();
    if unsafe { QueryServiceStatus(service.0, &mut status) }.is_err() {
        return json!({"state":"unavailable"});
    }
    let state = match (engine, status.dwCurrentState) {
        (Some(TunnelEngine::Embedded), SERVICE_RUNNING) => "background_running",
        (Some(TunnelEngine::Embedded), SERVICE_START_PENDING) => "background_starting",
        (Some(TunnelEngine::Embedded), _) => "background_stopped",
        (Some(TunnelEngine::Vendor), SERVICE_RUNNING) => "previous_tunnel_running",
        (Some(TunnelEngine::Vendor), _) => "previous_tunnel_stopped",
        (None, _) => "unavailable",
    };
    json!({"state":state})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_only_the_two_scoped_service_commands() {
        let programs = Path::new(r"C:\Program Files");
        let slot = "a".repeat(64);
        let managed = format!(r#""C:\Program Files\BodyConditioner Private Tunnel\bin-{slot}\bodyconditioner-private-tunnel.exe" --service"#);
        let vendor = r#""C:\Program Files\WireGuard\wireguard.exe" /tunnelservice "C:\Program Files\WireGuard\Data\Configurations\BCStaffFold.conf.dpapi""#;
        assert!(service_command(&managed, programs) == Some(TunnelEngine::Embedded));
        assert!(service_command(vendor, programs) == Some(TunnelEngine::Vendor));
        assert!(service_command(&managed.replace(r"C:\Program Files", r"C:\Users\Guest"), programs).is_none());
        assert!(service_command(&format!("{managed} extra"), programs).is_none());
        assert!(service_command(&vendor.replace("BCStaffFold", "OtherTunnel"), programs).is_none());
    }
}
