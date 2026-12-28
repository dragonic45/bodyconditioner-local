import { benefitBindingFromStatus } from "./benefitNativeClient.js";
import { requireBenefitBinding } from "../domain/benefitNativeProtocol.js";
import { invokePairedCustomerSignatureExchange } from "./pairedHubClient.js";

const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const isObject = value => value != null && typeof value === "object" && !Array.isArray(value);
const idInput = value => typeof value === "string" ? { id: value } : value;

function mobileBinding(getStatus) {
  const status = getStatus();
  if (status?.nativeAvailable !== true || status.platform !== "android" || status.paired !== true
    || status.unpairConfirmationPending || status.networkCleanupPending || status.identityRecoveryInProgress
    || ["realmId", "storeId", "deviceId"].some(key => typeof status[key] !== "string" || !status[key])) {
    fail("CUSTOMER_SIGNATURE_DEVICE_REQUIRED", "매장 PC에 연결된 휴대기기에서 서명을 열어주세요.");
  }
  return Object.fromEntries(["realmId", "storeId", "deviceId"].map(key => [key, status[key]]));
}

function checkResponse(response, expected, mobile) {
  if (response?.ok !== true || response.contractVersion !== 1
    || response.realmId !== expected.realmId || response.storeId !== expected.storeId
    || (mobile && response.deviceId !== expected.deviceId)
    || (response.deviceId !== undefined && response.deviceId !== expected.deviceId)
    || !isObject(response.data)) {
    fail("INVALID_CUSTOMER_SIGNATURE_RESPONSE", "현재 매장과 기기의 서명 결과를 확인하지 못했습니다.");
  }
  return response.data;
}

/** This is an in-memory native bridge only. The registered store PC owns records. */
export function createCustomerSignatureClient({ getStatus, invoke = invokePairedCustomerSignatureExchange }) {
  if (typeof getStatus !== "function" || typeof invoke !== "function") throw new TypeError("매장 서명 연결이 필요합니다.");
  const endRequests = new Map();
  function request(action, fields = {}) {
    if (!isObject(fields) || Object.hasOwn(fields, "action")) fail("INVALID_CUSTOMER_SIGNATURE_REQUEST", "서명 요청을 다시 확인해주세요.");
    const copy = JSON.parse(JSON.stringify({ action, ...fields }));
    if (new TextEncoder().encode(JSON.stringify(copy)).length > 1024 * 1024) fail("CUSTOMER_SIGNATURE_REQUEST_TOO_LARGE", "서명 요청 크기를 확인해주세요.");
    return copy;
  }
  async function pc(action, fields) {
    const status = getStatus();
    if (status?.platform !== "windows" || status.customerHandoffActive === true) {
      fail("CUSTOMER_SIGNATURE_PC_REQUIRED", "문서 준비와 종료는 매장 PC에서 진행해주세요.");
    }
    const expected = benefitBindingFromStatus(status);
    const response = await invoke({ expected, request: request(action, fields) });
    requireBenefitBinding(expected, benefitBindingFromStatus(getStatus()));
    return checkResponse(response, expected, false);
  }
  async function mobile(action, fields) {
    const expected = mobileBinding(getStatus);
    const staffExpected=['portal-request','portal-status'].includes(action)?benefitBindingFromStatus(getStatus()):null;
    if (action === "begin" || action === "customer-standby") benefitBindingFromStatus(getStatus());
    const response = await invoke({ request: request(action, fields) });
    const current = mobileBinding(getStatus);
    if(staffExpected)requireBenefitBinding(staffExpected,benefitBindingFromStatus(getStatus()));
    if (Object.keys(expected).some(key => current[key] !== expected[key])) {
      fail("CUSTOMER_SIGNATURE_HANDOFF_BINDING_CHANGED", "연결된 매장 기기가 바뀌어 서명을 다시 확인해야 합니다.");
    }
    const data = checkResponse(response, expected, true);
    if ((action === 'customer-standby' || action === 'customer-lobby') && (data.requestId !== fields.requestId || data.state !== 'standby'
      || data.customerHandoffActive !== true || data.customerOnly !== true || data.customerHome !== true
      || data.handoff !== null)) {
      fail('INVALID_CUSTOMER_SIGNATURE_RESPONSE', '고객 대기 화면의 보호 상태를 확인해 주세요.');
    }
    if(action.startsWith('terminal-')&&(data.customerHandoffActive!==true||data.customerOnly!==true||typeof data.customerHome!=='boolean'))fail('INVALID_CUSTOMER_SIGNATURE_RESPONSE','고객 전용 화면의 보호 상태를 확인하지 못했습니다.');
    if(action==='terminal-ledger-work'&&(data.customerHome!==true||data.requestId!==fields.requestId))fail('INVALID_CUSTOMER_SIGNATURE_RESPONSE','현재 태블릿의 장부 작성 상태를 확인하지 못했습니다.');
    if(['terminal-cancel','terminal-end'].includes(action)&&(data.requestId!==fields.requestId||data.closed!==true||action==='terminal-cancel'&&data.id!==fields.id))fail('INVALID_CUSTOMER_SIGNATURE_RESPONSE','현재 고객 화면의 종료 결과를 확인하지 못했습니다.');
    if (["status", "begin", "staff-return", "customer-home", "customer-next"].includes(action) && (typeof data.customerHandoffActive !== "boolean"
      || !Object.hasOwn(data, "handoff") || (data.handoff !== null && !isObject(data.handoff))
      || (data.customerHandoffActive === false && data.handoff !== null))) {
      fail("INVALID_CUSTOMER_SIGNATURE_RESPONSE", "고객 화면의 보호 상태를 확인하지 못했습니다.");
    }
    if (action === "submit" && (data.customerHandoffActive !== true || data.id !== fields.id || data.requestId !== fields.requestId
      || data.status !== (fields.signaturePng === null ? "declined" : "signed")
      || data.receipt?.id !== fields.id || data.receipt?.requestId !== fields.requestId
      || data.receipt?.storeId !== expected.storeId || data.receipt?.retainedOn !== "store_pc")) {
      fail("INVALID_CUSTOMER_SIGNATURE_RESPONSE", "PC의 서명 접수 결과를 확인하지 못했습니다.");
    }
    if(action==='submit-intake'&&(data.customerHandoffActive!==true||data.id!==fields.id||data.requestId!==fields.requestId||data.status!=='answered'
      ||data.receipt?.id!==fields.id||data.receipt?.requestId!==fields.requestId||data.receipt?.storeId!==expected.storeId||data.receipt?.retainedOn!=='store_pc'))fail('INVALID_CUSTOMER_SIGNATURE_RESPONSE','매장 PC의 고객 작성 보관 결과를 확인하지 못했습니다.');
    return data;
  }
  return Object.freeze({
    devices: () => pc("devices"),
    approveTerminalLedger: targetDeviceId => pc('terminal-ledger-approve', { targetDeviceId }),
    terminalLedgerPassword: fields => pc('terminal-ledger-password', fields),
    prepare: fields => pc("prepare", fields),
    list: (fields = {}) => pc("list", fields),
    read: value => pc("read", idInput(value)),
    end: value => {
      const fields = idInput(value);
      if (!fields?.requestId) {
        if (!endRequests.has(fields?.id)) endRequests.set(fields?.id, globalThis.crypto.randomUUID());
        return pc("end", { ...fields, requestId: endRequests.get(fields?.id) });
      }
      return pc("end", fields);
    },
    status: () => mobile("status"),
    begin: value => mobile("begin", idInput(value)),
    standby: requestId => mobile('customer-standby', { requestId }),
    lobby: requestId => mobile('customer-lobby', { requestId }),
    submit: fields => mobile("submit", fields),
    submitIntake: fields => mobile('submit-intake',fields),
    returnToStaff: fields => mobile('staff-return',fields),
    customerHome: fields => mobile('customer-home',fields),
    customerNext: fields => mobile('customer-next',fields),
    terminalRequest: fields => mobile('terminal-request',fields),
    terminalStatus: requestId => mobile('terminal-status',{requestId}),
    terminalCancel: fields => mobile('terminal-cancel',fields),
    terminalEnd: fields => mobile('terminal-end',fields),
    terminalLedgerWork: fields => mobile('terminal-ledger-work', fields),
    portalRequest: fields => mobile('portal-request',fields),
    portalStatus: requestId => mobile('portal-status',{requestId}),
    portalPoll: () => pc('portal-poll'),
    portalComplete: fields => pc('portal-complete',fields),
    prepareIntake: fields => pc('prepare-intake',fields),
    submitPcIntake: async fields => {
      const data=await pc('submit-pc-intake',fields);
      if(data.id!==fields.id||data.requestId!==fields.requestId||data.status!=='answered'||data.receipt?.id!==fields.id
        ||data.receipt?.requestId!==fields.requestId||data.receipt?.storeId!==getStatus().storeId||data.receipt?.retainedOn!=='store_pc'||fields.customerId&&data.customerId!==fields.customerId)fail('INVALID_CUSTOMER_SIGNATURE_RESPONSE','매장 PC의 설문 보관 결과를 확인하지 못했습니다.');
      return data;
    },
    listIntakes: (fields={}) => pc('list-intakes',fields),
    readIntake: id => pc('read-intake',{id}),
    linkIntake: fields => pc('link-intake',fields),
    purgeIntakes: fields => pc('purge-intakes',fields),
    surveyRelayStatus: () => pc('survey-relay-status'),
    surveyRelaySetup: fields => pc('survey-relay-setup',fields),
    surveyRelayPoll: () => pc('survey-relay-poll'),
    listWebFeedback: cursor => pc('survey-feedback-list', cursor ? { cursor } : {}),
    readWebFeedback: id => pc('survey-feedback-read', { id }),
  });
}
