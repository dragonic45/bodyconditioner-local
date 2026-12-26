import {
  newBookingCalendarPlan, projectBookingCalendarNotice, acceptBookingCalendarNotice,
  applyCalendarWork
} from "../domain/bookingCalendarPlan.js";

const format = minute => [Math.floor(minute/60),minute%60].map(n=>String(n).padStart(2,"0")).join(":");
const samples = [
  ["신청","08:00","10:00~11:00","예약 신청","아직 확정되지 않아 일정을 만들지 않았습니다."],
  ["확정","08:10","10:00~11:00","예약 확정","제목을 ‘예약’으로 표시하고 시간만 등록했습니다."],
  ["확정","08:10","10:00~11:00","같은 메일 재수신","이미 등록한 일정이 있어 한 번만 표시합니다."],
  ["변경","08:20","14:30~15:30","시간 변경","오전 일정을 오후로 옮겼습니다."],
  ["취소","08:40","14:30~15:30","예약 취소","앱이 등록한 해당 일정만 지웠습니다."],
  ["확정","08:10","10:00~11:00","늦게 도착한 확정 메일","취소보다 앞선 알림이라 일정을 다시 만들지 않았습니다."]
];

// Closed, synthetic mailbox and calendar. No host bridge, storage or network.
export async function createBookingCalendarPreview() {
  const plan = newBookingCalendarPlan();
  const events = new Map();
  const address = "mail@example.invalid";
  const messages = {requested:0,confirmed:1,duplicate:2,changed:3,cancelled:4,stale:5};
  let writes = 0;
  async function save({id,date,start,end}) {
    const record = {id,date,start,end,etag:String(++writes)};
    events.set(id,record);
    return record;
  }
  const api = {insert:save,update:save,remove:async ({id})=>events.delete(id)};
  const result = [];
  for (const [i,[status,sent,visit,label]] of samples.entries()) {
    const change = projectBookingCalendarNotice({
      source:"gmail",sourceId:"sample"+i,verifiedForCalendar:true,sender:address,
      receivedAt:"2027-01-04T09:00:00+09:00",subject:"[네이버 예약] 예약 "+status,
      text:"예약번호: DEMO152\n매장명: 체험 매장\n예약일시: 2027-01-05 "+visit+"\n"+status+"일시: 2027-01-04 "+sent
    },{businessName:"체험 매장",sender:address,since:0,digest:()=>"a".repeat(64)});
    const outcome = acceptBookingCalendarNotice(plan,change);
    if (messages[outcome]!==i) throw new Error("PREVIEW_UNAVAILABLE");
    for (const entry of Object.values(plan.entries)) {
      await applyCalendarWork(entry,{calendarId:"sample",api,allocate:()=>"sample-event",write:async()=>{},current:()=>{}});
    }
    const event = events.values().next().value;
    result.push({label,message:samples[messages[outcome]][4],count:events.size,
      date:event?.date ?? "",start:event?format(event.start):"",end:event?format(event.end):""});
  }
  return result;
}
