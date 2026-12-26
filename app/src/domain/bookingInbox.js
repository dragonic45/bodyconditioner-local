// One inbox per store on this PC. Sources are receipts, not separate reservations.
// No provider credential, original e-mail, free text or full telephone survives import.
import { AppointmentError } from "./localAppointments.js";
import { isCustomerListArchived } from "./customerListArchive.js";
import { getStaffWorkRole } from "./masterStoreAccess.js";

const DAY = 86_400_000;
const accepted = new Set(["gmail", "naver", "calendar", "manual"]);
const statuses = new Set(["unknown", "requested", "confirmed", "cancelled"]);
const digest = x => typeof x === "string" && /^[a-f0-9]{64}$/.test(x);
const fail = (code, message) => { throw new AppointmentError(code, message); };
const stale = () => fail("BOOKING_STALE", "다른 창에서 알림이나 예약을 변경했습니다. 최신 상태를 확인해 주세요.");
const blocked = () => fail("BOOKING_HOLD", "이 알림은 바로 반영할 수 없습니다. 원래 예약과 매장 달력을 확인해 주세요.");
const instant = value => typeof value === "string" && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const label = (v, max) => typeof v === "string" && v.trim() && v.length <= max &&
  !/[\p{C}<>@]|(?:https?|data|file):|(?:\d[\s()-]*){8}/iu.test(v) ? v.normalize("NFC").trim() : null;
const stamp = date => /^\d{4}-\d{2}-\d{2}$/.test(date ?? "") && instant(date)?.slice(0,10) === date ? date : null;
const minute = (t, last = 1439) => Number.isInteger(t) && t >= 0 && t <= last ? t : null;
const same = (a,b) => a != null && b != null && a === b;
const differs = (a,b) => a != null && b != null && a !== b;
const pending = row => row.state === "pending" || row.state === "review";
const eligible = r => r?.status === "booked" && !r.seriesId && !r.fieldVisit && r.segments?.length === 1 && r.syncDisposition !== "local_original_only";
const active = c => !c.deletedAt && !isCustomerListArchived(c);
const privateKeys = ["customerName","phoneLast4","staffName","serviceName","businessName"];
const compact = (row,state) => {
  for (const key of privateKeys) row[key] = null;
  row.state = state;
  row.reason = state === "applied" ? "내 달력에 반영했습니다." : "검토에서 제외했습니다. 예약은 바뀌지 않습니다.";
};

export function assertBookingManager({actor,deviceKind,assertCurrent}) {
  if (actor?.authenticated !== true || !actor.id || !actor.storeId || getStaffWorkRole(actor) !== "director" ||
      !["desktop_client","windows_tablet"].includes(deviceKind)) fail("BOOKING_ROLE","이 매장 PC의 원장 계정으로 확인해 주세요.");
  assertCurrent?.();
}

export function newBookingIndex(storeId) {
  return {id: "booking-inbox-v1:" + encodeURIComponent(storeId), schema: 1, storeId, rows: []};
}

function normalize(item, now) {
  if (!item || !accepted.has(item.source) || !digest(item.sourceKey) || !digest(item.messageKey) ||
    !instant(item.receivedAt) || !statuses.has(item.status)) fail("BOOKING_INPUT","예약 알림 형식을 확인할 수 없습니다.");
  const externalId = typeof item.externalId === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(item.externalId) &&
    !/^0(?:1[016789]|2|[3-6][0-9]|70)[-_]?\d{3,4}[-_]?\d{4}$/.test(item.externalId) ? item.externalId : null;
  const status = item.status;
  const date = stamp(item.date), start = minute(item.start), end = minute(item.end,1440);
  const customerName = label(item.customerName,60), businessName = label(item.businessName,100);
  const phoneLast4 = /^\d{4}$/.test(item.phoneLast4 ?? "") ? item.phoneLast4 : null;
  const serviceName = label(item.serviceName,100), staffName = label(item.staffName,60);
  const receivedAt = instant(item.receivedAt), eventAt = instant(item.eventAt);
  let reason = "";
  if (!externalId) reason = "예약번호가 없습니다. 원래 예약을 확인해 주세요.";
  else if (status === "unknown") reason = "알림 상태가 불분명합니다. 원래 예약을 확인해 주세요.";
  else if (status === "requested") reason = "신청만 접수됐습니다. 확정 전에는 시간을 차지하지 않습니다.";
  else if (item.uncertain) reason = "예약 원문에 중복되거나 서로 다른 정보가 있어 적용을 보류했습니다.";
  else if (!businessName && ["gmail","naver"].includes(item.source)) reason = "알림에서 업체명을 확인할 수 없습니다. 원래 예약을 확인해 주세요.";
  else if (item.requiresReview || !date || start === null || !businessName || !customerName) reason = "누락된 정보가 있습니다. 원래 예약과 대조해 주세요.";
  if (item.trusted !== true && !reason) reason = "발신처와 예약 내용을 확인한 뒤 반영해 주세요.";
  return {
    id: item.messageKey, version: 1, sources: [item.source], messages: [item.messageKey],
    calendarKeys: item.source === "calendar" ? [item.sourceKey] : [],
    externalId, status, date, start, end, eventAt, receivedAt, customerName, phoneLast4, serviceName, staffName, businessName,
    state: reason && status !== "requested" ? "review" : "pending", reason, blocked: !externalId || status === "unknown" ||
      item.uncertain === true || !businessName && ["gmail","naver"].includes(item.source),
    serviceKey:digest(item.serviceKey) ? item.serviceKey : null, staffKey:digest(item.staffKey) ? item.staffKey : null,
    calendarUpdatedAt:instant(item.calendarUpdatedAt), origin:item.source,
    appointmentId: null, appointmentRevision: null, touched: now, identity: {
      person: digest(item.personKey) ? item.personKey : null, location: digest(item.locationKey) ? item.locationKey : null,
      phone: digest(item.phoneKey) ? item.phoneKey : null,
    },
  };
}

// Compare timestamps from the reservation system. Arrival order and mailbox
// date must never establish a new version of an existing confirmed time.
const partialCancellation = r => r.status === "cancelled" && (r.origin === "calendar" || !r.identity.location ||
  !r.identity.person || !r.date || r.start === null || r.blocked);

function transition(old, next) {
  const prior = old.eventAt && Date.parse(old.eventAt), arrived = next.eventAt && Date.parse(next.eventAt);
  const earlier = arrived && prior && arrived < prior;
  if (next.origin === "calendar" && old.calendarUpdatedAt && next.calendarUpdatedAt &&
      next.calendarUpdatedAt < old.calendarUpdatedAt) return "ignore";
  if (old.status === "cancelled" && old.warning && !old.appointmentId && next.status === "confirmed" &&
      next.origin !== "calendar" && !next.blocked) return "showBoth";
  if (old.status === "cancelled" && next.status !== "cancelled") return "ignore";
  if (old.status === "cancelled" && !old.warning && partialCancellation(next)) return "ignore";
  if (old.status !== "unknown" && next.status === "unknown") return "ignore";
  if (old.status === "confirmed" && next.status === "requested") return "ignore";
  if (earlier) return "ignore";
  if (next.status === "cancelled" && next.origin === "calendar") return "calendarRemoved";
  if (next.status === "cancelled" && old.status !== "cancelled" && partialCancellation(next)) return "weakCancel";
  if (Object.keys(old.identity).some(k => differs(old.identity[k], next.identity[k]))) return "conflict";
  if (old.status === "cancelled" && old.warning && !partialCancellation(next)) return "advance";
  if (next.status === "cancelled" && old.status !== "cancelled" && old.appointmentId &&
     (!same(old.identity.location,next.identity.location) || !same(old.identity.person,next.identity.person) ||
      !same(old.date,next.date) || !same(old.start,next.start) || differs(old.end,next.end) || next.blocked)) return "weakCancel";
  if (old.status !== next.status) return "advance";
  if (next.status === "cancelled") return "duplicate";
  const changed = ["date","start","end","serviceName","staffName","staffKey","serviceKey"].some(k => differs(old[k], next[k]));
  if (changed) {
    if (next.origin === "calendar" && old.origin !== "calendar") return "calendarDisagrees";
    if (old.origin === "calendar" && next.origin !== "calendar" && arrived) return "advance";
    if (next.origin === "calendar" && next.calendarUpdatedAt && old.calendarUpdatedAt && next.calendarUpdatedAt > old.calendarUpdatedAt) return "advance";
    return arrived && prior && arrived > prior ? "advance" : "ambiguous";
  }
  if (old.blocked && !old.conflict && !old.warning && !next.blocked && next.origin !== "calendar") return "advance";
  if (old.status === "confirmed" && arrived && prior && arrived > prior && (!next.date || next.start === null)) return "sparse";
  return "duplicate";
}

function hold(row, reason) {
  row.blocked = true;
  row.state = "review";
  row.reason = reason;
}

function warnCancellation(row, kind, at) {
  if (row.warning === "weakCancel") kind = "weakCancel";
  row.warning = kind;
  // A more complete copy of another notification cannot date an older
  // undated cancellation. Only a verified cancellation can settle that hold.
  if (!at && (kind === "weakCancel" || !row.appointmentId)) row.undatedCancellation = true;
  if (at && (!row.warningAt || row.warningAt < at)) row.warningAt = at;
  hold(row,kind === "calendarRemoved" ? "외부 일정이 삭제됐습니다. 원래 예약에서 취소 여부를 확인하세요."
    : "취소 알림의 업체·예약자·이용 시간을 대조할 수 없습니다. 원래 예약의 확정·취소 여부를 확인하세요.");
}

function ingest(rows, item, now) {
  const fresh = normalize(item, now);
  if (rows.some(r => r.messages.includes(item.messageKey))) return;
  const calendar = item.source === "calendar" && rows.find(r => r.calendarKeys.includes(item.sourceKey));
  const byId = fresh.externalId && rows.find(r => same(r.externalId,fresh.externalId));
  if (calendar && (differs(calendar.externalId, fresh.externalId) || (byId && calendar !== byId))) {
    for (const row of new Set([calendar,byId].filter(Boolean))) {
      row.conflict = true;
      hold(row,"같은 외부 일정에 다른 예약번호가 연결됐습니다. 원래 예약을 확인해 주세요.");
      row.messages = [...row.messages.slice(-39),item.messageKey]; row.version++; row.touched = now;
    }
    return;
  }
  const row = byId || calendar;
  if (!row) {
    if (partialCancellation(fresh)) warnCancellation(fresh,fresh.origin === "calendar" ? "calendarRemoved" : "weakCancel",fresh.eventAt);
    if (fresh.status === "cancelled" && !fresh.blocked) {
      fresh.state = "review"; fresh.reason = "연결한 예약이 없어 취소하지 않았습니다.";
    }
    rows.push(fresh);
    return;
  }
  const action = transition(row, fresh);
  row.messages = [...row.messages.slice(-39),item.messageKey];
  if (!row.sources.includes(item.source)) row.sources.push(item.source);
  if (item.source === "calendar" && !row.calendarKeys.includes(item.sourceKey)) {
    row.calendarKeys = [...row.calendarKeys.slice(-7),item.sourceKey];
  }
  if (action === "ignore") return;
  if (fresh.calendarUpdatedAt) row.calendarUpdatedAt = fresh.calendarUpdatedAt;
  if (action === "duplicate") {
    if (fresh.eventAt && (!row.eventAt || fresh.eventAt > row.eventAt) && fresh.origin !== "calendar") row.eventAt = fresh.eventAt;
    if (!pending(row)) return;
    let enriched = false;
    for (const key of [...privateKeys,"date","start","end","eventAt","externalId"]) {
      if (row[key] === null && fresh[key] !== null) { row[key] = fresh[key]; enriched = true; }
    }
    for (const k of Object.keys(row.identity)) row.identity[k] ??= fresh.identity[k];
    if (enriched) row.version++;
    return;
  }
  row.version++;
  row.touched = now;
  if (action === "calendarRemoved" || action === "weakCancel") {
    warnCancellation(row,action,fresh.eventAt);
    return;
  }
  if (action === "calendarDisagrees" || action === "sparse") {
    if (row.warning === "weakCancel" || row.warning === "calendarRemoved") return;
    row.warning = action;
    hold(row,action === "calendarDisagrees" ? "외부 일정과 메일의 내용이 다릅니다. 원래 예약을 확인하세요."
      : "변경 알림에 이용 시간이 없습니다. 원래 예약과 대조해 주세요.");
    return;
  }
  if (action === "ambiguous" || action === "conflict" || row.conflict) {
    row.conflict = true;
    hold(row,action === "ambiguous" ? "예약 시간이 다르고 변경 순서를 확인할 수 없습니다. 원래 예약과 대조해 주세요."
      : "신청자 또는 업체가 일치하지 않습니다. 같은 예약번호의 원본을 확인해 주세요.");
    return;
  }
  const preserve = {id:row.id,version:row.version,sources:row.sources,messages:row.messages,calendarKeys:row.calendarKeys,
    externalId: row.externalId || fresh.externalId,appointmentId:row.appointmentId,appointmentRevision:row.appointmentRevision};
  for (const k of Object.keys(row.identity)) fresh.identity[k] ??= row.identity[k];
  for (const key of [...privateKeys,"serviceKey","staffKey","calendarUpdatedAt"]) fresh[key] ??= row[key];
  if (same(fresh.date,row.date) && same(fresh.start,row.start)) fresh.end ??= row.end;
  const warning = row.warning, warningAt = row.warningAt;
  delete row.warning;
  delete row.warningAt;
  Object.assign(row,fresh,preserve);
  // Deleting a calendar entry is not a cancellation email. An explicit
  // subsequent mail change can still amend a previously linked booking.
  const newerMail = fresh.origin !== "calendar" && fresh.eventAt && (warningAt
    ? fresh.eventAt > warningAt : warning === "calendarRemoved" && row.appointmentId);
  if (action === "showBoth" || (row.status !== "cancelled" && ["weakCancel","calendarRemoved"].includes(warning) &&
    (row.status !== "confirmed" || row.undatedCancellation || !newerMail)))
    warnCancellation(row,warning,warningAt);
  if (row.status === "cancelled") {
    delete row.undatedCancellation;
    row.state = "review";
    row.reason = !row.appointmentId ? "연결한 예약이 없어 취소하지 않았습니다." : "달력에 연결된 한 건만 취소할 수 있습니다.";
    row.blocked = !row.appointmentId || !row.externalId || item.source === "calendar";
  }
}

export function pruneBookingIndex(index, now) {
  const cutoff = Date.parse(now) - 7 * DAY;
  if (index.erased) index.erased=index.erased.filter(r=>Date.parse(r.at)>=Date.parse(now)-45*DAY);
  index.rows = index.rows.filter(row => {
    const at = Date.parse(row.touched);
    if (pending(row) && at < cutoff) { compact(row,"dismissed"); row.version++; }
    // Keep a bounded, name-free association for later modifications and late
    // notices. A linked appointment itself belongs to the regular calendar.
    const visit = row.date ? Date.parse(row.date) : 0;
    return Math.max(at, visit) >= Date.parse(now) - 45 * DAY;
  });
  return index;
}

export function receiveBookings(index, batch, now = new Date().toISOString()) {
  if (!Array.isArray(batch) || batch.length > 20 || !instant(now)) fail("BOOKING_INPUT","알림을 한 번에 20건까지 확인할 수 있습니다.");
  const next = pruneBookingIndex(structuredClone(index), now);
  const erased=new Set(next.erased?.flatMap(r=>r.hashes));
  for (const item of batch) if(!erased.has(item?.messageKey)) ingest(next.rows,item,now);
  if (next.rows.length > 5000) fail("BOOKING_LIMIT","예약 알림 보관 한도를 확인해 주세요. 읽은 위치를 변경하지 않았습니다.");
  return next;
}

export function bookingRows(index, customers) {
  const activeCustomers = customers.filter(c => c.storeId === index.storeId && active(c));
  return index.rows.map(r => {
    const {id,version,sources,externalId,status,date,start,end,receivedAt,customerName,phoneLast4,
      staffName,serviceName,businessName,state,reason,blocked,appointmentId,appointmentRevision} = r;
    const matches = !r.conflict && customerName && phoneLast4 ? activeCustomers.filter(c => c.name === customerName &&
      String(c.phone ?? "").replace(/\D/g,"").endsWith(phoneLast4)) : [];
    return {id,version,sources,externalId,status,date,start,end,receivedAt,customerName,phoneLast4,
      staffName,serviceName,businessName,state,reason,blocked,appointmentId,appointmentRevision,candidateId:matches.length === 1 ? matches[0].id : null};
  }).sort((a,b) => (Number(pending(b))-Number(pending(a))) || b.receivedAt.localeCompare(a.receivedAt));
}

export function bookingTarget(index, cmd) {
  const row = index.rows.find(r => r.id === cmd?.id);
  if (!row || row.version !== cmd.version || !pending(row)) stale();
  return row;
}

export function resolveBooking(row, record, actorId, now) {
  compact(row,record ? "applied" : "dismissed");
  if (record) {
    row.appointmentId = record.id;
    row.appointmentRevision = record.revision;
  }
  row.version++;
  row.touched = now;
  row.decidedBy = actorId;
}

export function prepareBookingDecision(index, cmd, {records,customers,settings,visits}) {
  const row = bookingTarget(index,cmd);
  const {action,appointmentId,expectedRevision} = cmd;
  if (row.blocked || !row.externalId || !["create","update","link","cancel"].includes(action) ||
    row.status !== (action === "cancel" ? "cancelled" : "confirmed")) blocked();
  if ((action === "create" || action === "link") ? row.appointmentId : !same(row.appointmentId,appointmentId)) stale();
  const selected = action !== "create" && records.find(r => r.id === appointmentId && r.storeId === index.storeId);
  if (action !== "create") {
    if (!eligible(selected) || selected.revision !== expectedRevision ||
        (action !== "link" && row.appointmentRevision !== expectedRevision)) stale();
    if (visits.some(v => v.storeId === index.storeId && v.appointmentLink?.snapshot?.id === appointmentId))
      fail("BOOKING_VISIT","이미 방문이 연결된 예약입니다. 방문 기록과 예약을 직접 확인해 주세요.");
    if (index.rows.some(r => r !== row && r.appointmentId === appointmentId)) blocked();
  }
  if (selected) {
    const namesakes=customers.filter(c=>c.storeId===index.storeId && active(c) && c.name===row.customerName);
    const matching=namesakes.filter(c=>!row.phoneLast4 || String(c.phone??"").replace(/\D/g,"").endsWith(row.phoneLast4));
    if (!same(row.customerName,selected.customerName) || matching.length!==1 || matching[0].id!==selected.customerId)
      fail("BOOKING_HOLD","연결된 고객의 이름과 전화번호를 대조해 주세요. 예약은 바뀌지 않았습니다.");
  }
  if (action === "link") {
    if (!same(row.date,selected.date) || !same(row.start,selected.start)) blocked();
    return {row,link:selected};
  }
  const original = selected ? {id: selected.id, expectedRevisions:{[selected.id]:expectedRevision}, scope:"one"} : {};
  if (action === "cancel") {
    if (!same(selected.date,row.date) || !same(selected.start,row.start) ||
        !same(selected.customerName,row.customerName) || !row.businessName || row.origin === "calendar") blocked();
    return {row,input:{...original,action:"cancel",settingsRevision:settings.revision,reason:"예약 취소 알림 확인"}};
  }
  const {customerId,date,start,programId,therapistId,roomId,duration,buffer,settingsRevision} = cmd;
  if (!customers.some(c => c.storeId === index.storeId && c.id === customerId && active(c)) ||
    (selected && selected.customerId !== customerId)) blocked();
  if (records.some(r => r.storeId === index.storeId && r.id !== selected?.id && r.status !== "cancelled" &&
    r.customerId === customerId && r.date === date && r.start === start))
    fail("BOOKING_DUPLICATE","해당 고객의 같은 시간 예약을 확인해 주세요. 기존 예약을 연결할 수 있습니다.");
  return {row,input:{...original, action:"save", settingsRevision, customerId,date,start,repeatCount:1,
    segments:[{programId,therapistId,roomId,duration,buffer}],note:selected?.note ?? "",reason:"예약 확정 알림 확인"}};
}
