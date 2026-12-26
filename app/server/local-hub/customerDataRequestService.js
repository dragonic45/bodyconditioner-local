import { Buffer } from "node:buffer";
import { CUSTOMER_DATA_REQUEST_EXCHANGE_PATH, CUSTOMER_DATA_REQUEST_MAX_BYTES, validCustomerDataRequestExchange } from "../../src/domain/customerDataRequestProtocol.js";
import { canonicalizeJson } from "../../src/domain/deviceSync.js";
import { projectCustomerDataRequestEdit } from "./customerDataRequestEditProjection.js";
import { customerDeviceBindingHash } from "./customerDataRequestDeviceResults.js";
import { customerDeviceArea, makeCustomerDeviceResult } from "../../src/domain/customerDataRequestDeviceResults.js";
import { CUSTOMER_USE_ACTIONS } from "../../src/domain/customerDataUseControl.js";

const fail = (code, message = code, statusCode = 409) => {
  throw Object.assign(new Error(message), { code, statusCode });
};
const checked = result => {
  if (!result?.ok) fail(result?.errorCode ?? "CUSTOMER_DATA_REQUEST_AUTH_REQUIRED", result?.message ?? "고객정보 요청 권한을 확인해주세요.");
  return result;
};

export function createCustomerDataRequestService({ hub, securityStore, benefitCleanup = null }) {
  if (!hub?.realmId || hub.realmId !== securityStore?.realmId) throw new TypeError("CUSTOMER_DATA_REQUEST_AUTHORITY_REQUIRED");

  function current(body) {
    const device = securityStore.getDeviceAuthorizationBinding(body.deviceId);
    if (!device || device.realmId !== hub.realmId || device.storeId !== body.storeId || device.status !== "active") {
      fail("CUSTOMER_DATA_REQUEST_DEVICE_MISMATCH", "현재 PC 등록 상태를 다시 확인해주세요.");
    }
    if (!["windows", "pc"].includes(device.platform)) {
      fail("CUSTOMER_DATA_REQUEST_PC_MANAGER_REQUIRED", "고객정보 요청 처리는 매장 PC 관리자에서 진행해주세요.");
    }
    const grant = checked(securityStore.verifyAuthGrant({
      authGrantId: body.requestAuthGrantId,
      deviceId: body.deviceId,
      staffId: body.requestActorId,
      storeId: body.storeId,
      requiredRoles: ["director"],
    }));
    return { device, actor: { authenticated: true, id: grant.staffId, role: grant.role, storeId: body.storeId, authGrantId: body.requestAuthGrantId,
      ...(grant.authorizationSource === "paired-native-master-pin" ? { authorizationSource: grant.authorizationSource,
        masterStoreContext: grant.masterStoreContext, masterIdentity: grant.masterIdentity } : {}) } };
  }

  async function handle(signedRequest, planning = null, nativeInventory = null) {
      // Capture the signed payload before any asynchronous cleanup. A caller
      // cannot swap the selected scope while the first storage area commits.
      let body;
      try { body = JSON.parse(canonicalizeJson(signedRequest?.body)); }
      catch { fail("CUSTOMER_DATA_REQUEST_INVALID", "고객정보 요청 처리 정보를 확인해주세요.", 400); }
      if (signedRequest?.method !== "POST" || signedRequest.path !== CUSTOMER_DATA_REQUEST_EXCHANGE_PATH
        || body?.contractVersion !== 1 || body.realmId !== hub.realmId
        || body.syntheticDataOnly !== true || body.realCustomerDataAllowed !== false
        || !validCustomerDataRequestExchange(body.request) || body.request.storeId !== body.storeId
        || (planning && body.request.action !== "status")) {
        fail("CUSTOMER_DATA_REQUEST_INVALID", "고객정보 요청 처리 정보를 확인해주세요.", 400);
      }
      if (Buffer.byteLength(canonicalizeJson(body), "utf8") > CUSTOMER_DATA_REQUEST_MAX_BYTES) {
        fail("CUSTOMER_DATA_REQUEST_TOO_LARGE", "고객정보 요청 처리 본문이 너무 큽니다.", 413);
      }
      const signed = checked(securityStore.verifySignedRequest({ ...signedRequest, path: CUSTOMER_DATA_REQUEST_EXCHANGE_PATH, body }));
      if (signed.deviceId !== body.deviceId) fail("CUSTOMER_DATA_REQUEST_DEVICE_MISMATCH", "요청 서명 장치가 일치하지 않습니다.");
      const identity = current(body);
      const assertCurrent = () => {
        const after = current(body);
        if (canonicalizeJson(after.actor) !== canonicalizeJson(identity.actor)
          || canonicalizeJson(after.device) !== canonicalizeJson(identity.device)) {
          fail("CUSTOMER_DATA_REQUEST_SESSION_CHANGED", "처리 중 관리자 또는 PC 상태가 바뀌었습니다.");
        }
        return after;
      };
      const authority = { body, actor: identity.actor, deviceBinding: identity.device, assertCurrent };
      const roster = securityStore.listCustomerRequestKnownDevices(body.storeId);
      if (CUSTOMER_USE_ACTIONS.includes(body.request.action)) {
        const data = await hub.customerDataUseExchange(body.request, { actor: identity.actor, deviceId: body.deviceId,
          binding: identity.device, assertCurrent, roster });
        assertCurrent();
        return { ok: true, contractVersion: 1, realmId: hub.realmId, storeId: body.storeId,
          syntheticDataOnly: true, realCustomerDataAllowed: false, data };
      }
      const result = body.request.action !== "process"
        ? hub.customerDataRequestStatus(body.request)
        : await hub.processCustomerDataRequest(body.request, {
          actor: identity.actor,
          deviceId: body.deviceId,
          authGrantId: body.requestAuthGrantId,
          assertCurrent,
          deviceRoster: roster,
        });
      assertCurrent();
      // Each database commits its own durable evidence. In particular, a
      // workspace revision/hash never attests that a financial row was erased.
      const areaReceipts = benefitCleanup ? { benefitLedger: body.request.action !== "process"
        ? await benefitCleanup.status(body.request, authority)
        : await benefitCleanup.process(body.request, authority) } : null;
      assertCurrent();
      const bindingHash = customerDeviceBindingHash(identity.device);
      let reports = body.request.action === "report" ? [body.request.report] : [];
      if (nativeInventory) {
        const inventory = nativeInventory;
        if (body.request.action !== "status" || !result.receipt || inventory.requestId !== body.request.requestId
          || inventory.customerId !== body.request.customerId || inventory.storeId !== body.storeId
          || inventory.realmId !== hub.realmId || inventory.targetHash !== result.receipt.targetHash
          || !Array.isArray(inventory.items) || !Number.isSafeInteger(inventory.unresolvedCount) || inventory.unresolvedCount < 0) fail("CUSTOMER_DEVICE_RESULT_INVALID");
        const manifest = await hub.customerDataRequestManagedManifest(body.request, result.receipt);
        assertCurrent();
        if (!manifest) fail("CUSTOMER_DEVICE_RESULT_REQUEST_MISMATCH");
        const revision = hub.nextCustomerNativeResultRevision(body.request.requestId, identity.device);
        reports = [makeCustomerDeviceResult({ scope: { realmId: hub.realmId, storeId: body.storeId, deviceId: body.deviceId },
          requestId: manifest.requestId, customerId: manifest.customerId, targetHash: manifest.targetHash, requestHash: manifest.requestHash,
          receipt: { recordRevision: result.receipt.recordRevision, serverSeq: result.receipt.serverSeq, payloadHash: result.receipt.payloadHash },
          bindingHash, source: "windows-native", revision, observedAt: revision,
          areas: ["pending", "recovered", "retained"].map(area => {
            const items = inventory.items.filter(item => item.area === area), done = items.filter(item => item.cleanupState === "applied").length;
            const pending = items.length - done + inventory.unresolvedCount + (inventory.inspectionComplete === true ? 0 : 1);
            return customerDeviceArea(area, done, pending, inventory.inspectionComplete === true && inventory.unresolvedCount === 0 ? "source_mismatch" : "inspection_incomplete");
          }) })];
      }
      const resultAcknowledgements = reports.length ? hub.receiveCustomerDeviceResults(reports, { binding: identity.device, assertCurrent,
        roster, allowedSources: nativeInventory ? ["windows-native"] : ["indexeddb"] }) : [];
      const managedDevices = hub.customerDataRequestDeviceSummary(body.request, roster);
      const response = {
        ok: true,
        contractVersion: 1,
        realmId: hub.realmId,
        storeId: body.storeId,
        syntheticDataOnly: true,
        realCustomerDataAllowed: false,
        data: { ...result, ...(areaReceipts ? { areaReceipts } : {}), managedDevices,
          customerDeviceResultBinding: bindingHash, customerDeviceResultAcknowledgements: resultAcknowledgements },
      };
      if (planning) {
        const storedRequest = await hub.customerDataRequestManagedManifest(body.request, result.receipt);
        assertCurrent();
        response.managedEditPlan = projectCustomerDataRequestEdit(planning.edit, response, planning.localContext, storedRequest);
      }
      assertCurrent();
      return response;
  }
  return {
    realmId: hub.realmId,
    handle: signedRequest => handle(signedRequest),
    planManagedEdit(signedRequest, edit, localContext = {}) {
      return handle(signedRequest, JSON.parse(canonicalizeJson({ edit, localContext })));
    },
    // Only the fixed native bridge action calls this; renderer exchange inputs
    // accept indexeddb reports and cannot manufacture a native result.
    recordNativeResult(signedRequest, inventory) { return handle(signedRequest, null, inventory); },
    close() {},
  };
}
