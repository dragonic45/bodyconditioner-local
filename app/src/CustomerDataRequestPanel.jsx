import { useEffect, useRef, useState } from "react";
import { CustomerDataUseControlPanel } from "./CustomerDataUseControlPanel.jsx";
import { CustomerDataRequestExecutionResult, CustomerDataRequestFrozenScope, CustomerDataRequestPreservation } from "./CustomerDataRequestExecution.jsx";
import { checkedCustomerDataRequestView, checkedCustomerDataRequestPreviewView, customerDataRequestExecutionInput,
  customerDataRequestHasSelection, customerDataRequestSourceLabel,
  customerDataRequestScopeLabel, customerDataRequestTime as requestTime, readBoundCustomerDataRequest } from "./domain/customerDataRequestPresentation.js";
import { CUSTOMER_GENERAL_INFORMATION_FIELDS, CUSTOMER_GENERAL_INFORMATION_KIND, isCustomerGeneralInformationScope } from "./domain/customerDataRequestGeneralInformation.js";
import "./CustomerDataRequestPanel.css";

const emptyScope = () => ({ kind: "selected", visitIds: [], chartSessionIds: [], memoTargets: [] });
const emptyGeneralScope = () => ({ kind: "selected_general", fields: [] });
const emptyDrafts = () => ({ health: emptyScope(), general: emptyGeneralScope() });
const memoKey = memo => JSON.stringify([memo.storeName, memo.recordId, memo.field]);
const freshId = () => crypto.randomUUID();
const displayDate = value => value ? String(value).slice(0, 10) : "날짜 미기록";
const isStale = error => /STALE|TARGET_CHANGED|REVIEW_INVALID/.test(error?.code ?? "");

export function CustomerDataRequestGeneralScope({ scope, generalFields, disabled, onChange }) {
  const all = scope.kind === "all_general";
  return <fieldset className="customer-request-scope customer-request-general" disabled={disabled}>
    <legend>일반정보 요청의 범위</legend>
    <label><input type="radio" name="customer-request-general-scope" checked={!all} onChange={() => onChange(emptyGeneralScope())} />항목별 선택</label>
    <label><input type="radio" name="customer-request-general-scope" checked={all} onChange={() => onChange({ kind: "all_general" })} />일반정보 전체</label>
    <p>고객 기본정보와 문진에 저장된 같은 항목을 함께 확인합니다. 빈 값은 대상에서 제외하며, 아래 개수는 저장된 항목 수입니다.</p>
    {Array.isArray(generalFields) ? <div className="customer-request-general-fields">
      {CUSTOMER_GENERAL_INFORMATION_FIELDS.map(({ field, label }) => {
        const targetCount = generalFields.find(item => item.field === field)?.targetCount;
        const available = Number.isSafeInteger(targetCount) && targetCount > 0;
        return <label key={field}><input type="checkbox" checked={all || scope.fields.includes(field)} disabled={all || !available}
          onChange={() => onChange({ kind: "selected_general", fields: scope.fields.includes(field) ? scope.fields.filter(value => value !== field) : [...scope.fields, field] })} />
          <span><strong>{label}</strong><small>{Number.isSafeInteger(targetCount) && targetCount >= 0 ? targetCount ? `저장된 항목 ${targetCount}개` : "저장된 값 없음" : "항목 수 확인 필요"}</small></span></label>;
      })}
    </div> : <p role="status">일반정보 항목을 아직 확인하지 못했습니다. 최신 목록을 다시 확인해주세요.</p>}
    <p>건강기록·상담 메모와 계약·결제·예약·이용권은 이번 요청에 포함하지 않습니다. 고객 자체를 삭제하거나 목록에서 숨기는 기능과 다릅니다.</p>
  </fieldset>;
}

export function CustomerDataRequestPanel({ customer, api, active = true, requestScope = "", onDirtyChange }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState(null);
  const [scope, setScope] = useState(emptyScope);
  const [review, setReview] = useState(null);
  const [result, setResult] = useState(null);
  const [executionConfirmation, setExecutionConfirmation] = useState(null);
  const [executionNeedsStatus, setExecutionNeedsStatus] = useState(false);
  const [executionUncertain, setExecutionUncertain] = useState(false);
  const [requestId, setRequestId] = useState(freshId);
  const [busy, setBusy] = useState(false);
  const [useBusy, setUseBusy] = useState(false);
  const [error, setError] = useState("");
  const dialog = useRef(null), opener = useRef(null), heading = useRef(null), reviewHeading = useRef(null), resultHeading = useRef(null), errorNotice = useRef(null);
  const confirmationDialog = useRef(null), confirmationHeading = useRef(null), executionOpener = useRef(null), returnScroll = useRef(0);
  const busyRef = useRef(false), alive = useRef(true), apiRef = useRef(api);
  const scopeDrafts = useRef(emptyDrafts());
  const identity = JSON.stringify([customer?.id, customer?.storeId, requestScope]);
  const guard = useRef({ identity, active, generation: 0 });
  if (guard.current.identity !== identity || guard.current.active !== active) {
    guard.current = { identity, active, generation: guard.current.generation + 1 };
  }
  apiRef.current = api;
  const general = isCustomerGeneralInformationScope(scope);
  const hasSelection = customerDataRequestHasSelection(scope, data?.generalFields);
  const customerName = customer.name || "이름 정보 없음";
  const current = token => alive.current && guard.current.active && guard.current.generation === token;
  const executionAvailable = typeof api?.reviewExecution === "function" && typeof api?.execute === "function" && typeof api?.status === "function";
  const hasExecutionEvidence = Boolean(result?.result?.pcHubReceipt || result?.result?.indexedDbAreaSummary || result?.result?.managedEditCopies);

  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    setOpen(false); setData(null); setScope(emptyScope()); scopeDrafts.current = emptyDrafts(); setReview(null); setResult(null);
    setExecutionConfirmation(null); setExecutionNeedsStatus(false); setExecutionUncertain(false);
    setRequestId(freshId()); setError(""); setBusy(false); busyRef.current = false;
  }, [identity]);
  useEffect(() => {
    if (!active) {
      if (busyRef.current && result) setExecutionUncertain(true);
      setExecutionConfirmation(null); setExecutionNeedsStatus(true);
      busyRef.current = false; setBusy(false);
    }
  }, [active]);
  useEffect(() => {
    const node = dialog.current;
    if (open && active && !node?.open) { node?.showModal(); heading.current?.focus(); }
    else if ((!open || !active) && node?.open) node.close();
  }, [open, active]);
  useEffect(() => {
    const node = confirmationDialog.current;
    if (executionConfirmation && open && active && !node?.open) { node?.showModal(); confirmationHeading.current?.focus(); }
    else if ((!executionConfirmation || !open || !active) && node?.open) node.close();
  }, [executionConfirmation, open, active]);
  useEffect(() => { onDirtyChange?.(open && (busy || !!executionConfirmation || (!result && (hasSelection || !!review)))); }, [open, hasSelection, review, result, busy, executionConfirmation, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  useEffect(() => { if (result && open && active && !executionConfirmation) resultHeading.current?.focus(); }, [result, executionUncertain, open, active]);
  useEffect(() => { if (review && !result && open && active) reviewHeading.current?.focus(); }, [review, result, open, active]);
  useEffect(() => { if (error && open && active) errorNotice.current?.focus(); }, [error, open, active]);

  async function run(work, mode = "admission") {
    if (busyRef.current || useBusy || !active || !apiRef.current) return;
    const token = guard.current.generation;
    busyRef.current = true; setBusy(true); setError("");
    const capturedApi = apiRef.current;
    const selectedExecution = result ? expectedRequest(result) : null;
    try { await work(token, capturedApi); }
    catch (caught) {
      if (!current(token)) return;
      if (mode === "exchange" && selectedExecution) {
        // An earlier area may be durable even when a later copy failed. Read
        // that same saved request without retrying process or hiding the error.
        try {
          const saved = await readBoundCustomerDataRequest(() => capturedApi.reviewExecution({
            customerId:selectedExecution.customerId, requestId:selectedExecution.requestId,
          }), selectedExecution, () => current(token));
          if (saved) acceptResult(saved);
        } catch { /* Keep the original failure and the last verified result. */ }
        if (!current(token)) return;
      }
      if (mode === "admission" && isStale(caught)) { setReview(null); setRequestId(freshId()); }
      if (mode !== "admission") { setExecutionConfirmation(null); setExecutionNeedsStatus(true); }
      if (mode === "exchange") { setExecutionUncertain(true); clearMemoCache(); }
      setError(caught?.message || "결과를 확인하지 못했습니다. 선택한 내용은 유지됩니다. 다시 확인해주세요.");
    } finally {
      if (current(token)) { busyRef.current = false; setBusy(false); }
    }
  }
  const load = () => run(async token => {
    const loaded = await apiRef.current.load({ customerId: customer.id });
    if (!current(token)) return;
    if (loaded.customerId !== customer.id || loaded.storeId !== customer.storeId) throw new Error("선택한 고객과 조회 결과가 다릅니다. 다시 열어주세요.");
    setData(loaded);
    if (!review && !result && !general) {
      const memoHashes = new Map((loaded.memoCandidates ?? []).map(memo => [memoKey(memo), memo.hash]));
      const retained = scope.memoTargets.filter(memo => memo.hash && memoHashes.get(memoKey(memo)) === memo.hash);
      if (retained.length !== scope.memoTargets.length) {
        scopeDrafts.current.health = { ...scope, memoTargets: retained };
        setScope(previous => ({ ...previous, memoTargets: retained })); setRequestId(freshId());
        setError("변경되었거나 찾을 수 없는 메모의 선택을 해제했습니다. 최신 내용을 확인한 뒤 필요한 메모를 다시 선택해주세요.");
      }
    }
  });
  const openPanel = () => {
    if (!active) return;
    if (result) setExecutionNeedsStatus(true);
    setOpen(true);
    void load();
  };
  const close = () => {
    if (busyRef.current || useBusy || executionConfirmation) return;
    dialog.current?.close();
    setOpen(false);
    opener.current?.focus();
  };
  const changeScope = next => {
    scopeDrafts.current[isCustomerGeneralInformationScope(next) ? "general" : "health"] = next;
    setScope(next); setReview(null); setResult(null); setError(""); setRequestId(freshId());
  };
  const toggle = (field, id) => changeScope({ ...scope, [field]: scope[field].includes(id) ? scope[field].filter(value => value !== id) : [...scope[field], id] });
  const toggleMemo = memo => {
    const target = { storeName: memo.storeName, recordId: memo.recordId, field: memo.field, hash: memo.hash };
    changeScope({ ...scope, memoTargets: scope.memoTargets.some(item => memoKey(item) === memoKey(target))
      ? scope.memoTargets.filter(item => memoKey(item) !== memoKey(target)) : [...scope.memoTargets, target] });
  };
  const prepare = () => run(async token => {
    const prepared = await apiRef.current.preview({ customerId: customer.id, scope });
    if (!current(token)) return;
    setReview(checkedCustomerDataRequestPreviewView(prepared, { customerId:customer.id, storeId:customer.storeId,
      kind:general ? CUSTOMER_GENERAL_INFORMATION_KIND : "health_record_delete" }, scope));
  });
  const submit = () => run(async token => {
    if (!review) return;
    const receipt = await apiRef.current.submit({ requestId, preview: review });
    if (!current(token)) return;
    const received = receipt?.status === "received" ? receipt.request : null;
    if (!received) {
      throw new Error("접수 결과를 확인하지 못했습니다. 같은 요청으로 다시 확인해주세요.");
    }
    const checked = checkedCustomerDataRequestView(received, { customerId:customer.id, storeId:customer.storeId, requestId, targetHash:review.targetHash, kind:review.kind });
    acceptResult(checked); setExecutionNeedsStatus(checked.state !== "received"); setExecutionUncertain(false);
  });
  const reset = () => {
    scopeDrafts.current = emptyDrafts();
    setScope(emptyScope()); setReview(null); setResult(null); setRequestId(freshId()); setError("");
    setExecutionConfirmation(null); setExecutionNeedsStatus(false); setExecutionUncertain(false); setData(null);
    void load();
  };

  function clearMemoCache() { setData(previous => previous ? { ...previous, memoCandidates:[] } : previous); }
  function acceptResult(row) {
    setResult(row);
    setData(previous => previous ? { ...previous, requests:[row, ...(previous.requests ?? []).filter(item => item.requestId !== row.requestId)] } : previous);
  }
  const expectedRequest = row => ({ customerId:customer.id, storeId:customer.storeId, requestId:row.requestId, targetHash:row.targetHash, kind:row.kind });
  const selectRequest = row => run(async (token, capturedApi) => {
    const expected = expectedRequest(row);
    const checked = await readBoundCustomerDataRequest(() => capturedApi.reviewExecution({ customerId:customer.id, requestId:row.requestId }), expected, () => current(token), { requireTargets:true });
    if (!checked) return;
    acceptResult(checked); setExecutionConfirmation(null); setExecutionNeedsStatus(true); setExecutionUncertain(false);
  }, "review");
  const prepareExecution = () => run(async (token, capturedApi) => {
    if (!result || executionNeedsStatus || executionUncertain) return;
    const expected = expectedRequest(result);
    const checked = await readBoundCustomerDataRequest(() => capturedApi.reviewExecution({ customerId:result.customerId, requestId:result.requestId }), expected, () => current(token), { requireTargets:true });
    if (!checked) return;
    returnScroll.current = dialog.current?.scrollTop ?? 0;
    setExecutionConfirmation(checked);
  }, "review");
  const cancelExecution = () => {
    if (busyRef.current) return;
    confirmationDialog.current?.close(); setExecutionConfirmation(null);
    if (dialog.current) dialog.current.scrollTop = returnScroll.current;
    executionOpener.current?.focus({ preventScroll:true });
  };
  const execute = () => run(async (token, capturedApi) => {
    if (!executionConfirmation || !result || executionNeedsStatus || executionUncertain) return;
    const expected = expectedRequest(result);
    const input = customerDataRequestExecutionInput(executionConfirmation, expected);
    clearMemoCache();
    const checked = await readBoundCustomerDataRequest(() => capturedApi.execute(input), expected, () => current(token));
    if (!checked) return;
    setExecutionConfirmation(null); acceptResult(checked); setExecutionNeedsStatus(false); setExecutionUncertain(false);
  }, "exchange");
  const refreshExecution = () => run(async (token, capturedApi) => {
    if (!result) return;
    const expected = expectedRequest(result);
    clearMemoCache();
    const checked = await readBoundCustomerDataRequest(() => capturedApi.status({ customerId:result.customerId, requestId:result.requestId }), expected, () => current(token));
    if (!checked) return;
    acceptResult(checked); setExecutionNeedsStatus(false); setExecutionUncertain(false);
  }, "exchange");

  return <>
    <button ref={opener} type="button" className="secondary-button customer-request-entry" disabled={!active || !api} onClick={openPanel}>고객정보 요청 처리</button>
    <dialog ref={dialog} className="customer-request-dialog" aria-labelledby="customer-request-title" onCancel={event => { event.preventDefault(); close(); }}>
      <header className="customer-request-heading">
        <div><span className="eyebrow">매장관리자</span><h2 id="customer-request-title" ref={heading} tabIndex={-1}>고객정보 요청 처리</h2></div>
        <button className="secondary-button" type="button" onClick={close} disabled={busy || useBusy}>닫기</button>
      </header>
      <div className="customer-request-body">
        <section className="customer-request-person" aria-label="요청 고객">
          <strong>{customerName}</strong><span>{customer.birth || "생년월일 정보 없음"} · {customer.phone || "연락처 정보 없음"}</span>
          <p>같은 연락처를 사용하는 가족도 각자의 기록을 선택합니다.</p>
        </section>
        {error && <p ref={errorNotice} role="alert" tabIndex={-1} className="customer-request-error">{error}</p>}
        {!data && <p role="status">{busy ? "기록과 접수 현황을 확인하고 있습니다." : "기록 목록을 확인해주세요."}</p>}
        {!data && !busy && <button className="secondary-button" type="button" onClick={() => void load()}>목록 다시 확인</button>}
        {data && !result && <>
          <fieldset className="customer-request-scope customer-request-kind" disabled={busy || useBusy}>
            <legend>요청할 정보</legend>
            <div className="customer-request-kind-options">
              <label><input type="radio" name="customer-request-kind" checked={!general} onChange={() => changeScope(scopeDrafts.current.health)} /><span><strong>건강기록</strong><small>문진·관리·차트와 선택한 메모</small></span></label>
              <label><input type="radio" name="customer-request-kind" checked={general} onChange={() => changeScope(scopeDrafts.current.general)} /><span><strong>일반정보</strong><small>이름·생년월일·연락처·직업군·방문 경로</small></span></label>
            </div>
          </fieldset>
          {general ? <CustomerDataRequestGeneralScope scope={scope} generalFields={data.generalFields} disabled={busy || useBusy} onChange={changeScope} /> : <fieldset className="customer-request-scope" disabled={busy || useBusy}>
            <legend>건강기록 요청의 범위</legend>
            <label><input type="radio" name="customer-request-scope" checked={scope.kind === "selected"} onChange={() => changeScope({ ...emptyScope(), memoTargets: scope.memoTargets })} />특정 방문·독립 차트 선택</label>
            <label><input type="radio" name="customer-request-scope" checked={scope.kind === "all_health"} onChange={() => changeScope({ kind: "all_health", visitIds: [], chartSessionIds: [], memoTargets: scope.memoTargets })} />문진·관리·차트 전체</label>
            <p>전체는 지금 확인한 기록을 대상으로 합니다. 공통·거래 메모는 아래에서 따로 선택하며, 이후 새로 작성한 기록은 이 요청에 자동으로 포함하지 않습니다.</p>
            {scope.kind === "selected" && <div className="customer-request-targets">
              <section><h3>방문별 기록</h3><p>선택한 방문의 문진·관리 기록·글·그림 차트를 함께 확인합니다.</p>
                {data.visits.length ? data.visits.map((visit, index) => <label key={visit.id}><input type="checkbox" checked={scope.visitIds.includes(visit.id)} onChange={() => toggle("visitIds", visit.id)} /><span>{displayDate(visit.date)} 방문 <small>방문 목록 {index + 1}</small></span></label>) : <p>방문 기록이 없습니다.</p>}
              </section>
              <section><h3>방문에 연결하지 않은 차트</h3>
                {data.standaloneCharts.length ? data.standaloneCharts.map((chart, index) => <label key={chart.id}><input type="checkbox" checked={scope.chartSessionIds.includes(chart.id)} onChange={() => toggle("chartSessionIds", chart.id)} /><span>{displayDate(chart.date)} 차트 <small>차트 목록 {index + 1}</small></span></label>) : <p>독립 차트가 없습니다.</p>}
              </section>
            </div>}
            {data.memoCandidates?.length > 0 && <section className="customer-request-memos">
              <h3>내용을 확인할 공통·거래 메모</h3>
              <p>여러 방문에서 함께 쓰거나 거래에 붙은 메모입니다. 요청받은 메모 항목만 선택해주세요. 공유 메모는 같은 메모의 이전 수정 내용도 함께 대상으로 확인합니다. 거래의 금액·횟수는 함께 선택되지 않습니다.</p>
              {data.memoCandidates.map(memo => <article key={memoKey(memo)}>
                <label><input type="checkbox" checked={scope.memoTargets.some(item => memoKey(item) === memoKey(memo))} onChange={() => toggleMemo(memo)} /><span>{memo.label}<small>{displayDate(memo.date)}</small></span></label>
                <details><summary>메모 내용 보기</summary><p>{memo.text}</p></details>
              </article>)}
            </section>}
          </fieldset>}
          {!review && <div className="customer-request-prepare-actions"><button className="secondary-button" type="button" onClick={() => void prepare()} disabled={busy || useBusy || !hasSelection}>요청 대상 확인</button><button className="secondary-button" type="button" disabled={busy || useBusy} onClick={() => void load()}>최신 목록 다시 확인</button></div>}
          {review && <section className="customer-request-review" aria-labelledby="customer-request-review-title">
            <h3 id="customer-request-review-title" ref={reviewHeading} tabIndex={-1}>접수할 대상 확인</h3>
            <p><strong>{customerName}</strong> · {customerDataRequestScopeLabel(review.scope)}</p>
            {(scope.memoTargets?.length ?? 0) > 0 && <p>추가로 선택한 공통·거래 메모 {scope.memoTargets.length}개</p>}
            <dl>{Object.entries(review.counts ?? {}).filter(([, count]) => count > 0).map(([kind, count]) => <div key={kind}><dt>{customerDataRequestSourceLabel(kind, review)}</dt><dd>{count}{general ? "개 항목" : "건"}</dd></div>)}</dl>
            <p>{general ? "선택한 일반정보만 정리합니다. 건강기록·계약·결제·예약·이용권은 보존합니다." : "기본정보·계약·결제 증빙은 이번 건강기록 요청과 구분합니다."} 접수는 삭제 완료가 아니며, 자료 정리와 각 기기의 확인이 필요합니다.</p>
          </section>}
        </>}
        {result && <><CustomerDataRequestExecutionResult request={result} uncertain={executionUncertain} headingRef={resultHeading} />
          <details className="customer-request-saved-targets"><summary>접수한 대상과 보존 자료 보기</summary><CustomerDataRequestFrozenScope request={result} /><CustomerDataRequestPreservation request={result} /></details>
          {!executionAvailable && <p className="customer-request-retry-note">자료 정리와 결과 확인은 연결된 매장 PC의 매장관리자로 진행해주세요. 이 화면에서는 접수한 내용을 확인할 수 있습니다.</p>}
          {executionNeedsStatus && !executionUncertain && executionAvailable && <p className="customer-request-retry-note">저장된 접수 내역입니다. 실행하기 전에 같은 요청의 현재 결과를 먼저 확인해주세요.</p>}
          <div className="customer-request-secondary-actions">
            {executionAvailable && hasExecutionEvidence && !executionNeedsStatus && !executionUncertain && <button ref={executionOpener} className="secondary-button" type="button" disabled={busy || useBusy} onClick={() => void prepareExecution()}>실행 전 대상 확인</button>}
            <button className="secondary-button" type="button" disabled={busy || useBusy} onClick={reset}>새 요청 준비</button>
          </div>
        </>}
        {open && active && !isCustomerGeneralInformationScope(result?.scope ?? scope) && api?.useExchange && <CustomerDataUseControlPanel key={identity} customer={customer} api={api} preview={!result ? review : null}
          disabled={busy} onBusyChange={setUseBusy} onChanged={() => { setReview(null); setRequestId(freshId()); setData(null); }} />}
        {data?.requests?.length > 0 && <section className="customer-request-history"><h3>이 고객의 접수 현황</h3>
          <ul>{data.requests.map(row => <li key={row.requestId}><strong>{requestTime(row.createdAt)}</strong><span>{customerDataRequestScopeLabel(row.scope)}{!isCustomerGeneralInformationScope(row.scope) && ` · 추가 메모 ${row.scope.memoTargets?.length ?? 0}개`}</span><span>접수됨 · 자료 정리 미완료</span>{executionAvailable && <button type="button" className="secondary-button" disabled={busy || useBusy} aria-pressed={result?.requestId === row.requestId} aria-label={`${requestTime(row.createdAt)} ${customerDataRequestScopeLabel(row.scope)} 요청 현황 보기`} onClick={() => void selectRequest(row)}>이 요청 현황 보기</button>}</li>)}</ul>
        </section>}
      </div>
      <footer className="customer-request-actions">
        <button className="secondary-button" type="button" onClick={close} disabled={busy || useBusy}>고객관리로 돌아가기</button>
        {result ? <>
          {executionAvailable && <>
            {(!executionNeedsStatus && !executionUncertain && !hasExecutionEvidence) && <button ref={executionOpener} className="primary-button" type="button" disabled={busy || useBusy} onClick={() => void prepareExecution()}>실행 전 대상 확인</button>}
            {(executionNeedsStatus || executionUncertain || hasExecutionEvidence) && <button className="primary-button" type="button" disabled={busy || useBusy} onClick={() => void refreshExecution()}>{busy ? "확인 중…" : executionNeedsStatus || executionUncertain ? "같은 요청 결과 확인" : "같은 요청 확인·이어 처리"}</button>}
          </>}
        </>
          : review && <button className="primary-button" type="button" onClick={() => void submit()} disabled={busy || useBusy}>{busy ? "확인 중…" : general ? "일반정보 정리 요청 접수" : "삭제 요청 접수"}</button>}
      </footer>
    </dialog>
    <dialog ref={confirmationDialog} className="customer-request-dialog customer-request-confirmation" aria-labelledby="customer-request-confirmation-title" onCancel={event => { event.preventDefault(); cancelExecution(); }}>
      <header className="customer-request-heading"><div><span className="eyebrow">접수한 요청 그대로</span><h2 id="customer-request-confirmation-title" ref={confirmationHeading} tabIndex={-1}>선택 자료 정리 전 확인</h2></div><button type="button" className="secondary-button" disabled={busy || useBusy} onClick={cancelExecution}>돌아가기</button></header>
      <div className="customer-request-body">{executionConfirmation && <>
        <section className="customer-request-person" aria-label="정리할 고객"><strong>{customerName}</strong><span>{customer.birth || "생년월일 정보 없음"} · {customer.phone || "연락처 정보 없음"}</span><p>접수 · {requestTime(executionConfirmation.createdAt)}</p></section>
        <CustomerDataRequestFrozenScope request={executionConfirmation} /><CustomerDataRequestPreservation request={executionConfirmation} />
        {busy && <p role="status">선택한 요청의 처리 결과를 확인하고 있습니다.</p>}
      </>}</div>
      <footer className="customer-request-actions"><button type="button" className="secondary-button" disabled={busy || useBusy} onClick={cancelExecution}>요청 현황으로 돌아가기</button><button type="button" className="primary-button" disabled={busy || !executionConfirmation || executionNeedsStatus || executionUncertain} onClick={() => void execute()}>{busy ? "처리 결과 확인 중…" : "선택 자료 정리"}</button></footer>
    </dialog>
  </>;
}
