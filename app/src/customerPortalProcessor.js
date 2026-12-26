import { benefitBindingFromStatus } from './native/benefitNativeClient.js';
import { requireBenefitBinding } from './domain/benefitNativeProtocol.js';
import { buildCustomerAccountOverview, customerAccountPage } from './domain/customerAccountOverview.js';
import { isStaffLedgerPortalOperation, ledgerAcknowledgmentSnapshot } from './domain/customerLedger.js';
import { runStaffLedgerPortal } from './customerPortalStaffLedger.js';
import { customerTerminalCreditBasis } from './domain/customerTerminalCredits.js';
import { canonicalizeJson } from './domain/deviceSync.js';
import { assessSelfIntakeRegistration,receivedSelfIntakeReference,selfIntakeRegistrationRequestId } from './domain/customerSelfIntakeRegistration.js';
import { terminalCustomerSearch,terminalCustomerChoice } from './domain/customerTerminalSearch.js';
import { availableCustomerChoices,matchesCustomerIdentity } from './domain/customerIdentityLabel.js';

const fail = message => { throw Object.assign(new Error(message), { code: 'CUSTOMER_PORTAL_SCOPE_CHANGED' }); };
const rows = (a = [], b = []) => [...new Map([...a, ...b].map(row => [row.id, row])).values()];
function scope(getRuntime, customerId) {
  const runtime = getRuntime(), start = {...runtime,actor:{...runtime.actor}}, binding = benefitBindingFromStatus(start.clinic.pairedHub);
  const check = () => {
    const current = getRuntime();
    requireBenefitBinding(binding, benefitBindingFromStatus(current.clinic.pairedHub));
    if (start.blocked || current.blocked || start.actor?.authenticated !== true || current.actor?.authenticated !== true || current.actor?.role !== start.actor.role || current.actor?.id !== start.actor.id
      || current.actor?.authGrantId !== start.actor.authGrantId || current.clinic.pairedHub.platform !== 'windows') fail('현재 매장 PC의 직원 계정을 확인해 주세요.');
    const customer = customerId && current.clinic.customers.find(row => row.id === customerId && row.storeId === binding.storeId && !row.deletedAt);
    if (customerId && !customer) fail('현재 고객을 다시 선택해 주세요.');
    return { ...current, customer };
  };
  return { binding, check, ...check() };
}

/** Read the authoritative PC ledger without changing the operator's open page,
 * dirty draft, selected customer, or any financial row. */
export async function readCustomerAccountFromClinic(customerId, { client, getRuntime, includeTerminalCredits=false }) {
  const current = scope(getRuntime, customerId);
  if (current.actor.role !== 'director') fail('고객 장부는 매장관리자 계정에서 확인해 주세요.');
  const workspace = current.customer.source === 'customer-import' ? null
    : await current.clinic.loadBenefitWorkspace(customerId, { sync: true });
  current.check();
  const ledger = await current.clinic.readCustomerSettlement(customerId, current.actor);
  current.check();
  if(current.customer.source==='basic-registration'&&!current.customer.birth&&!Number.isFinite(current.customer.age)&&client.listIntakes&&client.readIntake){
    const submitted=await client.listIntakes({customerId});current.check();const declarations=[];
    for(const item of submitted.items??[]){const record=await client.readIntake(item.id);current.check();if(record.customerId===customerId&&record.receipt?.storeId===current.binding.storeId&&record.receipt?.retainedOn==='store_pc'&&record.form?.consent?.care===true)declarations.push(record.form.consent.signerRole);}
    ledger.signatureGuardianRequired=declarations.includes('guardian')?true:declarations.includes('self')?false:null;
  }
  const documents = await client.list({ customerId });
  const latest = current.check();
  const overview = await buildCustomerAccountOverview({ customer: latest.customer,
    accounts: rows(latest.clinic.benefitAccounts, workspace?.accounts),
    entries: rows(latest.clinic.benefitLedgerEntries, workspace?.entries), ledger,
    signatures: documents.items ?? documents.documents ?? [], programs: latest.clinic.programs });
  // Sequence numbers are chronological; the customer sees the newest visits
  // first and "earlier history" genuinely loads older visits.
  overview.history.reverse();
  const basis=includeTerminalCredits?customerTerminalCreditBasis({customer:latest.customer,overview,accounts:rows(latest.clinic.benefitAccounts,workspace?.accounts),entries:rows(latest.clinic.benefitLedgerEntries,workspace?.entries),ledger}):null;
  // Staff phones keep the established DTO. Only the new customer-terminal
  // protocol opts into the additional paid/bonus fields and their revision.
  if(includeTerminalCredits){
    overview.creditSummary=basis.creditSummary;overview.credits=basis.statementCredits;
    const {revision:oldRevision,capturedAt,...revisionBasis}=overview;
    const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonicalizeJson(revisionBasis)));
    overview.revision=[...new Uint8Array(digest)].map(byte=>byte.toString(16).padStart(2,'0')).join('');
  }
  current.check();
  return { overview, ledger, terminalBasis:basis };
}

export function createCustomerPortalProcessor({ client, getRuntime }) {
  return async job => {
    const current = scope(getRuntime);
    if (job.source.storeId !== current.binding.storeId || job.source.actorId !== current.actor.id || job.source.role !== current.actor.role) fail('휴대폰과 PC의 현재 직원 계정을 맞춰 주세요.');
    if(job.source.customerTerminal&&job.source.pcDeviceId&&job.source.pcDeviceId!==current.binding.deviceId)fail('연결한 매장 PC의 고객 작업을 확인해 주세요.');
    if (isStaffLedgerPortalOperation(job.operation)) return runStaffLedgerPortal(job, current);
    const payload = job.payload;
    const fields = allowed => { if (!payload || Object.keys(payload).some(key => !allowed.includes(key))) fail('고객 작업의 입력을 다시 확인해 주세요.'); };
    let result;
    if(job.operation==='terminal-search'){
      if(job.source.customerTerminal!==true||current.actor.role!=='director')fail('등록된 고객용 기기의 장부 검색을 확인해 주세요.');
      const search=terminalCustomerSearch(payload),customers=[];
      const matches=availableCustomerChoices(current.clinic.customers,{storeId:current.binding.storeId,includeArchived:false})
        .filter(customer=>customer.storeId===current.binding.storeId&&matchesCustomerIdentity(customer,search.query))
        .sort((a,b)=>String(a.name).localeCompare(String(b.name),'ko-KR')||a.id.localeCompare(b.id));
      // Bound each request; searching never changes the operator's selected
      // customer, draft or ledger, and returns only masked identity summaries.
      for(const customer of matches.slice(0,20)){
        const {overview}=await readCustomerAccountFromClinic(customer.id,{client,getRuntime,includeTerminalCredits:true});current.check();
        const unsignedCount=overview.history.filter(row=>row.state==='active'&&row.chargeId&&row.signature?.state!=='signed').length;
        if(!search.unsignedOnly||unsignedCount>0)customers.push(terminalCustomerChoice(customer,unsignedCount));
      }
      result={customers};
    } else if (job.operation === 'overview' || job.operation === 'prepare') {
      fields(job.operation === 'overview' ? ['customerId', 'offset', 'revision'] : ['customerId', 'rowId', 'revision']);
      const { overview, ledger,terminalBasis } = await readCustomerAccountFromClinic(payload.customerId, { client, getRuntime,includeTerminalCredits:job.source.customerTerminal===true });
      if (payload.revision && payload.revision !== overview.revision) throw Object.assign(new Error('이용 내역이 바뀌었습니다. 새로 확인한 뒤 진행해 주세요.'), { code: 'CUSTOMER_PORTAL_BASIS_CHANGED' });
      if (job.operation === 'overview') {const page=customerAccountPage(overview,{offset:payload.offset??0});result=job.source.customerTerminal===true?{ledger:{overview:page,credits:terminalBasis.credits,rowBalances:terminalBasis.rowBalances.filter(row=>page.history.some(item=>item.id===row.rowId))}}:{overview:page};}
      else {
        const row = overview.history.find(item => item.id === payload.rowId && item.state === 'active');
        if (!row) fail('서명을 받을 이용 내역을 다시 선택해 주세요.');
        // Keep the selected row and its neighbouring visits visible in the fixed
        // document. Longer histories remain paged in the staff overview.
        const index = overview.history.indexOf(row), offset = Math.max(0, index - 24);
        const input = { requestId: job.requestId, customerId: payload.customerId, targetDeviceId: job.source.deviceId,
          customerStatement: customerAccountPage(overview, { offset }),
          ...(row.chargeId ? { kind: 'ledger_ack', ledgerSnapshot: ledgerAcknowledgmentSnapshot(ledger, row.chargeId) }
            : { kind: 'benefit_ack', entryIds: row.entryIds }) };
        result = await client.prepare(input);
      }
    } else if (job.operation === 'intake-start') {
      fields([]); result = await client.prepareIntake({ requestId: job.requestId, targetDeviceId: job.source.deviceId, storeName: current.clinic.settings?.storeName ?? '' });
    } else if (job.operation === 'intake-list') {
      fields(['customerId']); if (payload.customerId) scope(getRuntime, payload.customerId);
      result = await client.listIntakes(payload);
    } else if (job.operation === 'intake-read') {
      fields(['id']); result = await client.readIntake(payload.id);
      if (result.customerId) scope(getRuntime, result.customerId);
    } else if (job.operation === 'intake-link') {
      fields(['id', 'customerId']); const linked = scope(getRuntime, payload.customerId);
      result = await client.linkIntake({ ...payload, requestId: job.requestId }); linked.check();
    } else if (job.operation === 'signature-read') {
      fields(['id', 'customerId']); scope(getRuntime, payload.customerId);
      result = await client.read(payload.id);
      if (result.document?.customer?.id !== payload.customerId) fail('선택한 고객의 서명만 확인해 주세요.');
    } else fail('지원하는 고객 작업을 선택해 주세요.');
    current.check(); return result;
  };
}

export async function linkCustomerSelfIntakeFromClinic(input, { client, getRuntime }) {
  const current = scope(getRuntime, input.customerId);
  if (current.actor.role === 'director' && current.clinic.readSelfIntakeCustomerRegistration) {
    const record = await client.readIntake(input.id); current.check();
    if (!record.customerId && record.id === input.id && record.receipt?.storeId === current.binding.storeId) {
      const pending = await current.clinic.readSelfIntakeCustomerRegistration({id:record.id,responseHash:record.receipt.responseHash},current.actor);
      current.check();
      if (pending && pending.customer?.id !== input.customerId) fail('이 설문으로 이미 등록한 고객이 있습니다. 새 고객 등록에서 설문 연결을 확인해 주세요.');
    }
  }
  const result = await client.linkIntake(input); current.check(); return result;
}

export async function submitPcCustomerSelfIntakeFromClinic(input,{client,getRuntime}) {
  const current=scope(getRuntime,input.customerId);
  const result=await client.submitPcIntake({...input,storeName:current.clinic.settings?.storeName??''});
  current.check();return result;
}

export async function registerReceivedSelfIntakeFromClinic(input,{client,getRuntime}){
 if(!input||Object.keys(input).some(key=>!['id','confirmedName','reviewRequestId','requestId'].includes(key))||typeof input.id!=='string'||!input.id||input.id.length>512)fail('등록할 설문을 다시 선택해 주세요.');
 const current=scope(getRuntime);if(current.actor.role!=='director')fail('새 고객 등록은 매장관리자 계정에서 확인해 주세요.');
 const record=await client.readIntake(input.id);current.check();
 if(record.id!==input.id||record.receipt?.storeId!==current.binding.storeId)fail('등록할 설문을 다시 선택해 주세요.');
 if(record.customerId)return {status:'linked',customerId:record.customerId};
 const confirmedName=input.confirmedName??'';
 const assessment=assessSelfIntakeRegistration(record,[],{storeId:current.binding.storeId,allowNameOnly:true,confirmedName});
 const uuid=value=>typeof value==='string'&&/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(value);
 if(input.reviewRequestId&&(!uuid(input.reviewRequestId)||!uuid(input.requestId)||input.reviewRequestId===input.requestId))fail('같은 번호의 후보를 확인한 등록 요청을 다시 선택해 주세요.');
 const previous=await current.clinic.readSelfIntakeCustomerRegistration?.({id:record.id,responseHash:record.receipt.responseHash},current.actor);current.check();
 if(previous?.status==='inactive')return {status:'inactive',sourceIntakeId:record.id};
 if(previous&&(assessment.state!=='ready'||confirmedName&&previous.customer.name!==assessment.profile.name))return {...previous,status:'confirm_pending_link',sourceIntakeId:record.id};
 if(assessment.state!=='ready')return {status:'identity_required',sourceIntakeId:record.id};
 const requestId=await selfIntakeRegistrationRequestId('customer',current.binding.storeId,record.id);current.check();
 const saved=previous??await current.clinic.saveCustomerBasic({requestId:input.reviewRequestId?input.requestId:requestId,storeId:current.binding.storeId,
  name:assessment.profile.name,birth:assessment.profile.birth,phone:assessment.profile.phone,
  selfIntakeSource:{id:record.id,responseHash:record.receipt.responseHash,...(confirmedName?{staffConfirmedName:true}:{})},...(input.reviewRequestId?{sharedPhoneReviewId:input.reviewRequestId}:{})},current.actor);
 current.check();if(saved.status!=='created')return {...saved,sourceIntakeId:record.id};
 const linkRequestId=await selfIntakeRegistrationRequestId('link',current.binding.storeId,record.id);current.check();
 try{await client.linkIntake({id:record.id,customerId:saved.customer.id,requestId:linkRequestId});current.check();return {...saved,sourceIntakeId:record.id,linked:true};}
 catch(error){current.check();return {...saved,status:'created_pending_link',sourceIntakeId:record.id,linked:false,message:'고객 기본정보는 저장했습니다. 설문 연결을 다시 확인하고 있습니다.'};}
}

export async function startReceivedSelfIntakeConsultation(input,{client,getRuntime}) {
  const current=scope(getRuntime,input?.customerId);
  if(typeof input?.id!=='string'||!input.id||input.id.length>512||!current.customer)fail('상담에 연결할 고객과 설문을 확인해 주세요.');
  const record=await client.readIntake(input.id);current.check();
  const receivedIntake=receivedSelfIntakeReference(record,{id:input.id,storeId:current.binding.storeId,customerId:current.customer.id});
  const result=await current.clinic.saveIntake(null,current.actor,{receivedIntake,customerId:current.customer.id});
  current.check();return result;
}
