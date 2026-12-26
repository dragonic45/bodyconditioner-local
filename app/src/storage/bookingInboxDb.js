import { STORE_NAMES as S } from "../domain/clinic.js";
import { AppointmentError } from "../domain/localAppointments.js";
import { STORE_DEVELOPMENT_DISTRIBUTION } from "../domain/appEdition.js";
import { assertBookingManager, newBookingIndex, receiveBookings, bookingRows, bookingTarget,
  prepareBookingDecision, resolveBooking, pruneBookingIndex } from "../domain/bookingInbox.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";
import { assertStrictTransaction } from "./durableTransactions.js";
import { concealBookingFields, openBookingPreviews, sealBookingPreviews } from "./bookingPreviews.js";

function assertAllowed(context) {
  if (import.meta.env && !STORE_DEVELOPMENT_DISTRIBUTION) throw new AppointmentError("BOOKING_ROLE","매장 개발판에서 확인해 주세요.");
  assertBookingManager(context);
  if (!context.deviceId) throw new AppointmentError("BOOKING_ROLE","예약 알림을 받을 PC를 확인해 주세요.");
}

async function read(tx, context, now) {
  assertAllowed(context);
  const empty = newBookingIndex(context.actor.storeId);
  empty.id += ":" + JSON.stringify([context.realmId ?? null,context.deviceId,context.actor.id]);
  const saved = await requestToPromise(tx.objectStore(S.syncMeta).get(empty.id));
  if (saved && (saved.schema !== empty.schema || saved.storeId !== empty.storeId || !Array.isArray(saved.rows)))
    throw new AppointmentError("BOOKING_STORAGE","기존 예약 알림을 읽을 수 없습니다. 덮어쓰지 않았습니다.");
  const index = saved ?? empty;
  const before = index.rows.length, beforeErased=index.erased?.length;
  const oldPending = index.rows.some(r => (r.state === "review" || r.state === "pending") &&
    Date.parse(r.touched) < Date.parse(now) - 604800000);
  pruneBookingIndex(index,now);
  return {index, pruned:oldPending || before !== index.rows.length || beforeErased!==index.erased?.length};
}

function write(tx, index, context) {
  assertAllowed(context);
  assertStrictTransaction(tx);
  index.storageRevision = crypto.randomUUID();
  for(const row of index.rows) concealBookingFields(row);
  tx.objectStore(S.syncMeta).put(index);
}

function changed() {
  return new AppointmentError("BOOKING_STALE","다른 창에서 알림을 갱신했습니다. 기존 예약을 확인해 주세요.");
}

// Expiration is independent of who is currently signed in. This also
// retires unscoped test previews from before PC/director isolation. Never
// display them, migrate them to the next login or touch ordinary bookings.
async function pruneOtherPreviews(tx,current,context,now) {
  const base=newBookingIndex(context.actor.storeId).id;
  const range=IDBKeyRange.bound(base,base+":\uffff");
  const store=tx.objectStore(S.syncMeta);
  for(const item of await requestToPromise(store.getAll(range))) {
    if(item.id===current.id || item.schema!==1 || item.storeId!==current.storeId || !Array.isArray(item.rows) ||
      (item.id!==base && !item.id?.startsWith(base+":"))) continue;
    const count=item.rows.length, erased=item.erased?.length, expired=item.rows.some(r=>
      ["pending","review"].includes(r.state) && Date.parse(now)-Date.parse(r.touched)>604800000);
    pruneBookingIndex(item,now);
    if (expired || item.rows.length!==count || item.erased?.length!==erased) write(tx,item,context);
  }
}

async function snapshot(db,context,now,only) {
  const tx=db.transaction([S.syncMeta],"readonly");
  const done=transactionDone(tx);done.catch(()=>{});
  const {index}=await read(tx,context,now);
  await done;
  assertAllowed(context);
  await openBookingPreviews(db,index,only);
  assertAllowed(context);
  return index;
}

// Decryption happens before opening the business transaction. Its snapshot
// is only used if the same row & revision still exist at commit time.
export async function loadBookingDecision(db,request,context,now) {
  const index=await snapshot(db,context,now,request.id);
  return {scope:index.id,revision:index.storageRevision,row:index.rows.find(row=>row.id===request.id)};
}

// Only the existing appointment transaction can create, edit or cancel an
// appointment. The feed and its checkpoint are never part of a sync operation.
export async function bookingInboxQuery(db, request, context) {
  assertAllowed(context);
  if (request.action === "list") await bookingInboxQuery(db,{action:"prune"},context);
  const now = context.now ?? new Date().toISOString();
  const list = request.action === "list";
  let incoming;
  if (request.action === "import") {
    const prior=await snapshot(db,context,now);
    incoming=receiveBookings(prior,request.items,now);
    await sealBookingPreviews(db,incoming,prior);
    assertAllowed(context);
  }
  const tx = list ? db.transaction([S.syncMeta,S.customers],"readonly")
    : db.transaction([S.syncMeta],"readwrite",{durability:"strict"});
  const done = transactionDone(tx);
  done.catch(() => {});
  try {
    const {index,pruned} = await read(tx,context,now);
    if (request.action==="prune") await pruneOtherPreviews(tx,index,context,now);
    let next = index;
    if (incoming) {
      if (incoming.storageRevision !== index.storageRevision || incoming.id !== index.id) throw changed();
      next=incoming;
    }
    else if (request.action === "dismiss") resolveBooking(bookingTarget(index,request),null,context.actor.id,now);
    else if (request.action === "forget") {
      if (!["gmail","naver","calendar"].includes(request.source)) throw new AppointmentError("BOOKING_INPUT","연결을 확인해 주세요.");
      for (const row of index.rows) {
        if (!row.sources.includes(request.source)) continue;
        if (request.source === "calendar") row.calendarKeys = [];
        if (row.sources.length > 1) {
          row.sources = row.sources.filter(s => s !== request.source);
          row.version++;
        } else if (["pending","review"].includes(row.state)) resolveBooking(row,null,context.actor.id,now);
      }
    } else if (!["list","prune"].includes(request.action)) throw new AppointmentError("BOOKING_INPUT","알림 요청을 다시 확인해 주세요.");
    if (!list && (pruned || request.action !== "prune")) write(tx,next,context);
    const customers = request.action === "list" ? await requestToPromise(tx.objectStore(S.customers).getAll()) : [];
    assertAllowed(context);
    await done;
    assertAllowed(context);
    if (list) {
      await openBookingPreviews(db,next);
      assertAllowed(context);
      return bookingRows(next,customers);
    }
    return {count:next.rows.filter(r => ["pending","review"].includes(r.state)).length};
  } catch (error) {
    try { tx.abort(); } catch { /* transaction already settled */ }
    await done.catch(() => {});
    throw error;
  }
}

export async function stageBookingDecision(tx, request, context, {settings,records,customers,now,preview}) {
  const {index} = await read(tx,context,now);
  const row=bookingTarget(index,request);
  if (index.id!==preview?.scope || index.storageRevision!==preview.revision ||
      preview.row?.id!==row.id || preview.row.version!==row.version) throw changed();
  Object.assign(row,preview.row);
  const target = records.find(r => r.storeId === context.actor.storeId && r.id === request.appointmentId);
  const visits = target ? await requestToPromise(tx.objectStore(S.visits).index("customerId").getAll(target.customerId)) : [];
  assertAllowed(context);
  const change = prepareBookingDecision(index,request,{settings,records,customers,visits});
  return {
    input:change.input, link:change.link,
    commit(record) {
      resolveBooking(change.row,record,context.actor.id,now);
      write(tx,index,context);
    },
  };
}
