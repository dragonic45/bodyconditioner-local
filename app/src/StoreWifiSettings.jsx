import { useEffect, useId, useRef, useState } from "react";
import { Copy, Eye, EyeSlash, PencilSimple, QrCode, WifiHigh, X } from "@phosphor-icons/react";
import { makeStoreWifiUpdate, createWifiJoinPayload } from "./domain/storeWifiSettings.js";
import { storeWifiSettingsClient } from "./native/storeWifiSettingsClient.js";
import { useSettingsConfirmation } from "./SettingsConfirmation.jsx";
import "./storeWifiSettings.css";

export function StoreWifiSettings({ client = storeWifiSettingsClient, onChanged, onDirtyChange }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [snapshot, setSnapshot] = useState(null);
  const [draft, setDraft] = useState({ ssid: "", passphrase: "" });
  const [editing, setEditing] = useState(false);
  const [visible, setVisible] = useState(false);
  const [draftVisible, setDraftVisible] = useState(false);
  const [qr, setQr] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [message, setMessage] = useState("");
  const [needsRead, setNeedsRead] = useState(false);
  const active = useRef(true);
  const operation = useRef(false);
  const secretGeneration = useRef(0);
  const container = useRef(null);
  const dirtyCallback = useRef(onDirtyChange);
  dirtyCallback.current = onDirtyChange;
  const dirty = editing && (draft.ssid !== snapshot?.ssid || draft.passphrase !== "");
  const [confirm, confirmation] = useSettingsConfirmation();

  useEffect(() => { dirtyCallback.current?.(dirty); }, [dirty]);
  useEffect(() => () => dirtyCallback.current?.(false), []);

  useEffect(() => {
    active.current = true;
    const hide = () => { secretGeneration.current += 1; setVisible(false); setDraftVisible(false); setQr(null); };
    const visibility = () => { if (document.hidden) hide(); };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", hide);
    // The app keeps drafts mounted under its lock overlay; remove secret display when that happens.
    const observer = new MutationObserver(() => { if (container.current?.closest("[inert]")) hide(); });
    observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["inert"] });
    return () => { active.current = false; secretGeneration.current += 1; observer.disconnect(); document.removeEventListener("visibilitychange", visibility); window.removeEventListener("pagehide", hide); };
  }, []);

  async function run(action) {
    if (operation.current) return;
    operation.current = true; setBusy(true); setError(null); setMessage("");
    try { await action(); }
    catch (failure) { if (active.current) setError(failure); }
    finally { operation.current = false; if (active.current) setBusy(false); }
  }

  const read = ({ preserveDraft = false } = {}) => run(async () => {
    const generation = secretGeneration.current;
    let next;
    try { next = await client.read(); }
    catch (failure) {
      if (active.current) { setNeedsRead(true); setVisible(false); setDraftVisible(false); setQr(null); }
      throw failure;
    }
    if (!active.current) return;
    if (generation !== secretGeneration.current || document.hidden || container.current?.closest("[inert]")) {
      setNeedsRead(true); setMessage("PC 로그인 상태를 확인한 뒤 현재 Wi-Fi 설정을 다시 확인해주세요."); return;
    }
    secretGeneration.current += 1;
    setDraft((previous) => preserveDraft
      ? { ...previous, ssid: previous.ssid === snapshot?.ssid ? next.ssid : previous.ssid }
      : { ssid: next.ssid, passphrase: "" });
    setSnapshot(next); setVisible(false); setDraftVisible(false); setQr(null); setNeedsRead(false);
    if (!preserveDraft) setEditing(false);
    else setMessage("현재 설정을 다시 확인했습니다. 입력 중인 변경 내용은 유지했습니다.");
  });

  async function toggle() {
    if (busy) return;
    if (!open) { setOpen(true); await read(); return; }
    if (editing && (draft.ssid !== snapshot?.ssid || draft.passphrase) && !await confirm("입력 중인 Wi-Fi 변경을 취소하고 닫을까요?")) return;
    secretGeneration.current += 1;
    setOpen(false); setSnapshot(null); setDraft({ ssid: "", passphrase: "" }); setQr(null); setVisible(false); setEditing(false); setError(null); setMessage("");
  }

  const showQr = () => run(async () => {
    if (qr) { secretGeneration.current += 1; setQr(null); return; }
    const generation = ++secretGeneration.current;
    const { default: qrcode } = await import("qrcode-generator");
    const code = qrcode(0, "M");
    const payload = createWifiJoinPayload(snapshot);
    // Feed UTF-8 bytes without changing the shared QR library's global encoder.
    code.addData(String.fromCharCode(...new TextEncoder().encode(payload)), "Byte");
    code.make();
    const svg = code.createSvgTag({ cellSize: 5, margin: 20, scalable: true });
    if (active.current && generation === secretGeneration.current && !document.hidden && !container.current?.closest("[inert]")) setQr(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
  });

  const save = () => run(async () => {
    const input = makeStoreWifiUpdate(snapshot, draft);
    if (input.ssid === snapshot.ssid && input.passphrase === snapshot.passphrase) { setEditing(false); setMessage("변경된 내용이 없습니다."); return; }
    if (!await confirm("Wi-Fi 이름·비밀번호를 변경하면 연결된 휴대폰의 Wi-Fi가 잠시 끊깁니다. 진행 중인 기록을 저장한 뒤 변경해주세요. PC가 PIN을 다시 요청하면 로그인한 뒤 새 Wi-Fi 접속 QR을 열어주세요. 지금 저장할까요?")) return;
    const generation = ++secretGeneration.current; setQr(null); setVisible(false); setDraftVisible(false);
    let next;
    try { next = await client.update(input); }
    catch (failure) { if (active.current) setNeedsRead(true); throw failure; }
    if (!active.current) return;
    if (next.settingsReadRequired || generation !== secretGeneration.current || document.hidden || container.current?.closest("[inert]")) {
      setSnapshot(null); setDraft({ ssid: "", passphrase: "" }); setEditing(false); setNeedsRead(true);
      setMessage("Wi-Fi 설정은 저장했습니다. PC에서 PIN으로 다시 로그인한 뒤 ‘현재 설정 다시 확인’을 눌러 새 비밀번호·접속 QR을 열어주세요.");
      onChanged?.();
      return;
    }
    setSnapshot(next); setDraft({ ssid: next.ssid, passphrase: "" }); setEditing(false); setNeedsRead(false);
    setMessage(next.ready === false || next.hubReady === false
      ? "설정은 저장됐습니다. PC 연결 서비스를 다시 준비하고 있습니다. 잠시 후 현재 설정을 다시 확인해주세요."
      : "설정을 저장했습니다. 휴대폰에서 새 Wi-Fi 접속 QR을 스캔해주세요. 기존 앱과 기록은 유지됩니다. PC가 PIN을 다시 요청하면 다시 로그인해주세요.");
    onChanged?.();
  });

  return <div className="store-wifi-settings" ref={container}>
    <button type="button" className="store-wifi-toggle" onClick={toggle} disabled={busy} aria-expanded={open} aria-controls={`${id}-settings`}><WifiHigh size={19} /> Wi-Fi 이름·비밀번호 {open && <X size={16} />}</button>
    {open && <section id={`${id}-settings`} className="store-wifi-content" aria-label="PC 전용 Wi-Fi 설정" aria-busy={busy}>
      <div className="store-wifi-intro"><strong>PC 전용 Wi-Fi</strong><span>휴대폰 Wi-Fi 설정에서 아래 이름을 선택하거나, 접속 QR을 카메라로 스캔하세요.</span></div>
      {snapshot && <>
        <div className="store-wifi-values">
          <label><span>현재 Wi-Fi 이름</span><input value={snapshot.ssid} readOnly autoComplete="off" /></label>
          <label><span>현재 비밀번호</span><div className="store-wifi-password"><input aria-label="현재 비밀번호" type={visible && !needsRead ? "text" : "password"} value={needsRead ? "" : snapshot.passphrase} placeholder={needsRead ? "현재 저장 상태 확인 필요" : ""} readOnly autoComplete="off" /><button type="button" onClick={() => setVisible(!visible)} disabled={busy || needsRead} aria-label={visible ? "비밀번호 숨기기" : "비밀번호 보기"} aria-pressed={visible}>{visible ? <EyeSlash size={20} /> : <Eye size={20} />}</button><button type="button" aria-label="비밀번호 복사" onClick={() => run(async () => { if (needsRead) return; await navigator.clipboard.writeText(snapshot.passphrase); setMessage("비밀번호를 복사했습니다."); })} disabled={busy || needsRead}><Copy size={19} /></button></div></label>
        </div>
        <div className="store-wifi-actions"><button type="button" onClick={showQr} disabled={busy || needsRead || snapshot.ready === false}><QrCode size={19} />{qr ? "접속 QR 닫기" : "Wi-Fi 접속 QR"}</button><button type="button" disabled={busy || needsRead} onClick={() => { setEditing(!editing); setDraft({ ssid: snapshot.ssid, passphrase: "" }); setVisible(false); setQr(null); }}><PencilSimple size={18} />{editing ? "편집 취소" : "이름·비밀번호 변경"}</button><button type="button" disabled={busy} onClick={() => read({ preserveDraft: editing })}>현재 설정 다시 확인</button></div>
        {qr && <div className="store-wifi-qr"><img src={qr} alt="PC 전용 Wi-Fi 접속 QR" /><div><strong>1. 전용 Wi-Fi에 접속</strong><p>휴대폰 기본 카메라로 스캔하고 ‘네트워크 연결’을 누르세요.</p><strong>2. 앱 설치·업데이트</strong><p>Wi-Fi 연결 후 위의 설치 도우미에서 설치 QR을 열어주세요. 앱이 이미 설치돼 있으면 바디컨디셔너를 열면 됩니다.</p></div></div>}
        {editing && <form className="store-wifi-editor" onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <label><span>새 Wi-Fi 이름</span><input value={draft.ssid} onChange={(event) => setDraft({ ...draft, ssid: event.target.value })} autoComplete="off" spellCheck={false} disabled={busy} /><small>최대 32바이트 · 한글 약 10자 또는 영문 32자</small></label>
          <label><span>새 비밀번호</span><div className="store-wifi-password"><input aria-label="새 비밀번호" type={draftVisible ? "text" : "password"} value={draft.passphrase} onChange={(event) => setDraft({ ...draft, passphrase: event.target.value })} autoComplete="new-password" spellCheck={false} disabled={busy} /><button type="button" disabled={busy} aria-label={draftVisible ? "새 비밀번호 숨기기" : "새 비밀번호 보기"} onClick={() => setDraftVisible(!draftVisible)}>{draftVisible ? <EyeSlash size={20} /> : <Eye size={20} />}</button></div><small>8~63자, 영문·숫자·기호 · 비워두면 현재 비밀번호 유지</small></label>
          <p>변경 후 휴대폰은 새 Wi-Fi에 다시 접속해야 합니다. 앱 삭제·기기 등록 해제는 필요하지 않습니다.</p>
          <div className="store-wifi-actions"><button type="button" disabled={busy} onClick={() => { setEditing(false); setDraft({ ssid: snapshot.ssid, passphrase: "" }); setVisible(false); }}>취소</button><button type="submit" className="primary-button" disabled={busy || needsRead}>{busy ? "저장 확인 중…" : "변경 저장"}</button></div>
        </form>}
      </>}
      {!snapshot && needsRead && <button type="button" disabled={busy} onClick={read}>현재 설정 다시 확인</button>}
      {busy && <p role="status">PC 전용 Wi-Fi 설정을 확인하고 있습니다…</p>}
      {error && <div role="alert"><p>{error.message}</p>{needsRead && <p>Windows에 저장된 상태를 확인한 뒤 비밀번호·QR을 다시 사용할 수 있습니다. 입력 중인 내용은 그대로 남아 있습니다.</p>}</div>}
      {message && <p className="store-wifi-message" role="status">{message}</p>}
    </section>}
    {confirmation}
  </div>;
}
