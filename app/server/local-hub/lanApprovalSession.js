import { Buffer } from "node:buffer";
import {
  createHash,
  createPublicKey,
  randomBytes,
  randomUUID,
  verify as verifySignature,
} from "node:crypto";
import {
  canonicalJson,
  computePublicKeyFingerprint,
} from "./syntheticSecurityStore.js";

export const LAN_APPROVAL_PROTOCOL = "bc-lan-approval-v1";
export const LAN_APPROVAL_TTL_MS = 120_000;
export const LAN_APPROVAL_ERROR_CODES = Object.freeze({
  NOT_OPEN: "LAN_APPROVAL_NOT_OPEN",
  WINDOW_ACTIVE: "LAN_APPROVAL_WINDOW_ACTIVE",
  RATE_LIMITED: "LAN_APPROVAL_RATE_LIMITED",
  INVALID_REQUEST: "LAN_APPROVAL_INVALID_REQUEST",
  EXPIRED: "LAN_APPROVAL_EXPIRED",
  CANCELLED: "LAN_APPROVAL_CANCELLED",
  REJECTED: "LAN_APPROVAL_REJECTED",
  MANAGER_INVALID: "LAN_APPROVAL_MANAGER_INVALID",
  ORDER_INVALID: "LAN_APPROVAL_ORDER_INVALID",
  REPLAY: "LAN_APPROVAL_REPLAY",
  IDENTITY_MISMATCH: "LAN_APPROVAL_IDENTITY_MISMATCH",
  ENDPOINT_MISMATCH: "LAN_APPROVAL_ENDPOINT_MISMATCH",
  SIGNATURE_INVALID: "LAN_APPROVAL_SIGNATURE_INVALID",
  COMMITMENT_MISMATCH: "LAN_APPROVAL_COMMITMENT_MISMATCH",
  TRANSCRIPT_MISMATCH: "LAN_APPROVAL_TRANSCRIPT_MISMATCH",
  ISSUANCE_FAILED: "LAN_APPROVAL_ISSUANCE_FAILED",
});

const BASE_KEYS = [
  "protocol", "sessionId", "expiresAt", "realmId", "storeId", "authorityInstanceId", "hubSpkiSha256",
];
const CONTEXT_KEYS = [...BASE_KEYS, "endpoint", "serverCommit", "deviceId", "publicKeyFingerprint", "mode", "previousHubSpkiSha256"];
const REQUEST_KEYS = {
  hello: ["type", "action", "sessionId", "deviceId", "requestNonce", "context", "clientCommit", "publicKeyPem"],
  reveal: ["type", "action", "sessionId", "deviceId", "requestNonce", "clientNonce"],
  confirm: ["type", "action", "sessionId", "deviceId", "requestNonce", "transcriptHash", "matches"],
  status: ["type", "action", "sessionId", "deviceId", "requestNonce"],
  cancel: ["type", "action", "sessionId", "deviceId", "requestNonce"],
};
const MANAGER_BINDING_STABLE_FIELDS = [
  "sessionGeneration", "deviceId", "staffId", "storeId", "role",
  "staffAuthVersion", "deviceGrantEpoch",
];

export class LanApprovalError extends Error {
  constructor(code, message, statusCode = 400) {
    super(message);
    this.name = "LanApprovalError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function hashHex(value) {
  return createHash("sha256").update(Buffer.from(canonicalJson(value), "utf8")).digest("hex");
}

function sameKeys(value, keys) {
  return value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).sort().join("\n") === [...keys].sort().join("\n");
}

function requireText(value, maximum = 512) {
  const text = String(value ?? "").trim();
  if (!text || Buffer.byteLength(text, "utf8") > maximum) {
    throw new LanApprovalError(LAN_APPROVAL_ERROR_CODES.INVALID_REQUEST, "LAN 승인 요청 필드가 올바르지 않습니다.");
  }
  return text;
}

function currentMs(now) {
  const value = typeof now === "function" ? now() : now;
  const timestamp = value instanceof Date ? value.getTime() : Date.parse(String(value));
  if (!Number.isFinite(timestamp)) throw new TypeError("LAN approval clock must return a valid date");
  return timestamp;
}

function publicState(session) {
  if (!session) return { state: "idle" };
  const result = {
    state: session.state,
    sessionId: session.base.sessionId,
    expiresAt: session.base.expiresAt,
  };
  if (session.hello) {
    result.deviceId = session.hello.context.deviceId;
    result.mode = session.hello.context.mode;
  }
  if (session.transcriptHash) {
    result.transcriptHash = session.transcriptHash;
    result.sas = session.sas;
  }
  return result;
}

function comparisonState(session) {
  if (session.pcConfirmed && session.phoneConfirmed) return "approved";
  if (session.pcConfirmed) return "waiting_for_phone";
  if (session.phoneConfirmed) return "waiting_for_pc";
  return "comparison";
}

function verifyPayloadSignature(payload, signature, publicKeyPem) {
  const encoded = requireText(signature, 256);
  if (!/^[A-Za-z0-9_-]{8,256}$/.test(encoded)) return false;
  try {
    const key = createPublicKey(publicKeyPem);
    return key.asymmetricKeyType === "ec"
      && key.asymmetricKeyDetails?.namedCurve === "prime256v1"
      && verifySignature(
        "SHA256",
        Buffer.from(canonicalJson(payload), "utf8"),
        key,
        Buffer.from(encoded, "base64url"),
      );
  } catch {
    return false;
  }
}

function sameManagerSession(left, right) {
  const valid = (value) => Boolean(value)
    && Number.isInteger(value.sessionGeneration) && value.sessionGeneration >= 0
    && Number.isInteger(value.staffAuthVersion) && value.staffAuthVersion > 0
    && Number.isInteger(value.deviceGrantEpoch) && value.deviceGrantEpoch > 0
    && ["deviceId", "staffId", "storeId", "role"].every(
      (field) => typeof value[field] === "string" && value[field].length > 0,
    );
  return valid(left) && valid(right)
    && MANAGER_BINDING_STABLE_FIELDS.every((field) => left[field] === right[field]);
}

export function createLanApprovalSession({
  now = () => new Date(),
  getServerContext,
  discoverySummary,
  onWaiting,
  validateManagerBinding,
  issuePairingBootstrap,
  invalidatePairingCode = () => {},
  ttlMs = LAN_APPROVAL_TTL_MS,
  maxStarts = 5,
  startWindowMs = 5 * 60_000,
  maxRequestNonces = 256,
} = {}) {
  if (typeof getServerContext !== "function" || typeof validateManagerBinding !== "function"
    || typeof issuePairingBootstrap !== "function") {
    throw new TypeError("LAN approval requires server, manager, and bootstrap callbacks");
  }
  const runtimeId = `lan_runtime_${randomUUID()}`;
  const startAttempts = [];
  let active = null;

  function invalidateIssued(session, reason) {
    if (!session?.issued?.codeId || session.codeInvalidated) return;
    session.codeInvalidated = true;
    try {
      invalidatePairingCode({
        codeId: session.issued.codeId,
        sessionId: session.base.sessionId,
        runtimeId,
        reason,
      });
    } catch {
      // The in-memory approval remains terminal even if durable cleanup reports an error.
    }
  }

  function expireIfNeeded(session = active) {
    if (!session || ["cancelled", "rejected", "expired"].includes(session.state)) return session;
    if (currentMs(now) >= session.expiresAtMs) {
      session.state = "expired";
      invalidateIssued(session, "approval_expired");
    }
    return session;
  }

  function managerIsCurrent(session, suppliedBinding = null) {
    try {
      const candidate = suppliedBinding ?? session.managerBinding;
      if (!sameManagerSession(candidate, session.managerBinding)) return false;
      const validation = validateManagerBinding(candidate);
      const currentBinding = validation === true ? candidate : validation;
      if (!sameManagerSession(currentBinding, session.managerBinding)
        || typeof currentBinding?.authGrantId !== "string" || !currentBinding.authGrantId) return false;
      // A suite activity can rotate only the short-lived request grant. Keep the
      // approval tied to the same login generation/actor while carrying forward
      // the freshly verified grant used for any later bootstrap issuance.
      session.managerBinding = structuredClone(currentBinding);
      return true;
    } catch {
      return false;
    }
  }

  function requireActive({ endpoint = null, managerBinding = null } = {}) {
    const session = expireIfNeeded();
    if (!session) throw new LanApprovalError(LAN_APPROVAL_ERROR_CODES.NOT_OPEN, "LAN 승인 창이 열려 있지 않습니다.", 404);
    if (["cancelled", "rejected"].includes(session.state)) {
      throw new LanApprovalError(
        session.state === "cancelled" ? LAN_APPROVAL_ERROR_CODES.CANCELLED : LAN_APPROVAL_ERROR_CODES.REJECTED,
        "LAN 승인 시도가 종료되었습니다.",
        410,
      );
    }
    if (session.state === "expired") {
      throw new LanApprovalError(LAN_APPROVAL_ERROR_CODES.EXPIRED, "LAN 승인 시간이 만료되었습니다.", 410);
    }
    if (!managerIsCurrent(session, managerBinding)) {
      session.state = "cancelled";
      invalidateIssued(session, "manager_invalid");
      throw new LanApprovalError(LAN_APPROVAL_ERROR_CODES.MANAGER_INVALID, "승인을 연 관리자의 현재 로그인을 다시 확인해야 합니다.", 401);
    }
    if (endpoint !== null && endpoint !== session.endpoint) {
      throw new LanApprovalError(LAN_APPROVAL_ERROR_CODES.ENDPOINT_MISMATCH, "승인 창과 TLS 주소가 일치하지 않습니다.", 409);
    }
    return session;
  }

  // Counters are scoped to this approval window and visible only on its PC.
  function waitingState(session) {
    const view = publicState(session);
    if (view.state !== "waiting" || !session.discoveryStart) return view;
    const current = discoverySummary?.();
    if (!current) return view;
    const delta = key => Math.max(0, Math.min(255, current[key] - session.discoveryStart[key]));
    view.discovery = { received: delta("received"), sent: delta("sent"), hosts: current.hosts };
    return view;
  }

  function start({ managerBinding, endpoint } = {}) {
    const timestamp = currentMs(now);
    while (startAttempts.length && startAttempts[0] <= timestamp - startWindowMs) startAttempts.shift();
    if (startAttempts.length >= maxStarts) {
      throw new LanApprovalError(LAN_APPROVAL_ERROR_CODES.RATE_LIMITED, "LAN 승인 창을 너무 자주 열었습니다.", 429);
    }
    startAttempts.push(timestamp);
    const validation = managerBinding ? validateManagerBinding(managerBinding) : null;
    const currentManagerBinding = validation === true ? managerBinding : validation;
    if (!sameManagerSession(currentManagerBinding, managerBinding)
      || typeof currentManagerBinding?.authGrantId !== "string" || !currentManagerBinding.authGrantId) {
      throw new LanApprovalError(LAN_APPROVAL_ERROR_CODES.MANAGER_INVALID, "현재 관리자 로그인이 필요합니다.", 401);
    }
    const existing = expireIfNeeded();
    if (existing && !["cancelled", "rejected", "expired"].includes(existing.state)) {
      throw new LanApprovalError(LAN_APPROVAL_ERROR_CODES.WINDOW_ACTIVE, "진행 중인 LAN 승인을 먼저 취소해야 합니다.", 409);
    }
    const requestedEndpoint = String(endpoint ?? "").trim() || null;
    const server = getServerContext(requestedEndpoint);
    if (!server?.realmId || !server?.storeId || !server?.authorityInstanceId || !server?.hubSpkiSha256
      || (requestedEndpoint !== null && server.endpoint !== requestedEndpoint)) {
      throw new LanApprovalError(LAN_APPROVAL_ERROR_CODES.INVALID_REQUEST, "승인에 사용할 TLS 주소를 확인할 수 없습니다.");
    }
    const sessionId = `lan_${randomUUID()}`;
    // Compact bc-pair-v2 carries whole epoch seconds. Keep the approval/code
    // boundary on that same precision so recovery proof expiry remains exact.
    const expiresAtMs = Math.floor((timestamp + ttlMs) / 1_000) * 1_000;
    const serverNonce = randomBytes(32).toString("base64url");
    const base = {
      protocol: LAN_APPROVAL_PROTOCOL,
      sessionId,
      expiresAt: new Date(expiresAtMs).toISOString(),
      realmId: server.realmId,
      storeId: server.storeId,
      authorityInstanceId: server.authorityInstanceId,
      hubSpkiSha256: server.hubSpkiSha256,
    };
    const serverCommit = hashHex({ type: "bc-lan-server-commit-v1", ...base, serverNonce });
    active = {
      runtimeId,
      base,
      endpoint: requestedEndpoint,
      expiresAtMs,
      managerBinding: structuredClone(currentManagerBinding),
      serverNonce,
      serverCommit,
      state: "waiting",
      hello: null,
      transcriptHash: null,
      sas: null,
      pcConfirmed: false,
      phoneConfirmed: false,
      requestNonces: new Set(),
      issued: null,
      codeInvalidated: false,
    };
    active.discoveryStart = discoverySummary?.();
    const pending = active;
    const isWaiting = () => active === pending && expireIfNeeded(pending)?.state === "waiting" && managerIsCurrent(pending);
    try { onWaiting?.({ endpoint: requestedEndpoint, isWaiting }); } catch { /* Standard LAN approval remains available. */ }
    return waitingState(active);
  }

  function info(endpoint) {
    const session = requireActive();
    if (session.endpoint === null) {
      const server = getServerContext(endpoint);
      if (!server || server.endpoint !== endpoint || server.realmId !== session.base.realmId
        || server.storeId !== session.base.storeId || server.authorityInstanceId !== session.base.authorityInstanceId
        || server.hubSpkiSha256 !== session.base.hubSpkiSha256) {
        throw new LanApprovalError(LAN_APPROVAL_ERROR_CODES.ENDPOINT_MISMATCH, "승인 창과 TLS 주소가 일치하지 않습니다.", 409);
      }
      session.endpoint = endpoint;
    } else if (session.endpoint !== endpoint) {
      throw new LanApprovalError(LAN_APPROVAL_ERROR_CODES.ENDPOINT_MISMATCH, "이미 다른 TLS 주소에서 승인을 시작했습니다.", 409);
    }
    return {
      ...session.base,
      endpoint: session.endpoint,
      serverCommit: session.serverCommit,
      state: "waiting",
    };
  }

  function assertSignedRequest(wrapper, endpoint, expectedAction) {
    if (!sameKeys(wrapper, ["payload", "signature"])) {
      throw new LanApprovalError(LAN_APPROVAL_ERROR_CODES.INVALID_REQUEST, "LAN 승인 서명 요청 형식이 올바르지 않습니다.");
    }
    const payload = wrapper.payload;
    if (!sameKeys(payload, REQUEST_KEYS[expectedAction])
      || payload.type !== "bc-lan-approval-request-v1"
      || payload.action !== expectedAction) {
      throw new LanApprovalError(LAN_APPROVAL_ERROR_CODES.INVALID_REQUEST, "LAN 승인 요청 필드가 올바르지 않습니다.");
    }
    const session = requireActive({ endpoint });
    if (payload.sessionId !== session.base.sessionId) {
      throw new LanApprovalError(LAN_APPROVAL_ERROR_CODES.IDENTITY_MISMATCH, "LAN 승인 세션이 일치하지 않습니다.", 409);
    }
    const deviceId = requireText(payload.deviceId, 160);
    const requestNonce = requireText(payload.requestNonce, 160);
    if (!/^dev_[A-Za-z0-9_-]{8,128}$/.test(deviceId) || !/^[A-Za-z0-9_-]{43}$/.test(requestNonce)) {
      throw new LanApprovalError(LAN_APPROVAL_ERROR_CODES.INVALID_REQUEST, "장치 ID 또는 요청 nonce가 올바르지 않습니다.");
    }
    const verificationKey = session.hello?.publicKeyPem ?? payload.publicKeyPem;
    if (!verificationKey || !verifyPayloadSignature(payload, wrapper.signature, verificationKey)) {
      throw new LanApprovalError(LAN_APPROVAL_ERROR_CODES.SIGNATURE_INVALID, "장치 서명을 확인하지 못했습니다.", 401);
    }
    if (session.hello && deviceId !== session.hello.context.deviceId) {
      throw new LanApprovalError(LAN_APPROVAL_ERROR_CODES.IDENTITY_MISMATCH, "승인 중인 장치가 일치하지 않습니다.", 409);
    }
    if (session.requestNonces.has(requestNonce)) {
      throw new LanApprovalError(LAN_APPROVAL_ERROR_CODES.REPLAY, "이미 처리한 LAN 승인 요청입니다.", 409);
    }
    if (session.requestNonces.size >= maxRequestNonces) {
      session.state = "cancelled";
      invalidateIssued(session, "nonce_limit");
      throw new LanApprovalError(LAN_APPROVAL_ERROR_CODES.RATE_LIMITED, "LAN 승인 요청 한도를 넘었습니다.", 429);
    }
    session.requestNonces.add(requestNonce);
    return { session, payload };
  }

  function hello(wrapper, endpoint) {
    const { session, payload } = assertSignedRequest(wrapper, endpoint, "hello");
    if (!sameKeys(payload.context, CONTEXT_KEYS)) {
      throw new LanApprovalError(LAN_APPROVAL_ERROR_CODES.INVALID_REQUEST, "LAN 승인 장치 context가 올바르지 않습니다.");
    }
    const context = payload.context;
    for (const key of BASE_KEYS) {
      if (context[key] !== session.base[key]) {
        throw new LanApprovalError(LAN_APPROVAL_ERROR_CODES.IDENTITY_MISMATCH, "LAN 승인 서버 context가 일치하지 않습니다.", 409);
      }
    }
    const publicKeyPem = requireText(payload.publicKeyPem, 2048);
    const fingerprint = computePublicKeyFingerprint(publicKeyPem);
    if (context.endpoint !== session.endpoint || context.serverCommit !== session.serverCommit
      || context.deviceId !== payload.deviceId || context.publicKeyFingerprint !== fingerprint
      || !["new", "recover"].includes(context.mode)
      || (context.mode === "new" && context.previousHubSpkiSha256 !== "")
      || (context.mode === "recover" && !/^sha256:[A-Za-z0-9_-]{43}$/.test(context.previousHubSpkiSha256))
      || !/^[a-f0-9]{64}$/.test(String(payload.clientCommit ?? ""))) {
      throw new LanApprovalError(LAN_APPROVAL_ERROR_CODES.IDENTITY_MISMATCH, "LAN 승인 장치 context가 키 또는 TLS 주소와 일치하지 않습니다.", 409);
    }
    const incoming = canonicalJson({ context, clientCommit: payload.clientCommit, publicKeyPem });
    if (session.hello) {
      const existing = canonicalJson({
        context: session.hello.context,
        clientCommit: session.hello.clientCommit,
        publicKeyPem: session.hello.publicKeyPem,
      });
      if (incoming !== existing) {
        session.state = "rejected";
        throw new LanApprovalError(LAN_APPROVAL_ERROR_CODES.IDENTITY_MISMATCH, "이미 다른 장치 context로 승인 중입니다.", 409);
      }
    } else {
      if (session.state !== "waiting") {
        throw new LanApprovalError(LAN_APPROVAL_ERROR_CODES.ORDER_INVALID, "hello 요청 순서가 올바르지 않습니다.", 409);
      }
      session.hello = { context: structuredClone(context), clientCommit: payload.clientCommit, publicKeyPem };
      session.state = "committed";
    }
    return {
      ...session.base,
      endpoint: session.endpoint,
      serverCommit: session.serverCommit,
      serverNonce: session.serverNonce,
      state: "committed",
    };
  }

  function reveal(wrapper, endpoint) {
    const { session, payload } = assertSignedRequest(wrapper, endpoint, "reveal");
    if (!session.hello || session.state !== "committed") {
      throw new LanApprovalError(LAN_APPROVAL_ERROR_CODES.ORDER_INVALID, "hello 뒤에 reveal을 보내야 합니다.", 409);
    }
    const clientNonce = requireText(payload.clientNonce, 64);
    if (!/^[A-Za-z0-9_-]{43}$/.test(clientNonce)) {
      throw new LanApprovalError(LAN_APPROVAL_ERROR_CODES.INVALID_REQUEST, "client nonce가 올바르지 않습니다.");
    }
    const expected = hashHex({
      type: "bc-lan-client-commit-v1",
      ...session.hello.context,
      clientNonce,
    });
    if (expected !== session.hello.clientCommit) {
      session.state = "rejected";
      throw new LanApprovalError(LAN_APPROVAL_ERROR_CODES.COMMITMENT_MISMATCH, "장치 commitment가 reveal과 일치하지 않습니다.", 409);
    }
    const transcript = {
      type: "bc-lan-comparison-v1",
      ...session.hello.context,
      clientCommit: session.hello.clientCommit,
      clientNonce,
      serverNonce: session.serverNonce,
    };
    const transcriptHash = hashHex(transcript);
    const sas = String(Buffer.from(transcriptHash.slice(0, 8), "hex").readUInt32BE(0) % 1_000_000).padStart(6, "0");
    session.clientNonce = clientNonce;
    session.transcriptHash = transcriptHash;
    session.sas = sas;
    session.state = "comparison";
    return {
      state: "comparison",
      sessionId: session.base.sessionId,
      expiresAt: session.base.expiresAt,
      transcriptHash,
    };
  }

  function confirm(wrapper, endpoint) {
    const { session, payload } = assertSignedRequest(wrapper, endpoint, "confirm");
    if (!session.transcriptHash || !["comparison", "waiting_for_pc", "waiting_for_phone", "approved"].includes(session.state)) {
      throw new LanApprovalError(LAN_APPROVAL_ERROR_CODES.ORDER_INVALID, "comparison 뒤에 confirm을 보내야 합니다.", 409);
    }
    if (payload.matches !== true || payload.transcriptHash !== session.transcriptHash) {
      session.state = "rejected";
      invalidateIssued(session, "phone_mismatch");
      throw new LanApprovalError(LAN_APPROVAL_ERROR_CODES.TRANSCRIPT_MISMATCH, "비교 결과가 승인 transcript와 일치하지 않습니다.", 409);
    }
    session.phoneConfirmed = true;
    session.state = comparisonState(session);
    return {
      state: session.state,
      sessionId: session.base.sessionId,
      expiresAt: session.base.expiresAt,
      transcriptHash: session.transcriptHash,
    };
  }

  function ensureIssued(session) {
    if (session.issued) return session.issued;
    const context = session.hello.context;
    const issued = issuePairingBootstrap({
      managerBinding: structuredClone(session.managerBinding),
      binding: {
        runtimeId,
        sessionId: session.base.sessionId,
        expiresAt: session.base.expiresAt,
        endpoint: session.endpoint,
        hubSpkiSha256: session.base.hubSpkiSha256,
        realmId: session.base.realmId,
        storeId: session.base.storeId,
        authorityInstanceId: session.base.authorityInstanceId,
        deviceId: context.deviceId,
        publicKeyFingerprint: context.publicKeyFingerprint,
        mode: context.mode,
        previousHubSpkiSha256: context.previousHubSpkiSha256,
        transcriptHash: session.transcriptHash,
      },
    });
    if (!issued?.codeId || !String(issued.pairingBootstrap ?? "").startsWith("bc-pair-v2.")) {
      throw new LanApprovalError(LAN_APPROVAL_ERROR_CODES.ISSUANCE_FAILED, "LAN 승인용 1회 연결정보를 만들지 못했습니다.", 503);
    }
    session.issued = {
      codeId: issued.codeId,
      pairingBootstrap: issued.pairingBootstrap,
    };
    return session.issued;
  }

  function status(wrapper, endpoint) {
    const { session } = assertSignedRequest(wrapper, endpoint, "status");
    if (!session.transcriptHash) {
      return { state: session.state, sessionId: session.base.sessionId, expiresAt: session.base.expiresAt };
    }
    session.state = comparisonState(session);
    if (session.state !== "approved") {
      return {
        state: session.state === "waiting_for_phone" ? "comparison" : session.state,
        sessionId: session.base.sessionId,
        expiresAt: session.base.expiresAt,
        transcriptHash: session.transcriptHash,
      };
    }
    const issued = ensureIssued(session);
    return {
      state: "approved",
      sessionId: session.base.sessionId,
      expiresAt: session.base.expiresAt,
      pairingBootstrap: issued.pairingBootstrap,
    };
  }

  function cancelFromDevice(wrapper, endpoint) {
    const { session } = assertSignedRequest(wrapper, endpoint, "cancel");
    session.state = "cancelled";
    invalidateIssued(session, "phone_cancelled");
    return { state: "cancelled", sessionId: session.base.sessionId, expiresAt: session.base.expiresAt };
  }

  function pcStatus(managerBinding) {
    if (!active) return { state: "idle" };
    expireIfNeeded(active);
    if (["cancelled", "rejected", "expired"].includes(active.state)) return publicState(active);
    const session = requireActive({ managerBinding });
    return waitingState(session);
  }

  function pcApprove(managerBinding, { sessionId, transcriptHash, matches } = {}) {
    const session = requireActive({ managerBinding });
    if (sessionId !== session.base.sessionId || !session.transcriptHash || matches !== true || transcriptHash !== session.transcriptHash) {
      throw new LanApprovalError(LAN_APPROVAL_ERROR_CODES.TRANSCRIPT_MISMATCH, "현재 비교값과 승인 요청이 일치하지 않습니다.", 409);
    }
    session.pcConfirmed = true;
    session.state = comparisonState(session);
    return publicState(session);
  }

  function pcReject(managerBinding, { sessionId, transcriptHash } = {}) {
    const session = requireActive({ managerBinding });
    if (sessionId !== session.base.sessionId || !session.transcriptHash || transcriptHash !== session.transcriptHash) {
      throw new LanApprovalError(LAN_APPROVAL_ERROR_CODES.TRANSCRIPT_MISMATCH, "현재 비교값과 거절 요청이 일치하지 않습니다.", 409);
    }
    session.state = "rejected";
    invalidateIssued(session, "pc_rejected");
    return publicState(session);
  }

  function pcCancel(managerBinding, { sessionId } = {}) {
    const session = requireActive({ managerBinding });
    if (sessionId !== session.base.sessionId) {
      throw new LanApprovalError(LAN_APPROVAL_ERROR_CODES.IDENTITY_MISMATCH, "현재 LAN 승인 창과 취소 요청이 일치하지 않습니다.", 409);
    }
    session.state = "cancelled";
    invalidateIssued(session, "pc_cancelled");
    return publicState(session);
  }

  function invalidateForManagerChange() {
    if (!active || ["cancelled", "rejected", "expired"].includes(active.state)) return;
    active.state = "cancelled";
    invalidateIssued(active, "manager_session_changed");
  }

  function authorizeRegistration({ codeId, runtimeId: suppliedRuntimeId, ...binding } = {}) {
    const session = requireActive({ endpoint: binding.endpoint });
    if (!session.issued || session.issued.codeId !== String(codeId ?? "") || suppliedRuntimeId !== runtimeId) {
      throw new LanApprovalError(LAN_APPROVAL_ERROR_CODES.IDENTITY_MISMATCH, "LAN 승인용 연결정보가 현재 승인과 일치하지 않습니다.", 409);
    }
    const expected = {
      deviceId: session.hello.context.deviceId,
      publicKeyFingerprint: session.hello.context.publicKeyFingerprint,
      mode: session.hello.context.mode,
      endpoint: session.endpoint,
      hubSpkiSha256: session.base.hubSpkiSha256,
      previousHubSpkiSha256: session.hello.context.previousHubSpkiSha256,
    };
    for (const [key, value] of Object.entries(expected)) {
      if (binding[key] !== value) {
        throw new LanApprovalError(LAN_APPROVAL_ERROR_CODES.IDENTITY_MISMATCH, "등록 요청이 승인된 장치 context와 일치하지 않습니다.", 409);
      }
    }
    return true;
  }

  return {
    runtimeId,
    start,
    info,
    hello,
    reveal,
    confirm,
    status,
    cancelFromDevice,
    pcStatus,
    pcApprove,
    pcReject,
    pcCancel,
    invalidateForManagerChange,
    authorizeRegistration,
  };
}
