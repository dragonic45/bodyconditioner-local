import { useEffect, useId, useRef, useState } from "react";
import { createUuidV4 } from "./domain/clinic.js";
import { canonicalizeJson } from "./domain/deviceSync.js";
import { closeRedeliveryDate as date, closeRedeliveryEvidence, closeRedeliveryErrorText, sameCloseRedeliveryOriginal } from "./closeRedeliveryPresentation.js";
import "./headquartersCloseRedelivery.css";

const emptyPage = () => ({ items: [], nextCursor: null, loaded: false, failed: false });
const scopeOf = workspace => JSON.stringify([workspace?.binding, workspace?.role, workspace?.stores?.map(row => row.id)]);
const lostScope = new Set(["HQ_BUSINESS_SCOPE_CHANGED", "HQ_DIRECTORY_LOGIN_REQUIRED", "HQ_AUTH_LOGIN_REQUIRED", "HQ_FORBIDDEN", "HQ_AUTH_FORBIDDEN"]);
const observationLabel = report => ({ pending: "전달 대기 · 수신 미확인", failed: "전달 실패 보고", held: "전달 보류 보고", acknowledged: "PC에 수신 결과 보관" })[report.observation.state];

export function HeadquartersCloseRedeliveryPanel({ api, onDirtyChange }) {
  const selectorId = useId(), apiRef = useRef(api), callback = useRef(onDirtyChange);
  apiRef.current = api; callback.current = onDirtyChange;
  const mounted = useRef(false), generation = useRef(0), working = useRef(false), scope = useRef("");
  const listHeading = useRef(null), detailHeading = useRef(null), reviewHeading = useRef(null);
  const [workspace, setWorkspace] = useState(null), [storeId, setStoreId] = useState("");
  const [page, setPage] = useState(emptyPage), [selection, setSelection] = useState(null), [review, setReview] = useState(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const current = token => mounted.current && generation.current === token;
  const requests = (workspace?.requests ?? []).filter(row => row.targetStoreId === storeId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const selectedRow = selection?.kind === "request" ? requests.find(row => row.id === selection.id) : null;
  const candidate = selection?.kind === "candidate" ? page.items.find(item => item.report.reportId === selection.id) : null;
  const report = selectedRow?.report ?? candidate?.report ?? null;
  const relatedRows = report ? requests.filter(row => sameCloseRedeliveryOriginal(row.report, report)) : [];
  // Prefer a still-unconfirmed or already-received operation, even if two local
  // writes share a timestamp. A finished older failure cannot authorize a
  // parallel request while another operation for that original is unresolved.
  const related = relatedRows.find(row => !closeRedeliveryEvidence(row).mayReviewAnother) ?? relatedRows[0] ?? null;
  const evidence = closeRedeliveryEvidence(selectedRow);
  const locked = busy || !!review;
  const storeName = id => workspace?.stores.find(row => row.id === id)?.name ?? "매장 이름 미확인";

  function clear() { setWorkspace(null); setStoreId(""); setPage(emptyPage()); setSelection(null); setReview(null); scope.current = ""; }
  async function load(client, token, preferred = storeId, includeCandidates = false) {
    const loaded = await client.load(includeCandidates ? { includeCandidates: true, preferredStoreId: preferred } : undefined);
    if (!current(token)) return null;
    // A combined first page is consumed by this refresh only. Never keep it in
    // workspace state, where a later store selection could reuse an old answer.
    const { initialCandidates, ...next } = loaded;
    const key = scopeOf(next);
    if (scope.current && scope.current !== key) { setPage(emptyPage()); setSelection(null); setReview(null); }
    scope.current = key; setWorkspace(next);
    const target = next.available && next.role === "hq" ? next.stores.find(row => row.id === preferred)?.id ?? next.stores[0]?.id ?? "" : "";
    setStoreId(target); return { ...next, selectedStoreId: target, initialCandidates };
  }
  async function candidates(client, token, nextWorkspace, more = false) {
    if (!nextWorkspace?.available || nextWorkspace.role !== "hq" || !nextWorkspace.selectedStoreId) return;
    try {
      const initial = !more && nextWorkspace.initialCandidates?.storeId === nextWorkspace.selectedStoreId ? nextWorkspace.initialCandidates : null;
      if (initial?.code) throw Object.assign(new Error(initial.code), { code: initial.code });
      const result = initial?.result ?? await client.read({ binding: nextWorkspace.binding, request: { action: "closeRedelivery.candidates", storeId: nextWorkspace.selectedStoreId, cursor: more ? page.nextCursor : null } });
      if (!current(token)) return;
      setPage(old => ({ items: more ? [...old.items, ...result.items.filter(item => !old.items.some(previous => previous.report.reportId === item.report.reportId))] : result.items,
        nextCursor: result.nextCursor, loaded: true, failed: false }));
      if (!more) setSelection(old => old?.kind === "candidate" && !result.items.some(item => item.report.reportId === old.id) ? null : old);
    } catch (cause) { if (current(token)) setPage(old => ({ ...old, failed: true })); throw cause; }
  }
  async function refresh(client, token) { const next = await load(client, token, storeId, true); if (current(token)) await candidates(client, token, next); }
  async function work(task) {
    if (working.current || !apiRef.current) return;
    working.current = true; setBusy(true); setError(""); setNotice("");
    const token = generation.current, client = apiRef.current;
    try { await task(client, token); }
    catch (cause) {
      if (current(token)) { if (lostScope.has(cause?.code)) clear(); setError(closeRedeliveryErrorText(cause)); }
    } finally { if (current(token)) { working.current = false; setBusy(false); } }
  }
  async function settle(client, token, row) {
    let failure, saved;
    try { saved = await client.settle({ binding: workspace.binding, id: row.id }); }
    catch (cause) { failure = cause; }
    if (!current(token)) return;
    if (!failure) {
      // The API already verified and stored this exact request's observation.
      // Publish it without waiting for another authority/list round trip.
      if (!saved?.businessBinding || !saved.request || saved.id !== row.id || saved.storeId !== row.storeId
        || saved.businessActorId !== row.businessActorId || saved.targetStoreId !== row.targetStoreId
        || canonicalizeJson(saved.businessBinding) !== canonicalizeJson(workspace.binding)
        || canonicalizeJson(saved.request) !== canonicalizeJson(row.request))
        throw Object.assign(new Error("HQ_BUSINESS_SCOPE_CHANGED"), { code: "HQ_BUSINESS_SCOPE_CHANGED" });
      setWorkspace(old => current(token) && old ? { ...old, requests: [...old.requests.filter(item => item.id !== saved.id), saved] } : old);
      setSelection({ kind: "request", id: saved.id });
      setNotice("같은 요청의 결과를 확인했습니다. 요청 접수·PC 수신·원자료의 본사 수신을 각각 확인해주세요.");
      return;
    }
    if (lostScope.has(failure.code)) throw failure;
    const next = await load(client, token, row.targetStoreId); if (!current(token)) return;
    if (next?.available && next.role === "hq" && next.requests.some(item => item.id === row.id)) setSelection({ kind: "request", id: row.id });
    throw failure;
  }
  async function transmit(client, token) {
    const original = review;
    let row;
    try { row = await client.prepare({ binding: workspace.binding, request: original.request, report: original.report }); }
    catch (cause) {
      if (!current(token) || lostScope.has(cause?.code)) throw cause;
      const restored = await load(client, token);
      row = restored?.requests.find(item => item.request.operationId === original.request.operationId);
      if (!row) throw cause;
    }
    if (!current(token)) return;
    setReview(null); setWorkspace(old => ({ ...old, requests: [...old.requests.filter(item => item.id !== row.id), row] }));
    setSelection({ kind: "request", id: row.id });
    setNotice("이 PC에 같은 마감 요청을 보관했습니다. 아직 실제 원자료의 수신 확인은 아닙니다.");
    await settle(client, token, row);
  }
  function beginReview(item) {
    setError(""); setNotice("");
    setReview({ report: structuredClone(item), request: { action: "closeRedelivery.request", storeId: item.storeId,
      operationId: createUuidV4(), reportId: item.reportId, expectedReportHash: item.reportHash, confirmed: true } });
  }
  async function another(client, token) {
    const next = await load(client, token); if (!current(token)) return;
    // Read the current candidate page before offering another explicit attempt.
    setPage(emptyPage()); setSelection(null); await candidates(client, token, next);
    if (current(token)) { setNotice("후보 목록을 다시 읽었습니다. 원래 마감과 판본을 다시 선택해 확인해주세요. 새 요청은 아직 만들지 않았습니다."); listHeading.current?.focus(); }
  }

  useEffect(() => {
    mounted.current = true; generation.current++; working.current = false; void work(refresh);
    const identity = () => { generation.current++; working.current = false; setBusy(false); clear(); setError(""); setNotice("계정 또는 권한이 바뀌었습니다. 현재 본사 계정으로 새로 확인해주세요."); };
    window.addEventListener("bc-business-identity-changed", identity);
    return () => { mounted.current = false; generation.current++; working.current = false; callback.current?.(false); window.removeEventListener("bc-business-identity-changed", identity); };
  }, []);
  useEffect(() => { onDirtyChange?.(locked); }, [locked, onDirtyChange]);
  useEffect(() => {
    if (!review && !busy) return;
    const warn = event => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn); return () => window.removeEventListener("beforeunload", warn);
  }, [review, busy]);
  useEffect(() => { if (review) reviewHeading.current?.focus(); else if (selection) detailHeading.current?.focus(); }, [review, selection]);

  const facts = item => <dl className="hqcr-facts"><div><dt>대상 매장</dt><dd>{storeName(item.storeId)}</dd></div><div><dt>마감 기준일</dt><dd>{item.reference.businessDate}</dd></div>
    <div><dt>선택한 판본</dt><dd>판본 {item.reference.revision}<small>이 판본의 보관 원문 한 건</small></dd></div><div><dt>PC가 관측한 시각</dt><dd>{date(item.observedAt)}<small>현재 PC 연결 상태와 별개입니다.</small></dd></div></dl>;
  const scopeText = <p className="hqcr-scope">매장 PC에 이미 보관된 <strong>같은 원승인 마감 한 건</strong>만 다시 보내도록 요청합니다. 원문·직원별 이름이나 금액·고객자료를 이 화면에서 열지 않으며, 재계산·새 마감 생성·다른 판본·전체 대기함 전송으로 범위를 넓히지 않습니다.</p>;

  return <section className="hq-close-redelivery" aria-label="같은 마감 재전송 요청">
    <header className="hqcr-heading"><div><p className="hqcr-muted">본사 관리 / 마감 전달</p><h2>같은 마감 재전송 요청</h2><p>선택한 원승인 마감의 전달 범위와 확인된 결과를 구분해 봅니다.</p></div><button type="button" disabled={locked} onClick={() => work(refresh)}>{busy ? "확인 중…" : "새로 확인"}</button></header>
    {error && <p className="hqcr-error" role="alert">{error}</p>}{notice && <p className="hqcr-notice" role="status">{notice}</p>}
    {!workspace ? <p>{busy ? "현재 본사 계정과 허용 매장을 확인하고 있습니다." : "현재 본사 계정으로 새로 확인해주세요."}</p>
      : !workspace.available || workspace.role !== "hq" ? <p>현재 연결된 본사 담당자 계정에서 사용할 수 있습니다. 매장 방문 역할에서는 요청하지 않습니다.</p>
        : !workspace.stores.length ? <p>현재 계정에서 확인할 수 있는 매장이 없습니다.</p> : <>
          <div className="hqcr-toolbar"><label htmlFor={selectorId}>확인할 매장<select id={selectorId} value={storeId} disabled={locked} onChange={event => {
            const target = event.target.value; generation.current++; setPage(emptyPage()); setSelection(null); setReview(null); setStoreId(target);
            void work(async (client, token) => { const next = await load(client, token, target); if (current(token)) await candidates(client, token, next); });
          }}>{workspace.stores.map(store => <option key={store.id} value={store.id}>{store.name}</option>)}</select></label>
            {review && <p className="hqcr-muted">검토 중입니다. 요청하거나 돌아간 뒤 다른 항목을 선택해주세요.</p>}</div>
          <div className="hqcr-grid"><nav className="hqcr-list" aria-label="마감 후보와 저장한 요청"><h3 ref={listHeading} tabIndex={-1}>마감 전달 확인</h3>
            <p className="hqcr-muted">PC가 보고한 관측입니다. 원자료 수신·현재 연결 상태와 다릅니다.</p>
            {page.failed && <p className="hqcr-warning">목록을 확인하지 못했습니다. 앞서 읽은 항목은 유지합니다.</p>}
            {!page.loaded ? <p>{busy ? "후보 확인 중…" : "후보를 확인하지 못했습니다."}</p> : !page.items.length ? <p>현재 조회된 후보가 없습니다. 매출이나 미전송 건수가 0이라는 뜻은 아닙니다.</p> : <><p className="hqcr-muted">불러온 후보 {page.items.length}건</p><ul>{page.items.map(item => <li key={item.report.reportId}><button type="button" disabled={locked} aria-current={selection?.kind === "candidate" && selection.id === item.report.reportId} onClick={() => { setSelection({ kind: "candidate", id: item.report.reportId }); setError(""); setNotice(""); }}><strong>{item.report.reference.businessDate} · 판본 {item.report.reference.revision}</strong><span>{observationLabel(item.report)}</span><small>PC 관측 {date(item.report.observedAt)}</small></button></li>)}</ul></>}
            {page.nextCursor && <button type="button" disabled={locked} onClick={() => work((client, token) => candidates(client, token, { ...workspace, selectedStoreId: storeId }, true))}>후보 더 보기</button>}
            <h3 className="hqcr-saved-heading">저장한 요청</h3>{!requests.length ? <p className="hqcr-muted">이 계정과 매장에 저장한 요청이 없습니다.</p> : <ul>{requests.map(row => <li key={row.id}><button type="button" disabled={locked} aria-current={selection?.kind === "request" && selection.id === row.id} onClick={() => { setSelection({ kind: "request", id: row.id }); setError(""); setNotice(""); }}><strong>{row.report.reference.businessDate} · 판본 {row.report.reference.revision}</strong><span>{closeRedeliveryEvidence(row).centralReceipt ? "원자료 수신 확인 기록" : row.state === "request_saved" ? "요청 접수 확인 · 결과 확인 필요" : "요청 접수 미확인"}</span><small>요청 보관 {date(row.createdAt)}</small></button></li>)}</ul>}
          </nav><section className="hqcr-detail" aria-label="선택한 마감 상세">
            {review ? <><p className="hqcr-step">2 · 보낼 범위 확인</p><h3 ref={reviewHeading} tabIndex={-1}>재전송할 마감을 확인해주세요</h3>{facts(review.report)}{scopeText}<p className="hqcr-warning">요청이 접수되어도 실제 전달 완료는 아닙니다. 원 PC의 응답과 정확한 원자료의 본사 수신을 따로 확인합니다.</p><div className="hqcr-actions"><button type="button" disabled={busy} onClick={() => setReview(null)}>돌아가서 확인</button><button type="button" className="hqcr-primary" disabled={busy} onClick={() => work(transmit)}>같은 마감 재전송 요청</button></div></>
              : report ? <><p className="hqcr-step">{selectedRow ? "3 · 요청과 수신 결과" : "1 · 원승인 마감 선택"}</p><h3 ref={detailHeading} tabIndex={-1}>{selectedRow ? "요청과 수신 결과를 확인합니다" : "선택한 마감의 전달 범위를 확인합니다"}</h3>{facts(report)}
                {selectedRow ? <><div className="hqcr-status-grid"><div><small>본사 재전송 요청</small><strong>{evidence.admitted ? "요청 접수 확인" : "접수 미확인"}</strong><span>{evidence.admitted ? date(evidence.requestAt) : "이 PC에 원요청을 보관했습니다."}</span></div><div><small>원 매장 PC의 요청 수신</small><strong>{evidence.pcAt ? "PC 수신 확인" : "PC 응답 미확인"}</strong><span>{evidence.pcAt ? date(evidence.pcAt) : "PC가 꺼졌거나 연결이 끊겼다고 단정하지 않습니다."}</span></div><div className={evidence.centralReceipt ? "hqcr-good" : ""}><small>정확한 원자료의 본사 수신</small><strong>{evidence.centralLabel}</strong><span>{evidence.centralReceipt ? date(evidence.centralReceipt.receivedAt) : "요청 접수·PC 수신과 별개입니다."}</span></div></div>
                  <p className="hqcr-muted">{selectedRow.code ? "최근 조회는 완료되지 않았습니다. 마지막으로 확인한 결과: " : "이 PC에서 결과를 확인한 시각: "}{date(selectedRow.observedAt)}</p>
                  {evidence.centralHistorical && <p className="hqcr-warning">위 수신 시각은 당시 원결과입니다. 현재 원자료 상태를 수신 성공으로 바꾸어 표시하지 않습니다.</p>}
                  <section className="hqcr-result"><h4>{evidence.resultLabel}</h4>{evidence.result && <><p>{evidence.result.attempted === null ? "이 요청이 실제 전송을 시도했는지 확인하지 못했습니다." : evidence.result.attempted ? "이 요청에서 기존 승인 원문 전송을 시도했습니다." : "이 요청에서 추가 원문 전송은 하지 않았습니다."}</p><p className="hqcr-muted">PC 결과 시각 {date(evidence.result.finishedAt)}</p></>}{evidence.reason && <p>{evidence.reason}</p>}{!evidence.result && !evidence.reason && <p>같은 요청의 결과를 다시 확인할 수 있습니다. 확인할 때 새 요청 번호나 새 마감을 만들지 않습니다.</p>}</section>
                  <div className="hqcr-actions"><button type="button" className="hqcr-primary" disabled={busy} onClick={() => work((client, token) => settle(client, token, selectedRow))}>같은 요청 결과 확인</button>{evidence.mayReviewAnother && <button type="button" disabled={busy} onClick={() => work((client, token) => another(client, token, selectedRow))}>다시 요청할 마감 확인</button>}</div></>
                  : <><p className="hqcr-notice">PC 보고: {observationLabel(report)}<br />본사가 보고를 받은 시각: {date(candidate.receivedAt)}</p>{scopeText}{related && <p className="hqcr-warning">같은 원승인에 대해 저장한 요청이 있습니다. 먼저 그 요청의 결과를 확인해주세요.</p>}<div className="hqcr-actions">{related && <button type="button" disabled={busy} onClick={() => setSelection({ kind: "request", id: related.id })}>저장한 요청 보기</button>}{(!related || closeRedeliveryEvidence(related).mayReviewAnother) && <button type="button" className="hqcr-primary" disabled={busy} onClick={() => beginReview(report)}>{related ? "새 요청 범위 검토" : "재전송 요청 검토"}</button>}</div></>}
                <button type="button" className="hqcr-return" disabled={busy} onClick={() => listHeading.current?.focus()}>목록으로 돌아가기</button></>
                : <><h3>확인할 마감을 선택해주세요</h3><p>후보의 매장·기준일·판본을 확인하거나, 저장한 요청을 선택해 같은 요청의 결과를 확인할 수 있습니다.</p>{scopeText}</>}
          </section></div>
        </>}
  </section>;
}
