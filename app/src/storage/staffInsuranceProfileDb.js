import { STORE_NAMES as S } from "../domain/clinic.js";
import { assertSettlementActor } from "../domain/staffSettlement.js";
import { documentHash } from "../domain/headquartersDocuments.js";
import { calculateStaffSocialInsurance } from "../domain/staffSocialInsurance.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";
import { STAFF_INSURANCE_PROFILE_SCHEMA, STAFF_INSURANCE_CALCULATION_SCHEMA, normalizeStaffInsuranceProfileInput,
  validateStaffInsuranceProfile, staffInsuranceProfileHistory, collectStaffInsuranceProfile, assertStaffInsuranceProfileNotCleaned,
  staffInsuranceProfileId, staffInsuranceProfileEqual as same, staffInsuranceProfileFail as fail } from "../domain/staffInsuranceProfile.js";
import { canonicalizeJson } from "../domain/deviceSync.js";

const stores = [S.businessOperations, S.staffMembers];
const issued = new WeakMap();
async function run(db, mode, context, work) {
  const actor = assertSettlementActor(context);
  const current = () => {
    const fresh = assertSettlementActor(context);
    if (fresh.id !== actor.id || fresh.storeId !== actor.storeId || fresh.role !== actor.role)
      fail("INSURANCE_PROFILE_SESSION_CHANGED", "로그인 직원·매장이 바뀌었습니다. 현재 연결에서 다시 준비해주세요.");
  };
  if (!db) fail("INSURANCE_PROFILE_STORAGE_WAIT", "매장 PC 저장소가 준비된 뒤 확인해주세요.");
  const tx = db.transaction(stores, mode), done = transactionDone(tx); done.catch(() => {});
  try {
    const [operations, localStaff] = await Promise.all(stores.map(name => requestToPromise(tx.objectStore(name).getAll())));
    current(); const result = work(tx.objectStore(S.businessOperations), { operations, staff: context.staffMembers ?? localStaff }, actor, current);
    current(); await done; current(); return result;
  } catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
}

export async function loadStaffInsuranceProfile(db, { staffId, coverageMonth } = {}, context) {
  const actor = assertSettlementActor(context);
  const { body, evidence } = await run(db, "readonly", context, (_, data, currentActor) =>
    collectStaffInsuranceProfile(data.operations, data.staff, currentActor, staffId, coverageMonth));
  // No asynchronous digest is awaited in an active IndexedDB transaction.
  const sourceHash = await documentHash({ body, evidence });
  const current = assertSettlementActor(context);
  if (current.id !== actor.id || current.storeId !== actor.storeId) fail("INSURANCE_PROFILE_SESSION_CHANGED", "현재 연결로 다시 읽어주세요.");
  return { ...body, sourceHash };
}

export async function saveStaffInsuranceProfile(db, input, context, { now = new Date().toISOString() } = {}) {
  const actor = assertSettlementActor(context), value = normalizeStaffInsuranceProfileInput(input);
  if (typeof now !== "string" || !Number.isFinite(Date.parse(now))) fail("INSURANCE_PROFILE_INPUT_INVALID", "기록 시각을 확인해주세요.");
  const { expectedRevision: _, ...request } = value;
  const requestHash = await documentHash(request);
  const fresh = assertSettlementActor(context);
  if (fresh.id !== actor.id || fresh.storeId !== actor.storeId) fail("INSURANCE_PROFILE_SESSION_CHANGED", "현재 연결로 다시 저장해주세요.");
  return run(db, "readwrite", context, (store, data, currentActor) => {
    if (!data.staff.some(row => row.id === value.staffId && row.storeId === currentActor.storeId && !row.deletedAt))
      fail("INSURANCE_PROFILE_STAFF_MISSING", "현재 매장의 직원 연결을 확인해주세요.");
    assertStaffInsuranceProfileNotCleaned(data.operations, currentActor.storeId, value.staffId, value.effectivePeriods);
    const history = staffInsuranceProfileHistory(data.operations, currentActor.storeId, value.staffId);
    const id = staffInsuranceProfileId(currentActor.storeId, value.intentId), old = data.operations.find(row => row.id === id);
    if (old) {
      validateStaffInsuranceProfile(old);
      if (old.staffId !== value.staffId || old.recordedBy !== currentActor.id || old.requestHash !== requestHash)
        fail("INSURANCE_PROFILE_INTENT_REUSED", "같은 저장 요청에 다른 대상·기준을 넣을 수 없습니다.");
      return structuredClone(old);
    }
    if (data.operations.some(row => row.kind === "employee-settlement-cleanup" && row.storeId === currentActor.storeId
      && row.insuranceProfiles?.some(item => item.id === id)))
      fail("INSURANCE_PROFILE_CLEANED", "정리한 저장 요청은 다른 기간으로 바꿔 재생성하지 않습니다. 새로 확인한 기준은 새 요청으로 저장해주세요.");
    const previous = history.at(-1);
    if (value.expectedRevision !== (previous?.revision ?? 0)) fail("INSURANCE_PROFILE_STALE", "보험 기준이 바뀌었습니다. 최신 기준을 읽고 저장해주세요.");
    const row = { schema: STAFF_INSURANCE_PROFILE_SCHEMA, id, kind: "staff-insurance-profile", storeId: currentActor.storeId,
      staffId: value.staffId, intentId: value.intentId, revision: (previous?.revision ?? 0) + 1, previousId: previous?.id ?? null,
      effectivePeriods: value.effectivePeriods, facts: value.facts, defaultFixedPayWon: value.defaultFixedPayWon,
      // Omitted by a legacy caller means preserve, not erase. The submitted
      // request hash stays stable so a lost response can return its original row.
      ...(Object.hasOwn(value, "payrollBasis") ? { payrollBasis: value.payrollBasis }
        : previous?.payrollBasis ? { payrollBasis: structuredClone(previous.payrollBasis) } : {}),
      requestHash, recordedBy: currentActor.id, recordedAt: now, cleanupOperationId: null };
    validateStaffInsuranceProfile(row); store.add(row); return structuredClone(row);
  });
}

function paymentInput(input, facts, coverageMonth) {
  if (input == null) return null;
  const allowed = ["regularRemunerationWon", "irregularRemunerationWon", "irregularScope", "paidOn", "previousRegularPaidOn"];
  if (typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(key => !allowed.includes(key))
    || facts.employment.basis.type !== "payment_remuneration")
    fail("INSURANCE_PROFILE_INPUT_INVALID", "지급보수 경로에 이번 지급 금액·날짜·범위만 별도로 입력해주세요.");
  const basis = { type: "payment_remuneration", month: coverageMonth, ...input };
  const normalized = calculateStaffSocialInsurance({ ...facts, employment: { ...facts.employment, basis } }).facts.employment.basis;
  const { type: _, month: __, ...result } = normalized;
  return result;
}

export async function prepareStaffInsuranceCalculation(db, input, context) {
  const actor = assertSettlementActor(context);
  const profile = await loadStaffInsuranceProfile(db, input, context);
  const { paymentFacts, result } = staffInsuranceCalculationFromProfile(profile, input.paymentFacts);
  const prepared = { schema: STAFF_INSURANCE_CALCULATION_SCHEMA, storeId: profile.storeId, staffId: profile.staffId,
    actorId: actor.id, coverageMonth: profile.coverageMonth, profileId: profile.profileId, profileRevision: profile.profileRevision,
    revision: profile.revision, sourceHash: profile.sourceHash, paymentFacts,
    defaultFixedPayWon: profile.defaultFixedPayWon, defaultMeaning: profile.defaultMeaning,
    payrollBasis: profile.payrollBasis, settlementFixedPayDefaultWon: profile.settlementFixedPayDefaultWon,
    result, settlementApplied: false, actualPaymentRecorded: false };
  issued.set(prepared, { db, actorId: actor.id, proof: canonicalizeJson(prepared) });
  return prepared;
}

// Shared synchronous calculation construction. Transaction callers supply the
// profile collected in that transaction; this helper does not authorize writes.
export function staffInsuranceCalculationFromProfile(profile, input) {
  const paymentFacts = paymentInput(input, profile.facts, profile.coverageMonth);
  const facts = structuredClone(profile.facts);
  if (paymentFacts) facts.employment.basis = { type: "payment_remuneration", month: profile.coverageMonth, ...paymentFacts };
  return { paymentFacts, result: calculateStaffSocialInsurance(facts) };
}

// A calculation preview is not a stored approval or a write lock. A cloned or
// restarted preview can be recreated from saved settings and its monthly facts.
export async function assertStaffInsuranceCalculationCurrent(db, prepared, context) {
  const actor = assertSettlementActor(context), receipt = prepared && issued.get(prepared);
  if (!receipt || receipt.db !== db || receipt.actorId !== actor.id)
    fail("INSURANCE_PROFILE_REPREPARE_REQUIRED", "현재 직원별 기준과 월의 사실로 계산을 다시 준비해주세요.");
  if (canonicalizeJson(prepared) !== receipt.proof) fail("INSURANCE_PROFILE_STALE", "계산 결과나 채택 기준이 바뀌었습니다. 다시 준비해주세요.");
  const fresh = await prepareStaffInsuranceCalculation(db, { staffId: prepared.staffId, coverageMonth: prepared.coverageMonth,
    paymentFacts: prepared.paymentFacts }, context);
  if (!same(fresh, prepared)) fail("INSURANCE_PROFILE_STALE", "보험 기준·적용 규칙·정리 상태가 바뀌었습니다. 다시 준비해주세요.");
  return fresh;
}
