import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowsClockwise, CaretDown, CaretRight, CheckCircle, WarningCircle } from "@phosphor-icons/react";
import { canonicalizeJson } from "./domain/deviceSync.js";
import { compareCustomerWorkspaceThreeWay } from "./domain/customerWorkspaceMerge.js";
import { buildCustomerSyncRows, formatSyncDate, getCustomerWorkspaceSyncIssue, getCustomerWorkspaceSyncLabel, getWorkspaceConflictSides } from "./customerWorkspaceSyncUi.js";
import { conflictRecordLabel, reviewConflictValueLines } from "./workspaceConflictReviewUi.js";
import { WorkspaceChartComparison } from "./WorkspaceChartComparison.jsx";
import "./customerWorkspaceSync.css";

function VersionValue({ title, value, field }) {
  return <section className="workspace-conflict-version"><h4>{title}</h4><ul>{reviewConflictValueLines(value, field).map((line, index) => <li key={index}>{line}</li>)}</ul></section>;
}

function WorkspaceConflict({ conflict, onResolve, onRefresh, canResolve, canReviewAuthors }) {
  const authorReview = (conflict.authorReviewOperationIds?.length ?? 0) > 0;
  const sides = getWorkspaceConflictSides(conflict);
  const inputs = { basePayload: conflict.basePayload ?? null, localPayload: sides.local, hubPayload: sides.hub };
  const plan = useMemo(() => {
    try { return compareCustomerWorkspaceThreeWay(inputs); }
    catch { return { items: [], conflictKeys: ["unreadable"], compareError: true }; }
  }, [conflict.basePayload, sides.local, sides.hub]);
  const signature = conflict.comparisonSignature ?? plan.comparisonSignature ?? canonicalizeJson(inputs);
  const reviewSignature = canonicalizeJson({ comparison: signature, authorReviewOperationIds: [...(conflict.authorReviewOperationIds ?? [])].sort() });
  const [form, setForm] = useState({ signature: reviewSignature, choices: {}, reason: "", customReason: "", confirmed: false, authorConfirmed: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const current = form.signature === reviewSignature ? form : { signature: reviewSignature, choices: {}, reason: "", customReason: "", confirmed: false, authorConfirmed: false };
  useEffect(() => { setForm({ signature: reviewSignature, choices: {}, reason: "", customReason: "", confirmed: false, authorConfirmed: false }); setError(""); }, [reviewSignature]);
  const change = (update) => setForm({ ...current, ...update });
  const overlapping = plan.items.filter((item) => item.status === "conflict");
  const automatic = plan.items.filter((item) => ["local", "hub", "same"].includes(item.status));
  const chartIds = [...new Set(plan.items.filter((item) => item.storeName === "chartSessions" && item.status !== "unchanged").map((item) => item.recordId))];
  const reason = current.reason === "custom" ? current.customReason.trim() : current.reason;
  const complete = !plan.compareError && plan.conflictKeys.every((key) => ["keepLocal", "keepHub"].includes(current.choices[key]));
  const blockedComparison = plan.compareError || plan.conflictKeys.some((key) => !overlapping.some((item) => item.key === key));
  const ready = canResolve && (!authorReview || (canReviewAuthors && current.authorConfirmed)) && onResolve && !busy && !blockedComparison && complete && reason && current.confirmed;
  async function resolve() {
    if (!ready) return;
    setBusy(true); setError("");
    try { await onResolve({ conflictId: conflict.id ?? conflict.conflictId, choicesByKey: current.choices, expectedComparisonSignature: signature, reason, ...(authorReview && current.authorConfirmed ? { authorReviewConfirmed: true } : {}) }); }
    catch (next) { setError(next?.message ?? "기록을 다시 확인해주세요. 양쪽 원본은 보관되어 있습니다."); }
    finally { setBusy(false); }
  }
  return <article className="workspace-sync-conflict">
    <h3>{blockedComparison ? "기록 관계 확인이 필요합니다" : overlapping.length ? `겹친 ${overlapping.length}개 항목을 확인해주세요` : "함께 보존할 기록을 확인해주세요"}</h3>
    {conflict.authorityRecoveryReview && <p className="workspace-sync-caution" role="status">이전 PC에서 작성한 기록입니다. 현재 PC가 예전 직원 권한을 확인할 수 없으므로 관리자가 내용을 확인해 받아오는 절차입니다. 예전 작성자는 바꾸지 않습니다.{conflict.currentHeadAbsent ? " 현재 PC에는 아직 이 고객 기록이 없어, 승인하면 새 기록으로 전달합니다." : " 현재 PC의 기록과 비교해주세요."}</p>}
    {authorReview && <section className="workspace-sync-caution" aria-label="원작성 권한 검토"><strong>원작성 권한 검토 · {conflict.authorReviewOperationIds.length}건</strong><p>작성 당시 직원 권한과 현재 상태가 달라 자동 반영을 멈춘 기록입니다. 원본과 원작성자는 보존하고, 지금 검토하는 관리자의 확인을 별도 기록합니다. PC가 새 처리 결과를 받은 뒤에만 기존 실패가 정리됩니다.</p>{!canReviewAuthors && <p role="status">실장·원장 또는 본사 계정으로 검토해주세요. 일반 관리사는 원본 비교만 할 수 있습니다.</p>}</section>}
    {blockedComparison && <p role="alert">원본의 작성자·방문 관계를 안전하게 합칠 수 없어 선택 저장을 중단했습니다. 기록을 삭제하지 말고 진단정보와 함께 이 화면을 알려주세요.</p>}
    <div className="workspace-review-progress"><span role="status">{overlapping.filter((item) => current.choices[item.key]).length} / {overlapping.length}개 선택</span><details><summary>기록 보존 안내</summary><p>겹친 부분만 직접 선택합니다. 다른 부분은 함께 보존하며 양쪽 원본과 선택 사유는 이력에 남습니다. 비교 중 내용이 바뀌면 다시 확인합니다.</p></details></div>
    {!conflict.basePayload && <p className="workspace-sync-caution">이전 버전의 기록이라 마지막 공통 기록이 없습니다. 서로 다른 내용은 자동으로 고르지 않고 직접 확인합니다.</p>}
    {chartIds.map((id) => <WorkspaceChartComparison key={id} title={conflictRecordLabel({ storeName: "chartSessions", recordId: id }, sides.local, sides.hub)} local={sides.local?.chartSessions?.find((record) => record.id === id)} hub={sides.hub?.chartSessions?.find((record) => record.id === id)} />)}
    {automatic.length > 0 && <details className="workspace-auto-changes"><summary>함께 보존되는 항목 · {automatic.length}개</summary><ul>{automatic.map((item) => <li key={item.key}>{conflictRecordLabel(item, sides.local, sides.hub)} <span>{item.status === "same" ? "양쪽 내용 같음" : item.status === "local" ? "이 기기의 변경" : "PC의 변경"}</span></li>)}</ul></details>}
    {overlapping.map((item, index) => <fieldset className="workspace-conflict-item" key={item.key} disabled={busy}>
      <legend>{index + 1}. {conflictRecordLabel(item, sides.local, sides.hub)}</legend>
      <div className="workspace-conflict-columns"><VersionValue title="이 기기 내용" value={item.local} field={item.field} /><VersionValue title="PC에 보관된 내용" value={item.hub} field={item.field} /></div>
      <div className="workspace-item-choices">{[["keepLocal", "이 부분은 이 기기 내용"], ["keepHub", "이 부분은 PC 내용"]].map(([value, title]) => <label key={value} className={current.choices[item.key] === value ? "selected" : ""}><input type="radio" name={`${conflict.id ?? conflict.conflictId}-${item.key}`} checked={current.choices[item.key] === value} onChange={() => change({ choices: { ...current.choices, [item.key]: value } })} />{title}</label>)}</div>
    </fieldset>)}
    <label className="workspace-resolution-reason">확인 사유<select disabled={busy} value={current.reason} onChange={(event) => change({ reason: event.target.value })}><option value="">선택해주세요</option><option>양쪽 기록을 비교하여 정확한 내용 선택</option><option>PC 기록을 기준으로 구버전 자료 정리</option><option>서로 다른 회차의 기록을 함께 보존</option><option>중복되거나 잘못 입력한 내용 확인</option><option value="custom">직접 입력</option></select></label>
    {current.reason === "custom" && <label className="workspace-resolution-reason">사유 추가메모<textarea disabled={busy} value={current.customReason} onChange={(event) => change({ customReason: event.target.value })} /></label>}
    <label className="workspace-resolution-confirm"><input type="checkbox" disabled={busy} checked={current.confirmed} onChange={(event) => change({ confirmed: event.target.checked })} />선택한 내용을 확인했습니다. 양쪽 원본은 별도로 보관됩니다.</label>
    {authorReview && <label className="workspace-resolution-confirm"><input type="checkbox" disabled={busy || !canReviewAuthors} checked={current.authorConfirmed} onChange={(event) => change({ authorConfirmed: event.target.checked })} />관리자로서 예전 직원의 기록과 선택 내용을 검토했습니다. 원본 작성자나 예전 권한을 바꾸는 작업이 아닙니다.</label>}
    {!canResolve && <p role="status">기록 비교는 가능합니다. 작성 중인 내용이 있으면 먼저 저장하거나 닫고, PC 연결과 직원 확인 후 선택 내용을 반영해주세요.</p>}
    {!complete && <p className="workspace-sync-hint" role="status">겹친 항목을 모두 선택해주세요. 지금 결정하지 않아도 원본은 유지됩니다.</p>}
    {error && <p role="alert">{error}</p>}
    {(error || blockedComparison) && onRefresh && <button type="button" className="secondary-button compact" disabled={busy} onClick={onRefresh}>최신 내용 다시 비교</button>}
    <div className="workspace-sync-actions"><button type="button" className="primary-button compact" disabled={!ready} onClick={resolve}>{busy ? "선택 내용 보관 중" : "선택 내용 보관하고 전달"}</button></div>
    <p className="workspace-sync-hint">PC에서 저장 확인을 받기 전까지는 ‘전달 대기’입니다. 비교 중 다른 수정이 들어오면 새 내용을 다시 확인합니다.</p>
  </article>;
}

export function CustomerSyncReview({ status = {}, customers = [], hubConfigured = false, connected = false, onSync, onResolve, canResolve = true, canReviewAuthors = false, onSelectionChange, initialCustomerId = "", attentionOnly = false }) {
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState(initialCustomerId);
  const [showAll, setShowAll] = useState(!attentionOnly);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const selectionHeading = useRef(null);
  const rows = buildCustomerSyncRows({ customers, status, hubConfigured, connected });
  const visible = rows.filter((row) => (showAll || ["conflict", "author_review", "failed", "pending"].includes(row.state)) && `${row.name} ${row.id}`.includes(query.trim()));
  const selected = rows.find((row) => row.id === selectedId);
  const hasSelection = Boolean(selected);
  useEffect(() => { onSelectionChange?.(hasSelection); }, [hasSelection, onSelectionChange]);
  useEffect(() => { if (hasSelection) selectionHeading.current?.focus({ preventScroll: false }); }, [selectedId, hasSelection]);
  useEffect(() => () => onSelectionChange?.(false), [onSelectionChange]);
  const issue = getCustomerWorkspaceSyncIssue(status);
  async function syncNow() {
    if (busy || !onSync) return;
    setBusy(true); setError("");
    try { const result = await onSync(); if (result?.errorCode) setError("아직 맞추지 못한 기록이 있습니다. 이 기기의 기록은 그대로 보관됩니다. 아래 진단정보에서 문제번호를 확인해주세요."); }
    catch { setError("기록 상태를 확인하지 못했습니다. 원본은 보관되어 있습니다. 다시 확인 후 문제가 계속되면 문제번호를 알려주세요."); }
    finally { setBusy(false); }
  }
  return <section className="customer-sync-review" aria-label="고객별 기록 맞추기">
    <div className="customer-sync-review-toolbar">{selected ? <button type="button" className="secondary-button compact" onClick={() => setSelectedId("")}>고객 목록으로</button> : <h3>고객별 상태</h3>}<button type="button" className="secondary-button compact" aria-label="동기화 새로고침 · 기록 맞추기" disabled={busy || !onSync} onClick={syncNow}><ArrowsClockwise size={17} />{busy ? "확인 중" : "다시 확인"}</button></div>
    {!selected && attentionOnly && <div className="customer-sync-filter" role="group" aria-label="기록 정리함 표시 범위"><button type="button" aria-pressed={!showAll} onClick={() => setShowAll(false)}>전달 대기·확인 필요</button><button type="button" aria-pressed={showAll} onClick={() => setShowAll(true)}>전체 고객</button></div>}
    {!selected && <input className="customer-sync-search" aria-label="기록 맞추기 고객 검색" placeholder="고객 이름으로 찾기" value={query} onChange={(event) => setQuery(event.target.value)} />}
    {issue && <p role="alert">{issue}</p>}{error && <p role="alert">{error}</p>}
    {!selected && <div className="customer-sync-rows">{visible.length ? visible.map((row) => <button type="button" key={row.id} className={`customer-sync-row state-${row.state}`} onClick={() => setSelectedId(row.id)}><span><strong>{row.name}</strong><small>{row.lastConfirmedAt ? `마지막 확인 ${formatSyncDate(row.lastConfirmedAt)}` : "마지막 확인 기록 없음"}</small></span><span className="customer-sync-row-state">{row.label}<CaretRight size={16} /></span></button>) : <p>{showAll || query ? "표시할 고객이 없습니다." : "전달 대기·확인이 필요한 고객 기록이 없습니다. 다른 기기의 미전송 내용은 연결 후 확인합니다."}</p>}</div>}
    {selected && <section className="customer-sync-selected" aria-label={`${selected.name} 기록 상태`}>
      <h3 ref={selectionHeading} tabIndex={-1}>{selected.name} · {selected.label}</h3>{selected.listHidden && <p>고객 목록에서 삭제 표시한 고객입니다. 남아 있는 기록의 검토와 전달 상태만 보여주며, 고객 목록에 자동 복원하지 않습니다.</p>}{!selected.conflicts.length && <p>{selected.incomingLabel}</p>}
      {selected.authorReviewOperations.length > 0 && !selected.conflicts.some((conflict) => conflict.authorReviewOperationIds?.length) && <p role="status">{selected.resolutionPending ? "관리자의 선택 내용을 보관했습니다. ‘기록 맞추기’로 PC 저장 확인을 받으면 기존 실패 표시가 정리됩니다. 확인 전까지 예전 원본도 그대로 유지합니다." : `원작성 권한 확인 ${selected.authorReviewOperations.length}건을 보관하고 있습니다. ‘기록 맞추기’로 PC의 최신 비교본을 확인한 뒤 검토해주세요. 원본이 없어지거나 자동 재전송되지는 않습니다.`}</p>}
      {selected.records.length > 0 && <details className="customer-sync-records"><summary>{selected.recordsSource === "baseline" ? "PC와 마지막으로 확인한 기록" : selected.recordsAreBundle ? "마지막 전송 묶음의 기록" : "이 기기에서 반영을 기다리는 기록"} · {selected.records.length}건</summary>{selected.recordsAreBundle && <p>전송은 고객 단위로 묶입니다. 이 목록의 모든 항목이 수정되었다는 뜻은 아닙니다.</p>}<ul>{selected.records.map((item) => <li key={item.key}><strong>{item.kind}{item.visitLabel && ` · ${item.visitLabel}`}</strong><time>{formatSyncDate(item.date)}</time>{item.note && <span>{item.note}</span>}</li>)}</ul></details>}
      {selected.conflicts.map((conflict) => <WorkspaceConflict key={conflict.id ?? conflict.conflictId} conflict={conflict} onResolve={onResolve} onRefresh={onSync ? syncNow : undefined} canResolve={canResolve && !busy} canReviewAuthors={canReviewAuthors} />)}
    </section>}
  </section>;
}

export function CustomerWorkspaceSyncPanel(props) {
  const { status = {}, hubConfigured = false, connected = false } = props;
  const label = getCustomerWorkspaceSyncLabel(status, { hubConfigured, connected });
  return <details className={`customer-workspace-sync${status.conflictCount ? " has-conflict" : ""}`}><summary><span>{status.conflictCount ? <WarningCircle size={18} /> : <CheckCircle size={18} />}<strong>고객별 기록 맞추기 · {label}</strong></span><CaretDown size={16} /></summary><div className="customer-workspace-sync-body"><CustomerSyncReview {...props} /></div></details>;
}
