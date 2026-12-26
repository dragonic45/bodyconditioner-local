#[path = "build_support/android_client_formats.rs"]
mod android_client_formats;

fn main() {
    // The frontend snapshot is created before the native build. Compare it to
    // Cargo's actual compiler so a different toolchain cannot ship stale notices.
    // No network, Rust installation, Cargo recursion, or app-data access here.
    if std::env::var("PROFILE").as_deref() == Ok("release")
        && std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
    {
        for input in [
            "../licenses/native/rust-standard-library.json",
            "../src/generated/desktopThirdPartyNotices.json",
            "../scripts/verify-rust-standard-notices.mjs",
            "../scripts/lib/rustStandardLibraryNotices.mjs",
            "../scripts/lib/desktopThirdPartyNotices.mjs",
        ] {
            println!("cargo:rerun-if-changed={input}");
        }
        println!("cargo:rerun-if-env-changed=RUSTC");
        let result = std::process::Command::new("node")
            .arg("../scripts/verify-rust-standard-notices.mjs")
            .arg("--rustc")
            .arg(std::env::var_os("RUSTC").expect("Cargo Rust compiler is required"))
            .arg("--target")
            .arg(std::env::var_os("TARGET").expect("Cargo target is required"))
            .status()
            .expect("Rust notice verification requires the existing Node build tool");
        assert!(
            result.success(),
            "PC Rust notice verification failed; review the toolchain notices before packaging"
        );
    }
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("android") && !tauri_build::is_dev() {
        println!("cargo:rerun-if-changed=build_support/android_client_formats.rs");
        let attributes = tauri_build::Attributes::new()
            .codegen(tauri_build::CodegenContext::new().out_file("bc-android-context.rs".into()));
        tauri_build::try_build(attributes).expect("Android context generation failed");
        let output = std::path::PathBuf::from(
            std::env::var_os("OUT_DIR").expect("Cargo output directory required"),
        )
        .join("bc-android-context.rs");
        let source =
            std::fs::read_to_string(&output).expect("Android generated context unavailable");
        let bound = android_client_formats::rewrite_context(&source)
            .expect("Android client format asset binding failed");
        std::fs::write(output, bound).expect("Android client format context write failed");
    } else {
        // Android dev and all other targets retain the existing context path.
        tauri_build::build();
    }
}
