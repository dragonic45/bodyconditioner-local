import { benefitBindingFromStatus } from "../native/benefitNativeClient.js";
import { invokeBookingInbox } from "../native/pairedHubClient.js";
import { requireBenefitBinding } from "../domain/benefitNativeProtocol.js";
import { AppointmentError } from "../domain/localAppointments.js";
import { assertBookingManager } from "../domain/bookingInbox.js";

const messages = {
  BOOKING_STALE:"다른 창에서 상태를 변경했습니다. 저장된 알림을 다시 확인해 주세요.",
  BOOKING_ROLE:"현재 매장 PC의 원장 계정을 확인해 주세요.",
  BOOKING_STORAGE:"기존 알림의 보호 정보를 확인할 수 없습니다. 수신 위치를 유지합니다.",
  BOOKING_AUTH:"연결 승인을 확인한 뒤 다시 연결해 주세요.",
  BOOKING_CONFIGURATION:"알림 연결 대상과 설정을 확인해 주세요.",
  BOOKING_BUSY:"다른 창에서 알림을 처리 중입니다. 잠시 후 다시 확인해 주세요.",
  BOOKING_OFFLINE:"인터넷에 연결한 뒤 다시 확인해 주세요.",
  BOOKING_TIMEOUT:"응답이 늦습니다. 기존 알림과 연결 상태를 먼저 확인해 주세요.",
  BOOKING_LIMIT:"알림 읽기 한도를 확인해 주세요. 수신 위치는 유지됩니다.",
  BOOKING_READ_FAILED:"알림을 읽지 못했습니다. 기존 알림과 연결 설정을 다시 확인해 주세요.",
  BOOKING_ACK:"알림은 저장했습니다. 읽은 위치를 확인하지 못해 다음 확인 때 중복을 대조합니다.",
  BOOKING_UNCERTAIN:"예약 결과를 확인하고 있습니다. 다시 처리하기 전에 달력과 알림을 새로 확인해 주세요.",
  BOOKING_CONFLICT:"일정이 바뀌었습니다. 원본과 전용 캘린더를 확인해 주세요.",
};
function safe(error,fallback="BOOKING_READ_FAILED") {
  if (error instanceof AppointmentError && /^[가-힣0-9 .,·‘’()!?\-\n]{1,240}$/.test(error.message)) return error;
  const code = Object.hasOwn(messages,error?.code) ? error.code : fallback;
  return Object.assign(new Error(messages[code]),{code});
}
const names = {gmail:"Gmail",naver:"네이버",calendar:"Google 캘린더"};

// This client belongs to a single login generation, never to a component
// navigation. Native reads carry that same identity across the entire poll.
export function createBookingClient({context,getStatus,local,save,invoke=invokeBookingInbox}) {
  let active=false, expected=null, busy=false, checking=false;
  const warnings = new Map();
  const events = new Set();
  function check() {
    try {
      if (!active) throw new Error();
      assertBookingManager(context);
      const status = getStatus();
      if (status.platform !== "windows") throw new Error();
      const binding = benefitBindingFromStatus(status);
      if (binding.actorId !== context.actor.id || binding.storeId !== context.actor.storeId) throw new Error();
      if (expected) requireBenefitBinding(expected,binding);
      expected ??= binding;
    } catch { throw safe(null,"BOOKING_ROLE"); }
  }
  function emit() {
    if (active) for (const handler of events) handler();
  }
  async function send(request) {
    check();
    const result = await invoke({expected,request});
    check();
    return result;
  }
  async function db(req) {
    check();
    const outcome = await local(req);
    check();
    return outcome;
  }
  async function status() {
    let result;
    try { result=await send({action:"status"}); }
    catch (cause) { throw safe(cause,"BOOKING_ROLE"); }
    if (!Array.isArray(result?.sources)) throw safe();
    return {calendarExport:result.calendarExport,
      sources:result.sources.map(entry => ({...entry,message:warnings.get(entry.source) ?? entry.message}))};
  }
  async function refreshOne(source,automatic) {
    const batch = await send({action:"poll",source,automatic});
    if (!batch?.batchId || !Array.isArray(batch.items)) throw safe();
    await db({action:"import",items:batch.items});
    let ack;
    try { ack=await send({action:"ack",source,batchId:batch.batchId}); }
    catch { throw safe(null,"BOOKING_ACK"); }
    // Calendar writes cannot precede the inbox transaction or roll it back.
    if (source === "gmail" && ack?.calendarExport?.enabled && ack.calendarExport.pending>0 &&
        !ack.sources?.some(feed=>feed.source==="gmail" && feed.more))
      await send({action:"calendar-sync"});
    warnings.delete(source);
  }
  async function exclusive(job) {
    if (busy) throw safe(null,"BOOKING_BUSY");
    busy=true;
    try { check(); return await job(); }
    catch (cause) { throw safe(cause); }
    finally { busy=false; emit(); }
  }
  async function checkFeeds(automatic,only=null) {
    const errors = [];
    for (const feed of (await status()).sources) {
      if (!feed.connected || (only && only !== feed.source) || (automatic && !feed.enabled)) continue;
      check();
      try { await refreshOne(feed.source,automatic); }
      catch (cause) {
        const error = safe(cause);
        warnings.set(feed.source,error.message);
        errors.push({error,source:feed.source});
      }
    }
    if (errors.length) {
      const {source,error}=errors[0];
      if (only) throw error;
      throw new AppointmentError(error.code,names[source] + " 수신 확인 필요. 연결 설정에서 확인해 주세요.");
    }
  }
  return {
    activate() {active=true;},
    deactivate() {active=false;events.clear();},
    subscribe(handler) {events.add(handler);return () => events.delete(handler);},
    async count() {return (await db({action:"prune"})).count;},
    async snapshot() {
      // A local role / stale login badge alone cannot authorize preview access.
      try {
        const {sources,calendarExport}=await status();
        const rows=await db({action:"list"});
        check();
        return {rows,sources,calendarExport,lastCheckedAt:sources.map(x=>x.lastCheckedAt).filter(Boolean).sort().at(-1) ?? null,error:""};
      } catch (cause) {
        check();
        return {denied:true,rows:[],sources:[],lastCheckedAt:null,error:safe(cause).message};
      }
    },
    auto: async () => {
      if (!active || busy || checking) return;
      checking=true;
      try {
        await db({action:"prune"});
        await exclusive(() => checkFeeds(true));
      } finally {checking=false;}
    },
    poll: ({source}={}) => exclusive(()=>checkFeeds(false,source)),
    calendar: async command => {
      // Revocation must not wait for a currently running automatic poll. The
      // hub still validates the owner, exact command and session binding.
      if (busy && command?.action==="calendar-switch" && command.enabled===false) {
        try { return await send(command); }
        catch (cause) { throw safe(cause); }
        finally { emit(); }
      }
      return exclusive(async()=>{
        if (!["calendar-link","calendar-switch","calendar-sync","calendar-unlink"].includes(command?.action))
          throw safe(null,"BOOKING_CONFIGURATION");
        return send(command);
      });
    },
    configure: config => exclusive(async()=>{
      await send({...config,action:"configure"});
      warnings.delete(config.source);
    }),
    disconnect: ({source}) => exclusive(async()=>{
      await send({action:"disconnect",source});
      warnings.delete(source);
      await db({action:"forget",source});
    }),
    manual: ({text}) => exclusive(async()=>{
      const {items}=await send({action:"manual",text});
      await db({action:"import",items});
    }),
    dismiss: ({id,version})=> exclusive(async()=>{
      await status();
      return db({action:"dismiss",id,version});
    }),
    apply: decision => exclusive(async()=>{
      await status();
      try {
        await save({...(decision.appointmentId ? {id:decision.appointmentId}:{}),bookingDecision:decision});
        check();
      } catch (cause) {throw safe(cause,"BOOKING_UNCERTAIN");}
      // The inbox is outside the calendar editor's normal refresh path.
      window.dispatchEvent(new Event("bc-appointments-updated"));
    }),
  };
}
