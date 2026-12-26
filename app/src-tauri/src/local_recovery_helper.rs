//! Separate store recovery entry. This path never initializes the app or its profile.
use std::ffi::{OsStr, OsString};
use std::io::Read;
use std::os::windows::{fs::MetadataExt, process::CommandExt};
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

const FLAG: &str = "--bc-local-recovery";
const STORE: &str = crate::desktop_channel::STORE_IDENTIFIER;
const MAX_READY_BYTES: usize = 1024;

#[link(name = "user32")]
extern "system" {
    fn MessageBoxW(window: isize, text: *const u16, caption: *const u16, kind: u32) -> i32;
}
#[link(name = "shell32")]
extern "system" {
    fn ShellExecuteW(
        window: isize,
        operation: *const u16,
        file: *const u16,
        parameters: *const u16,
        directory: *const u16,
        show: i32,
    ) -> isize;
}

fn requested(arguments: &[OsString], identifier: &str) -> Option<Result<(), ()>> {
    let flag = OsStr::new(std::hint::black_box(FLAG));
    if !arguments.iter().any(|arg| {
        arg == flag
            || arg
                .to_str()
                .is_some_and(|s| s.starts_with("--bc-local-recovery="))
    }) {
        return None;
    }
    Some(
        if arguments.len() == 1 && arguments[0] == flag && identifier == STORE {
            Ok(())
        } else {
            Err(())
        },
    )
}

fn ready_url(line: &[u8]) -> Result<String, ()> {
    if line.is_empty() || line.len() > MAX_READY_BYTES {
        return Err(());
    }
    let value: serde_json::Value = serde_json::from_slice(line).map_err(|_| ())?;
    let object = value.as_object().ok_or(())?;
    if object.len() != 2
        || object.get("schema").and_then(|v| v.as_str()) != Some("BC-LOCAL-RECOVERY-READY-1")
    {
        return Err(());
    }
    let url = object.get("url").and_then(|v| v.as_str()).ok_or(())?;
    let suffix = url.strip_prefix("http://127.0.0.1:").ok_or(())?;
    let (port, token) = suffix.split_once("/#").ok_or(())?;
    let parsed = port.parse::<u16>().map_err(|_| ())?;
    if parsed == 0
        || parsed.to_string() != port
        || token.len() != 43
        || !token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err(());
    }
    Ok(url.to_owned())
}

fn read_ready(mut output: impl Read) -> Result<String, ()> {
    let mut line = Vec::new();
    loop {
        let mut byte = [0];
        if output.read(&mut byte).map_err(|_| ())? != 1 {
            return Err(());
        }
        if byte[0] == b'\n' {
            return ready_url(&line);
        }
        if line.len() == MAX_READY_BYTES {
            return Err(());
        }
        line.push(byte[0]);
    }
}

fn plain_path(path: &Path, directory: bool) -> Result<(), ()> {
    if !path.is_absolute() {
        return Err(());
    }
    let mut prefix = PathBuf::new();
    for component in path.components() {
        if matches!(component, Component::ParentDir | Component::CurDir) {
            return Err(());
        }
        prefix.push(component.as_os_str());
        if matches!(component, Component::Prefix(_)) {
            continue;
        }
        let metadata = std::fs::symlink_metadata(&prefix).map_err(|_| ())?;
        if metadata.file_type().is_symlink() || metadata.file_attributes() & 0x400 != 0 {
            return Err(());
        }
    }
    let metadata = std::fs::symlink_metadata(path).map_err(|_| ())?;
    if (directory && !metadata.is_dir()) || (!directory && !metadata.is_file()) {
        return Err(());
    }
    Ok(())
}

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(Some(0)).collect()
}

trait OwnedHelper {
    fn exited(&mut self) -> Result<bool, ()>;
    fn terminate_owned(&mut self);
}

impl OwnedHelper for Child {
    fn exited(&mut self) -> Result<bool, ()> {
        self.try_wait()
            .map(|status| status.is_some())
            .map_err(|_| ())
    }
    fn terminate_owned(&mut self) {
        // This Child handle comes only from this launch's dedicated helper.
        // No PID lookup, app executable, or browser process is ever targeted.
        let _ = self.kill();
    }
}

fn finish_failed_helper(helper: &mut impl OwnedHelper, grace: Duration) {
    let started = Instant::now();
    loop {
        match helper.exited() {
            Ok(true) => return,
            Err(()) => break,
            Ok(false) => {}
        }
        let remaining = grace.saturating_sub(started.elapsed());
        if remaining.is_zero() {
            break;
        }
        std::thread::sleep(remaining.min(Duration::from_millis(20)));
    }
    helper.terminate_owned();
    // Never block the error message on wait() or the stdout reader. A damaged
    // helper could ignore EOF or have passed its stdout handle to a descendant.
}

fn launch() -> Result<(), ()> {
    let app = std::env::current_exe().map_err(|_| ())?;
    plain_path(&app, false)?;
    let root = app.parent().ok_or(())?;
    plain_path(root, true)?;
    let runtime = root
        .join("paired-hub")
        .join("bodyconditioner-paired-hub.exe");
    let script = root
        .join("paired-hub")
        .join("scripts")
        .join("start-local-recovery-helper.mjs");
    plain_path(&runtime, false)?;
    plain_path(&script, false)?;
    let mut command = Command::new(&runtime);
    crate::desktop_channel::configure_child(&mut command);
    let mut child = command
        .arg(&script)
        .arg("--app")
        .arg(&app)
        .current_dir(root)
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .creation_flags(0x0800_0000)
        .spawn()
        .map_err(|_| ())?;
    // Holding this pipe keeps only our helper alive. Closing it asks the helper
    // to stop normally; neither this mode nor its failure path kills the app.
    let keepalive = child.stdin.take();
    let (sender, receiver) = mpsc::sync_channel(1);
    let output = child.stdout.take();
    let reader = std::thread::spawn(move || {
        let result = output.ok_or(()).and_then(read_ready);
        let _ = sender.send(result);
    });
    let result = receiver
        .recv_timeout(Duration::from_secs(10))
        .map_err(|_| ())
        .and_then(|v| v)
        .and_then(|url| {
            let operation = wide("open");
            let file = wide(&url);
            let opened = unsafe {
                ShellExecuteW(
                    0,
                    operation.as_ptr(),
                    file.as_ptr(),
                    std::ptr::null(),
                    std::ptr::null(),
                    1,
                )
            };
            if opened > 32 {
                Ok(())
            } else {
                Err(())
            }
        });
    if result.is_err() {
        drop(keepalive);
        finish_failed_helper(&mut child, Duration::from_secs(2));
        drop(reader);
    } else {
        let status = child.wait().map_err(|_| ())?;
        drop(keepalive);
        let _ = reader.join();
        return if status.success() { Ok(()) } else { Err(()) };
    }
    result
}

pub fn maybe_run(identifier: &str) -> Option<i32> {
    let arguments: Vec<_> = std::env::args_os().skip(1).collect();
    let request = requested(&arguments, identifier)?;
    if request.and_then(|_| launch()).is_ok() {
        return Some(0);
    }
    let text = wide("복구 도우미를 열지 못했습니다. 시작 메뉴의 바디컨디셔너 복구 도우미를 다시 열어 주세요. 같은 문제가 계속되면 설치 구성을 확인해야 합니다.");
    let caption = wide("바디컨디셔너 복구 도우미");
    unsafe {
        MessageBoxW(0, text.as_ptr(), caption.as_ptr(), 0x10);
    }
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn args(values: &[&str]) -> Vec<OsString> {
        values.iter().map(OsString::from).collect()
    }
    fn ready(url: &str) -> Vec<u8> {
        serde_json::to_vec(
            &serde_json::json!({ "schema": "BC-LOCAL-RECOVERY-READY-1", "url": url }),
        )
        .unwrap()
    }
    #[test]
    fn entry_is_exact_and_store_only() {
        assert_eq!(requested(&args(&[]), STORE), None);
        assert_eq!(requested(&args(&["--other"]), STORE), None);
        assert_eq!(requested(&args(&[FLAG]), STORE), Some(Ok(())));
        for values in [
            &[FLAG, "extra"][..],
            &[FLAG, FLAG][..],
            &["--bc-local-recovery=1"][..],
        ] {
            assert_eq!(requested(&args(values), STORE), Some(Err(())));
        }
        for identifier in ["kr.co.bodyconditioner.headquarters", "unknown"] {
            assert_eq!(requested(&args(&[FLAG]), identifier), Some(Err(())));
        }
    }
    #[test]
    fn ready_accepts_only_exact_loopback_and_token() {
        let token = "A".repeat(43);
        let valid = format!("http://127.0.0.1:12345/#{token}");
        assert_eq!(ready_url(&ready(&valid)), Ok(valid.clone()));
        for url in [
            format!("http://127.0.0.1:0/#{token}"),
            format!("http://127.0.0.1:65536/#{token}"),
            format!("http://127.0.0.1:012345/#{token}"),
            format!("http://localhost:12345/#{token}"),
            format!("https://127.0.0.1:12345/#{token}"),
            format!("http://127.0.0.1:12345/#{token}/"),
            format!("http://127.0.0.1:12345/?x=1#{token}"),
            valid.replace('A', "+"),
        ] {
            assert!(ready_url(&ready(&url)).is_err(), "{url}");
        }
        assert!(ready_url(b"{}").is_err());
        assert!(ready_url(&vec![b' '; MAX_READY_BYTES + 1]).is_err());
        assert!(ready_url(
            &serde_json::to_vec(&serde_json::json!({"schema":"wrong", "url":valid})).unwrap()
        )
        .is_err());
        assert!(ready_url(&serde_json::to_vec(&serde_json::json!({"schema":"BC-LOCAL-RECOVERY-READY-1", "url":valid, "extra":true})).unwrap()).is_err());
    }
    #[test]
    fn first_line_requires_newline_and_is_bounded() {
        let value = ready(&format!("http://127.0.0.1:1/#{}", "_".repeat(43)));
        assert!(read_ready(value.as_slice()).is_err());
        let mut with_newline = value;
        with_newline.extend_from_slice(b"\nignored extra output");
        assert!(read_ready(with_newline.as_slice()).is_ok());
        assert!(read_ready(vec![b'X'; MAX_READY_BYTES + 1].as_slice()).is_err());
    }
    struct FakeHelper {
        polls: std::collections::VecDeque<Result<bool, ()>>,
        terminated: usize,
    }
    impl OwnedHelper for FakeHelper {
        fn exited(&mut self) -> Result<bool, ()> {
            self.polls.pop_front().unwrap_or(Ok(false))
        }
        fn terminate_owned(&mut self) {
            self.terminated += 1;
        }
    }
    #[test]
    fn failure_cleanup_preserves_graceful_exit() {
        let mut helper = FakeHelper {
            polls: [Ok(false), Ok(true)].into(),
            terminated: 0,
        };
        finish_failed_helper(&mut helper, Duration::from_millis(100));
        assert_eq!(helper.terminated, 0);
        assert!(helper.polls.is_empty());
    }
    #[test]
    fn failure_cleanup_terminates_only_owned_helper_after_deadline_or_poll_error() {
        for poll in [Ok(false), Err(())] {
            let mut helper = FakeHelper {
                polls: [poll].into(),
                terminated: 0,
            };
            finish_failed_helper(&mut helper, Duration::ZERO);
            assert_eq!(helper.terminated, 1);
            assert!(helper.polls.is_empty());
        }
        let mut exited = FakeHelper {
            polls: [Ok(true)].into(),
            terminated: 0,
        };
        finish_failed_helper(&mut exited, Duration::ZERO);
        assert_eq!(exited.terminated, 0);
    }
}
