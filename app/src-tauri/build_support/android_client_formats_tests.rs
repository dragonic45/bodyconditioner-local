#[path = "android_client_formats.rs"]
mod binding;
use std::{fs, path::PathBuf, process::Command};
fn generated(input: &str, output: &str) -> String {
    format!(
        r#"{{
        let csp = "default-src 'self'; style-src 'unsafe-inline'";
        let assets = EmbeddedAssets::new(phf_map! {{
            "/bc-client-formats.json" => {{ const _: &[u8] = include_bytes!({input}); include_bytes!({output}) }},
            "index.html" => {{ const _: &[u8] = include_bytes!({input}); include_bytes!({output}) }},
        }}, &[1u8, 2u8], phf_map! {{}});
        let _ = csp;
        assets
    }}"#
    )
}
#[test]
fn only_exact_generated_asset_is_bound_and_csp_other_assets_stay() {
    let source = generated("\"input\"", "\"output\"");
    let actual = binding::rewrite_context(&source).unwrap();
    assert_eq!(actual.matches("link_section").count(), 1);
    assert_eq!(actual.matches("& BC_ANDROID_CLIENT_FORMATS").count(), 1);
    assert!(actual.contains("default-src 'self'; style-src 'unsafe-inline'"));
    assert!(actual.contains("\"index.html\" => { const _ : & [u8] = include_bytes ! (\"input\") ; include_bytes ! (\"output\") }"));
    assert!(actual.contains("static BC_ANDROID_CLIENT_FORMATS : [u8 ; include_bytes ! (\"output\") . len ()] = * include_bytes ! (\"output\")"));
}
#[test]
fn missing_duplicate_changed_patterns_and_decoy_strings_fail_closed() {
    let source = generated("\"input\"", "\"output\"");
    for invalid in [
        source.replace("\"/bc-client-formats.json\"", "\"missing.json\""),
        source.replace("\"/bc-client-formats.json\"", "\"bc-client-formats.json\""),
        source.replace("\"/bc-client-formats.json\"", "\"/other/bc-client-formats.json\""),
        source.replace("\"index.html\"", "\"/bc-client-formats.json\""),
        source.replace("include_bytes!", "other_bytes!"),
        source.replace(
            "include_bytes!(\"output\")",
            "include_bytes!(\"output\").as_slice()",
        ),
        r#"{ let decoy="bc-client-formats.json"; let other="EmbeddedAssets::new"; }"#.into(),
        source.replace("phf_map!", "other_map!"),
    ] {
        assert_eq!(
            binding::rewrite_context(&invalid).unwrap_err(),
            "ANDROID_CLIENT_FORMATS_CODEGEN_UNSUPPORTED"
        );
    }
}
#[test]
#[ignore = "requires an explicit real Tauri-generated Android context file"]
fn real_generated_android_context_binds_only_the_canonical_runtime_asset() {
    use proc_macro2::{TokenStream, TokenTree};
    use std::str::FromStr;
    fn values(stream: TokenStream, found: &mut Vec<proc_macro2::Group>) {
        let tokens: Vec<_> = stream.into_iter().collect();
        for window in tokens.windows(4) {
            if matches!(&window[0], TokenTree::Literal(key) if key.to_string() == "\"/bc-client-formats.json\"")
                && matches!(&window[1], TokenTree::Punct(p) if p.as_char() == '=')
                && matches!(&window[2], TokenTree::Punct(p) if p.as_char() == '>')
            {
                if let TokenTree::Group(value) = &window[3] { found.push(value.clone()); }
            }
        }
        for token in tokens { if let TokenTree::Group(group) = token { values(group.stream(), found); } }
    }
    let path = std::env::var_os("BC_ANDROID_GENERATED_CONTEXT").expect("actual generated context path required");
    let source = fs::read_to_string(path).unwrap();
    let tokens = TokenStream::from_str(&source).unwrap();
    let mut normalized = tokens.to_string();
    let mut entries = Vec::new(); values(tokens, &mut entries);
    assert_eq!(entries.len(), 1, "exact canonical descriptor entry required");
    let original = &entries[0];
    let value: Vec<_> = original.stream().into_iter().collect();
    let include_arg = |token: &TokenTree| match token {
        TokenTree::Group(group) => group.stream().to_string(), _ => panic!("include_bytes argument required"),
    };
    let input = include_arg(&value[8]);
    let output = value.windows(3).filter_map(|tokens| {
        if matches!(&tokens[0], TokenTree::Ident(name) if name == "include_bytes")
            && matches!(&tokens[1], TokenTree::Punct(p) if p.as_char() == '!') {
            Some(include_arg(&tokens[2]))
        } else { None }
    }).last().unwrap();
    let unbound = TokenStream::from_str(&format!(r#"{{
        const _: &[u8] = include_bytes!({input}); include_bytes!({output})
    }}"#)).unwrap().to_string();
    let replacement = TokenStream::from_str(&format!(r#"{{
        const _: &[u8] = include_bytes!({input});
        #[used]
        #[unsafe(link_section = ".bc_client_formats")]
        static BC_ANDROID_CLIENT_FORMATS: [u8; include_bytes!({output}).len()] = *include_bytes!({output});
        &BC_ANDROID_CLIENT_FORMATS
    }}"#)).unwrap().to_string();
    // A failed app build leaves the previous rewritten value in OUT_DIR.
    // Recover only that exact known value in memory; never modify its file.
    if value.len() != 13 {
        assert_eq!(original.to_string(), replacement, "only the known previous binding may be unwrapped");
        normalized = normalized.replacen(&original.to_string(), &unbound, 1);
    }
    fn maps(stream: TokenStream, found: &mut Vec<proc_macro2::Group>) {
        let tokens: Vec<_> = stream.into_iter().collect();
        for window in tokens.windows(5) {
            if matches!(&window[0], TokenTree::Ident(name) if name == "EmbeddedAssets")
                && matches!(&window[1], TokenTree::Punct(p) if p.as_char() == ':')
                && matches!(&window[2], TokenTree::Punct(p) if p.as_char() == ':')
                && matches!(&window[3], TokenTree::Ident(name) if name == "new") {
                if let TokenTree::Group(args) = &window[4] {
                    let args: Vec<_> = args.stream().into_iter().collect();
                    if let TokenTree::Group(map) = &args[2] { found.push(map.clone()); }
                }
            }
        }
        for token in tokens { if let TokenTree::Group(group) = token { maps(group.stream(), found); } }
    }
    let mut original_maps = Vec::new(); maps(TokenStream::from_str(&normalized).unwrap(), &mut original_maps);
    assert_eq!(original_maps.len(), 1);
    let map = original_maps[0].to_string();
    let bound_map = map.replacen(&unbound, &replacement, 1);
    let constructor_arg = TokenStream::from_str(&format!(r#"{{
        const BC_ANDROID_EMBEDDED_ASSET_MAP: phf::Map<&'static str, &'static [u8]> = phf_map! {bound_map};
        BC_ANDROID_EMBEDDED_ASSET_MAP
    }}"#)).unwrap().to_string();
    let actual = binding::rewrite_context(&normalized).unwrap();
    assert_eq!(actual, normalized.replacen(&format!("phf_map ! {map}"), &constructor_arg, 1),
        "all other context tokens, assets, CSP and source tracking stay unchanged");
    assert_eq!(actual.matches("link_section").count(), 1);
    assert_eq!(actual.matches("& BC_ANDROID_CLIENT_FORMATS").count(), 1);
}
fn u16_at(data: &[u8], off: usize) -> usize {
    u16::from_le_bytes(data[off..off + 2].try_into().unwrap()) as usize
}
#[test]
#[ignore = "requires explicit cached host phf and tauri-utils libraries"]
fn real_tauri_phf_consumer_reproduces_old_lifetime_error_and_compiles_const_binding() {
    let deps = std::env::var_os("BC_ANDROID_HOST_DEPS").expect("existing host dependencies required");
    let phf = std::env::var_os("BC_ANDROID_PHF_LIBRARY").expect("cached macro-enabled phf required");
    let tauri = std::env::var_os("BC_ANDROID_TAURI_UTILS_LIBRARY").expect("cached actual Tauri asset consumer required");
    let root = std::env::temp_dir().join(format!("bc-android-phf-lifetime-{}", std::process::id()));
    fs::create_dir(&root).unwrap();
    let input = format!("{:?}", root.join("descriptor.json").to_str().unwrap());
    let output = format!("{:?}", root.join("asset.br").to_str().unwrap());
    fs::write(root.join("descriptor.json"), br#"{"schema":"BC-CLIENT-FORMATS-1"}"#).unwrap();
    fs::write(root.join("asset.br"), [1u8, 2, 3, 4]).unwrap();
    let source = generated(&input, &output).replace("&[1u8, 2u8]", "&[]");
    let entry = format!("{{ const _: &[u8] = include_bytes!({input}); include_bytes!({output}) }}");
    let old_entry = format!(r#"{{ const _: &[u8] = include_bytes!({input});
        #[used] #[unsafe(link_section = ".bc_client_formats")]
        static BC_ANDROID_CLIENT_FORMATS: [u8; include_bytes!({output}).len()] = *include_bytes!({output});
        &BC_ANDROID_CLIENT_FORMATS }}"#);
    let old = source.replacen(&entry, &old_entry, 1);
    assert_ne!(old, source);
    let current = binding::rewrite_context(&source).unwrap();
    let compile = |name: &str, context: &str| {
        let path = root.join(format!("{name}.rs"));
        fs::write(&path, format!(r#"use phf::phf_map;
            use tauri_utils::assets::EmbeddedAssets;
            pub fn generated_assets() -> EmbeddedAssets {{ {context} }}"#)).unwrap();
        let result = Command::new("rustc").args(["--edition=2021", "--crate-type=lib", "--emit=metadata"])
            .arg(&path).arg("--extern").arg(format!("phf={}", PathBuf::from(&phf).display()))
            .arg("--extern").arg(format!("tauri_utils={}", PathBuf::from(&tauri).display()))
            .arg("-L").arg(format!("dependency={}", PathBuf::from(&deps).display()))
            .arg("-o").arg(root.join(format!("{name}.rmeta"))).output().unwrap();
        fs::write(root.join(format!("{name}.stdout.log")), &result.stdout).unwrap();
        fs::write(root.join(format!("{name}.stderr.log")), &result.stderr).unwrap();
        result
    };
    let old = compile("old_binding", &old);
    assert!(!old.status.success());
    assert!(String::from_utf8_lossy(&old.stderr).contains("E0716"), "actual old lifetime error: {}", String::from_utf8_lossy(&old.stderr));
    let current = compile("const_binding", &current);
    assert!(current.status.success(), "actual Tauri/phf type and lifetime compilation: {}", String::from_utf8_lossy(&current.stderr));
    println!("PHF_LIFETIME_FIXTURE={}", root.display()); // Preserve both original attempts and diagnostics.
}
fn u64_at(data: &[u8], off: usize) -> usize {
    u64::from_le_bytes(data[off..off + 8].try_into().unwrap()) as usize
}
#[test]
fn generated_runtime_static_is_the_actual_readonly_android_elf_section() {
    let linker = std::env::var_os("BC_ANDROID_FIXTURE_LINKER")
        .expect("explicit existing NDK clang required");
    let root = std::env::temp_dir().join(format!("bc-android-format-{}", std::process::id()));
    fs::create_dir(&root).unwrap();
    let descriptor = br#"{
  "schema": "BC-CLIENT-FORMATS-1",
  "edition": "store",
  "formats": {
    "clinicDatabase": 7,
    "deviceSync": 1,
    "customerWorkspace": 1
  }
}
"#;
    let compressed=Command::new("node").args(["-e","process.stdout.write(require('node:zlib').brotliCompressSync(Buffer.from(process.argv[1])))",std::str::from_utf8(descriptor).unwrap()]).output().unwrap();
    assert!(compressed.status.success());
    let bytes = compressed.stdout;
    assert!(!bytes.is_empty());
    let input = root.join("bc-client-formats.json");
    let output = root.join("tauri-generated.br");
    fs::write(&input, descriptor).unwrap();
    fs::write(&output, &bytes).unwrap();
    let context = binding::rewrite_context(&generated(
        &format!("{:?}", input.to_str().unwrap()),
        &format!("{:?}", output.to_str().unwrap()),
    ))
    .unwrap();
    let fixture = format!(
        r#"#![no_std]
        mod phf {{ pub type Map<K: 'static, V: 'static> = &'static [(K, V)]; }}
        macro_rules! phf_map {{ ($($key:literal => $value:expr),* $(,)?) => {{ &[$(($key, $value as &'static [u8])),*] }}; }}
        struct EmbeddedAssets {{ bytes: &'static [u8] }}
        impl EmbeddedAssets {{ fn new(entries:phf::Map<&'static str,&'static [u8]>,_hashes:&[u8],_html:phf::Map<&'static str,&'static [u8]>)->Self {{Self{{bytes:entries[0].1}}}} }}
        #[unsafe(no_mangle)] pub extern "C" fn bc_fixture_asset() -> *const u8 {{ let assets={context};assets.bytes.as_ptr() }}
        #[panic_handler] fn panic(_: &core::panic::PanicInfo<'_>)->!{{loop{{}}}}
    "#
    );
    let source = root.join("fixture.rs");
    let library = root.join("fixture.so");
    fs::write(&source, fixture).unwrap();
    let compiled = Command::new("rustc")
        .args([
            "--edition=2021",
            "--crate-type=cdylib",
            "--target=aarch64-linux-android",
            "-Cpanic=abort",
            "-Copt-level=2",
        ])
        .arg("-Clinker=".to_owned() + &PathBuf::from(linker).to_string_lossy())
        .args([
            "-Clink-arg=--target=aarch64-linux-android24",
            "-Clink-arg=-nostdlib",
        ])
        .arg(&source)
        .arg("-o")
        .arg(&library)
        .output()
        .unwrap();
    assert!(
        compiled.status.success(),
        "small ELF fixture compilation: {}",
        String::from_utf8_lossy(&compiled.stderr)
    );
    let elf = fs::read(&library).unwrap();
    assert_eq!(&elf[..6], b"\x7fELF\x02\x01");
    assert_eq!(u16_at(&elf, 16), 3); // ET_DYN
    let off = u64_at(&elf, 40);
    let size = u16_at(&elf, 58);
    let count = u16_at(&elf, 60);
    let names = off + size * u16_at(&elf, 62);
    let strings =
        &elf[u64_at(&elf, names + 24)..u64_at(&elf, names + 24) + u64_at(&elf, names + 32)];
    let sections: Vec<_> = (0..count)
        .map(|i| off + i * size)
        .filter(|header| {
            let name = u32::from_le_bytes(elf[*header..*header + 4].try_into().unwrap()) as usize;
            let end = strings[name..].iter().position(|v| *v == 0).unwrap() + name;
            &strings[name..end] == b".bc_client_formats"
        })
        .collect();
    assert_eq!(sections.len(), 1);
    let section = sections[0];
    let flags = u64_at(&elf, section + 8);
    assert_eq!(flags & 1, 0, "section cannot be writable");
    assert_ne!(flags & 2, 0, "runtime-allocated section required");
    let at = u64_at(&elf, section + 24);
    let length = u64_at(&elf, section + 32);
    assert_eq!(&elf[at..at + length], bytes);
    let inspector = std::env::var_os("BC_ANDROID_CLIENT_FORMAT_INSPECTOR")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("../scripts/lib/androidClientFormats.mjs"));
    let integration = Command::new("node").args(["--input-type=module", "-e", r#"
        import assert from 'node:assert/strict';
        import {readFileSync} from 'node:fs';
        import {createHash} from 'node:crypto';
        import {resolve} from 'node:path';
        import {pathToFileURL} from 'node:url';
        const {inspectAndroidClientFormatElf} = await import(pathToFileURL(resolve(process.argv[3])).href);
        const asset = readFileSync(process.argv[2]);
        const section = readFileSync(process.argv[4]);
        const formats = {clinicDatabase:7,deviceSync:1,customerWorkspace:1};
        const observed = inspectAndroidClientFormatElf(readFileSync(process.argv[1]), formats);
        assert.deepEqual(observed.report.formats, formats);
        assert.equal(observed.report.asset.bytes, asset.length);
        assert.equal(observed.report.asset.sha256, createHash('sha256').update(asset).digest('hex'));
        assert.equal(observed.section.encoding, 'brotli');
        assert.equal(observed.section.bytes, section.length);
        assert.equal(observed.section.sha256, createHash('sha256').update(section).digest('hex'));
    "#]).arg(&library).arg(&input).arg(&inspector).arg(&output).output().unwrap();
    assert!(
        integration.status.success(),
        "readonly Node ELF/asset integration: {}",
        String::from_utf8_lossy(&integration.stderr)
    );
    if std::env::var("BC_ANDROID_FIXTURE_KEEP").as_deref() == Ok("1") {
        println!("FIXTURE_LIBRARY={}", library.display());
        println!("FIXTURE_DESCRIPTOR={}", input.display());
        println!("FIXTURE_GENERATED_ASSET={}", output.display());
    } else {
        fs::remove_dir_all(root).unwrap();
    }
}
