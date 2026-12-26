import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { parseBookingNotice } from "../../src/domain/bookingNotice.js";
import { createBookingSourceStore } from "./bookingSourceStore.js";
import { readGoogleBookings } from "./bookingGoogle.js";
import { readNaverBookings } from "./bookingNaver.js";
import { authorizeBookingGoogle, refreshBookingGoogle } from "./bookingGoogleAuth.js";
import {createBookingCalendarOutbox,validCalendarCommand} from "./bookingCalendarOutbox.js";

const feeds = ["gmail","naver","calendar"];
const errors = new Set(["BOOKING_AUTH","BOOKING_BUSY","BOOKING_CONFIGURATION","BOOKING_READ_FAILED",
  "BOOKING_OFFLINE","BOOKING_TIMEOUT","BOOKING_LIMIT","BOOKING_STALE","BOOKING_ROLE",
  "BOOKING_UNCERTAIN","BOOKING_CONFLICT"]);
const error = (code="BOOKING_READ_FAILED") => Object.assign(new Error(code),{code});
const bad = () => { throw error("BOOKING_CONFIGURATION"); };
const object = v => v && typeof v === "object" && !Array.isArray(v);
const privateDigest = (secret,...parts) => createHmac("sha256",secret).update(JSON.stringify(parts)).digest("hex");
const exact = (obj, fields) => object(obj) && Object.keys(obj).sort().join() === fields.split(" ").sort().join();
const emailAddress = v => typeof v === "string" && v.length <= 254 && /^[a-z0-9_+.-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(v);

function openGoogle(url) {
  const parsed = new URL(url);
  if (parsed.origin !== "https://accounts.google.com" || parsed.pathname !== "/o/oauth2/v2/auth" ||
      parsed.username || parsed.password || parsed.hash || process.platform !== "win32") bad();
  const system = join(process.env.SystemRoot ?? "C:\\Windows","System32");
  return new Promise((resolve,reject) => {
    // No shell, no user-supplied executable or authorization endpoint.
    execFile(join(system,"rundll32.exe"), [join(system,"url.dll") + ",FileProtocolHandler", parsed.href],
      {windowsHide:true,timeout:15_000},err => err ? reject(error("BOOKING_AUTH")) : resolve());
  });
}

function validate(request) {
  if (!object(request)) bad();
  const {action,source,folder,sender} = request;
  if (action === "status" && exact(request,"action")) return;
  if (validCalendarCommand(request)) return;
  if (action === "manual" && exact(request,"action text") && typeof request.text === "string" &&
      request.text.trim().length && request.text.length <= 8192) return;
  if (!feeds.includes(source)) bad();
  if (action === "poll" && exact(request,"action source automatic") && typeof request.automatic === "boolean") return;
  if (action === "ack" && exact(request,"action source batchId") && /^[a-f0-9-]{36}$/.test(request.batchId)) return;
  if (action === "disconnect" && exact(request,"action source")) return;
  if (action !== "configure" || typeof request.enabled !== "boolean") bad();
  if (exact(request,"action source enabled")) return;
  if (typeof folder !== "string" || !folder.trim() || folder.length > 255) bad();
  if (source !== "calendar" && (!emailAddress(sender) || typeof request.businessName !== "string" ||
      !request.businessName.trim() || request.businessName.length > 80 ||
      /[\p{C}<>@]|(?:https?|www|mailto|token|password|비밀번호|인증번호)|\d(?:[ -]?\d){6}/iu.test(request.businessName))) bad();
  if (source === "naver") {
    if (!exact(request,"action source folder sender email appPassword enabled businessName") || /[\x00-\x1f\x7f*%]/.test(folder) ||
      !emailAddress(request.email) || !/@naver\.com$/i.test(request.email) ||
      typeof request.appPassword !== "string" || !/^[^\x00-\x20\x7f]{1,256}$/.test(request.appPassword)) bad();
  } else {
    const keys = "action source folder clientId clientSecret enabled" + (source === "gmail" ? " sender businessName" : "");
    if (!exact(request,keys) || typeof request.clientId !== "string" || request.clientId.length > 256 ||
        !/^[a-z0-9_-]+\.apps\.googleusercontent\.com$/i.test(request.clientId) ||
        typeof request.clientSecret !== "string" || !/^[a-z0-9_-]{1,256}$/i.test(request.clientSecret)) bad();
    if (source === "gmail" ? !/^[\w-]+$/.test(folder) : !/^[a-z0-9_-]+@group\.calendar\.google\.com$/i.test(folder)) bad();
  }
}

function rows(content) {
  return feeds.map(source => {
    const entry = content.sources[source];
    return {source,connected:!!entry,enabled:entry?.enabled === true,
      accountLabel:entry ? source === "naver" ? "네이버 메일" : "Google 연결" : "",
      folderLabel:entry ? source === "calendar" ? "예약 전용 캘린더" : entry.folder === "INBOX" ? "받은메일함" : "선택한 메일함" : "",
      more:entry?.more === true, lastCheckedAt:entry?.checkedAt ?? null,
      message:entry?.skipped ? "일부 알림은 발신처·형식 또는 크기 때문에 제외했습니다. 원본을 확인해 주세요." : ""};
  });
}

// Drop source text and addresses before crossing the native boundary. Names
// and matching fingerprints are distinct from any login/permission proof.
function toNotice(raw,secret,connectorId,businessName) {
  const parsed = parseBookingNotice(raw);
  const clean = v => v?.normalize("NFC").replace(/\s/g,"");
  const key = (kind,v) => v ? privateDigest(secret,kind,clean(v)) : null;
  const sourceKey = privateDigest(secret,raw.source,connectorId,raw.sourceId);
  const messageKey = raw.source === "calendar" ? privateDigest(secret,sourceKey,raw.calendarStatus,raw.calendarUpdatedAt,parsed) : sourceKey;
  if (businessName && parsed.businessName && clean(businessName) !== clean(parsed.businessName)) return null;
  return {source:raw.source,sourceKey,messageKey,receivedAt:raw.receivedAt,
    trusted:raw.authenticated === true, requiresReview:parsed.issues.length > 0, status:parsed.status,
    uncertain:parsed.issues.some(code=>/CONFLICT|INVALID_SOURCE|DUPLICATE_FIELD|UNRECOGNIZED_SUBJECT|INVALID_EXTERNAL_ID/.test(code)),
    // Calendar's edited-at is not the provider's booking status timestamp.
    eventAt:parsed.eventAt ?? null,
    calendarUpdatedAt:raw.source === "calendar" ? raw.calendarUpdatedAt ?? null : null,
    serviceKey:key("service",parsed.serviceName),staffKey:key("staff",parsed.staffName),
    externalId:parsed.externalId,date:parsed.date,start:parsed.start,end:parsed.end,customerName:parsed.customerName,
    serviceName:parsed.serviceName,staffName:parsed.staffName,businessName:parsed.businessName,
    phoneLast4:parsed.phone?.slice(-4) ?? null,personKey:key("person",parsed.customerName),
    locationKey:key("location",parsed.businessName),phoneKey:key("phone",parsed.phone)};
}

// A poll is observed once, persisted in the clinic DB, then acknowledged to
// move the private cursor. On death before ack the same messages can replay.
export function createBookingSyncService({identityPath}, overrides={}) {
  const {storeFactory=createBookingSourceStore,googleRead=readGoogleBookings,naverRead=readNaverBookings,
    authorize=authorizeBookingGoogle,refresh=refreshBookingGoogle,openBrowser=openGoogle,clock=Date.now} = overrides;
  let inFlight = null;
  const pending = new Map();
  const sessions = new Map();
  function purge(binding) {
    for (const [source,value] of pending)
      if (value.until < clock() || value.binding !== binding) pending.delete(source);
    for (const [key,value] of sessions)
      if (value.until < clock() + 90_000 || value.binding !== binding) sessions.delete(key);
  }
  async function handle(request,context,externalSignal) {
    validate(request);
    const {realmId,storeId,actorId,deviceId,authorizationId,generation} = context.binding;
    const scope = {realmId,storeId,actorId,deviceId};
    const binding = JSON.stringify([realmId,storeId,actorId,deviceId,authorizationId,generation]);
    const cancel = new AbortController();
    const signal = AbortSignal.any([cancel.signal,AbortSignal.timeout(165_000),...(externalSignal ? [externalSignal] : [])]);
    function current() {
      if (signal.aborted) throw error("BOOKING_TIMEOUT");
      try { context.assertCurrent(); } catch { throw error("BOOKING_ROLE"); }
    }
    current();
    if (inFlight && inFlight.binding !== binding) inFlight.cancel.abort();
    let previousWrite;
    if (inFlight && inFlight.binding === binding && request.action !== "status") {
      const stopping = request.action === "calendar-switch" && request.enabled === false &&
        validCalendarCommand(request) && ["calendar-sync","poll","ack"].includes(inFlight.action);
      if (!stopping) throw error("BOOKING_BUSY");
      // Invalidate the old request synchronously. If a local CAS is in
      // progress, let that write settle before reading the journal again.
      previousWrite = inFlight.writing;
      inFlight.cancel.abort();
    }
    const job = {binding,cancel,action:request.action};
    if (request.action !== "status") inFlight = job;
    purge(binding);
    const check = setInterval(() => { try { current(); } catch { cancel.abort(); } }, 900);
    check.unref?.();
    try {
      if (previousWrite) {
        await previousWrite.catch(()=>{});
        current();
      }
      const store = storeFactory({identityPath,scope});
      let {version,content} = await store.read();
      current();
      if (content !== null && (!object(content.sources) || !/^[a-f0-9]{64}$/.test(content.key))) throw error();
      const fresh = content === null;
      content ??= {sources:{},key:randomBytes(32).toString("hex")};
      async function write() {
        current();
        job.writing = Promise.resolve(store.write({version,content}));
        try { version = (await job.writing).version; }
        finally { job.writing = null; }
        current();
      }
      const {action,source,enabled} = request;
      const outbox = createBookingCalendarOutbox({
        content,write,current,clock,signal,authorize,refresh,openBrowser,
        calendarApi:overrides.calendarApi,allowCalendarExport:overrides.allowCalendarExport
      });
      const status = () => ({sources:rows(content),calendarExport:outbox.state()});
      if (action === "status") return status();
      if (validCalendarCommand(request)) {
        await outbox.command(request);
        return status();
      }
      if (action === "manual") {
        if (fresh) await write();
        const pasted = request.text.trim();
        const title = /^(?:\[네이버\s*예약[^\]\r\n]*\]|네이버\s*예약)[^\n\r]{0,200}(?=\r?\n)/.exec(pasted)?.[0];
        const raw = {source:"manual",sourceId:privateDigest(content.key,"manual",pasted),
          receivedAt:new Date(clock()).toISOString(),subject:title ?? "",text:title ? pasted.slice(title.length).trim() : pasted};
        return {items:[toNotice(raw,content.key,"manual")]};
      }
      const entry = content.sources[source];
      if (action === "disconnect") {
        pending.delete(source);
        sessions.delete(source);
        if (entry) {
          if (source === "gmail") delete content.calendarExport;
          delete content.sources[source];
          await write();
        }
        return status();
      }
      if (action === "configure") {
        if (!request.folder) {
          if (!entry) bad();
          if (source === "gmail" && !enabled) outbox.pause();
          entry.enabled = enabled;
        } else {
          if (source === "calendar" && request.folder.toLowerCase() === content.calendarExport?.calendarId) bad();
          const connectorId = randomUUID();
          const credentials = source === "naver" ? {email:request.email,appPassword:request.appPassword}
            : {clientId:request.clientId,clientSecret:request.clientSecret};
          if (source === "naver") {
            const result = await naverRead({...credentials,folder:request.folder,sender:request.sender,verifyOnly:true,signal});
            if (!result?.verified) throw error("BOOKING_AUTH");
          } else {
            const result = await authorize({source,...credentials,openBrowser,signal});
            current();
            if (!result.refreshToken) throw error("BOOKING_AUTH");
            credentials.refreshToken = result.refreshToken;
            sessions.set(source,{binding,connectorId,accessToken:result.accessToken,until:Date.parse(result.expiresAt)});
          }
          if (source === "gmail") delete content.calendarExport;
          content.sources[source] = {connectorId,enabled,folder:request.folder,businessName:request.businessName ?? null,
            sender:request.sender ?? "",credentials,cursor:null,checkedAt:null,more:false};
        }
        pending.delete(source);
        await write();
        return status();
      }
      if (!entry) throw error("BOOKING_CONFIGURATION");
      const previous = pending.get(source);
      // An ACK for another feed also increments the settings file version.
      // Only a change to this feed can obsolete its uncommitted page.
      const base = privateDigest(content.key,entry.connectorId,entry.enabled,entry.cursor,entry.lastBatch);
      if (action === "ack") {
        if (entry.lastBatch === request.batchId) return status();
        if (!previous || previous.batchId !== request.batchId || previous.base !== base) throw error("BOOKING_STALE");
        if (source === "gmail") outbox.accept(previous.changes,previous.epoch);
        Object.assign(entry,{cursor:previous.cursor,checkedAt:previous.checkedAt,more:previous.more,
          skipped:previous.skipped,lastBatch:request.batchId});
        await write();
        pending.delete(source);
        return status();
      }
      if (request.automatic && !entry.enabled) bad();
      if (source === "gmail" && content.calendarExport?.enabled && !outbox.state().enabled) {
        outbox.pause();
        await write();
      }
      if (previous?.base === base) return {batchId:previous.batchId,items:structuredClone(previous.items)};
      // A crash between fetching a newer page and recording its ACK must
      // not allow manual sync to send the old version of a reservation.
      if (source === "gmail" && !entry.more && outbox.state().pending > 0) {
        entry.more=true;
        await write();
      }
      const input = {source,folder:entry.folder,sender:entry.sender,cursor:entry.cursor,signal};
      let result;
      if (source === "naver") result = await naverRead({...input,...entry.credentials});
      else {
        const cached = sessions.get(source);
        const auth = cached?.connectorId === entry.connectorId ? cached
          : await refresh({source,...entry.credentials,signal});
        current();
        if (cached !== auth) sessions.set(source,{binding,connectorId:entry.connectorId,
          accessToken:auth.accessToken,until:Date.parse(auth.expiresAt)});
        if (auth.refreshToken && auth.refreshToken !== entry.credentials.refreshToken) {
          entry.credentials.refreshToken = auth.refreshToken;
          await write();
        }
        result = await googleRead({...input,accessToken:auth.accessToken});
      }
      current();
      if (!Array.isArray(result.items) || result.items.length > 20 || !Object.hasOwn(result,"nextCursor") ||
          result.items.some(r => r.source !== source || !r.sourceId)) throw error();
      const items = result.items.map(raw => toNotice(raw,content.key,entry.connectorId,entry.businessName)).filter(Boolean);
      const batchId = randomUUID();
      pending.set(source,{base,binding,batchId,items:structuredClone(items),until:clock()+180_000,
        ...(source === "gmail" ? {changes:outbox.project(result.items),epoch:content.calendarExport?.epoch} : {}),
        cursor:result.nextCursor,checkedAt:new Date(clock()).toISOString(),more:result.more === true,skipped:result.skipped > 0 || items.length < result.items.length});
      return {items,batchId};
    } catch (cause) {
      if (cause?.code === "BOOKING_AUTH") sessions.delete(request.source);
      throw error(errors.has(cause?.code) ? cause.code : "BOOKING_READ_FAILED");
    } finally {
      clearInterval(check);
      if (inFlight === job) inFlight = null;
    }
  }
  return {handle,close() {inFlight?.cancel.abort();pending.clear();sessions.clear();}};
}
