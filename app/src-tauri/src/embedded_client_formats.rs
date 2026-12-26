use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::ffi::{OsStr, OsString};
use std::io::Write;

const FLAG: &str = "--bc-client-formats";
const ASSET_PATH: &str = "bc-client-formats.json";
const MAX_ASSET_BYTES: usize = 8 * 1024;
const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;
type Report = Result<Value, &'static str>;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Formats {
    pub(crate) clinic_database: u64,
    pub(crate) device_sync: u64,
    pub(crate) customer_workspace: u64,
}

// An unavailable descriptor disables installation only, never ordinary work.
pub(crate) struct EmbeddedClientFormats {
    pub(crate) formats: Option<Formats>,
}
impl EmbeddedClientFormats {
    pub(crate) fn observe<R: tauri::Runtime>(context: &tauri::Context<R>) -> Self {
        let asset = context.assets().get(&ASSET_PATH.into());
        let formats = report(&context.config().identifier, asset.as_deref())
            .ok()
            .and_then(|value| serde_json::from_value(value["formats"].clone()).ok());
        Self { formats }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Descriptor {
    schema: String,
    edition: String,
    formats: Formats,
}

fn requested(arguments: &[OsString]) -> Option<Result<(), &'static str>> {
    // Preserve the opt-in literal for the managed observer's binary preflight
    // check instead of letting optimized comparisons erase its contiguous bytes.
    let flag = OsStr::new(std::hint::black_box(FLAG));
    if !arguments.iter().any(|value| value == flag) {
        return None;
    }
    Some(if arguments.len() == 1 {
        Ok(())
    } else {
        Err("BC_CLIENT_FORMAT_ARGUMENTS_INVALID")
    })
}

fn report(identifier: &str, asset: Option<&[u8]>) -> Report {
    let edition = match identifier {
        crate::desktop_channel::STORE_IDENTIFIER => "store",
        crate::desktop_channel::HQ_IDENTIFIER => "headquarters",
        _ => return Err("BC_CLIENT_FORMAT_IDENTIFIER_INVALID"),
    };
    let bytes = asset.ok_or("BC_CLIENT_FORMAT_ASSET_MISSING")?;
    if bytes.is_empty() || bytes.len() > MAX_ASSET_BYTES {
        return Err("BC_CLIENT_FORMAT_ASSET_SIZE_INVALID");
    }
    // Deserialize directly into exact structs. Going through Value first would
    // silently overwrite duplicate JSON keys before they could be rejected.
    let descriptor: Descriptor =
        serde_json::from_slice(bytes).map_err(|_| "BC_CLIENT_FORMAT_JSON_INVALID")?;
    if descriptor.schema != "BC-CLIENT-FORMATS-1" {
        return Err("BC_CLIENT_FORMAT_SCHEMA_INVALID");
    }
    if descriptor.edition != edition {
        return Err("BC_CLIENT_FORMAT_EDITION_MISMATCH");
    }
    let formats = descriptor.formats;
    if [
        formats.clinic_database,
        formats.device_sync,
        formats.customer_workspace,
    ]
    .iter()
    .any(|value| *value == 0 || *value > MAX_SAFE_INTEGER)
    {
        return Err("BC_CLIENT_FORMAT_VALUE_INVALID");
    }
    Ok(json!({
        "schema": "BC-EMBEDDED-CLIENT-FORMATS-1",
        "edition": edition,
        "asset": {
            "path": ASSET_PATH,
            "bytes": bytes.len(),
            "sha256": format!("{:x}", Sha256::digest(bytes)),
        },
        "formats": formats,
    }))
}

fn write_report(writer: &mut impl Write, result: Report) -> i32 {
    let (value, status) = match result {
        Ok(value) => (value, 0),
        Err(code) => (json!({ "ok": false, "code": code }), 1),
    };
    // Serialization is compact and followed by exactly one newline. Raw parser,
    // argument, OS and asset details are never included in failure output.
    if serde_json::to_writer(&mut *writer, &value).is_err()
        || writer.write_all(b"\n").is_err()
        || writer.flush().is_err()
    {
        return 2;
    }
    status
}

// Called only on Windows, immediately after generate_context! and before any
// Builder/plugin/setup/WebView/profile/hub/tray startup. This reports only an
// embedded descriptor; it is not an installation or compatibility approval.
pub fn maybe_report<R: tauri::Runtime>(context: &tauri::Context<R>) -> Option<i32> {
    let arguments: Vec<OsString> = std::env::args_os().skip(1).collect();
    let selection = requested(&arguments)?;
    let result = match selection {
        Err(code) => Err(code),
        Ok(()) => {
            let asset = context.assets().get(&ASSET_PATH.into());
            report(&context.config().identifier, asset.as_deref())
        }
    };
    Some(write_report(&mut std::io::stdout().lock(), result))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn descriptor(edition: &str) -> Vec<u8> {
        format!(
            r#"{{"schema":"BC-CLIENT-FORMATS-1","edition":"{edition}","formats":{{"clinicDatabase":14,"deviceSync":1,"customerWorkspace":1}}}}"#
        )
        .into_bytes()
    }

    #[test]
    fn only_the_exact_explicit_flag_selects_the_early_path() {
        assert_eq!(requested(&[]), None);
        assert_eq!(requested(&[OsString::from("--ordinary-start")]), None);
        assert_eq!(requested(&[OsString::from(FLAG)]), Some(Ok(())));
        for arguments in [
            vec![OsString::from(FLAG), OsString::from("private-extra-path")],
            vec![OsString::from("private-extra-path"), OsString::from(FLAG)],
            vec![OsString::from(FLAG), OsString::from(FLAG)],
        ] {
            assert_eq!(
                requested(&arguments),
                Some(Err("BC_CLIENT_FORMAT_ARGUMENTS_INVALID"))
            );
        }
    }

    #[test]
    fn both_editions_report_exact_asset_bytes_hash_and_current_values() {
        for (identifier, edition) in [
            (crate::desktop_channel::STORE_IDENTIFIER, "store"),
            (crate::desktop_channel::HQ_IDENTIFIER, "headquarters"),
        ] {
            let bytes = descriptor(edition);
            let value = report(identifier, Some(&bytes)).unwrap();
            assert_eq!(value["schema"], "BC-EMBEDDED-CLIENT-FORMATS-1");
            assert_eq!(value["edition"], edition);
            assert_eq!(value["asset"]["path"], ASSET_PATH);
            assert_eq!(value["asset"]["bytes"], bytes.len());
            assert_eq!(
                value["asset"]["sha256"],
                format!("{:x}", Sha256::digest(&bytes))
            );
            assert_eq!(
                value["formats"],
                json!({"clinicDatabase":14,"deviceSync":1,"customerWorkspace":1})
            );
        }
        let changed = String::from_utf8(descriptor("store")).unwrap().replace(
            "\"clinicDatabase\":14",
            "\"clinicDatabase\":9007199254740991",
        );
        assert_eq!(
            report(
                crate::desktop_channel::STORE_IDENTIFIER,
                Some(changed.as_bytes())
            )
            .unwrap()["formats"]["clinicDatabase"],
            MAX_SAFE_INTEGER
        );
    }

    #[test]
    fn missing_oversize_wrong_schema_and_wrong_edition_fail_safely() {
        let identifier = crate::desktop_channel::STORE_IDENTIFIER;
        assert_eq!(
            report(identifier, None),
            Err("BC_CLIENT_FORMAT_ASSET_MISSING")
        );
        assert_eq!(
            report(identifier, Some(&[])),
            Err("BC_CLIENT_FORMAT_ASSET_SIZE_INVALID")
        );
        let mut padded = descriptor("store");
        padded.resize(MAX_ASSET_BYTES, b' ');
        assert!(report(identifier, Some(&padded)).is_ok());
        padded.push(b' ');
        assert_eq!(
            report(identifier, Some(&padded)),
            Err("BC_CLIENT_FORMAT_ASSET_SIZE_INVALID")
        );
        assert_eq!(
            report("unknown-app", Some(&descriptor("store"))),
            Err("BC_CLIENT_FORMAT_IDENTIFIER_INVALID")
        );
        assert_eq!(
            report(identifier, Some(&descriptor("headquarters"))),
            Err("BC_CLIENT_FORMAT_EDITION_MISMATCH")
        );
        let wrong_schema = String::from_utf8(descriptor("store"))
            .unwrap()
            .replace("BC-CLIENT-FORMATS-1", "other-schema");
        assert_eq!(
            report(identifier, Some(wrong_schema.as_bytes())),
            Err("BC_CLIENT_FORMAT_SCHEMA_INVALID")
        );
    }

    #[test]
    fn duplicate_extra_missing_malformed_and_non_integer_fields_are_rejected() {
        let identifier = crate::desktop_channel::STORE_IDENTIFIER;
        let valid = String::from_utf8(descriptor("store")).unwrap();
        let invalid = [
            valid.replace(
                "\"edition\":\"store\"",
                "\"edition\":\"store\",\"edition\":\"store\"",
            ),
            valid.replace("\"schema\":", "\"extra\":true,\"schema\":"),
            valid.replace(
                "\"clinicDatabase\":14",
                "\"clinicDatabase\":14,\"clinicDatabase\":15",
            ),
            valid.replace(
                "\"clinicDatabase\":14",
                "\"clinicDatabase\":14,\"clini\\u0063Database\":15",
            ),
            valid.replace("\"deviceSync\":1,", ""),
            valid.replace("\"deviceSync\":1", "\"deviceSync\":1,\"extra\":1"),
            format!("{valid}{valid}"),
            "[]".to_owned(),
            "{broken-json}".to_owned(),
        ];
        for input in invalid {
            assert_eq!(
                report(identifier, Some(input.as_bytes())),
                Err("BC_CLIENT_FORMAT_JSON_INVALID")
            );
        }
        for value in ["-1", "1.5", "true", "null", "\"1\"", "18446744073709551616"] {
            let input = valid.replace(
                "\"clinicDatabase\":14",
                &format!("\"clinicDatabase\":{value}"),
            );
            assert_eq!(
                report(identifier, Some(input.as_bytes())),
                Err("BC_CLIENT_FORMAT_JSON_INVALID")
            );
        }
        for value in ["0", "9007199254740992"] {
            let input = valid.replace(
                "\"clinicDatabase\":14",
                &format!("\"clinicDatabase\":{value}"),
            );
            assert_eq!(
                report(identifier, Some(input.as_bytes())),
                Err("BC_CLIENT_FORMAT_VALUE_INVALID")
            );
        }
        assert_eq!(
            report(identifier, Some(&[0xff])),
            Err("BC_CLIENT_FORMAT_JSON_INVALID")
        );
    }

    #[test]
    fn output_is_one_json_line_and_failures_have_only_a_safe_code() {
        let mut output = Vec::new();
        assert_eq!(
            write_report(
                &mut output,
                report(
                    crate::desktop_channel::STORE_IDENTIFIER,
                    Some(&descriptor("store"))
                )
            ),
            0
        );
        assert_eq!(output.iter().filter(|byte| **byte == b'\n').count(), 1);
        assert_eq!(output.last(), Some(&b'\n'));
        assert!(serde_json::from_slice::<Value>(&output).is_ok());
        output.clear();
        assert_eq!(
            write_report(&mut output, Err("BC_CLIENT_FORMAT_ARGUMENTS_INVALID")),
            1
        );
        assert_eq!(
            serde_json::from_slice::<Value>(&output).unwrap(),
            json!({"ok":false,"code":"BC_CLIENT_FORMAT_ARGUMENTS_INVALID"})
        );
        struct BrokenOutput;
        impl Write for BrokenOutput {
            fn write(&mut self, _: &[u8]) -> std::io::Result<usize> {
                Err(std::io::Error::new(
                    std::io::ErrorKind::BrokenPipe,
                    "private-os-error",
                ))
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        assert_eq!(
            write_report(&mut BrokenOutput, Err("BC_CLIENT_FORMAT_JSON_INVALID")),
            2
        );
    }
}
