import { ARCHIVE_FORMAT, ARCHIVE_MAX_BYTES, archiveDigest, bytesToBase64, base64ToBytes, sealClinicArchive, openClinicArchive } from "../domain/clinicArchive.js";
import { createUuidV4 } from "../domain/clinic.js";
import { captureClinicDatabase, createClinicRecoveryCopy, createFirstRunRecoveryCopy } from "./clinicArchiveDb.js";
import { benefitBindingFromStatus } from "../native/benefitNativeClient.js";
import { requireBenefitBinding } from "../domain/benefitNativeProtocol.js";
import { invokePairedArchive } from "../native/pairedHubClient.js";
import { PUBLIC_DISTRIBUTION } from "../domain/appEdition.js";
import { isPublicClinicArchive } from "./publicClinicImport.js";

const CHUNK = 384 * 1024;
// The desktop archive service can include all twelve authority files in one backup.
const AUTHORITY_FILE_LIMIT = 12;
function nativeSession(context, getStatus) {
  const expected = benefitBindingFromStatus(getStatus());
  if (getStatus().platform !== "windows") throw new Error("자료 보관은 PC에서 진행해주세요.");
  const assert = () => { context.assertCurrent(); requireBenefitBinding(expected, benefitBindingFromStatus(getStatus())); };
  return async request => { assert(); const result = await invokePairedArchive({ expected, request }); assert(); return result; };
}
async function verifyAssets(authority) {
  if (!authority) return;
  const { manifest, assets } = authority;
  if (manifest?.format !== "BC-PC-AUTHORITY-1" || !Array.isArray(manifest.files) || !manifest.files.length || manifest.files.length > AUTHORITY_FILE_LIMIT
    || new Set(manifest.files.map(file => file.id)).size !== manifest.files.length || !assets || Object.keys(assets).length !== manifest.files.length) throw new Error("보관 파일의 구성이 맞지 않습니다.");
  let total = 0;
  for (const file of manifest.files) {
    const bytes = assets[file.id];
    if (!(bytes instanceof Uint8Array) || bytes.length !== file.bytes || (total += bytes.length) > ARCHIVE_MAX_BYTES || await archiveDigest(bytes) !== file.sha256) throw new Error("보관 파일의 내용을 확인하지 못했습니다.");
  }
}
export async function createClinicArchive({ db, context, getStatus, edition, password, onProgress = () => {} }) {
  const call = nativeSession(context, getStatus); onProgress("이 기기의 기록을 모으는 중");
  const client = await captureClinicDatabase(db, context);
  const captured = await call({ action: "capture" });
  let exportId;
  try {
    const assets = {};
    for (const file of captured.manifest.files) {
      if (!Number.isSafeInteger(file.bytes) || file.bytes <= 0 || file.bytes > ARCHIVE_MAX_BYTES) throw new Error("보관할 자료의 크기를 확인해주세요.");
      onProgress("PC 연결 서비스의 기록을 모으는 중");
      const bytes = new Uint8Array(file.bytes);
      for (let offset = 0; offset < bytes.length;) {
        const response = await call({ action: "read", id: captured.id, fileId: file.id, offset });
        const chunk = base64ToBytes(response.data);
        if (response.offset !== offset || !chunk.length || offset + chunk.length > bytes.length) throw new Error("자료를 읽는 순서가 맞지 않습니다.");
        bytes.set(chunk, offset); offset += chunk.length;
      }
      assets[file.id] = bytes;
    }
    const authority = { manifest: captured.manifest, assets }; await verifyAssets(authority);
    if (authority.manifest.storeId !== client.storeId || authority.manifest.realmId !== client.realmId || authority.manifest.edition !== edition) throw new Error("현재 매장과 보관 자료가 맞지 않습니다.");
    const archive = { schema: ARCHIVE_FORMAT, id: createUuidV4(), edition, createdAt: new Date().toISOString(), client, authority,
      coverage: { localDraftsAndPending: true, otherDevicesUnsent: false, externalHeadquartersService: false, headquartersConnectionCredentials: false, nativeMobileQueues: false } };
    onProgress("비밀번호로 잠그는 중");
    const serialized = await sealClinicArchive(archive, password), bytes = new TextEncoder().encode(serialized);
    context.assertCurrent();
    const started = await call({ action: "export-begin", bytes: bytes.length, sha256: await archiveDigest(bytes) }); exportId = started.id;
    onProgress("보관 파일을 저장하는 중");
    for (let offset = 0; offset < bytes.length; offset += CHUNK) await call({ action: "export-chunk", id: exportId, offset, data: bytesToBase64(bytes.subarray(offset, offset + CHUNK)) });
    const result = await call({ action: "export-finish", id: exportId }); exportId = null;
    return { ...result, createdAt: archive.createdAt, counts: Object.fromEntries(client.stores.map(store => [store.name, store.records.length])) };
  } finally {
    if (exportId) await call({ action: "release", id: exportId }).catch(() => {});
    await call({ action: "release", id: captured.id }).catch(() => {});
  }
}
export async function inspectClinicArchive(serialized, password, edition) {
  const archive = await openClinicArchive(serialized, password);
  if (archive.edition !== edition) throw new Error("본사와 매장 보관 파일은 각각 해당 프로그램에서 열어주세요.");
  await verifyAssets(archive.authority);
  if (archive.authority && (archive.authority.manifest.edition !== edition || archive.authority.manifest.storeId !== archive.client.storeId || archive.authority.manifest.realmId !== archive.client.realmId)) throw new Error("보관 파일의 매장 정보가 일치하지 않습니다.");
  return archive;
}
export async function restoreClinicArchiveCopy(archive, { context, getStatus }) {
  const call = nativeSession(context, getStatus); await verifyAssets(archive.authority); context.assertCurrent();
  return restoreIsolatedArchive(archive, call, () => createClinicRecoveryCopy(archive, context));
}
async function restoreIsolatedArchive(archive, call, copyClient) {
  let nativeId, authority = null;
  try {
    if (archive.authority) {
      nativeId = (await call({ action: "restore-begin", manifest: archive.authority.manifest })).id;
      for (const file of archive.authority.manifest.files) {
        const bytes = archive.authority.assets[file.id];
        for (let offset = 0; offset < bytes.length; offset += CHUNK) await call({ action: "restore-chunk", id: nativeId, fileId: file.id, offset, data: bytesToBase64(bytes.subarray(offset, offset + CHUNK)) });
      }
      authority = await call({ action: "restore-finish", id: nativeId }); nativeId = null;
    }
    const client = await copyClient();
    const prepared = authority ? await call({ action: "recovery.prepare", recoveryId: authority.id, client }) : null;
    return { client, authority, prepared, active: false, originalPreserved: true };
  } finally { if (nativeId) await call({ action: "release", id: nativeId }).catch(() => {}); }
}

// A distinct first-run flow: never fabricate a manager or reuse an old grant.
// The host rechecks zero staff on every step, and restored PIN activation is
// still performed by DesktopRecoveryGate after a cold restart.
export function createFirstRunArchiveApi(request, edition, onScheduled) {
  let token = null;
  const verify = async () => {
    if (!token) throw new Error("복구 준비가 만료됐습니다. 보관 파일을 다시 확인해주세요.");
    await request("recovery", { action: "verify", token });
  };
  const call = async input => {
    if (!token) throw new Error("복구 준비가 만료됐습니다. 보관 파일을 다시 확인해주세요.");
    return request("recovery", { action: "request", token, request: input });
  };
  const release = async () => {
    const old = token; token = null;
    if (old) await request("recovery", { action: "end", token: old }).catch(() => {});
  };
  return {
    async inspect(serialized, password) {
      const archive = await inspectClinicArchive(serialized, password, edition);
      if (edition === "store" && !PUBLIC_DISTRIBUTION && isPublicClinicArchive(archive)) {
        throw new Error("이전 무료판 자료는 매장 PC에서 관리자로 로그인한 뒤 ‘설정 → 자료 보관·복구 → 무료판 자료 가져오기’에서 이어 쓰세요.");
      }
      return archive;
    },
    async restore(archive) {
      if (!archive.authority) throw new Error("PC 연결 서비스를 포함한 보관 파일이 필요합니다. 이전 PC에서 최신 보관 파일을 만들어주세요.");
      await verifyAssets(archive.authority); await release();
      token = (await request("recovery", { action: "start", confirmed: true })).token;
      try { return await restoreIsolatedArchive(archive, call, () => createFirstRunRecoveryCopy(archive, verify)); }
      catch (error) { await release(); throw error; }
    },
    async recovery(input) {
      if (input.action === "recovery.status") return { canReturn: false };
      if (input.action !== "recovery.schedule") throw new Error("새 PC에서는 보관 파일의 복구 준비만 할 수 있습니다.");
      const result = await call(input); token = null; onScheduled?.(result); return result;
    },
    dispose: release,
  };
}
export async function openClinicArchiveFolder(context, getStatus) {
  return nativeSession(context, getStatus)({ action: "open-folder" });
}
export function changeClinicRecovery(request, context, getStatus) {
  return nativeSession(context, getStatus)(request);
}
