import {randomBytes,createHmac} from "node:crypto";
import {createBookingCalendarApi} from "./bookingCalendarApi.js";
import {
  newBookingCalendarPlan, bookingCalendarCounts, projectBookingCalendarNotice,
  acceptBookingCalendarNotice, calendarWork, applyCalendarWork
} from "../../src/domain/bookingCalendarPlan.js";

const error = (code="BOOKING_CONFIGURATION") => Object.assign(new Error(code),{code});
const exact = (obj,fields) => Object.keys(obj).sort().join() === fields.split(" ").sort().join();
const SOURCE = "calendarExport";
const allowedMessages = new Set(["BOOKING_CONFLICT","BOOKING_UNCERTAIN","BOOKING_TIMEOUT","BOOKING_AUTH",
  "BOOKING_LIMIT","BOOKING_OFFLINE","BOOKING_READ_FAILED","BOOKING_CONFIGURATION"]);
const message = e => allowedMessages.has(e?.code) ? e.code : "BOOKING_READ_FAILED";

export function validCalendarCommand(cmd) {
  switch (cmd.action) {
    case "calendar-link":
      return exact(cmd,"action accepted clientId clientSecret") && cmd.accepted === true &&
        typeof cmd.clientId === "string" && cmd.clientId.length <= 256 &&
        /^[a-z0-9_-]+\.apps\.googleusercontent\.com$/i.test(cmd.clientId) &&
        typeof cmd.clientSecret === "string" && /^[a-z0-9_-]{1,256}$/i.test(cmd.clientSecret);
    case "calendar-switch": return exact(cmd,"action enabled") && typeof cmd.enabled === "boolean";
    case "calendar-sync": return exact(cmd,"action");
    case "calendar-unlink": return exact(cmd,"action accepted") && cmd.accepted === true;
    default: return false;
  }
}

// A calendar write grant is independent of both existing read grants. Only the
// host can supply policy. This build defaults to the simulator on every PC.
export function createBookingCalendarOutbox({
  content,write,current,clock,signal,authorize,refresh,openBrowser,
  calendarApi=createBookingCalendarApi,allowCalendarExport=null
}) {
  const calendar = () => content.calendarExport;
  const gmail = () => content.sources.gmail;
  const permitted = () => typeof allowCalendarExport === "function" &&
    allowCalendarExport(gmail()?.sender?.toLowerCase()) === true;
  const paired = () => calendar()?.calendarId && gmail()?.enabled === true &&
    calendar().inbox === gmail().connectorId;
  const active = () => permitted() && paired() && calendar()?.enabled === true;
  function checkPolicy() {
    current();
    if (!permitted() || gmail()?.enabled !== true) throw error();
  }
  function checkExport() {
    current();
    if (!active() || gmail().more) throw error();
  }
  function state() {
    const record = calendar();
    return {
      connected:!!record,enabled:!!active(),
      blocked:!permitted() || !!record && (!record.calendarId || record.inbox !== gmail()?.connectorId),
      ...bookingCalendarCounts(record?.plan ?? newBookingCalendarPlan()),
      message:record?.message ?? "",lastSyncedAt:record?.lastSyncedAt ?? null
    };
  }

  function pause() {
    const record = calendar();
    if (!record) return;
    record.enabled = false;
    // Never transmit a backlog written under a withdrawn consent.
    for (const item of Object.values(record.plan.entries)) if (calendarWork(item)) item.hold = true;
  }

  function project(raw) {
    // A page seen while disabled is not a verified empty page.
    if (!active()) return null;
    const {businessName,sender,connectorId} = gmail();
    const digest = (...parts) => createHmac("sha256",content.key)
      .update(JSON.stringify(["calendar-v1",connectorId,...parts])).digest("hex");
    return raw.map(r=>projectBookingCalendarNotice(r,{businessName,sender,since:calendar().since,digest}));
  }

  // Included in the mailbox cursor's CAS. No write to Google is allowed until
  // the owner-PC inbox has persisted this batch locally and sent its ACK.
  function accept(changes,epoch) {
    const record = calendar();
    // If an owner already started a new consent period, the old page belongs
    // to the paused period. Do not deactivate the owner's newer choice.
    if (!record?.enabled || epoch !== record.epoch) return;
    if (!active() || !Array.isArray(changes)) {
      // The read-only inbox can still advance its cursor. A cancellation on
      // this page may invalidate an older uncommitted Google operation.
      pause();
      record.message="BOOKING_CONFLICT";
      return;
    }
    const ordered = changes.slice().sort((a,b)=>(a.at ?? 0)-(b.at ?? 0));
    for (const change of ordered) acceptBookingCalendarNotice(record.plan,change);
    if (record.plan.full) { record.message = "BOOKING_LIMIT"; pause(); }
  }

  async function link(request) {
    if (!permitted() || gmail()?.enabled !== true || calendar()) throw error();
    const {clientId,clientSecret} = request;
    const grant = await authorize({source:SOURCE,clientId,clientSecret,openBrowser,signal});
    current();
    if (!grant.accessToken || !grant.refreshToken) throw error("BOOKING_AUTH");
    checkPolicy();
    const api = calendarApi({accessToken:grant.accessToken,signal,assertCurrent:checkPolicy});
    const record = content.calendarExport = {
      schema:"BC-BOOKING-CALENDAR-1",
      inbox:gmail().connectorId,credentials:{clientId,clientSecret,refreshToken:grant.refreshToken},
      calendarId:null,enabled:false,since:null,epoch:null,lastSyncedAt:null,
      message:"BOOKING_UNCERTAIN",plan:newBookingCalendarPlan()
    };
    // Calendar creation has no caller-supplied id. An unknown outcome stays
    // locked for owner review, including after a restart or lost response.
    await write();
    checkPolicy();
    try {
      const {calendarId} = await api.createCalendar();
      current();
      if (typeof calendarId !== "string" || !/^[a-z0-9_-]{1,200}@group\.calendar\.google\.com$/.test(calendarId) ||
          content.sources.calendar?.folder === calendarId) throw error("BOOKING_UNCERTAIN");
      record.calendarId = calendarId;
      record.message = "";
    } catch (cause) {
      current();
      record.message = message(cause);
      await write();
      throw error(record.message);
    }
    await write();
  }

  async function sync() {
    if (!active()) throw error();
    // A cancellation or time change may still be on the next Gmail page.
    // This applies to manual requests too, including after a restart.
    if (gmail().more) return;
    const record = calendar();
    // Bounded work keeps an inbox poll responsive. Each confirmed operation
    // is persisted on its own before the next intent is dispatched.
    const entries = Object.values(record.plan.entries);
    const pending = entries.filter(calendarWork);
    // Automatic polling asks for sync only with pending work. With no such
    // work the owner's explicit check may resolve a previously lost response.
    // Keep the hold in place; consent renewal never replays old changes.
    const inspectHeld = !pending.length;
    const todo = (inspectHeld ? entries.filter(item=>item.hold && item.attempt) : pending).slice(0,5);
    if (!todo.length) return;
    current();
    const initialToken = record.credentials.refreshToken;
    const past = error("BOOKING_CONFLICT");
    let lastInstant = Infinity;
    const beforeRequest = () => {
      checkExport();
      if (!(lastInstant > clock())) throw past;
    };
    let api;
    try {
      const grant = await refresh({source:SOURCE,...record.credentials,signal});
      checkExport();
      if (!grant.accessToken) throw error("BOOKING_AUTH");
      if (grant.refreshToken && grant.refreshToken !== record.credentials.refreshToken) {
        record.credentials.refreshToken = grant.refreshToken;
      }
      api = calendarApi({accessToken:grant.accessToken,signal,assertCurrent:beforeRequest});
    } catch (cause) {
      current();
      record.message = message(cause);
      if (record.message === "BOOKING_AUTH" || !permitted()) pause();
      await write();
      return;
    }
    if (record.credentials.refreshToken !== initialToken) await write();
    record.message = "";
    for (const item of todo) {
      current();
      lastInstant = Infinity;
      if (!item.attempt && item.desired) {
        lastInstant = Date.parse(item.desired.date+"T00:00:00+09:00")+item.desired.end*60000;
        if (!Number.isFinite(lastInstant) || lastInstant <= clock()) {
          item.hold=true;
          record.message="BOOKING_CONFLICT";
          await write();
          continue;
        }
      }
      let outcome;
      // A failed local checkpoint is not an uncertain Google request. Never
      // save the unsent attempt as a side effect of reporting that failure.
      let savingIntent = false;
      const checkpoint = async () => {
        savingIntent = true;
        await write();
        savingIntent = false;
      };
      try {
        outcome = await applyCalendarWork(item,{
          calendarId:record.calendarId,api,current:checkExport,inspectHeld,
          write:checkpoint,allocate:()=>"bc"+randomBytes(32).toString("hex")
        });
      } catch (cause) {
        current();
        if (savingIntent || cause?.code === "BOOKING_BUSY" || cause?.code === "BOOKING_ROLE") throw cause;
        if (cause === past) item.attempt=null;
        record.message = message(cause);
        if (record.message === "BOOKING_CONFLICT" || record.message === "BOOKING_CONFIGURATION") item.hold = true;
        if (record.message === "BOOKING_AUTH" || !permitted()) pause();
        await write();
        return;
      }
      if (outcome === "unconfirmed") record.message = "BOOKING_UNCERTAIN";
      else if (outcome === "review") record.message = "BOOKING_CONFLICT";
      else record.lastSyncedAt = new Date(clock()).toISOString();
      await write();
    }
  }

  async function command(request) {
    current();
    if (!validCalendarCommand(request)) throw error();
    const record = calendar();
    switch (request.action) {
      case "calendar-link": return link(request);
      case "calendar-unlink":
        // Forget only our local credential and mapping. Never delete a calendar,
        // existing events or the user's Gmail/read-only calendar grants.
        if (record) { delete content.calendarExport; await write(); }
        return;
      case "calendar-switch":
        if (!record) throw error();
        if (request.enabled) {
          if (!permitted() || !paired() || record.plan.full) throw error();
          if (record.enabled) return;
          record.enabled = true;
          record.epoch = randomBytes(16).toString("hex");
          record.since = clock();
          record.message = "";
        } else pause();
        await write();
        return;
      case "calendar-sync": return sync();
    }
  }
  return {state,project,accept,pause,command};
}
