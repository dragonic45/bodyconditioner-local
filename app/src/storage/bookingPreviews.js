import { AppointmentError } from "../domain/localAppointments.js";
import { STORE_NAMES } from "../domain/clinic.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";
import { assertStrictTransaction } from "./durableTransactions.js";

// A preview is temporary, profile-local material. The login generation is
// re-checked by the caller. The non-exportable browser key is kept outside
// clinic data, including the archive, transfer payload and edit receipts.
const fields = ["customerName","phoneLast4","staffName","serviceName","businessName"];
const encode = value => new TextEncoder().encode(JSON.stringify(value));
const damaged = () => new AppointmentError("BOOKING_STORAGE","보관된 알림의 보호 정보를 확인할 수 없습니다. 기존 자료와 수신 위치를 유지합니다.");
function keyring() {
  return new Promise((resolve,reject)=>{
    const request = indexedDB.open("bc-local-booking-keys-v1",1);
    request.onupgradeneeded = () => request.result.createObjectStore("profiles",{keyPath:"id"});
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(damaged());
  });
}
async function profileKey(scope,create) {
  // Generate outside the IndexedDB transaction. Competing windows choose
  // exactly one first key in a serialized get-and-add transaction.
  const fresh = create ? await crypto.subtle.generateKey({name:"AES-GCM",length:256},false,["encrypt","decrypt"]) : null;
  const db = await keyring();
  try {
    const tx = create ? db.transaction(["profiles"],"readwrite",{durability:"strict"}) : db.transaction(["profiles"],"readonly");
    const done=transactionDone(tx);done.catch(()=>{});
    const store = tx.objectStore("profiles");
    const previous = await requestToPromise(store.get(scope));
    if (!previous && fresh) {
      assertStrictTransaction(tx);
      store.add({id:scope,key:fresh});
    }
    await done;
    const key=previous ? previous.key : fresh;
    if (!key || key.extractable !== false || key.algorithm?.name !== "AES-GCM") throw damaged();
    return key;
  } finally { db.close(); }
}
const scopeOf = (db,index) => JSON.stringify([db.name,index.id]);
const params = (scope,id,part,iv) => ({name:"AES-GCM",iv,additionalData:encode(["booking-local-v1",scope,id,part])});
async function seal(key,scope,id,part,value) {
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const data=await crypto.subtle.encrypt(params(scope,id,part,iv),key,encode(value));
  return {iv,data};
}
async function open(key,scope,id,part,box) {
  const plain=await crypto.subtle.decrypt(params(scope,id,part,box.iv),key,box.data);
  return JSON.parse(new TextDecoder().decode(plain));
}
const privateData = row => fields.map(k=>row[k]??null);

export async function openBookingPreviews(db,index,only) {
  const selected=only ? index.rows.filter(r=>r.id===only) : index.rows;
  if (!selected.length) return;
  try {
    const scope=scopeOf(db,index);
    const key=await profileKey(scope,false);
    for(const row of selected) {
      if (row.reference) row.externalId=await open(key,scope,row.id,"id",row.reference);
      if (row.preview) {
        const data=await open(key,scope,row.id,"fields",row.preview);
        for (const [i,k] of fields.entries()) row[k]=data[i];
      }
    }
  } catch { throw damaged(); }
}

// Only a receipt is retained after a decision. Never pass the opened row
// into the transaction for storage. No crypto awaits inside the transaction.
export function concealBookingFields(row) {
  for(const key of fields) row[key]=null;
  row.externalId=null;
  if (row.state==="applied" || row.state==="dismissed") delete row.preview;
}
export async function sealBookingPreviews(db,index,prior) {
  if (!index.rows.length) return;
  try {
    const scope=scopeOf(db,index);
    const key=await profileKey(scope,prior.rows.length===0);
    const before=new Map(prior.rows.map(row=>[row.id,row]));
    for(const row of index.rows) {
      const last=before.get(row.id);
      if (row.externalId && last?.externalId !== row.externalId)
        row.reference=await seal(key,scope,row.id,"id",row.externalId);
      if (!row.externalId) delete row.reference;
      const data=privateData(row);
      if (!data.some(Boolean)) delete row.preview;
      else if (!last || fields.some(k=>last[k]!==row[k]))
        row.preview=await seal(key,scope,row.id,"fields",data);
      concealBookingFields(row);
    }
  } catch { throw damaged(); }
}

// Customer deletion is store-wide. Match PC-only previews within this
// browser profile without exposing another director's data to the caller.
const prefixFor = storeId => "booking-inbox-v1:" + encodeURIComponent(storeId);
const rangeFor = storeId => IDBKeyRange.bound(prefixFor(storeId),prefixFor(storeId)+":\uffff");
const belongs = (index,storeId) => index?.schema===1 && index.storeId===storeId && Array.isArray(index.rows) &&
  (index.id===prefixFor(storeId) || index.id?.startsWith(prefixFor(storeId)+":"));
const norm = value => String(value??"").normalize("NFC").replace(/\s/g,"");
const digits = customer => String(customer.phoneNormalized || customer.phone || "").replace(/\D/g,"");

export async function prepareBookingErasure(db,storeId,customer) {
  if (!customer || customer.deletedAt || !norm(customer.name)) return null;
  const tx=db.transaction([STORE_NAMES.syncMeta],"readonly");
  const done=transactionDone(tx);done.catch(()=>{});
  const indexes=await requestToPromise(tx.objectStore(STORE_NAMES.syncMeta).getAll(rangeFor(storeId)));
  await done;
  const plan=new Map(), phone=digits(customer);
  for(const index of indexes.filter(r=>belongs(r,storeId))) {
    if (index.id!==prefixFor(storeId)) await openBookingPreviews(db,index);
    const matches=index.rows.filter(r=>norm(r.customerName)===norm(customer.name) &&
      (!r.phoneLast4 || phone.endsWith(r.phoneLast4)));
    plan.set(index.id,{version:index.storageRevision, candidates:matches.map(r=>({id:r.id,suffix:r.phoneLast4}))});
  }
  return {plan,customerId:customer.id,name:norm(customer.name)};
}

export async function eraseBookingPreviews(meta,storeId,prepared,at) {
  if (!prepared) return;
  const {plan,customerId,name}=prepared;
  const sameStore=(await requestToPromise(meta.getAll(rangeFor(storeId)))).filter(r=>belongs(r,storeId));
  if (sameStore.some(index=>!plan.has(index.id) || plan.get(index.id).version!==index.storageRevision))
    throw new AppointmentError("BOOKING_STALE","삭제 검토 중 예약 알림이 바뀌었습니다. 고객의 삭제 내역을 다시 확인해 주세요.");
  if (![...plan.values()].some(entry=>entry.candidates.length)) return;
  // Read namesakes in the same transaction as deletion, so that a newly
  // registered customer cannot lose an alert between preview and approval.
  const customers=meta.transaction.objectStore(STORE_NAMES.customers).index("storeId");
  const otherPhones=(await requestToPromise(customers.getAll(storeId)))
    .filter(c=>c.id!==customerId && !c.deletedAt && norm(c.name)===name).map(digits);
  for(const index of sameStore) {
    const {candidates}=plan.get(index.id);
    if (!candidates.length) continue;
    const ids=new Set(), ambiguous=new Set();
    for (const {id,suffix} of candidates) {
      const shared=otherPhones.some(phone=>!suffix || !phone || phone.endsWith(suffix));
      (shared ? ambiguous : ids).add(id);
    }
    for (const row of index.rows) if (ambiguous.has(row.id)) {
      // Removing one of two namesakes must not suddenly suggest that every
      // unresolved notice belongs to the remaining customer.
      row.conflict=true; row.blocked=true; row.state="review"; row.version++;
      row.reason="동명이인을 구별할 수 없습니다. 원래 예약에서 예약자를 확인하세요.";
    }
    // Suppress exactly the already processed notifications on replay without
    // retaining any customer labels, appointment association or reservation number.
    const removed=index.rows.filter(r=>ids.has(r.id));
    index.rows=index.rows.filter(r=>!ids.has(r.id));
    const hashes=removed.flatMap(r=>r.messages??[]).filter(k=>/^[a-f0-9]{64}$/.test(k));
    if(hashes.length) (index.erased??=[]).push({at,hashes});
    index.storageRevision=crypto.randomUUID();
    meta.put(index);
  }
}
