import { STORE_NAMES as S } from "../domain/clinic.js";
import { assertSettlementActor } from "../domain/staffSettlement.js";
import { documentHash } from "../domain/headquartersDocuments.js";
import { collectStaffInsuranceProfile } from "../domain/staffInsuranceProfile.js";
import { collectStaffBonusPaymentSources } from "./staffBonusPaymentSourcesDb.js";
import { staffInsuranceCalculationFromProfile } from "./staffInsuranceProfileDb.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";
import { calculateStaffBonusNetTarget, normalizeStaffBonusNetTargetInput,
  staffBonusNetTargetEqual as same, staffBonusNetTargetFail as fail } from "../domain/staffBonusNetTarget.js";

const issued = new WeakMap();
const identity = actor => ({ id: actor.id, storeId: actor.storeId, role: actor.role });
function session(context) {
  const actor = identity(assertSettlementActor(context));
  const current = () => {
    if (!same(identity(assertSettlementActor(context)), actor)) fail("BONUS_NET_TARGET_SESSION_CHANGED", "현재 매장관리자 연결로 상여 목표를 다시 준비해주세요.");
  };
  return { actor, current };
}

async function capture(db, request, context, session) {
  session.current();
  if (!db) fail("BONUS_NET_TARGET_STORAGE_WAIT", "매장 PC 저장소가 준비된 뒤 확인해주세요.");
  const tx = db.transaction([S.businessOperations, S.staffMembers], "readonly"), done = transactionDone(tx); done.catch(() => {});
  let payments, profile;
  try {
    const [rows, localStaff] = await Promise.all([S.businessOperations, S.staffMembers].map(name => requestToPromise(tx.objectStore(name).getAll())));
    session.current();
    const staff = context.staffMembers ?? localStaff, staffId = request.calculationInput?.sourceQuery?.staffId;
    const ids = new Set(request.calculationInput?.sameMonthBonuses?.items
      ?.filter(row => row.processing?.state !== "processed").map(row => row.paymentId) ?? []);
    // Match the settlement writer: all months, not only the selected S/C lookup.
    if (rows.some(row => row.kind === "staff-payment-record" && row.storeId === session.actor.storeId && row.staffId === staffId
      && row.status === "recorded" && ids.has(row.paymentId))) fail("BONUS_NET_TARGET_ALREADY_PAID", "이미 기록한 지급 ID를 이번 새 상여에 재사용하지 않습니다.");
    payments = structuredClone(collectStaffBonusPaymentSources(rows, staff, session.actor, request.calculationInput.sourceQuery));
    profile = structuredClone(collectStaffInsuranceProfile(rows, staff, session.actor, staffId, request.insurance.coverageMonth));
    await done; session.current();
  } catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
  // Hash after the transaction finishes. Both collectors saw the SAME readonly
  // transaction; no asynchronous digest extends its lifetime or locks writes.
  const [paymentsHash, profileHash] = await Promise.all([documentHash(payments), documentHash(profile)]);
  session.current();
  if (context.staffMembers && !same(context.staffMembers.find(row => row.id === profile.body.staffId && row.storeId === session.actor.storeId), profile.evidence.subject))
    fail("BONUS_NET_TARGET_STALE", "계산 중 직원 연결이 바뀌었습니다. 다시 준비해주세요.");
  const insurance = staffInsuranceCalculationFromProfile(profile.body, request.insurance.paymentFacts);
  return { sources: { ...payments.body, sourceHash: paymentsHash }, insuranceFacts: insurance.result.facts,
    sourceHashes: { payments: paymentsHash, insuranceProfile: profileHash },
    insuranceProfile: { coverageMonth: profile.body.coverageMonth, profileId: profile.body.profileId,
      profileRevision: profile.body.profileRevision, historyRevision: profile.body.revision } };
}
const resultFor = (state, request) => ({ ...calculateStaffBonusNetTarget(state.sources, request, state.insuranceFacts),
  sourceHashes: state.sourceHashes, insuranceProfile: state.insuranceProfile });

export async function prepareStaffBonusNetTarget(db, input, context) {
  const auth = session(context), request = normalizeStaffBonusNetTargetInput(input);
  const state = await capture(db, request, context, auth), result = resultFor(state, request);
  // Re-read after the synchronous search before returning an issued preparation.
  // This is still a preview, NOT the settlement writer's atomic source guard.
  const latest = await capture(db, request, context, auth);
  if (!same(latest.sourceHashes, state.sourceHashes)) fail("BONUS_NET_TARGET_STALE", "계산 중 지급·보험 기준·정리 상태가 바뀌었습니다. 다시 준비해주세요.");
  auth.current();
  issued.set(result, { db, actor: auth.actor, request: structuredClone(request), original: structuredClone(result) });
  return result;
}

export async function assertStaffBonusNetTargetCurrent(db, prepared, context) {
  const auth = session(context), proof = prepared && issued.get(prepared);
  if (!proof || proof.db !== db || !same(auth.actor, proof.actor) || !same(prepared, proof.original))
    fail("BONUS_NET_TARGET_PREPARATION_CHANGED", "복원되거나 바뀐 상여 목표는 현재 원자료로 다시 준비해주세요.");
  const state = await capture(db, proof.request, context, auth);
  if (!same(state.sourceHashes, proof.original.sourceHashes)) fail("BONUS_NET_TARGET_STALE", "지급·보험 기준·직원 또는 정리 상태가 바뀌었습니다. 다시 준비해주세요.");
  const fresh = resultFor(state, proof.request); auth.current();
  if (!same(fresh, proof.original) || !same(prepared, proof.original)) fail("BONUS_NET_TARGET_PREPARATION_CHANGED", "상여 목표나 계산 결과가 달라졌습니다. 다시 준비해주세요.");
  return prepared;
}
