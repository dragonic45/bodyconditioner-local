import { useEffect, useRef, useState } from "react";
import { makeCareDraft } from "./careRecordUi.js";
import { buildChartSessionDraft, createChartWorkspaceInitialState } from "./chartWorkspaceState.js";
import "./recordEditing.css";
import { describeMeasurement, isMeasurement, isMeasurementKey } from "./chartMeasurements.js";

const labels = { specialNote: "회차 특이사항", beforeNote: "관리 전", responseNote: "고객 반응 메모",
  beforeAfterNote: "전후·과정", nextVisitNote: "다음 방문", performedCareItems: "진행 프로그램",
  responseLevel: "반응 단계", responseTags: "반응 태그", recommendedProgramIds: "추천 프로그램",
  assessmentType: "평가 구분", quickRecord: "빠른 기록", records: "빠른 기록", memo: "메모", annotationsByView: "부위별 차팅 표시", customFields: "추가 기록항목", domain: "차팅 분류", selectedPrograms: "추천 프로그램", activeViewId: "선택 도안", visitId: "방문", annotations: "차팅 표시", assessment: "평가",
  status: "기록 상태", activeDomain: "차팅 분류", activeView: "보기", selectedProgramIds: "선택 프로그램" };
function describe(value) {
  if (value === null || value === undefined || value === "") return "입력 없음";
  if (isMeasurement(value)) return describeMeasurement(value);
  if (Array.isArray(value)) return value.length ? value.map((item) => typeof item === "object"
    ? item.nameSnapshot || item.text || `${item.kind || item.type || "표시"}${item.severity ? ` · ${item.severity}단계` : ""}` : item).join(" / ") : "없음";
  if (typeof value === "object") return Object.entries(value).map(([key, item]) => `${isMeasurementKey(key) ? "측정값" : labels[key] || key}: ${describe(item)}`).join("\n");
  return String(value);
}

export function RecordEditBar({ editing, onHandoff, recordKind = "careRecord" }) {
  const [review, setReview] = useState(null);
  const [reviewError, setReviewError] = useState("");
  const dialog = useRef(null);
  const openReview = async () => {
    setReviewError("");
    try {
      const value = await editing.reviewDraft();
      if (value) setReview(value);
      else setReviewError("PC 최신 기록을 확인하지 못했습니다. 초안은 이 기기에 보관되어 있습니다. 연결 후 다시 비교해주세요.");
    } catch {
      setReviewError("PC 최신 기록을 확인하지 못했습니다. 초안은 이 기기에 보관되어 있습니다. 연결 후 다시 비교해주세요.");
    }
  };
  useEffect(() => { if (review && dialog.current && !dialog.current.open) dialog.current.showModal(); }, [review]);
  if (!editing?.enabled) return null;
  const holder = editing.snapshot?.lease?.holder;
  const held = editing.snapshot?.state === "held";
  const requested = editing.snapshot?.lease?.handoffRequestedBy;
  const latest = recordKind === "careRecord" ? makeCareDraft(review?.latestRecord) : buildChartSessionDraft({
    visitId: review?.draft?.visitId, ...createChartWorkspaceInitialState({ visitId: review?.draft?.visitId, chartSession: review?.latestRecord }) });
  const keys = review ? Object.keys(review.draft).filter((key) => !["editFence", "expectedRevision", "revision", "updatedAt"].includes(key)
    && JSON.stringify(review.draft[key]) !== JSON.stringify(latest[key])) : [];
  return <section className="record-edit-bar" aria-label="기기 간 편집 상태">
    <div className="record-edit-message" role="status"><strong>{editing.busy ? "PC 반영·작성권 확인 중…" : editing.mode === "local_operation" ? "이 기기에 기록 · PC 연결 없이 저장 가능" : editing.mode === "editing" ? "이 기기에서 작성 중" : editing.mode === "local" ? "별도 초안 작성 중 · 다른 기기를 덮어쓰지 않음" : held ? `${holder?.displayName || "다른 직원"} · 다른 기기에서 작성 중` : "조회 중 · 작성할 때 편집 시작"}</strong>
      {editing.mode === "local_operation" && <small>저장한 기록은 이력에서 다시 열 수 있습니다. PC와 다른 수정이 있으면 양쪽을 보관해 확인합니다.</small>}
      {requested && <span>다른 기기에서 이어받기를 요청했습니다. 저장 후 이어주세요.</span>}
      {editing.waiting && <span>이어받기 요청 중 · 상대 기기의 저장과 PC 반영을 기다립니다.</span>}
      {(editing.error || editing.draftError) && <span role="alert">{editing.draftError || editing.error}</span>}
      {editing.draftSavedAt && <small>별도 초안 기기 보관: {new Date(editing.draftSavedAt).toLocaleTimeString("ko-KR")}</small>}
    </div>
    <div className="record-edit-actions">
      {editing.localOperationAvailable && editing.mode !== "local_operation" && <button type="button" onClick={editing.useLocalOperation}>PC 대기 없이 이 기기에서 작성</button>}
      {editing.mode !== "editing" && <button type="button" disabled={editing.busy} onClick={editing.acquire}>편집 시작·PC 최신 확인</button>}
      {held && <button type="button" disabled={editing.busy || editing.waiting} onClick={editing.requestHandoff}>이어서 작성 요청</button>}
      {editing.mode === "editing" && <button type="button" disabled={editing.busy} onClick={() => editing.handoff(onHandoff)}>저장 후 다른 기기에 이어주기</button>}
      {editing.mode !== "local" && <button type="button" disabled={editing.busy} onClick={editing.useLocal}>별도 초안 작성</button>}
    </div>
    {editing.recovery && <details className="record-draft-recovery"><summary>보관된 별도 초안 {new Date(editing.recovery.updatedAt).toLocaleString("ko-KR")}</summary>
      <p>자동으로 합치거나 덮어쓰지 않습니다. PC 최신 기록과 비교한 뒤 적용하세요.</p>
      <div className="record-edit-actions"><button type="button" disabled={editing.busy} onClick={editing.restore}>초안만 열기</button>
        <button type="button" disabled={editing.busy} onClick={openReview}>PC 최신 기록과 비교</button></div>
      {!review && reviewError && <p role="alert">{reviewError}</p>}
    </details>}
    {review && <dialog ref={dialog} aria-labelledby="record-review-title" className="record-review-dialog" onCancel={() => setReview(null)}>
      <h3 id="record-review-title">최신 기록과 내 초안 비교</h3><p>내 초안을 적용하면 아래 항목은 초안 내용으로 바뀝니다. 이전 PC 기록은 이력에 보존되며, 적용 후 저장해야 반영됩니다.</p>
      <div className="record-review-table"><table><thead><tr><th>항목</th><th>PC 최신</th><th>내 초안</th></tr></thead><tbody>{keys.map((key) => <tr key={key}><th>{labels[key] || key}</th><td>{describe(latest[key])}</td><td>{describe(review.draft[key])}</td></tr>)}</tbody></table>{!keys.length && <p>내용 차이가 없습니다.</p>}</div>
      {reviewError && <p role="alert">{reviewError}</p>}<footer><button type="button" onClick={() => setReview(null)}>PC 최신 유지 · 초안 보관</button><button type="button" onClick={async () => { if (await editing.applyReviewedDraft(review)) setReview(null); else setReviewError("작성권이 바뀌었습니다. 창을 닫고 다시 비교해주세요."); }}>차이를 확인하고 초안 적용</button></footer>
    </dialog>}
  </section>;
}
