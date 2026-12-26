//! Build-bound desktop channel. A renderer or inherited environment cannot
//! select another installation's identity, credentials or loopback services.
pub(crate) const VALIDATION: bool = cfg!(feature = "pc-validation");
pub(crate) const PUBLIC: bool = cfg!(feature = "pc-public");
pub(crate) const FIELD_VISIT_DEVELOPMENT: bool = cfg!(feature = "pc-field-visit-development");
pub(crate) const LOCAL_ONLY: bool = cfg!(feature = "pc-local-only");
pub(crate) const STORE_DEVELOPMENT: bool = cfg!(feature = "pc-store-development");
#[cfg(any(
    all(feature = "pc-local-only", any(feature = "pc-validation", feature = "pc-public", feature = "pc-store-development")),
    all(feature = "pc-validation", feature = "pc-public"),
    all(feature = "pc-store-development", any(feature = "pc-validation", feature = "pc-public"))
))]
compile_error!("Choose a single desktop distribution.");
pub(crate) const CHANNEL: &str = if PUBLIC { "public" } else if VALIDATION { "validation" } else { "stable" };
pub(crate) const STORE_IDENTIFIER: &str = if LOCAL_ONLY {
    "kr.co.bodyconditioner.charting.local"
} else if PUBLIC {
    "kr.co.bodyconditioner.charting.public"
} else if VALIDATION {
    "kr.co.bodyconditioner.charting.validation"
} else { "kr.co.bodyconditioner.charting.demo" };
pub(crate) const HQ_IDENTIFIER: &str = if VALIDATION {
    "kr.co.bodyconditioner.headquarters.validation"
} else { "kr.co.bodyconditioner.headquarters" };
pub(crate) const MEMORY_PORT: u16 = if PUBLIC { 43_380 } else if VALIDATION { 43_280 } else { 43_180 };
pub(crate) const HUB_PORT: u16 = if PUBLIC { 43_381 } else if VALIDATION { 43_281 } else { 43_181 };
pub(crate) const QR_PORT: u16 = if PUBLIC { 43_382 } else if VALIDATION { 43_282 } else { 43_182 };
pub(crate) const STORE_BRIDGE_PORT: u16 = if PUBLIC { 43_384 } else if VALIDATION { 43_284 } else { 43_184 };
pub(crate) const HQ_BRIDGE_PORT: u16 = if PUBLIC { 43_394 } else if VALIDATION { 43_294 } else { 43_194 };
pub(crate) const MEMORY_REALM: &str = if PUBLIC { "demo-localhost-public" } else if VALIDATION { "demo-localhost-validation" } else { "demo-localhost" };
pub(crate) const PAIRED_REALM: &str = if PUBLIC { "demo-paired-fold-public" } else if VALIDATION { "demo-paired-fold-validation" } else { "demo-paired-fold" };

pub(crate) fn is_store(identifier: &str) -> bool { identifier == STORE_IDENTIFIER }
pub(crate) fn is_headquarters(identifier: &str) -> bool { !LOCAL_ONLY && !PUBLIC && identifier == HQ_IDENTIFIER }
pub(crate) fn identifier_matches(identifier: &str) -> bool {
    is_store(identifier) || is_headquarters(identifier)
}
pub(crate) fn store_bridge_origin() -> String { format!("http://127.0.0.1:{STORE_BRIDGE_PORT}") }
#[cfg(windows)]
pub(crate) fn configure_child(command: &mut std::process::Command) {
    if VALIDATION || PUBLIC || LOCAL_ONLY {
        // Only values subsequently bound by this native invocation may reach
        // the isolated helper. Never inherit an operational issuer, storage,
        // server configuration or a future BC_* secret from the desktop host.
        let names: Vec<_> = std::env::vars_os().map(|(name, _)| name)
            .chain(command.get_envs().map(|(name, _)| name.to_os_string()))
            .filter(|name| name.to_string_lossy().to_ascii_uppercase().starts_with("BC_"))
            .collect();
        for name in names { command.env_remove(name); }
    }
    command.env("BC_DESKTOP_CHANNEL", CHANNEL);
    if LOCAL_ONLY {
        command.env("BC_LOCAL_ONLY_HUB", "1");
    } else {
        command.env_remove("BC_LOCAL_ONLY_HUB");
    }
    // Only the installed store-development executable opts its own hub in.
    // Never inherit this setting from the launching shell on other channels.
    if STORE_DEVELOPMENT {
        command.env("BC_STORE_DIRECT_OFFICE", "1");
    } else {
        command.env_remove("BC_STORE_DIRECT_OFFICE");
    }
    if FIELD_VISIT_DEVELOPMENT {
        command.env("BC_FIELD_VISIT_VALIDATION_LAN", "1");
    }
}
pub(crate) fn tray_tooltip() -> &'static str {
    if LOCAL_ONLY { "바디컨디셔너 로컬 차팅" } else if PUBLIC { "바디컨디셔너 차팅 공개판" } else if VALIDATION { "바디컨디셔너 업무 · 검수판" } else if STORE_DEVELOPMENT { "바디컨디셔너 매장 개발판" } else { "바디컨디셔너 업무" }
}
pub(crate) fn work_window_title() -> &'static str {
    if LOCAL_ONLY { "바디컨디셔너 로컬 차팅 · 별도 업무" } else if PUBLIC { "바디컨디셔너 차팅 공개판 · 별도 업무" } else if VALIDATION { "바디컨디셔너 · 별도 업무 · 검수판" } else if STORE_DEVELOPMENT { "바디컨디셔너 매장 개발판 · 별도 업무" } else { "바디컨디셔너 · 별도 업무" }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn direct_office_channel_is_native_and_never_inherited() {
        let mut child = std::process::Command::new("unused");
        child.env("BC_STORE_DIRECT_OFFICE", "inherited");
        configure_child(&mut child);
        let mode = child.get_envs()
            .find(|(name, _)| *name == "BC_STORE_DIRECT_OFFICE")
            .and_then(|(_, value)| value.and_then(|v| v.to_str()));
        assert_eq!(mode, STORE_DEVELOPMENT.then_some("1"));
    }
    #[test]
    fn channel_accepts_only_its_own_store_and_headquarters() {
        assert!(is_store(STORE_IDENTIFIER));
        assert_eq!(is_headquarters(HQ_IDENTIFIER), !PUBLIC && !LOCAL_ONLY);
        assert_eq!(is_store("kr.co.bodyconditioner.charting.local"), LOCAL_ONLY);
        assert!(!is_store(HQ_IDENTIFIER));
        for invalid in ["", "unknown", "kr.co.bodyconditioner.charting.demo.debug"] {
            assert!(!identifier_matches(invalid));
        }
        let foreign = if PUBLIC || VALIDATION || LOCAL_ONLY {
            ["kr.co.bodyconditioner.charting.demo", "kr.co.bodyconditioner.headquarters"]
        } else {
            ["kr.co.bodyconditioner.charting.validation", "kr.co.bodyconditioner.headquarters.validation"]
        };
        for identifier in foreign { assert!(!identifier_matches(identifier)); }
    }
    #[test]
    fn channel_ports_and_realms_do_not_overlap() {
        let ports = [MEMORY_PORT, HUB_PORT, QR_PORT, STORE_BRIDGE_PORT, HQ_BRIDGE_PORT];
        let foreign = if VALIDATION { [43_180,43_181,43_182,43_184,43_194] }
            else { [43_280,43_281,43_282,43_284,43_294] };
        for port in ports { assert!(!foreign.contains(&port)); }
        assert_eq!(store_bridge_origin(), format!("http://127.0.0.1:{STORE_BRIDGE_PORT}"));
        assert_ne!(MEMORY_REALM, PAIRED_REALM);
        assert_eq!(MEMORY_REALM.ends_with("-validation"), VALIDATION);
        assert_eq!(PAIRED_REALM.ends_with("-validation"), VALIDATION);
    }
    #[cfg(windows)]
    #[test]
    fn child_environment_keeps_stable_configuration_and_scrubs_validation() {
        use std::os::windows::process::CommandExt;
        let executable = std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("System32/cmd.exe");
        let mut child = std::process::Command::new(executable);
        for name in ["BC_HQ_PC_ENROLLMENT_ISSUER_CONFIG", "BC_HQ_RELEASE_VERIFICATION_CONFIG", "BC_RELEASE_STORAGE_ORIGINS", "BC_HQ_SERVER_CONFIG", "BC_FUTURE_TEST_SECRET"] {
            child.env(name, "SYNTHETIC-CONFIG");
        }
        child.env("BC_DESKTOP_CHANNEL", "incorrect");
        configure_child(&mut child);
        child.env("BC_DESKTOP_BRIDGE_TOKEN", "synthetic-native-token");
        let check = if VALIDATION || PUBLIC || LOCAL_ONLY {
            "if defined BC_HQ_PC_ENROLLMENT_ISSUER_CONFIG exit /b 1 & if defined BC_HQ_RELEASE_VERIFICATION_CONFIG exit /b 2 & if defined BC_RELEASE_STORAGE_ORIGINS exit /b 3 & if defined BC_HQ_SERVER_CONFIG exit /b 4 & if defined BC_FUTURE_TEST_SECRET exit /b 5 & if not \"%BC_DESKTOP_CHANNEL%\"==\"%BC_TEST_EXPECTED_CHANNEL%\" exit /b 6 & if not \"%BC_DESKTOP_BRIDGE_TOKEN%\"==\"synthetic-native-token\" exit /b 7 & exit /b 0"
        } else {
            "if not \"%BC_HQ_PC_ENROLLMENT_ISSUER_CONFIG%\"==\"SYNTHETIC-CONFIG\" exit /b 1 & if not \"%BC_HQ_RELEASE_VERIFICATION_CONFIG%\"==\"SYNTHETIC-CONFIG\" exit /b 2 & if not \"%BC_RELEASE_STORAGE_ORIGINS%\"==\"SYNTHETIC-CONFIG\" exit /b 3 & if not \"%BC_HQ_SERVER_CONFIG%\"==\"SYNTHETIC-CONFIG\" exit /b 4 & if not \"%BC_FUTURE_TEST_SECRET%\"==\"SYNTHETIC-CONFIG\" exit /b 5 & if not \"%BC_DESKTOP_CHANNEL%\"==\"stable\" exit /b 6 & exit /b 0"
        };
        child.env("BC_TEST_EXPECTED_CHANNEL", CHANNEL);
        assert!(child.args(["/D", "/C", check]).creation_flags(0x0800_0000).stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).status().unwrap().success());
    }
}
