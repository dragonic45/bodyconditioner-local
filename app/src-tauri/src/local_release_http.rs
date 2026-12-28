//! Synchronous, credential-free HTTPS on the updater's blocking worker.
//! WinHTTP defaults for certificate validation stay in force.
use super::{UpdateResult, INVALID, OFFLINE};
use std::{
    ffi::c_void,
    ptr::null,
    ptr::null_mut,
    time::{Duration, Instant},
};

const MANIFEST_HOST: &str = "raw.githubusercontent.com";
const MANIFEST_PATH: &str = "/dragonic45/bodyconditioner-local/main/updates/windows.json";
const REPOSITORY: &str = "github.com";
const CDN: &str = "release-assets.githubusercontent.com";
const NO_PROXY: u32 = 1;
const SECURE: u32 = 0x00800000;
const DISABLE_FEATURE: u32 = 63;
const NO_COOKIES_REDIRECTS_AUTH: u32 = 1 | 2 | 4;
const STATUS_AS_NUMBER: u32 = 19 | 0x20000000;
const LOCATION: u32 = 33;
type Handle = *mut c_void;
#[link(name = "winhttp")]
extern "system" {
    fn WinHttpOpen(
        agent: *const u16,
        access: u32,
        proxy: *const u16,
        bypass: *const u16,
        flags: u32,
    ) -> Handle;
    fn WinHttpSetTimeouts(h: Handle, resolve: i32, connect: i32, send: i32, receive: i32) -> i32;
    fn WinHttpConnect(h: Handle, server: *const u16, port: u16, reserved: u32) -> Handle;
    fn WinHttpOpenRequest(
        h: Handle,
        verb: *const u16,
        path: *const u16,
        version: *const u16,
        referer: *const u16,
        accepts: *const *const u16,
        flags: u32,
    ) -> Handle;
    fn WinHttpSetOption(h: Handle, option: u32, value: *const c_void, bytes: u32) -> i32;
    fn WinHttpSendRequest(
        h: Handle,
        headers: *const u16,
        length: u32,
        body: *const c_void,
        body_len: u32,
        total: u32,
        context: usize,
    ) -> i32;
    fn WinHttpReceiveResponse(h: Handle, reserved: *mut c_void) -> i32;
    fn WinHttpQueryHeaders(
        h: Handle,
        query: u32,
        name: *const u16,
        result: *mut c_void,
        bytes: *mut u32,
        index: *mut u32,
    ) -> i32;
    fn WinHttpReadData(h: Handle, buffer: *mut c_void, len: u32, read: *mut u32) -> i32;
    fn WinHttpCloseHandle(h: Handle) -> i32;
}
struct Owned(Handle);
impl Owned {
    fn new(h: Handle) -> UpdateResult<Self> {
        if h.is_null() {
            Err(OFFLINE)
        } else {
            Ok(Self(h))
        }
    }
}
impl Drop for Owned {
    fn drop(&mut self) {
        unsafe {
            WinHttpCloseHandle(self.0);
        }
    }
}
fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(Some(0)).collect()
}

fn redirect(url: &str) -> UpdateResult<(&'static str, String)> {
    if !url
        .bytes()
        .all(|b| b.is_ascii_graphic() && b != b'\\' && b != b'#')
    {
        return Err(INVALID);
    }
    let (authority, object) = url
        .strip_prefix("https://")
        .and_then(|s| s.split_once('/'))
        .ok_or(INVALID)?;
    let host = match authority {
        REPOSITORY => REPOSITORY,
        CDN => CDN,
        _ => return Err(INVALID),
    };
    if object.is_empty() || object.starts_with('/') {
        return Err(INVALID);
    }
    Ok((host, format!("/{object}")))
}

pub(super) fn manifest() -> UpdateResult<Vec<u8>> {
    let mut raw = Vec::new();
    get(None, super::MAX_ENVELOPE as u64, |buf| {
        raw.extend_from_slice(buf);
        Ok(())
    })?;
    Ok(raw)
}

pub(super) fn download(
    release: &super::Release,
    write: impl FnMut(&[u8]) -> UpdateResult<()>,
) -> UpdateResult<()> {
    let path = format!(
        "/dragonic45/bodyconditioner-local/releases/download/{}/{}",
        release.tag, release.file
    );
    get(Some(path), release.bytes, write)
}

fn get(
    asset: Option<String>,
    limit: u64,
    mut write: impl FnMut(&[u8]) -> UpdateResult<()>,
) -> UpdateResult<()> {
    let start = Instant::now();
    let downloading = asset.is_some();
    let budget = Duration::from_secs(if downloading { 1800 } else { 25 });
    let (mut host, mut path) = match asset {
        None => (MANIFEST_HOST, MANIFEST_PATH.to_owned()),
        Some(path) => (REPOSITORY, path),
    };
    // All strings are NUL-terminated and live through the synchronous call.
    // Handles are closed request -> connection -> session, also on early failure.
    unsafe {
        let session = Owned::new(WinHttpOpen(
            wide("BodyConditioner-Local").as_ptr(),
            NO_PROXY,
            null(),
            null(),
            0,
        ))?;
        if WinHttpSetTimeouts(
            session.0,
            5000,
            5000,
            5000,
            if downloading { 30000 } else { 10000 },
        ) == 0
        {
            return Err(OFFLINE);
        }
        for hop in 0..=3 {
            if start.elapsed() > budget {
                return Err(OFFLINE);
            }
            let conn = Owned::new(WinHttpConnect(session.0, wide(host).as_ptr(), 443, 0))?;
            let request = Owned::new(WinHttpOpenRequest(
                conn.0,
                wide("GET").as_ptr(),
                wide(&path).as_ptr(),
                null(),
                null(),
                null(),
                SECURE,
            ))?;
            if WinHttpSetOption(
                request.0,
                DISABLE_FEATURE,
                (&NO_COOKIES_REDIRECTS_AUTH as *const u32).cast(),
                4,
            ) == 0
            {
                return Err(INVALID);
            }
            if WinHttpSendRequest(request.0, null(), 0, null(), 0, 0, 0) == 0
                || WinHttpReceiveResponse(request.0, null_mut()) == 0
            {
                return Err(OFFLINE);
            }
            let mut status = 0u32;
            let mut bytes = 4;
            if WinHttpQueryHeaders(
                request.0,
                STATUS_AS_NUMBER,
                null(),
                (&mut status as *mut u32).cast(),
                &mut bytes,
                null_mut(),
            ) == 0
                || bytes != 4
            {
                return Err(INVALID);
            }
            match status {
                200 => {}
                301 | 302 | 303 | 307 | 308 if downloading && hop < 3 => {
                    let mut location = vec![0u16; 16384];
                    bytes = (location.len() * 2) as u32;
                    if WinHttpQueryHeaders(
                        request.0,
                        LOCATION,
                        null(),
                        location.as_mut_ptr().cast(),
                        &mut bytes,
                        null_mut(),
                    ) == 0
                        || bytes % 2 != 0
                        || bytes as usize > location.len() * 2
                    {
                        return Err(INVALID);
                    }
                    (host, path) = redirect(
                        &String::from_utf16(&location[..bytes as usize / 2])
                            .map_err(|_| INVALID)?,
                    )?;
                    continue;
                }
                300..=399 => return Err(INVALID),
                _ => return Err(OFFLINE),
            }
            let mut buf = vec![0u8; 128 * 1024];
            let mut total = 0u64;
            loop {
                if start.elapsed() > budget {
                    return Err(OFFLINE);
                }
                let mut count = 0;
                if WinHttpReadData(
                    request.0,
                    buf.as_mut_ptr().cast(),
                    buf.len() as u32,
                    &mut count,
                ) == 0
                {
                    return Err(OFFLINE);
                }
                if count == 0 {
                    return if downloading && total != limit {
                        Err(INVALID)
                    } else {
                        Ok(())
                    };
                }
                total += u64::from(count);
                if total > limit {
                    return Err(INVALID);
                }
                write(&buf[..count as usize])?;
            }
        }
    }
    Err(INVALID)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_exact_release_hosts() {
        assert_eq!(
            redirect("https://release-assets.githubusercontent.com/x?test=1%2B2"),
            Ok((CDN, "/x?test=1%2B2".into()))
        );
        assert!(redirect("https://github.com/x").is_ok());
        for bad in [
            "http://github.com/x",
            "https://github.com.example/x",
            "https://github.com@other/x",
            "https://github.com:444/x",
            "https://github.com//other",
            "https://github.com/\\x",
            "https://github.com/x#x",
            "https://github.com/x\r\n",
            "https://raw.githubusercontent.com/x",
        ] {
            assert!(redirect(bad).is_err());
        }
    }
}
