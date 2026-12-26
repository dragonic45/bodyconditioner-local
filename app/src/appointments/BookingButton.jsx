import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { TrayArrowDown } from "@phosphor-icons/react";
import BookingInbox from "./BookingInbox.jsx";
import BookingSources from "./BookingSources.jsx";

const empty = {rows:[],sources:[],lastCheckedAt:null,error:""};
export default function BookingButton({client,onDirtyChange,disabled,...calendar}) {
  const [visible,setVisible] = useState(false);
  const [count,setCount] = useState(null);
  const [snapshot,setSnapshot] = useState(empty);
  const [loading,setLoading] = useState(false);
  const [edits,dirty] = useState(false);
  const [credentials,dirtySettings] = useState(false);
  const [configuring,busy] = useState(false);
  const generation = useRef(0);
  useLayoutEffect(()=>{
    onDirtyChange(visible && (edits || credentials || configuring));
    return ()=>onDirtyChange(false);
  },[onDirtyChange,visible,edits,credentials,configuring]);
  useLayoutEffect(()=>{
    let alive=true;
    const refresh = async () => {
      const version = ++generation.current;
      try {
        if (visible) {
          const next=await client.snapshot();
          if (!alive || version !== generation.current) return;
          if (next.denied) {dirty(false);dirtySettings(false);}
          setSnapshot(next);
          setCount(next.rows.filter(r=>r.state === "pending" || r.state === "review").length);
        } else {
          const value = await client.count();
          if (alive && version === generation.current) setCount(value);
        }
      } catch {
        if (alive && version === generation.current && visible) {
          setCount(null);dirty(false);dirtySettings(false);
          setSnapshot({...empty,denied:true,error:"예약 알림을 열지 못했습니다. 원장 로그인과 연결 상태를 확인해 주세요."});
        }
      } finally {
        if (alive && version === generation.current) setLoading(false);
      }
    };
    // During main-window login the parent activates the generation in its
    // layout effect. Do not ask the hub for mailbox content on mount.
    const unsub = client.subscribe(refresh);
    queueMicrotask(()=>{if(alive) void refresh();});
    return ()=>{alive=false;unsub();};
  },[visible,client]);
  const configure = useCallback(async (op,details)=>{
    busy(true);
    try { await op(details); } finally {busy(false);}
  },[]);
  function close() {
    if (configuring || credentials && !window.confirm("입력 중인 연결 정보를 지우고 닫을까요?")) return;
    setVisible(false);setSnapshot(empty);dirty(false);dirtySettings(false);
  }
  return <>
    <button type="button" className="secondary-button" disabled={disabled} aria-haspopup="dialog"
      onClick={()=>{setLoading(true);setVisible(true);}}>
      <TrayArrowDown aria-hidden="true"/>예약 알림{count > 0 ? " " + count : ""}
    </button>
    {visible && <BookingInbox key={snapshot.denied ? "locked" : "ready"} {...calendar}
      snapshot={snapshot} error={snapshot.error} busy={loading || configuring} onClose={close}
      onDirtyChange={dirty} onRefresh={client.poll} onApply={client.apply} onDismiss={client.dismiss} onManual={client.manual}
      sourcePanel={<BookingSources sources={snapshot.sources} busy={loading || configuring}
        calendarExport={snapshot.calendarExport} onCalendar={details=>configure(client.calendar,details)}
        onConfigure={details=>configure(client.configure,details)}
        onDisconnect={details=>configure(client.disconnect,details)}
        onPoll={details=>configure(client.poll,details)} onDirtyChange={dirtySettings} />} />}
  </>;
}
