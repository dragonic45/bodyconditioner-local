import {parseBookingNotice} from "./bookingNotice.js";

// The parser is shared with the local inbox. Only this projection is eligible
// to leave the parser. "trusted" on an imported appointment is never input.
const canonical = s => s?.normalize("NFC").replace(/\s/g,"");
const hex = v => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
const same = (a,b) => a === b || !!a && !!b && a.date === b.date && a.start === b.start && a.end === b.end;
const validTime = t => !!t && /^\d{4}-\d{2}-\d{2}$/.test(t.date) &&
  Number.isFinite(Date.parse(t.date)) && new Date(t.date).toISOString().slice(0,10) === t.date &&
  Number.isInteger(t.start) && t.start >= 0 && Number.isInteger(t.end) && t.start < t.end && t.end <= 1440;
const windowOf = t => ({date:t.date,start:t.start,end:t.end});

export function projectBookingCalendarNotice(raw,{businessName,sender,since,digest}) {
  if (raw?.source !== "gmail" || !raw.sourceId ||
      !sender || raw.sender !== sender.toLowerCase() || !businessName) return {ignore:true};
  const received = Date.parse(raw.receivedAt);
  if (!Number.isFinite(received) || !Number.isFinite(since) || received < since) return {ignore:true};
  const p = parseBookingNotice(raw);
  if (p.businessName && canonical(p.businessName) !== canonical(businessName)) return {ignore:true};
  if (p.status === "requested" && !p.issues.length) return {requested:true};
  const at = Date.parse(p.eventAt);
  const key = p.externalId ? digest("entry",canonical(businessName),p.externalId) : null;
  if (raw.verifiedForCalendar !== true) {
    // An unverified source can never add, change or remove a Google event.
    // If it appears to contradict this booking, ask the owner to review it.
    return key && p.businessName && (p.status === "cancelled" || /변경/.test(raw.subject))
      ? {review:digest("review",raw.sourceId),key} : {ignore:true};
  }
  if (!p.businessName || !p.externalId || p.issues.length || !Number.isFinite(at) || at > received + 120_000 ||
      !["cancelled","confirmed"].includes(p.status) || (p.status === "confirmed" && !validTime(p))) {
    // If a notice has a trustworthy reservation id but no usable timestamp
    // (e.g. a cancellation), quarantine that booking even across pages.
    return {review:digest("review",raw.sourceId),key};
  }
  if (at < since) return {ignore:true};
  return {
    key, at,
    person:p.customerName ? digest("name",canonical(p.customerName)) : null,
    contact:p.phone ? digest("phone",p.phone) : null,
    desired:p.status === "cancelled" ? null : windowOf(p)
  };
}

export function newBookingCalendarPlan() {
  return {entries:{},reviews:{},full:false};
}

const CAPACITY = 1500;
function room(plan) {
  if (Object.keys(plan.entries).length + Object.keys(plan.reviews).length < CAPACITY) return true;
  plan.full = true;
  return false;
}

// One entry per external reservation in this connected mailbox. A cancellation
// is a tombstone. Arrival order, Gmail message ids and verification codes never
// determine the sequence of booking changes.
export function acceptBookingCalendarNotice(plan,change) {
  if (change.ignore) return "ignored";
  if (change.requested) return "requested";
  if (hex(change.review)) {
    if (!plan.reviews[change.review] && room(plan))
      plan.reviews[change.review] = hex(change.key) ? change.key : true;
    if (hex(change.key) && plan.entries[change.key]) plan.entries[change.key].hold=true;
    return "review";
  }
  const {key,at,person,contact,desired} = change;
  if (!hex(key) || !Number.isSafeInteger(at) || (desired !== null && !validTime(desired)) ||
      (person !== null && !hex(person)) || (contact !== null && !hex(contact))) throw new Error("BOOKING_CONFIGURATION");
  const item = plan.entries[key];
  if (!item) {
    if (Object.values(plan.reviews).includes(key)) return "review";
    if (!room(plan)) return "review";
    plan.entries[key] = {at,person,contact,desired,id:null,saved:null,attempt:null,hold:false};
    return desired ? "confirmed" : "cancelled";
  }
  if (at < item.at) return "stale";
  if (item.hold || (person && item.person && item.person !== person) ||
      (contact && item.contact && item.contact !== contact) ||
      (at === item.at && !same(item.desired,desired)) || (!item.desired && desired)) {
    item.hold = true;
    return "review";
  }
  item.at = at;
  item.person ??= person;
  item.contact ??= contact;
  if (same(item.desired,desired)) return "duplicate";
  item.desired = desired;
  return desired ? "changed" : "cancelled";
}

export function calendarWork(item) {
  if (item.hold) return null;
  if (item.attempt) return "reconcile";
  if (same(item.desired,item.saved)) return null;
  if (!item.desired) return "remove";
  return item.saved ? "update" : "insert";
}

export function bookingCalendarCounts(plan) {
  const items = Object.values(plan.entries);
  const quarantined = new Set(Object.values(plan.reviews));
  return {pending:items.filter(calendarWork).length,
    unresolved:items.filter(x=>x.attempt!==null).length,
    held:Object.entries(plan.entries).filter(([key,x])=>x.hold && !quarantined.has(key)).length +
      Object.keys(plan.reviews).length + Number(plan.full),
    written:items.filter(x=>x.saved !== null).length};
}

function confirmed(item,saved) {
  item.saved = saved && {...windowOf(saved),etag:saved.etag};
  item.attempt = null;
}

// Dispatch a single operation only after durable intent. For a lost response,
// read that exact id first. Never silently insert again or overwrite a manual edit.
export async function applyCalendarWork(item,{calendarId,api,allocate,write,current,inspectHeld=false}) {
  const action = inspectHeld && item.hold && item.attempt ? "reconcile" : calendarWork(item);
  if (!action) return "idle";
  current();
  if (action === "reconcile") {
    const observed = await api.get({calendarId,id:item.id});
    current();
    if (item.attempt.action === "remove" && observed === null) confirmed(item,null);
    else if (observed?.id === item.id && observed.etag && same(observed,item.attempt.window)) confirmed(item,observed);
    else {
      // The read completed, but there is no matching result to confirm.
      // Keep the id and last confirmed version for review, never loop on it.
      item.attempt = null;
      item.hold = true;
      return "review";
    }
    return "reconciled";
  }
  item.id ??= allocate();
  item.attempt = {action,window:item.desired && windowOf(item.desired)};
  await write();
  current();
  const input = {calendarId,id:item.id};
  if (item.saved) input.etag = item.saved.etag;
  if (action === "remove") {
    const ok = await api.remove(input);
    current();
    if (ok !== true) return "unconfirmed";
    confirmed(item,null);
  } else {
    const saved = await api[action]({...input,...windowOf(item.desired)});
    current();
    if (saved?.id !== item.id || !saved.etag || !same(saved,item.desired)) return "unconfirmed";
    confirmed(item,saved);
  }
  return "saved";
}
