import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";

export const ANDROID_PACKAGE_MANIFEST_FILE = "manifest.json";
export const ANDROID_PACKAGE_APK_FILE = "app.apk";
export const ANDROID_PACKAGE_CHUNK_BYTES = 512 * 1024;
const MAX_APK_BYTES = 150_000_000n;

export const ANDROID_PACKAGE_ERROR_CODES = Object.freeze({
  INVALID_REQUEST: "ANDROID_PACKAGE_INVALID_REQUEST",
  UNAVAILABLE: "ANDROID_PACKAGE_UNAVAILABLE",
  STALE_PACKAGE: "ANDROID_PACKAGE_STALE",
  CHUNK_OUT_OF_RANGE: "ANDROID_PACKAGE_CHUNK_OUT_OF_RANGE",
});

class AndroidPackageServiceError extends Error {
  constructor(code, message, statusCode = 400) {
    super(message);
    this.name = "AndroidPackageServiceError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex").toUpperCase();
}

function text(value) {
  return String(value ?? "").trim();
}

function publicUnavailable(reason) {
  return {
    ok: true,
    available: false,
    reason,
    syntheticDataOnly: true,
    realCustomerDataAllowed: false,
  };
}

function validateManifest(raw, apkSize, actualSha256) {
  const allowedKeys = new Set([
    "packageId",
    "versionName",
    "versionCode",
    "bytes",
    "sha256",
    "signerSha256",
    "abi",
    "fileName",
    "syntheticDataOnly",
    "realCustomerDataAllowed",
  ]);
  for (const key of Object.keys(raw ?? {})) {
    if (!allowedKeys.has(key)) {
      throw new AndroidPackageServiceError(
        ANDROID_PACKAGE_ERROR_CODES.INVALID_REQUEST,
        "Android 패키지 manifest에 허용되지 않은 필드가 있습니다.",
      );
    }
  }
  const manifest = {
    packageId: text(raw?.packageId),
    versionName: text(raw?.versionName),
    versionCode: Number(raw?.versionCode),
    bytes: Number(raw?.bytes),
    sha256: text(raw?.sha256).toUpperCase(),
    signerSha256: text(raw?.signerSha256).toUpperCase(),
    abi: Array.isArray(raw?.abi) ? raw.abi.map(text).filter(Boolean) : [text(raw?.abi)].filter(Boolean),
    fileName: text(raw?.fileName),
  };
  if (
    !/^[A-Za-z0-9._-]{1,96}$/.test(manifest.packageId)
    || !manifest.versionName
    || !Number.isSafeInteger(manifest.versionCode)
    || manifest.versionCode < 1
    || manifest.bytes !== apkSize
    || !/^[A-F0-9]{64}$/.test(manifest.sha256)
    || manifest.sha256 !== actualSha256
    || !/^[A-F0-9]{64}$/.test(manifest.signerSha256)
    || !manifest.abi.includes("arm64-v8a")
    || manifest.fileName !== ANDROID_PACKAGE_APK_FILE
    || (raw.syntheticDataOnly !== undefined && raw.syntheticDataOnly !== true)
    || (raw.realCustomerDataAllowed !== undefined && raw.realCustomerDataAllowed !== false)
  ) {
    throw new AndroidPackageServiceError(
      ANDROID_PACKAGE_ERROR_CODES.UNAVAILABLE,
      "Android 패키지 manifest와 고정 APK 파일이 일치하지 않습니다.",
      503,
    );
  }
  return manifest;
}

export function createAndroidPackageService({
  packageDir = resolve(process.cwd(), "server", "android-package"),
  chunkBytes = ANDROID_PACKAGE_CHUNK_BYTES,
} = {}) {
  const resolvedPackageDir = resolve(packageDir);
  const manifestPath = resolve(resolvedPackageDir, ANDROID_PACKAGE_MANIFEST_FILE);
  const apkPath = resolve(resolvedPackageDir, ANDROID_PACKAGE_APK_FILE);
  const safeChunkBytes = Math.min(ANDROID_PACKAGE_CHUNK_BYTES, Math.max(1, Number(chunkBytes) || ANDROID_PACKAGE_CHUNK_BYTES));
  let verifiedPackage = null;

  function loadPackage() {
    const unavailable = (reason) => {
      verifiedPackage = null;
      return { available: false, reason };
    };
    if (!existsSync(manifestPath)) return unavailable("manifest_missing");
    if (!existsSync(apkPath)) return unavailable("apk_missing");
    const stat = statSync(apkPath, { bigint: true });
    if (!stat.isFile()) return unavailable("apk_not_file");
    if (stat.size < 1n || stat.size > MAX_APK_BYTES) return unavailable("apk_size_invalid");
    const identity = [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
    try {
      const manifestText = readFileSync(manifestPath, "utf8");
      // Keep the verified bytes with their manifest so status and chunk calls
      // cannot mix files when the PC's APK is replaced during a download.
      if (verifiedPackage?.identity === identity && verifiedPackage.manifestText === manifestText) return verifiedPackage;
      verifiedPackage = null;
      const apkBytes = readFileSync(apkPath);
      const manifest = validateManifest(JSON.parse(manifestText), apkBytes.length, sha256Hex(apkBytes));
      verifiedPackage = {
        available: true,
        identity,
        manifestText,
        manifest,
        apkBytes,
        chunkCount: Math.ceil(apkBytes.length / safeChunkBytes),
      };
      return verifiedPackage;
    } catch (error) {
      if (error instanceof AndroidPackageServiceError) throw error;
      return unavailable("manifest_invalid");
    }
  }

  function status() {
    const loaded = loadPackage();
    if (!loaded.available) return publicUnavailable(loaded.reason);
    return {
      ok: true,
      available: true,
      packageId: loaded.manifest.packageId,
      versionName: loaded.manifest.versionName,
      versionCode: loaded.manifest.versionCode,
      bytes: loaded.manifest.bytes,
      sha256: loaded.manifest.sha256,
      signerSha256: loaded.manifest.signerSha256,
      abi: [...loaded.manifest.abi],
      fileName: ANDROID_PACKAGE_APK_FILE,
      chunkSize: safeChunkBytes,
      chunkCount: loaded.chunkCount,
      syntheticDataOnly: true,
      realCustomerDataAllowed: false,
    };
  }

  function artifact() {
    const loaded = loadPackage();
    if (!loaded.available) {
      throw new AndroidPackageServiceError(
        ANDROID_PACKAGE_ERROR_CODES.UNAVAILABLE,
        "제공 가능한 Android 패키지가 없습니다.",
        503,
      );
    }
    return {
      manifest: { ...loaded.manifest, abi: [...loaded.manifest.abi] },
      apkBytes: Buffer.from(loaded.apkBytes),
    };
  }

  function chunk(input = {}) {
    const loaded = loadPackage();
    if (!loaded.available) {
      throw new AndroidPackageServiceError(
        ANDROID_PACKAGE_ERROR_CODES.UNAVAILABLE,
        "제공 가능한 Android 패키지가 없습니다.",
        503,
      );
    }
    if (text(input.packageId) !== loaded.manifest.packageId) {
      throw new AndroidPackageServiceError(
        ANDROID_PACKAGE_ERROR_CODES.STALE_PACKAGE,
        "요청한 Android 패키지 ID가 현재 제공 패키지와 일치하지 않습니다.",
        409,
      );
    }
    if (input.versionCode !== undefined && input.versionCode !== null) {
      const requestedVersionCode = Number(input.versionCode);
      if (!Number.isSafeInteger(requestedVersionCode) || requestedVersionCode < 1) {
        throw new AndroidPackageServiceError(
          ANDROID_PACKAGE_ERROR_CODES.INVALID_REQUEST,
          "Android 패키지 versionCode가 올바르지 않습니다.",
        );
      }
      if (requestedVersionCode !== loaded.manifest.versionCode) {
        throw new AndroidPackageServiceError(
          ANDROID_PACKAGE_ERROR_CODES.STALE_PACKAGE,
          "요청한 Android 패키지 versionCode가 현재 제공 패키지와 일치하지 않습니다.",
          409,
        );
      }
    }
    const index = Number(input.index);
    if (!Number.isSafeInteger(index) || index < 0 || index >= loaded.chunkCount) {
      throw new AndroidPackageServiceError(
        ANDROID_PACKAGE_ERROR_CODES.CHUNK_OUT_OF_RANGE,
        "Android 패키지 chunk 번호가 범위를 벗어났습니다.",
      );
    }
    const offset = index * safeChunkBytes;
    const slice = loaded.apkBytes.subarray(offset, Math.min(offset + safeChunkBytes, loaded.apkBytes.length));
    return {
      ok: true,
      packageId: loaded.manifest.packageId,
      index,
      offset,
      size: slice.length,
      dataBase64: slice.toString("base64"),
      chunkSha256: sha256Hex(slice),
      totalSha256: loaded.manifest.sha256,
      syntheticDataOnly: true,
      realCustomerDataAllowed: false,
    };
  }

  return Object.freeze({
    status,
    chunk,
    artifact,
  });
}

export { AndroidPackageServiceError };
