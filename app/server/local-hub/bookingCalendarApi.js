// R49 WP65. The caller supplies a calendar.app.created token and the persisted
// calendar/event IDs for this owner. Never accept a calendar address from mail.
const ROOT = "https://www.googleapis.com/calendar/v3/calendars";
const TITLE = "바디컨디셔너 예약";
const ZONE = "Asia/Seoul";
const CALENDAR_FIELDS = "id,summary,timeZone,description,location";
const EVENT_FIELDS = [
  "id,etag,status,summary,start,end,visibility,transparency,organizer(email,self)",
  "extendedProperties,reminders,attendees(responseStatus),attendeesOmitted,guestsCanModify,anyoneCanAddSelf",
  "description,location,attachments(fileId),source,hangoutLink,conferenceData,gadget,recurrence",
  "recurringEventId,originalStartTime,privateCopy,locked,endTimeUnspecified,eventType,colorId,eventLabelId"
].join(",");
const MARKER = "booking-v1";
const LIMIT = 64 * 1024;
class CalendarError extends Error {}
const failure = code => Object.assign(new CalendarError(code), { code });
const conflict = () => { throw failure("BOOKING_CONFLICT"); };
const invalid = () => { throw failure("BOOKING_CONFIGURATION"); };
const calendarKey = value => typeof value === "string" && /^[a-z0-9_-]{1,200}@group\.calendar\.google\.com$/.test(value);
const eventKey = value => typeof value === "string" && /^bc[a-f0-9]{64}$/.test(value);
const strongTag = value => typeof value === "string" && /^"[!#-~]{1,256}"$/.test(value);
const noEntries = list => list === undefined || (Array.isArray(list) && list.length === 0);
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);

function validDate(date) {
  if (typeof date !== "string" || !/^\d{4}-\d\d-\d\d$/.test(date) || date.startsWith("0000")) return false;
  const midnight = Date.parse(date + "T00:00:00Z");
  return Number.isFinite(midnight) && new Date(midnight).toISOString().startsWith(date);
}

function nextDay(date) {
  return new Date(Date.parse(date + "T00:00:00Z") + 86400000).toISOString().slice(0, 10);
}

function eventTimes(date, start, end) {
  if (!validDate(date) || !Number.isInteger(start) || !Number.isInteger(end)
    || start < 0 || end > 1440 || start >= end || (end === 1440 && date === "9999-12-31")) invalid();
  const value = minutes => {
    const day = minutes === 1440 ? nextDay(date) : date;
    const hh = String(Math.floor(minutes / 60) % 24).padStart(2, "0");
    const mm = String(minutes % 60).padStart(2, "0");
    return { dateTime: day + "T" + hh + ":" + mm + ":00+09:00", timeZone: ZONE };
  };
  return { start: value(start), end: value(end) };
}

function koreaTime(value) {
  const text = value?.dateTime;
  if (value?.date !== undefined || (value?.timeZone !== undefined && value.timeZone !== ZONE)
    || typeof text !== "string" || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:00(?:\.0{1,9})?(?:\+09:00|Z)$/.test(text)
    || !validDate(text.slice(0, 10))) conflict();
  const kst = new Date(Date.parse(text) + 9 * 3600000);
  const date = kst.toISOString().slice(0, 10);
  if (!validDate(date)) conflict();
  return { date, minutes: kst.getUTCHours() * 60 + kst.getUTCMinutes() };
}

function calendarResult(data, expectedId) {
  if (!calendarKey(data.id) || (expectedId && data.id !== expectedId)
    || data.summary !== TITLE || data.timeZone !== ZONE || data.description || data.location) conflict();
  return { calendarId: data.id };
}

function eventResult(data, calendarId, id) {
  const tag = data.extendedProperties?.private;
  const shared = data.extendedProperties?.shared;
  // Google may omit the default opaque setting. Explicit non-default values
  // and manually added content must never be silently reset by this app.
  if (data.id !== id || !strongTag(data.etag) || data.status !== "confirmed"
    || data.organizer?.email !== calendarId || data.organizer.self !== true
    || !record(tag) || tag.bcBooking !== MARKER || Object.keys(tag).length !== 1
    || (shared !== undefined && (!record(shared) || Object.keys(shared).length !== 0))
    || data.summary !== "예약" || data.visibility !== "private"
    || (data.transparency !== undefined && data.transparency !== "opaque")
    || (data.eventType !== undefined && data.eventType !== "default")
    || data.reminders?.useDefault !== false || !noEntries(data.reminders.overrides)
    || !noEntries(data.attendees) || data.attendeesOmitted || data.guestsCanModify || data.anyoneCanAddSelf
    || data.description || data.location || !noEntries(data.attachments) || data.source
    || data.hangoutLink || data.conferenceData || data.gadget || !noEntries(data.recurrence)
    || data.recurringEventId || data.originalStartTime || data.privateCopy || data.locked
    || data.endTimeUnspecified || data.colorId || data.eventLabelId) conflict();
  const start = koreaTime(data.start);
  const end = koreaTime(data.end);
  const midnight = end.minutes === 0 && end.date === nextDay(start.date);
  if (!midnight && (end.date !== start.date || end.minutes <= start.minutes)) conflict();
  return { id, etag: data.etag, date: start.date, start: start.minutes, end: midnight ? 1440 : end.minutes };
}

async function readBody(response, mutation) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > LIMIT) throw failure(mutation ? "BOOKING_UNCERTAIN" : "BOOKING_LIMIT");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function checkedResponse(response, url, method, eventLookup) {
  const mutation = method !== "GET";
  const failed = mutation ? "BOOKING_UNCERTAIN" : "BOOKING_READ_FAILED";
  const { status } = response;
  if (response.redirected || (response.url && response.url !== url) || (status >= 300 && status < 400)) {
    await response.body?.cancel();
    throw failure(failed);
  }
  if (status === 403) {
    let reason;
    try { reason = JSON.parse(await readBody(response, false))?.error?.errors?.[0]?.reason; } catch {}
    if (["rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded", "dailyLimitExceeded", "calendarUsageLimitsExceeded"].includes(reason)) {
      throw failure("BOOKING_LIMIT");
    }
    if (reason === "forbiddenForNonOrganizer") conflict();
    throw failure("BOOKING_AUTH");
  }
  if (status < 200 || status >= 300) {
    await response.body?.cancel();
    if (status === 401) throw failure("BOOKING_AUTH");
    if (status === 429) throw failure("BOOKING_LIMIT");
    if (status === 404 || status === 410) {
      if (eventLookup) return null;
      conflict();
    }
    if (status === 409 || status === 412) conflict();
    if (status === 400) throw failure("BOOKING_CONFIGURATION");
    if (status === 408 || status === 504) throw failure(mutation ? failed : "BOOKING_TIMEOUT");
    if (status >= 500) throw failure(mutation ? failed : "BOOKING_OFFLINE");
    throw failure(failed);
  }
  const text = await readBody(response, mutation);
  if (method === "DELETE" && (status === 204 || status === 200) && !text) return true;
  if (method === "DELETE" || (status !== 200 && !(method === "POST" && status === 201))) throw failure(failed);
  const data = JSON.parse(text);
  if (!record(data) || !data.id) throw failure(failed);
  return data;
}

export function createBookingCalendarApi(options, { fetchImpl = globalThis.fetch } = {}) {
  const { accessToken, signal, assertCurrent } = options ?? {};
  if (assertCurrent !== undefined && typeof assertCurrent !== "function") invalid();
  if (typeof accessToken !== "string" || !/^[!-~]{1,8192}$/.test(accessToken)) throw failure("BOOKING_AUTH");
  if (typeof fetchImpl !== "function" || (signal != null && !(signal instanceof AbortSignal))) invalid();

  async function request(method, path, { event = false, body, etag } = {}) {
    const mutation = method !== "GET";
    // Recheck after each awaited calendar / event preflight. The owner may
    // have signed out or stopped the connector while a read was pending.
    assertCurrent?.();
    if (signal?.aborted) throw failure("BOOKING_TIMEOUT");
    const url = new URL(ROOT + path);
    if (event && mutation) url.searchParams.set("sendUpdates", "none");
    // Version 1 makes conference creation opt-in, even for accounts with
    // autoAddHangouts enabled. We never send a conference creation request.
    if (event && (method === "POST" || method === "PATCH")) url.searchParams.set("conferenceDataVersion", "1");
    if (method !== "DELETE") url.searchParams.set("fields", event ? EVENT_FIELDS : CALENDAR_FIELDS);
    const headers = { Authorization: "Bearer " + accessToken, Accept: "application/json" };
    if (body) headers["Content-Type"] = "application/json";
    if (etag) headers["If-Match"] = etag;
    const controller = new AbortController();
    const abort = () => controller.abort();
    const timer = setTimeout(abort, 15_000);
    signal?.addEventListener("abort", abort, { once: true });
    // Once a write has been dispatched an interruption is not a negative
    // acknowledgement. The owner must reconcile before deciding to send again.
    const interrupted = mutation ? "BOOKING_UNCERTAIN" : "BOOKING_TIMEOUT";
    try {
      const stopped = new Promise((_, reject) => {
        controller.signal.addEventListener("abort", () => reject(failure(interrupted)), { once: true });
      });
      let response;
      try {
        response = await Promise.race([fetchImpl(url.href, {
          method, headers, redirect: "error", credentials: "omit", cache: "no-store", signal: controller.signal,
          ...(body ? { body: JSON.stringify(body) } : {})
        }), stopped]);
      } catch {
        throw failure(mutation ? interrupted : "BOOKING_OFFLINE");
      }
      return await Promise.race([checkedResponse(response, url.href, method, event && !mutation), stopped]);
    } catch (error) {
      if (controller.signal.aborted) throw failure(interrupted);
      if (error instanceof CalendarError) throw failure(error.code);
      throw failure(mutation ? "BOOKING_UNCERTAIN" : "BOOKING_READ_FAILED");
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }

  async function createCalendar() {
    const data = await request("POST", "", { body: { summary: TITLE, timeZone: ZONE } });
    return calendarResult(data);
  }

  async function getCalendar(input) {
    const { calendarId } = input ?? {};
    if (!calendarKey(calendarId)) invalid();
    const data = await request("GET", "/" + encodeURIComponent(calendarId));
    return calendarResult(data, calendarId);
  }

  const path = calendarId => "/" + encodeURIComponent(calendarId) + "/events";
  async function get(input) {
    const { calendarId, id } = input ?? {};
    if (!eventKey(id)) invalid();
    await getCalendar({ calendarId });
    const data = await request("GET", path(calendarId) + "/" + id, { event: true });
    if (!data || (data.id === id && data.status === "cancelled")) return null;
    return eventResult(data, calendarId, id);
  }

  async function save(input, update) {
    const { calendarId, id, date, start, end, etag } = input ?? {};
    if (!eventKey(id) || (update && !strongTag(etag))) invalid();
    const times = eventTimes(date, start, end);
    let result;
    if (update) {
      const current = await get({ calendarId, id });
      if (!current || current.etag !== etag) conflict();
      const body = {};
      if (current.date !== date || current.start !== start) body.start = times.start;
      if (current.date !== date || current.end !== end) body.end = times.end;
      if (!body.start && !body.end) return current;
      result = await request("PATCH", path(calendarId) + "/" + id, { event: true, body, etag });
    } else {
      await getCalendar({ calendarId });
      const body = {
        id, summary: "예약", ...times, visibility: "private", transparency: "opaque",
        reminders: { useDefault: false }, extendedProperties: { private: { bcBooking: MARKER } }
      };
      result = await request("POST", path(calendarId), { event: true, body });
    }
    const saved = eventResult(result, calendarId, id);
    if (saved.date !== date || saved.start !== start || saved.end !== end) conflict();
    return saved;
  }

  async function remove(input) {
    const { calendarId, id, etag } = input ?? {};
    if (!strongTag(etag)) invalid();
    const current = await get({ calendarId, id });
    if (!current || current.etag !== etag) conflict();
    return request("DELETE", path(calendarId) + "/" + id, { event: true, etag });
  }

  return { createCalendar, getCalendar, get, insert: input => save(input, false), update: input => save(input, true), remove };
}
