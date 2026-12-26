import { assertSettlementActor } from "../domain/staffSettlement.js";
import { staffBonusPaymentEqual as same } from "../domain/staffBonusPaymentSources.js";
import { documentHash } from "../domain/headquartersDocuments.js";
import { calculateStaffBonusFromPayments, staffBonusCalculationFail as fail } from "../domain/staffBonusCalculation.js";
import { loadStaffBonusPaymentSources } from "./staffBonusPaymentSourcesDb.js";

// Runtime-only issuance binds the exact preparation, not a caller-made hash.
// Cloned/restored drafts must prepare again. No durable token or source copy is
// saved, and this read-only receipt does not lock a later settlement write.
const issued = new WeakMap();
const identity = actor => ({ id: actor.id, storeId: actor.storeId, role: actor.role });
const current = (context, expected) => {
  const actor = assertSettlementActor(context);
  if (!same(identity(actor), expected)) fail("BONUS_CALCULATION_SESSION_CHANGED", "현재 매장관리자 연결로 상여 계산을 다시 준비해주세요.");
};

export async function prepareStaffBonusCalculation(db, input, context) {
  const actor = identity(assertSettlementActor(context));
  // Snapshot caller facts before awaiting a local read; later input edits are a
  // new preparation, rather than a different calculation hidden in this one.
  const requested = structuredClone(input ?? {});
  const sources = await loadStaffBonusPaymentSources(db, requested.sourceQuery, context); current(context, actor);
  const result = calculateStaffBonusFromPayments(sources, requested);
  const inputHash = await documentHash(result.inputs); current(context, actor);
  const prepared = { ...result, inputHash };
  issued.set(prepared, { db, actor, original: structuredClone(prepared) });
  return prepared;
}

export async function assertStaffBonusCalculationCurrent(db, prepared, context) {
  assertSettlementActor(context);
  const preparation = prepared && typeof prepared === "object" ? issued.get(prepared) : null;
  if (!preparation || preparation.db !== db || !same(prepared, preparation.original))
    fail("BONUS_CALCULATION_PREPARED_INVALID", "계산 준비가 바뀌었거나 복원되었습니다. 현재 원자료와 사실로 다시 준비해주세요.");
  current(context, preparation.actor);
  const sources = await loadStaffBonusPaymentSources(db, preparation.original.inputs.sourceQuery, context); current(context, preparation.actor);
  if (sources.sourceHash !== preparation.original.sourceHash || sources.storeId !== prepared.storeId || sources.staffId !== prepared.staffId)
    fail("BONUS_CALCULATION_STALE", "원 지급 기록·정정·추가 또는 정리 상태가 바뀌었습니다. 다시 준비해주세요.");
  const result = calculateStaffBonusFromPayments(sources, preparation.original.inputs);
  const checked = { ...result, inputHash: await documentHash(result.inputs) }; current(context, preparation.actor);
  if (!same(checked, preparation.original) || !same(prepared, preparation.original))
    fail("BONUS_CALCULATION_PREPARED_INVALID", "확인 중 배분이나 계산 결과가 달라졌습니다. 다시 준비해주세요.");
  return prepared;
}
