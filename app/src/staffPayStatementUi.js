import { formatWon } from "./money.js";

const knownRelationship = value => ["employee", "independent_contractor"].includes(value);
const amount = value => Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000_000;
const name = value => typeof value === "string" && !!value.trim() && value.length <= 160 && !/[\u0000-\u001f\u007f]/.test(value);
export const statementMoney = value => value == null ? "미확인" : formatWon(value);
export const statementTitle = relationship => relationship === "independent_contractor" ? "보수 지급내역서" : "급여명세서";

export function initialStatementFacts(defaults = {}, month) {
  const candidate = defaults.relationshipCandidate;
  return { issuer: { name: defaults.issuerName ?? "" }, recipient: { name: defaults.recipientName ?? "" },
    relationship: candidate?.effectiveMonth === month && knownRelationship(candidate.relationship) ? candidate.relationship : "unknown",
    earningsItems: null };
}

// The preparation service remains the authority. These checks explain missing
// fields before a save, without deriving actual amounts from planned amounts.
export function reviewStatementFacts(facts, actual) {
  if (!actual) return { ready: false, message: "실제 지급 원자료를 확인해주세요." };
  if (!name(facts.issuer?.name)) return { ready: false, message: "발급 사업장 표시를 입력해주세요." };
  if (!name(facts.recipient?.name)) return { ready: false, message: "직원 표시를 입력해주세요." };
  if (!knownRelationship(facts.relationship)) return { ready: false, message: "이 지급의 관계에 맞는 문서 종류를 선택해주세요." };
  if (!actual.deductionBreakdown) return { ready: false, message: "원 지급 기록의 보험별 실제 공제 내역이 미확인입니다. 실제 지급 기록에서 보완한 뒤 최신 기록으로 다시 시작해주세요." };
  const lines = facts.earningsItems;
  if (!Array.isArray(lines)) return { ready: false, message: "확인한 지급 항목을 가져오거나 이번 지급 항목을 입력해주세요." };
  if (lines.some(row => !name(row.label) || !amount(row.amountWon))) return { ready: false, message: "지급 항목의 이름과 실제 금액을 보완해주세요. 빈칸은 미확인입니다." };
  const total = lines.reduce((sum, row) => sum + row.amountWon, 0);
  if (total !== actual.amounts.grossWon) return { ready: false, total, message: `지급 항목 합계가 실제 급여 총액보다 ${statementMoney(Math.abs(total - actual.amounts.grossWon))} ${total > actual.amounts.grossWon ? "많습니다" : "적습니다"}.` };
  for (const row of lines) {
    const c = row.calculation;
    if (!c || !["fixed", "specified", "quantity"].includes(c.method)) return { ready: false, total, message: "각 지급 항목의 실제 계산방법을 선택해주세요." };
    if (c.method === "specified" && !name(c.description)) return { ready: false, total, message: "실제 지급 항목의 계산 설명을 입력해주세요." };
    if (c.method === "quantity") {
      if (!["days", "hours", "items"].includes(c.unit) || !Number.isSafeInteger(c.numerator) || c.numerator < 0 || c.numerator > 1_000_000
        || !Number.isSafeInteger(c.denominator) || c.denominator < 1 || c.denominator > 1_000_000 || !amount(c.unitAmountWon)
        || !["exact_won", "floor_won"].includes(c.rounding)) return { ready: false, total, message: "일수·시간·수량과 단가·끝수 방법을 보완해주세요." };
      const n = BigInt(c.numerator) * BigInt(c.unitAmountWon), d = BigInt(c.denominator);
      if (n / d !== BigInt(row.amountWon) || c.rounding === "exact_won" && n % d !== 0n) return { ready: false, total, message: "계산방법과 실제 지급 항목 금액이 다릅니다." };
    }
  }
  const other = facts.otherDeductionItems ?? (actual.deductionBreakdown.otherDeductionWon === 0 ? [] : null);
  if (!other || other.some(row => !name(row.label) || !amount(row.amountWon))) return { ready: false, total, message: "기타 실제 공제의 항목 이름과 금액을 보완해주세요." };
  if (other.reduce((sum, row) => sum + row.amountWon, 0) !== actual.deductionBreakdown.otherDeductionWon) return { ready: false, total, message: "기타 공제 항목 합계가 기록된 실제 기타 공제액과 다릅니다." };
  return { ready: true, total, message: "실제 급여 총액과 지급 항목 합계가 같고, 계산방법·공제 내역이 준비되었습니다." };
}

export function importStatementCandidates(facts, candidates, indices) {
  const imported = candidates.filter((_, index) => indices.includes(index)).map(row => ({ label: row.label, amountWon: row.amountWon,
    calculation: row.calculation ? structuredClone(row.calculation) : null }));
  const earningsItems = [...(facts.earningsItems ?? []), ...imported];
  if (earningsItems.length > 50) throw new Error("지급 항목은 50개 이내로 가져올 수 있습니다.");
  return { ...facts, earningsItems };
}

export function statementCalculationText(calculation) {
  if (!calculation) return "계산방법 미확인";
  if (calculation.method === "fixed") return "정액 지급";
  if (calculation.method === "specified") return calculation.description || "계산 설명 미입력";
  return `${calculation.numerator ?? "?"}/${calculation.denominator ?? "?"} ${{ days: "일", hours: "시간", items: "건" }[calculation.unit] ?? "단위"} × ${statementMoney(calculation.unitAmountWon)}${calculation.rounding === "floor_won" ? " · 원 미만 버림" : ""}`;
}

export const sameStatementSource = (a, b) => !!a && !!b && ["storeId", "staffId", "recordId", "paymentId", "paymentRevision", "settlementId", "settlementRevision", "settlementMonth", "sourceHash"].every(key => a[key] === b[key]);
