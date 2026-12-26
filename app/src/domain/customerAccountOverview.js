import { shopDateKey } from '../shopDate.js';
import { canonicalizeJson } from './deviceSync.js';

const number = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
const text = (value, max = 200) => typeof value === 'string' ? value.slice(0, max) : '';
const owned = (row, customer) => row && row.customerId === customer.id && row.storeId === customer.storeId && !row.deletedAt;
const money = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const signature = (documents, predicate) => {
  const signed = documents.filter(row => row.state === 'signed' && predicate(row)).sort((a,b) => String(b.signedAt).localeCompare(String(a.signedAt)))[0];
  return signed ? { state: 'signed', signedAt: signed.signedAt ?? null, documentId: signed.id } : { state: 'unsigned', signedAt: null, documentId: null };
};

/** Customer-facing projection only: no phone, birthday, staff note, original
 * command, author credential, or whole-store totals enter this object. */
export async function buildCustomerAccountOverview({ customer, accounts = [], entries = [], ledger = null, signatures = [], programs = [], now = new Date() }) {
  if (!customer?.id || !customer.storeId || customer.deletedAt) throw new Error('현재 고객을 다시 선택해 주세요.');
  if (ledger && (ledger.customer?.id !== customer.id || ledger.customer.storeId !== customer.storeId)) throw new Error('고객 장부의 소속이 일치하지 않습니다.');
  const ownAccounts = accounts.filter(row => owned(row, customer));
  const ownEntries = entries.filter(row => owned(row, customer));
  const programNames = new Map(programs.filter(row => !row.deletedAt).map(row => [row.id, row.name]));
  const reversed = new Set(ownEntries.filter(row => row.originalEntryId && ['cancel','restore','correct'].includes(row.action)).map(row => row.originalEntryId));
  const accountRows = ownAccounts.map(account => {
    const history = ownEntries.filter(row => row.accountId === account.id);
    const consumed = history.filter(row => ['consume','correct'].includes(row.action) && !reversed.has(row.id));
    const used = consumed.reduce((sum,row) => sum + Math.max(0, -(number(row.delta) ?? 0)), 0);
    const currentValue = number(account.currentValue);
    return { id: account.id, name: text(account.name), type: account.type, unit: account.unit,
      currentValue, used, totalValue: currentValue === null ? null : currentValue + used,
      validFrom: account.validFrom ?? null, validUntil: account.validUntil ?? null, status: account.status ?? 'active' };
  });
  const history = [], linkedEntries = new Set(), sortKeys = new Map(), visitKeys = new Map();
  for (const charge of ledger?.charges ?? []) {
    const uses = ownEntries.filter(row => row.ledgerChargeId === charge.id && ['consume','correct'].includes(row.action) && !reversed.has(row.id));
    uses.forEach(row => linkedEntries.add(row.id));
    history.push({ id: `charge:${charge.id}`, chargeId: charge.id, entryIds: uses.map(row => row.id),
      date: charge.date, label: text(charge.label), state: charge.status === 'void' ? 'cancelled' : 'active',
      managementAmount: money(charge.amount), prepaidApplied: money(charge.benefitApplied), cashPaid: money(charge.cashApplied), outstanding: money(charge.outstanding),
      uses: uses.map(row => ({ accountId: row.accountId, name: text(ownAccounts.find(account => account.id === row.accountId)?.name),
        unit: row.unit, quantity: Math.max(0, -(number(row.delta) ?? 0)), before: number(row.balanceBefore), after: number(row.balanceAfter) })),
      signature: signature(signatures, doc => doc.ledgerChargeId === charge.id) });
    sortKeys.set(`charge:${charge.id}`, ledger.entries?.find(row => row.id === charge.id)?.createdAt ?? uses.map(row => row.occurredAt ?? row.createdAt ?? '').sort()[0] ?? '');
    visitKeys.set(`charge:${charge.id}`,charge.visitId ? `visit:${charge.visitId}` : `charge:${charge.id}`);
  }
  const groups = new Map();
  for (const entry of ownEntries.filter(row => ['consume','correct'].includes(row.action) && !linkedEntries.has(row.id))) {
    const key = entry.visitId || entry.groupId || entry.intentId || entry.id;
    const row = groups.get(key) ?? { id: `usage:${key}`, chargeId: null, entryIds: [], date: shopDateKey(entry.occurredAt ?? entry.createdAt) ?? '',
      label: text(entry.programNameSnapshot || programNames.get(entry.programId) || '관리 이용'), state: 'cancelled',
      managementAmount: null, prepaidApplied: null, cashPaid: null, outstanding: null, uses: [], signature: null };
    row.entryIds.push(entry.id);
    const cancelled = reversed.has(entry.id);
    if (!cancelled) row.state = 'active';
    row.uses.push({ accountId: entry.accountId, name: text(ownAccounts.find(account => account.id === entry.accountId)?.name),
      unit: entry.unit, quantity: Math.max(0, -(number(entry.delta) ?? 0)), before: number(entry.balanceBefore), after: number(entry.balanceAfter), cancelled });
    groups.set(key,row);
    const at=entry.occurredAt??entry.createdAt??'';
    if(!sortKeys.has(row.id)||at<sortKeys.get(row.id))sortKeys.set(row.id,at);
    visitKeys.set(row.id,entry.visitId?`visit:${entry.visitId}`:row.id);
  }
  for (const row of groups.values()) {
    row.signature = signature(signatures, doc => doc.entryIds?.some(id => row.entryIds.includes(id)));
    history.push(row);
  }
  history.sort((a,b) => a.date.localeCompare(b.date) || (sortKeys.get(a.id)??'').localeCompare(sortKeys.get(b.id)??'') || a.id.localeCompare(b.id));
  const sequences=new Map();
  for (const row of history) {
    const key=visitKeys.get(row.id);
    if(row.state==='active'&&!sequences.has(key))sequences.set(key,sequences.size+1);
    row.sequence=row.state==='active'?sequences.get(key):null;
  }
  const balanceAccounts = accountRows.filter(row => row.type === 'balance');
  const remainingBalance = balanceAccounts.every(row => row.currentValue !== null) ? balanceAccounts.reduce((sum,row) => sum+row.currentValue,0) : null;
  const outstanding = ledger ? (ledger.charges.some(row => row.outstanding === null) ? null : ledger.charges.reduce((sum,row) => sum+(row.outstanding ?? 0),0)) : null;
  const result = { schema: 'customer-account-overview-v1', customer: { id: customer.id, name: text(customer.name) }, storeId: customer.storeId,
    capturedAt: new Date(now).toISOString(), remainingBalance, outstanding, visitCount: sequences.size, accounts: accountRows, history,
    notice: '고객님의 전체 이용 내역입니다. 서명은 선택한 내역만 확인하며 추가 차감하지 않습니다.' };
  // Revision includes all money/count/history/signature values, never a clock.
  const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonicalizeJson({ ...result, capturedAt: null })));
  result.revision = [...new Uint8Array(digest)].map(byte=>byte.toString(16).padStart(2,'0')).join('');
  return result;
}

export function customerAccountPage(overview, { offset = 0, limit = 50 } = {}) {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error('이용 내역의 페이지를 다시 확인해 주세요.');
  return { ...overview, history: overview.history.slice(offset,offset+limit), historyTotal: overview.history.length,
    nextOffset: offset+limit < overview.history.length ? offset+limit : null };
}

export function validateCustomerAccountPage(value, customerId, storeId) {
  const fail=()=>{throw new Error('고객의 전체 이용 내역을 다시 확인해 주세요.');};
  const shape=(v,required,optional=[])=>{if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(key=>![...required,...optional].includes(key))||required.some(key=>!Object.hasOwn(v,key)))fail();};
  const finite=v=>v===null||typeof v==='number'&&Number.isFinite(v);
  const bounded=(v,max=512)=>typeof v==='string'&&v.length<=max;
  const date=v=>v===null||bounded(v,10)&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v));
  const nonnegative=v=>finite(v)&&(v===null||v>=0);
  shape(value,['schema','customer','storeId','capturedAt','remainingBalance','outstanding','visitCount','accounts','history','notice','revision','historyTotal','nextOffset'],['creditSummary','credits']);
  shape(value.customer,['id','name']);
  if(value.schema!=='customer-account-overview-v1'||value.customer.id!==customerId||value.storeId!==storeId||!bounded(value.customer.name,200)
    ||!Number.isFinite(Date.parse(value.capturedAt))||![value.remainingBalance,value.outstanding].every(finite)
    ||!Number.isSafeInteger(value.visitCount)||value.visitCount<0||!/^[a-f0-9]{64}$/.test(value.revision)||!bounded(value.notice,1000)
    ||!Array.isArray(value.accounts)||value.accounts.length>200||!Array.isArray(value.history)||value.history.length>100
    ||!Number.isSafeInteger(value.historyTotal)||value.historyTotal<value.history.length||value.nextOffset!==null&&(!Number.isSafeInteger(value.nextOffset)||value.nextOffset<0))fail();
  for(const account of value.accounts){shape(account,['id','name','type','unit','currentValue','used','totalValue','validFrom','validUntil','status']);
    if(!['id','name','type','unit','status'].every(key=>bounded(account[key],200))||!['currentValue','used','totalValue'].every(key=>nonnegative(account[key]))||!date(account.validFrom)||!date(account.validUntil))fail();}
  for(const row of value.history){shape(row,['id','chargeId','entryIds','date','label','state','managementAmount','prepaidApplied','cashPaid','outstanding','uses','signature','sequence']);
    if(!bounded(row.id)||row.chargeId!==null&&!bounded(row.chargeId)||!Array.isArray(row.entryIds)||row.entryIds.length>30||!row.entryIds.every(item=>bounded(item))
      ||!date(row.date)||!bounded(row.label,200)||!['active','cancelled'].includes(row.state)||!['managementAmount','prepaidApplied','cashPaid','outstanding'].every(key=>nonnegative(row[key]))
      ||!Array.isArray(row.uses)||row.uses.length>30||row.sequence!==null&&(!Number.isSafeInteger(row.sequence)||row.sequence<1))fail();
    shape(row.signature,['state','signedAt','documentId']);if(!['signed','unsigned'].includes(row.signature.state)||row.signature.signedAt!==null&&!bounded(row.signature.signedAt,100)||row.signature.documentId!==null&&!bounded(row.signature.documentId))fail();
    for(const use of row.uses){shape(use,['accountId','name','unit','quantity','before','after'],['cancelled']);if(!['accountId','name','unit'].every(key=>bounded(use[key],200))||!['quantity','before','after'].every(key=>finite(use[key]))||use.cancelled!==undefined&&typeof use.cancelled!=='boolean')fail();}
  }
  if(Object.hasOwn(value,'creditSummary')!==Object.hasOwn(value,'credits'))fail();
  if(Object.hasOwn(value,'creditSummary')){
    shape(value.creditSummary,['paidTopups','bonusAmount','bonusPoints']);
    if(!Array.isArray(value.credits)||value.credits.length>1000||!Object.values(value.creditSummary).every(v=>v===null||Number.isSafeInteger(v)&&v>=0))fail();
    const ids=new Set();for(const credit of value.credits){shape(credit,['id','date','paid','bonus','unit']);
      if(!bounded(credit.id)||!credit.id||ids.has(credit.id)||!date(credit.date)||credit.date!==null&&new Date(credit.date).toISOString().slice(0,10)!==credit.date||!['amount','point'].includes(credit.unit)||![credit.paid,credit.bonus].every(v=>v===null||Number.isSafeInteger(v)&&v>=0))fail();ids.add(credit.id);}
    const total=(unit,key)=>{const rows=value.credits.filter(row=>row.unit===unit);if(rows.some(row=>row[key]===null))return null;const n=rows.reduce((sum,row)=>sum+row[key],0);if(!Number.isSafeInteger(n))fail();return n;};
    if(value.creditSummary.paidTopups!==total('amount','paid')||value.creditSummary.bonusAmount!==total('amount','bonus')||value.creditSummary.bonusPoints!==total('point','bonus'))fail();
  }
  return structuredClone(value);
}
