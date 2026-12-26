const VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const PLATFORMS = new Set(["windows", "android"]);

// Build/source metadata must never impersonate the installed native package.
export function createAppVersionStore({ native = false, buildVersion = null, invoke = null, timeoutMs = 5000 } = {}) {
  const build = VERSION.test(buildVersion ?? "") ? buildVersion : null;
  let snapshot = Object.freeze({ version: native ? null : build, buildVersion: build,
    platform: native ? "native" : "browser", source: native ? "loading" : "web_build", versionCode: null });
  let pending = null;
  const listeners = new Set();
  const publish = (value) => { snapshot = Object.freeze(value); for (const listener of listeners) listener(); };
  const load = ({ retry = false } = {}) => {
    if (!native || snapshot.source === "native" || (!retry && snapshot.source === "unavailable")) return Promise.resolve(snapshot);
    if (pending) return pending;
    let timer;
    const request = Promise.race([
      Promise.resolve().then(() => invoke("app_build_info")),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("VERSION_TIMEOUT")), timeoutMs); }),
    ]).then((result) => {
      if (!result || !VERSION.test(result.version ?? "") || !PLATFORMS.has(result.platform)
        || (result.platform === "android" && (!Number.isSafeInteger(result.versionCode) || result.versionCode < 1))) throw new Error("VERSION_INVALID");
      publish({ version: result.version, buildVersion: build, platform: result.platform, source: "native",
        versionCode: result.platform === "android" ? result.versionCode : null });
      return snapshot;
    }).catch(() => {
      publish({ ...snapshot, version: null, versionCode: null, source: "unavailable" });
      return snapshot;
    }).finally(() => { clearTimeout(timer); if (pending === request) pending = null; });
    pending = request;
    return request;
  };
  return { getSnapshot: () => snapshot, subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); }, load };
}

export function appVersionLabel(info) {
  const platform = info.platform === "windows" ? "PC" : info.platform === "android" ? "Android" : info.platform === "browser" ? "웹 미리보기" : "설치 앱";
  return `${platform} · ${info.version ?? (info.source === "loading" ? "버전 확인 중" : "버전 확인 필요")}`;
}
