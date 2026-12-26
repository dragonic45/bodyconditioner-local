// One short-lived, UAC-approved, READ-ONLY status worker per active volume.
// The charting app stays unelevated. The worker only emits authenticated status
// over a random loopback port; it cannot receive commands or access customer DBs.
use crate::clinic_storage::{StorageResult, VolumeEvidence};
use base64::{engine::general_purpose::STANDARD, Engine};
use ring::hmac;
use serde::Deserialize;
use serde_json::json;
use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope { body: String, mac: String }
#[derive(Clone, Deserialize)]
#[serde(rename_all="camelCase", deny_unknown_fields)]
struct Proof {
    schema: String, challenge: String, kind: String, volume_id: String,
    sequence: u64, captured_at: u64, evidence: Option<VolumeEvidence>, code: Option<String>,
}
struct Session { latest: Arc<Mutex<Option<Proof>>> }
#[derive(Default)]
pub(crate) struct VolumeProbeBroker { sessions: Mutex<BTreeMap<String, Session>> }
fn now_ms() -> StorageResult<u64> {
    Ok(SystemTime::now().duration_since(UNIX_EPOCH).map_err(|_| "STORAGE_CLOCK_UNAVAILABLE")?.as_millis() as u64)
}
fn current(proof: &Proof, now: u64) -> bool { now.saturating_sub(proof.captured_at) <= 20_000 && proof.captured_at <= now.saturating_add(2_000) }
fn verify(line: &[u8], key: &[u8], challenge: &str, volume: &str, previous: Option<u64>, now: u64) -> StorageResult<Proof> {
    if line.len() > 8192 { return Err("STORAGE_PROBE_PROOF_INVALID".into()); }
    let envelope: Envelope = serde_json::from_slice(line).map_err(|_| "STORAGE_PROBE_PROOF_INVALID")?;
    let mac = STANDARD.decode(envelope.mac).map_err(|_| "STORAGE_PROBE_PROOF_INVALID")?;
    hmac::verify(&hmac::Key::new(hmac::HMAC_SHA256, key), envelope.body.as_bytes(), &mac).map_err(|_| "STORAGE_PROBE_PROOF_INVALID")?;
    let proof: Proof = serde_json::from_str(&envelope.body).map_err(|_| "STORAGE_PROBE_PROOF_INVALID")?;
    if proof.schema != "BC-VOLUME-PROOF-1" || proof.challenge != challenge || proof.volume_id != volume || !current(&proof, now)
        || !matches!(proof.kind.as_str(), "hello" | "status") || previous.is_some_and(|p| proof.sequence <= p)
        || (proof.kind == "hello" && (previous.is_some() || proof.sequence != 0 || proof.evidence.is_some()))
        || (proof.kind == "status" && (proof.sequence == 0 || proof.evidence.as_ref().is_some_and(|v| v.volume_id != volume))) {
        return Err("STORAGE_PROBE_PROOF_INVALID".into());
    }
    Ok(proof)
}
fn consume(stream: TcpStream, key: &[u8], challenge: &str, volume: &str, latest: &Mutex<Option<Proof>>) -> StorageResult<()> {
    // Accepted Windows sockets inherit the listener's nonblocking mode.
    // The bounded reader below uses a timeout, not polling/WouldBlock retries.
    stream.set_nonblocking(false).map_err(|_| "STORAGE_PROBE_UNAVAILABLE")?;
    stream.set_read_timeout(Some(Duration::from_secs(20))).map_err(|_| "STORAGE_PROBE_UNAVAILABLE")?;
    let mut reader = BufReader::new(stream); let mut previous = None;
    loop {
        // Bound allocation even for an unauthenticated loopback peer.
        let mut line = Vec::new();
        loop {
            let bytes = reader.fill_buf().map_err(|_| "STORAGE_PROBE_UNAVAILABLE")?;
            if bytes.is_empty() { return Err("STORAGE_PROBE_UNAVAILABLE".into()); }
            let count = bytes.iter().position(|v| *v == b'\n').map(|p| p+1).unwrap_or(bytes.len());
            if line.len()+count > 8192 { return Err("STORAGE_PROBE_PROOF_INVALID".into()); }
            line.extend_from_slice(&bytes[..count]); reader.consume(count);
            if line.last() == Some(&b'\n') { break; }
        }
        let proof = verify(&line, key, challenge, volume, previous, now_ms()?)?;
        if previous.is_none() && proof.kind != "hello" { return Err("STORAGE_PROBE_PROOF_INVALID".into()); }
        previous = Some(proof.sequence);
        if proof.kind == "status" { *latest.lock().map_err(|_| "STORAGE_BUSY")? = Some(proof); }
    }
}
impl VolumeProbeBroker {
    pub fn evidence(&self, volume: &str) -> StorageResult<VolumeEvidence> {
        let sessions = self.sessions.lock().map_err(|_| "STORAGE_BUSY")?;
        let session = sessions.get(volume).ok_or("STORAGE_PROBE_APPROVAL_REQUIRED")?;
        let current_proof = session.latest.lock().map_err(|_| "STORAGE_BUSY")?;
        let proof = current_proof.as_ref().filter(|p| current(p, now_ms().unwrap_or(0))).ok_or("STORAGE_PROTECTION_UNVERIFIED")?;
        if proof.code.is_some() { return Err("STORAGE_PROTECTION_UNVERIFIED".into()); }
        proof.evidence.clone().ok_or_else(|| "STORAGE_PROTECTION_UNVERIFIED".into())
    }
    pub fn approve(&self, executable: &Path, volume: &str) -> StorageResult<()> {
        if self.evidence(volume).is_ok() { return Ok(()); }
        let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).map_err(|_| "STORAGE_PROBE_UNAVAILABLE")?;
        listener.set_nonblocking(true).map_err(|_| "STORAGE_PROBE_UNAVAILABLE")?;
        let mut key = [0_u8; 32]; getrandom::fill(&mut key).map_err(|_| "STORAGE_RANDOM_FAILED")?;
        let mut nonce = [0_u8; 16]; getrandom::fill(&mut nonce).map_err(|_| "STORAGE_RANDOM_FAILED")?;
        let challenge: String = nonce.iter().map(|v| format!("{v:02x}")).collect();
        let config = json!({"parentPid":std::process::id(),"port":listener.local_addr().map_err(|_| "STORAGE_PROBE_UNAVAILABLE")?.port(),
            "volumeId":volume,"challenge":challenge,"key":STANDARD.encode(key)});
        let config64 = STANDARD.encode(serde_json::to_vec(&config).map_err(|_| "STORAGE_METADATA_INVALID")?);
        let script = format!("$bcConfig = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('{config64}')) | ConvertFrom-Json\n{}\n{}",
            include_str!("storage_volume_query.ps1"), include_str!("storage_volume_worker.ps1"));
        let encoded = STANDARD.encode(script.encode_utf16().flat_map(u16::to_le_bytes).collect::<Vec<_>>());
        let latest = Arc::new(Mutex::new(None));
        self.sessions.lock().map_err(|_| "STORAGE_BUSY")?.insert(volume.into(), Session { latest:latest.clone() });
        let expected_volume = volume.to_string();
        std::thread::Builder::new().name("bc-volume-proof".into()).spawn(move || {
            let deadline = Instant::now()+Duration::from_secs(120);
            while Instant::now()<deadline {
                match listener.accept() {
                    Ok((stream,_)) => {
                        let _ = consume(stream,&key,&challenge,&expected_volume,&latest);
                        if latest.lock().ok().is_some_and(|v| v.is_some()) { break; }
                    }
                    Err(e) if e.kind()==std::io::ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(50)),
                    Err(_) => break,
                }
            }
            key.fill(0);
            if let Ok(mut value)=latest.lock() { *value=None; }
        }).map_err(|_| "STORAGE_PROBE_UNAVAILABLE")?;
        // Encoded worker configuration travels through stdin of the unelevated
        // launcher, not its command line. The elevated child can only run the
        // embedded fixed read-only script and is tied to this parent lifetime.
        let launcher = "$ErrorActionPreference='Stop';try {$bcEncoded=[Console]::In.ReadToEnd(); $bcChild=Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList @('-NoProfile','-NonInteractive','-WindowStyle','Hidden','-EncodedCommand',$bcEncoded) -Verb RunAs -WindowStyle Hidden -PassThru; if($null -eq $bcChild){exit 2}} catch {exit 3}";
        let mut child = Command::new(executable).args(["-NoProfile","-NonInteractive","-Command",launcher])
            .stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null()).creation_flags(0x0800_0000)
            .spawn().map_err(|_| "STORAGE_PROBE_UNAVAILABLE")?;
        child.stdin.take().ok_or("STORAGE_PROBE_UNAVAILABLE")?.write_all(encoded.as_bytes()).map_err(|_| "STORAGE_PROBE_UNAVAILABLE")?;
        let deadline=Instant::now()+Duration::from_secs(90);
        loop {
            if let Some(exit)=child.try_wait().map_err(|_| "STORAGE_PROBE_UNAVAILABLE")? {
                if !exit.success() { return Err("STORAGE_PROBE_APPROVAL_CANCELLED".into()); }
                break;
            }
            if Instant::now()>=deadline { let _=child.kill();let _=child.wait();return Err("STORAGE_PROBE_TIMEOUT".into()); }
            std::thread::sleep(Duration::from_millis(50));
        }
        let deadline=Instant::now()+Duration::from_secs(15);
        while Instant::now()<deadline {
            if self.evidence(volume).is_ok() { return Ok(()); }
            std::thread::sleep(Duration::from_millis(50));
        }
        Err("STORAGE_PROTECTION_UNVERIFIED".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn signed(body: serde_json::Value, key:&[u8]) -> Vec<u8> {
        let text=body.to_string(); let mac=hmac::sign(&hmac::Key::new(hmac::HMAC_SHA256,key),text.as_bytes());
        json!({"body":text,"mac":STANDARD.encode(mac.as_ref())}).to_string().into_bytes()
    }
    fn proof() -> serde_json::Value { json!({"schema":"BC-VOLUME-PROOF-1","challenge":"test-session","kind":"status","volumeId":"test-volume", "sequence":1,"capturedAt":100_000,"evidence":null,"code":"STORAGE_PROTECTION_UNVERIFIED"}) }
    #[test]
    fn proof_authentication_scope_freshness_and_monotonicity_are_required() {
        let key=b"synthetic-verification-key";let body=proof();let bytes=signed(body.clone(),key);
        assert!(verify(&bytes,key,"test-session","test-volume",Some(0),100_000).is_ok());
        assert!(verify(&bytes,b"other-key","test-session","test-volume",Some(0),100_000).is_err());
        assert!(verify(&bytes,key,"other-session","test-volume",Some(0),100_000).is_err());
        assert!(verify(&bytes,key,"test-session","other-volume",Some(0),100_000).is_err());
        assert!(verify(&bytes,key,"test-session","test-volume",Some(1),100_000).is_err());
        assert!(verify(&bytes,key,"test-session","test-volume",Some(0),120_001).is_err());
        assert!(verify(&bytes,key,"test-session","test-volume",Some(0),97_999).is_err());
        let mut forged=body;forged["code"]=serde_json::Value::Null;
        let mut envelope:serde_json::Value=serde_json::from_slice(&bytes).unwrap();envelope["body"]=json!(forged.to_string());
        assert!(verify(&serde_json::to_vec(&envelope).unwrap(),key,"test-session","test-volume",Some(0),100_000).is_err());
    }
    #[test]
    fn status_failure_is_not_returned_as_safe_evidence() {
        let broker=VolumeProbeBroker::default();
        let mut body=proof();body["capturedAt"]=json!(now_ms().unwrap());
        broker.sessions.lock().unwrap().insert("test-volume".into(),Session {latest:Arc::new(Mutex::new(Some(serde_json::from_value(body).unwrap())))});
        assert!(broker.evidence("test-volume").is_err());
        assert!(broker.evidence("unknown-volume").is_err());
    }
    #[test]
    fn powershell_worker_and_native_reader_interoperate_with_synthetic_status_without_elevation() {
        let listener=TcpListener::bind((std::net::Ipv4Addr::LOCALHOST,0)).unwrap();
        listener.set_nonblocking(true).unwrap();
        let key=[77_u8;32];
        let config=json!({"parentPid":std::process::id(),"port":listener.local_addr().unwrap().port(),
            "volumeId":"synthetic-volume","challenge":"synthetic-session","key":STANDARD.encode(key)});
        let encoded_config=STANDARD.encode(config.to_string());
        // The production worker/encoding/stream/HMAC are used. ONLY its fixed
        // volume-query function is replaced; no real disk query/UAC is run.
        let script=format!("$bcConfig=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('{encoded_config}'))|ConvertFrom-Json\nfunction Get-BCVolumeEvidence([string]$id) {{ return @{{volumeId=$id;persistentId='synthetic-id';fileSystem='NTFS';driveType=3;conversion=1;protection=1;locked=$false}} }}\n{}",include_str!("storage_volume_worker.ps1"));
        let executable=std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("System32/WindowsPowerShell/v1.0/powershell.exe");
        let encoded=STANDARD.encode(script.encode_utf16().flat_map(u16::to_le_bytes).collect::<Vec<_>>());
        let mut child=Command::new(executable).args(["-NoProfile","-NonInteractive","-EncodedCommand",&encoded])
            .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).creation_flags(0x0800_0000).spawn().unwrap();
        let deadline=Instant::now()+Duration::from_secs(10);
        let result=(|| -> StorageResult<()> {
            let stream=loop { match listener.accept() {
                Ok((stream,_))=>break stream,
                Err(e) if e.kind()==std::io::ErrorKind::WouldBlock && Instant::now()<deadline => std::thread::sleep(Duration::from_millis(30)),
                _ => return Err("test worker did not connect".into()),
            }};
            stream.set_nonblocking(false).map_err(|e| e.to_string())?;
            stream.set_read_timeout(Some(Duration::from_secs(5))).map_err(|e| e.to_string())?;
            let mut reader=BufReader::new(stream);let mut line=Vec::new();reader.read_until(b'\n',&mut line).map_err(|e| e.to_string())?;
            let hello=verify(&line,&key,"synthetic-session","synthetic-volume",None,now_ms()?)?;
            if hello.kind!="hello" { return Err("missing worker handshake".into()); }
            line.clear();reader.read_until(b'\n',&mut line).map_err(|e| e.to_string())?;
            let value=verify(&line,&key,"synthetic-session","synthetic-volume",Some(0),now_ms()?)?;
            value.evidence.ok_or("missing synthetic evidence")?.require_protected()?;
            Ok(())
        })();
        let _=child.kill();let _=child.wait();result.unwrap();
    }
}
