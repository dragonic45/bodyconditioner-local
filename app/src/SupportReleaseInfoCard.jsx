import { useEffect, useId, useRef, useState } from "react";
import { createSupportReleaseInfoController, supportReleaseInfoAccessChanged } from "./supportReleaseInfoController.js";
import "./supportReleaseInfo.css";

const date = value => new Date(value).toLocaleString("ko-KR");
const size = bytes => `${(bytes / 1024 / 1024).toLocaleString("ko-KR", { maximumFractionDigits: 1 })} MB`;
const failure = code => ["HQ_SUPPORT_RELEASE_CHANGED", "HQ_SUPPORT_RELEASE_CURSOR_INVALID"].includes(code)
  ? "연결 정보가 바뀌었습니다. 처음부터 새로 확인해주세요."
  : supportReleaseInfoAccessChanged(code)
    ? "현재 계정과 제보를 확인하지 못해 이전 정보를 표시하지 않습니다. 제보를 다시 열어주세요."
    : "수정본 정보를 새로 확인하지 못했습니다. 다시 확인할 수 있습니다.";

export function SupportReleaseInfoContent({ state, onRefresh, onMore }) {
  const titleId = useId();
  return <section className="support-release-info" aria-labelledby={titleId} aria-busy={state.busy}>
    <header><div><h4 id={titleId}>이 제보에 연결된 수정본</h4><p>본사에 등록된 검사 결과와 이 제보의 연결 상태를 확인합니다.</p></div>
      <button type="button" disabled={state.busy} onClick={onRefresh}>{state.busy ? "확인 중…" : "수정본 정보 새로 확인"}</button></header>
    {state.error && <p role="alert" className="support-release-info-alert">{failure(state.error)}</p>}
    {state.stale && <p role="status" className="support-release-info-alert"><strong>이전 확인 내용</strong> · 현재 상태는 아직 확인되지 않았습니다.</p>}
    {!state.observedAt && !state.error && <p role="status">수정본 연결 정보를 확인하고 있습니다.</p>}
    {state.observedAt && !state.items.length && <p>마지막 조회 당시 이 제보에 연결된 수정본 기록이 없습니다. <small>{date(state.observedAt)}</small></p>}
    {state.items.length > 0 && <ul className="support-release-info-list">{state.items.map((item, index) => <li key={item.id}>
      <div className="support-release-info-item-heading"><strong>{item.product.edition === "store" ? "매장" : "본사"} {item.product.platform === "android" ? "Android" : "Windows"} · {item.product.version}{item.product.platform === "android" ? ` · 코드 ${item.product.versionCode}` : ""}</strong>
        <span className={`support-release-info-badge ${item.connection.state === "unlinked" ? "is-muted" : ""}`}>{item.connection.state === "unlinked" ? "제보 연결 해제" : "제보에 연결됨"}</span></div>
      <p className={item.currentTrust === "trusted" && !state.stale ? "support-release-info-trust" : "support-release-info-alert"}>
        {state.stale ? "이전 조회 당시 · " : "조회 당시 · "}{item.currentTrust === "trusted" ? "검사 근거 유효" : "현재 신뢰 미확인"}
        <small>{date(item.observedAt)}</small></p>
      <details><summary aria-label={`수정본 ${index + 1} 검사 내역·파일 정보`}>검사 내역·파일 정보</summary>
        {item.currentTrust === "unavailable" && <p>과거 등록은 남아 있지만 현재 검사 근거의 신뢰를 확인하지 못했습니다.</p>}
        {item.connection.state === "unlinked" && <p>본사가 이 제보와의 연결을 해제했습니다. 설치 여부나 매장의 해결 확인을 뜻하지 않습니다.</p>}
        <dl><div><dt>본사 자료 등록</dt><dd>{date(item.registeredAt)}</dd></div><div><dt>원래 검사 시각</dt><dd>{date(item.checkedAt)}</dd></div>
          <div><dt>제보 연결 변경</dt><dd>{date(item.connection.changedAt)}</dd></div>
          <div><dt>내용 검사</dt><dd>일치 확인</dd></div>
          {item.product.platform === "android" ? <><div><dt>실제 앱·버전 정보</dt><dd>일치 확인</dd></div>
            <div><dt>Android 서명</dt><dd>검증됨</dd></div><div><dt>통신·저장 형식 선언</dt><dd>검사됨</dd></div></>
            : <><div><dt>설치파일과 내용 대조</dt><dd>{item.checks.extractionBinding === "passed" ? "일치 확인" : "검사하지 않음"}</dd></div>
              <div><dt>Windows 서명</dt><dd>{item.checks.windowsSignature === "passed" ? "검증됨" : "검사하지 않음"}</dd></div></>}
          {item.file && <><div><dt>설치파일 크기</dt><dd>{size(item.file.bytes)}</dd></div><div className="support-release-info-hash"><dt>SHA-256</dt><dd><code>{item.file.sha256}</code></dd></div></>}</dl>
        {!item.file && <p>이 등록에는 설치파일의 식별 정보가 없습니다.</p>}
        {item.product.platform === "android" && <p>이 APK에서 확인한 선언입니다. 이전 자료와의 호환 범위나 휴대폰 시험 설치 결과는 포함하지 않습니다.</p>}
      </details>
    </li>)}</ul>}
    {state.nextCursor && <button type="button" disabled={state.busy || state.stale} onClick={onMore}>연결 기록 더 보기</button>}
    <p className="support-release-info-footnote">이 정보만으로 설치 완료·배포 승인·매장 해결이 확인되지는 않습니다. 매장의 해결 여부는 아래 확인 절차에서 따로 남깁니다.</p>
  </section>;
}

export function SupportReleaseInfoCard({ api, binding, storeId, ticketId }) {
  const apiRef = useRef(api); apiRef.current = api;
  const controller = useRef(null), key = JSON.stringify([binding, storeId, ticketId]);
  const [view, setView] = useState(null);
  useEffect(() => {
    const current = createSupportReleaseInfoController({ getApi: () => apiRef.current, binding, storeId, ticketId,
      onChange: state => setView({ key, state }) });
    controller.current = current; void current.read();
    return () => { current.dispose(); if (controller.current === current) controller.current = null; };
  }, [key]);
  const state = view?.key === key ? view.state : { items: [], observedAt: null, nextCursor: null, busy: true, stale: false, error: null };
  return <SupportReleaseInfoContent state={state} onRefresh={() => void controller.current?.read()} onMore={() => void controller.current?.read(true)} />;
}
