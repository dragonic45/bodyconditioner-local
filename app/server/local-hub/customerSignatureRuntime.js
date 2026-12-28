import { createCustomerSignatureService } from "./customerSignatureService.js";
import { signatureFail } from "../../src/domain/customerSignatures.js";
import { buildPrivacyConsentDocument } from "../../src/domain/customerSignatureConsent.js";
import { effectiveCustomerPaperPolicy } from "../../src/domain/headquartersOperatingSettings.js";
import { createCustomerPortalRequests } from './customerPortalRequests.js';
import { createCustomerSelfIntakeService } from './customerSelfIntakeService.js';
import { createCustomerSurveyReceiver } from './customerSurveyReceiver.js';
import { createCustomerTerminalSessions } from './customerTerminalSessions.js';
import { createCustomerTerminalLedgerAccess } from './customerTerminalLedgerAccess.js';
import { createCustomerDevicePresentations } from './customerDevicePresentations.js';
import { isStaffLedgerPortalOperation } from '../../src/domain/customerLedger.js';

const phonePlatforms = new Set(["android", "foldable"]);
const dateKey = value => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : null;
};

export function requireCustomerSignaturePhone(securityStore, { realmId, storeId, deviceId }) {
  const binding = securityStore.getDeviceAuthorizationBinding(deviceId);
  if (!binding || binding.realmId !== realmId || binding.storeId !== storeId
    || binding.status !== "active" || !phonePlatforms.has(binding.platform)) {
    signatureFail("CUSTOMER_SIGNATURE_DEVICE_REQUIRED", "현재 매장에 연결된 휴대기기를 선택해주세요.");
  }
  return binding;
}

export function customerSignatureDevices(securityStore, { realmId, storeId }) {
  return securityStore.listCustomerRequestKnownDevices(storeId)
    .filter(({ binding }) => binding?.realmId === realmId && binding.storeId === storeId
      && binding.status === "active" && phonePlatforms.has(binding.platform))
    .map(({ name, binding }) => ({ deviceId: binding.deviceId, displayName: name || "매장 휴대기기", platform: binding.platform }));
}

export const customerSignatureEnvelope = (service, deviceId, data) => ({
  ok: true, contractVersion: 1, realmId: service.realmId, storeId: service.storeId, deviceId, data,
  ...(service.observeDevicePresentation?{devicePresentationSupported:true}:{}),
});

/** Only this local signature service can read the limited customer projection.
 * The existing workspace, chart and benefit mutation transports keep their
 * independent validation rules. No signature enters a sync or HQ outbox.
 */
export function createCustomerSignatureRuntime({ hub, securityStore, benefitService, storeId = "STORE-DEFAULT", now, terminalLedgerSecretProtection, beforeTabletHandoff } = {}) {
  const signature = createCustomerSignatureService({ databasePath: hub.databasePath, realmId: hub.realmId, storeId, now, beforeTabletHandoff,
    readCustomer({ customerId, storeId: requestedStore }) {
      const head = hub.getRecordHead("customerWorkspaces", customerId), workspace = head?.payload;
      if (requestedStore !== storeId || !head || head.tombstone || workspace?.customerId !== customerId
        || workspace.storeId !== storeId || workspace.customer?.id !== customerId
        || workspace.customer.storeId !== storeId || workspace.customer.deletedAt) return null;
      const completedVisits = new Set((workspace.careRecords ?? []).filter(record => record.storeId === storeId
        && record.customerId === customerId && record.status === "complete" && !record.deletedAt).map(record => record.visitId));
      const dates = (workspace.visits ?? []).filter(visit => visit.storeId === storeId && visit.customerId === customerId
        && !visit.deletedAt && completedVisits.has(visit.id)).map(visit => dateKey(visit.date)).filter(Boolean).sort();
      return { id: customerId, storeId, name: workspace.customer.name, birth: workspace.customer.birth ?? null,
        deletedAt: null, lastManagementDate: dates.at(-1) ?? null };
    },
    readBenefitBasis: input => benefitService.readSignatureBasis(input),
    readConsentDocument({ consentFields, context, customer, retention }) {
      // A prepared document holds this policy snapshot. Submission uses its
      // immutable wording, even after the staff login expires or the PC restarts.
      const status = securityStore.readCustomerPaperPolicy({ authGrantId: context.authGrantId,
        deviceId: context.deviceId, localStoreId: storeId });
      const policy = effectiveCustomerPaperPolicy(status?.policy ?? null);
      return buildPrivacyConsentDocument({ customer, storeName: consentFields.operator.businessName,
        ...consentFields, ancillaryRetention: policy.ancillaryRetention, retention });
    },
  });
  let intake;
  try{intake=createCustomerSelfIntakeService({databasePath:hub.databasePath,realmId:hub.realmId,storeId,now,beforeTabletHandoff,
    readCustomer({customerId,storeId:requestedStore}){
      const head=hub.getRecordHead('customerWorkspaces',customerId),workspace=head?.payload;
      return requestedStore===storeId&&head&&!head.tombstone&&workspace?.customerId===customerId&&workspace.storeId===storeId&&workspace.customer?.id===customerId&&workspace.customer.storeId===storeId&&!workspace.customer.deletedAt?{id:customerId,storeId}:null;
    },
  });}catch(error){signature.close();throw error;}
  const portal=createCustomerPortalRequests({storeId,...(now?{now:()=>+new Date(now())}:{})});
  const receiver=createCustomerSurveyReceiver({databasePath:hub.databasePath,realmId:hub.realmId,storeId,intake,now});
  const terminal=createCustomerTerminalSessions({databasePath:hub.databasePath,realmId:hub.realmId,storeId,portal,now,
    readPcSession:input=>securityStore.customerTerminalPcContext?.(input)??null,
    readCustomer({customerId,storeId:requested}){const head=hub.getRecordHead('customerWorkspaces',customerId),workspace=head?.payload;return requested===storeId&&head&&!head.tombstone&&workspace?.storeId===storeId&&workspace.customer?.id===customerId&&workspace.customer.storeId===storeId&&!workspace.customer.deletedAt?workspace.customer:null;}});
  const terminalLedger=createCustomerTerminalLedgerAccess({portal,authorizeDevice:terminal.authorizeLedgerDevice,
    authorizeApproval:terminal.authorizeLedgerApproval,passwordStorage:terminal.ledgerPasswordStorage,
    realmId:hub.realmId,secretProtection:terminalLedgerSecretProtection,...(now?{now:()=>+new Date(now())}:{})});
  const presentations=createCustomerDevicePresentations({databasePath:hub.databasePath,realmId:hub.realmId,storeId,now});
  return {...signature,
    staffFieldIdle: device => device.realmId === hub.realmId && device.storeId === storeId
      && terminal.staffFieldIdle(device.deviceId) && terminalLedger.staffFieldIdle(device.deviceId),
    observeDevicePresentation:(value,context)=>presentations.observe(value,context),
    presentDevices:devices=>presentations.decorate(devices),
    readTabletRecordingReceipt:input=>input?.storeId===storeId?intake.readTabletRecordingReceipt(input):null,
    async handle(action,input,context){
      if (action === 'customer-standby' || action === 'customer-lobby') {
        const lobby = action === 'customer-lobby';
        const permitted = lobby
          ? context?.localLobby === true && !context.localStandby && context.actorId == null
            && context.authGrantId == null && context.role == null
          : context?.localStandby === true && !context.localLobby && context.role === 'director'
            && context.authGrantId && context.actorId;
        if (!permitted || context.platform !== 'android' || context.realmId !== hub.realmId
          || context.storeId !== storeId || typeof context.assertCurrent !== 'function') {
          signatureFail('CUSTOMER_PORTAL_FORBIDDEN', '등록한 태블릿에서 매장 원장으로 로그인해 주세요.');
        }
        const checkedOwner = () => {
          context.assertCurrent();
          const device = {deviceId:context.deviceId, localStoreId:storeId};
          const owner = lobby ? securityStore.customerLobbyPcContext?.(device)
            : securityStore.customerStandbyPcContext?.({...device, actorId:context.actorId});
          if (!owner?.pcDeviceId || !owner.actorId || (!lobby && owner.actorId !== context.actorId) || !owner.sessionRevision) {
            signatureFail('CUSTOMER_PORTAL_PC_ACCOUNT_CHANGED', '매장 PC와 태블릿에서 같은 원장으로 로그인해 주세요.');
          }
          return owner;
        };
        const owner = checkedOwner();
        if (!terminal.staffFieldIdle(context.deviceId) || !terminalLedger.staffFieldIdle(context.deviceId)) {
          signatureFail('CUSTOMER_PORTAL_DEVICE_BUSY', '진행 중인 고객 업무를 먼저 마쳐 주세요.');
        }
        return intake.prepareStandby(input, {...context, assertCurrent() {
          const live = checkedOwner();
          if (live.pcDeviceId !== owner.pcDeviceId || live.actorId !== owner.actorId || live.sessionRevision !== owner.sessionRevision) {
            signatureFail('CUSTOMER_PORTAL_PC_ACCOUNT_CHANGED', '매장 PC 로그인을 다시 확인해 주세요.');
          }
        }}, owner);
      }
      if(action==='terminal-ledger-approve')return terminalLedger.approve(input,context);
      if(action==='terminal-ledger-password')return terminalLedger.managePassword(input,context);
      if(action==='terminal-ledger-work')return terminalLedger.handle(input,context);
      if(['terminal-request','terminal-status','terminal-cancel','terminal-end'].includes(action))return terminal.handle(action,input,context);
      if(['survey-relay-setup','survey-relay-status','survey-relay-poll','survey-feedback-list','survey-feedback-read'].includes(action))return receiver.handle(action,input,context);
      if (action === 'portal-request') {
        if (!isStaffLedgerPortalOperation(input.operation)) return portal.start(input, context);
        const assertCurrent = () => {
          context.assertCurrent?.();
          if (terminal.isCustomerOnlyDevice(context.deviceId))
            signatureFail('CUSTOMER_PORTAL_FORBIDDEN', '고객용 기기에서는 장부 확인과 서명을 이용해 주세요.');
        };
        return portal.start(input, { ...context, assertCurrent });
      }
      if(action==='portal-status')return portal.status(input,context);
      if(action==='portal-poll'){if(Object.keys(input).length)signatureFail('CUSTOMER_PORTAL_INVALID');return portal.poll(context);}
      if(action==='portal-complete')return portal.complete(input,context);
      if(['prepare-intake','submit-intake','submit-pc-intake','list-intakes','read-intake','link-intake','purge-intakes','customer-home','customer-next'].includes(action)){
        const freshSurvey=action==='customer-next'&&!terminal.hasAcceptedRequest(input.requestId);
        let target = context;
        if (action === 'customer-next' && context.localTerminal) {
          const current = () => securityStore.customerLobbyPcContext?.({deviceId:context.deviceId,localStoreId:storeId});
          const owner = current();
          target = { ...context, requirePcOwner(row) {
            const live = current();
            if (!owner?.sessionRevision || live?.sessionRevision !== owner.sessionRevision
                || live.actorId !== row.actor_id || live.pcDeviceId !== row.pc_device_id) {
              signatureFail('CUSTOMER_PORTAL_PC_ACCOUNT_CHANGED','매장 PC에서 원장 로그인을 확인해 주세요.');
            }
          }};
        }
        const result=intake.handle(action,input,target);
        if(action==='customer-home')terminal.clearForDocument(input.id);
        if(action==='prepare-intake')terminalLedger.end(input.targetDeviceId);
        if(freshSurvey){terminalLedger.end(context.deviceId);terminal.clearForNewSurvey(context.deviceId);}
        return result;
      }
      if(['end','phone-end'].includes(action)&&typeof input?.id==='string'&&intake.owns(input.id))return intake.handle(action,input,context);
      if(action==='status'){
        const documentId=input.id??intake.active(context);
        if(documentId&&intake.owns(documentId))return intake.handle(action,{id:documentId},context);
      }
      const result=await signature.handle(action,input,context);
      if(action==='prepare'){terminalLedger.end(input.targetDeviceId);terminal.assign(result,input,context);}
      if(action==='end')terminal.clearForDocument(input.id);
      return result;
    },
    close(){terminalLedger.close();presentations.close();terminal.close();receiver.close();portal.close();intake.close();signature.close();},
  };
}
