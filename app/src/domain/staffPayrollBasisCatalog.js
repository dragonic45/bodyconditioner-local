import { canonicalizeJson } from "./deviceSync.js";
import { STAFF_MONTHLY_WAGE_RULES, STAFF_PERSONAL_SERVICE_RULE, STAFF_WITHHOLDING_LEGAL_SOURCES,
  STAFF_WITHHOLDING_VERIFIED_ON } from "./staffWithholding.js";
import { WAGE_TAX_ROWS, WAGE_TAX_AT_TEN_MILLION } from "./staffWithholdingTable.js";
import { STAFF_BONUS_WITHHOLDING_RULES } from "./staffBonusWithholding.js";
import { STAFF_BONUS_PERIOD_RULE } from "./staffBonusPeriods.js";
import { STAFF_SOCIAL_INSURANCE_RULES, STAFF_EMPLOYMENT_RULES_R1, STAFF_EMPLOYMENT_RULES_R3 } from "./staffSocialInsuranceRules.js";

export const STAFF_PAYROLL_BASIS_CATALOG_SCHEMA = "BC-STAFF-PAYROLL-BASIS-CATALOG-1";
const copy = value => JSON.parse(JSON.stringify(value));
const hash = async value => [...new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256",
  new TextEncoder().encode(canonicalizeJson(value))))].map(byte => byte.toString(16).padStart(2, "0")).join("");
const sourceList = sources => Object.entries(sources).map(([purpose, url]) => ({ purpose, url,
  // A link in a bundled rule is not evidence that its bytes were downloaded.
  originalSha256: null }));
const period = (basis, from, until, endBoundary) => ({ basis, from, until, endBoundary });

// Read-only inventory of the actual bundled objects. These hashes identify
// exported rule data, not all arithmetic, authenticity, approval or current law.
// No caller-supplied rates, employee facts, storage or network are accepted.
export async function createBundledStaffPayrollBasisCatalog() {
  const table = { rows: WAGE_TAX_ROWS, atTenMillion: WAGE_TAX_AT_TEN_MILLION };
  const grid = { id: "monthly_wage_grid", dataSha256: await hash(table), rowCount: WAGE_TAX_ROWS.length,
    rowRange: { fromWon: WAGE_TAX_ROWS[0][0], untilWon: WAGE_TAX_ROWS.at(-1)[1], endBoundary: "exclusive" },
    separateExactTenMillionRow: true };
  const entries = [];
  const add = async (definition, { label, kind, target, applicability, verifiedOn, sources, dependencies = [], usage = "calculation" }) => {
    entries.push({ id: definition.id, label, kind, target, applicability, verifiedOn, sources, dependencies, usage,
      dataSha256: await hash(definition) });
  };
  for (const rule of STAFF_MONTHLY_WAGE_RULES) {
    await add(rule, { label: "정기 월급 원천징수", kind: "monthly_wage_withholding", target: "resident_monthly_salary",
      applicability: period("withheldOn", rule.effectiveFrom, rule.effectiveUntil,
        rule.effectiveUntil === null ? "not_defined_in_bundled_rule" : "exclusive"),
      verifiedOn: STAFF_WITHHOLDING_VERIFIED_ON,
      sources: [{ purpose: "wageTaxTable", url: rule.source.url, originalSha256: rule.source.sha256,
        amendedOn: rule.source.amendedOn, verifiedOn: rule.source.verifiedOn }, ...sourceList(STAFF_WITHHOLDING_LEGAL_SOURCES)],
      dependencies: [{ id: grid.id, dataSha256: grid.dataSha256 }] });
  }
  await add(STAFF_PERSONAL_SERVICE_RULE, { label: "거주자 인적용역 원천징수", kind: "personal_service_withholding",
    target: "resident_personal_service", applicability: period("paidOn", STAFF_PERSONAL_SERVICE_RULE.effectiveFrom,
      STAFF_PERSONAL_SERVICE_RULE.effectiveUntil, "not_defined_in_bundled_rule"),
    verifiedOn: STAFF_PERSONAL_SERVICE_RULE.verifiedOn, sources: sourceList(STAFF_PERSONAL_SERVICE_RULE.sources) });
  const wageDependencies = entries.filter(entry => entry.kind === "monthly_wage_withholding")
    .map(({ id, dataSha256 }) => ({ id, dataSha256 }));
  for (const [name, rule] of Object.entries(STAFF_BONUS_WITHHOLDING_RULES)) {
    await add(rule, { label: name === "periodAverage" ? "일반 상여 원천징수" : "같은 기간 추가 상여 원천징수",
      kind: "bonus_withholding", target: "resident_regular_bonus",
      applicability: period("selected_wage_rule", null, null, "inherited_from_dependency"),
      verifiedOn: rule.verifiedOn, sources: sourceList(rule.sources), dependencies: wageDependencies });
  }
  await add(STAFF_BONUS_PERIOD_RULE, { label: "상여 지급대상기간 해석", kind: "bonus_period", target: "resident_regular_bonus",
    applicability: period("declared_bonus_period", null, null, "not_defined_in_bundled_rule"),
    verifiedOn: STAFF_BONUS_PERIOD_RULE.verifiedOn, sources: sourceList(STAFF_BONUS_PERIOD_RULE.sources) });
  const annual = STAFF_SOCIAL_INSURANCE_RULES;
  const annualHash = await hash(annual);
  const coverage = period("coverageMonth", annual.effectiveFromMonth, annual.effectiveThroughMonth, "inclusive");
  const insuranceRules = [
    [annual.pension, "국민연금", "pension", "calculation"],
    [annual.health, "건강보험", "health", "calculation"],
    [annual.longTermCare, "장기요양보험", "longTermCare", "calculation"],
    [annual.employment, "고용보험 월평균 보수 예상액", "employment", "monthly_average_notice_estimate"],
    [STAFF_EMPLOYMENT_RULES_R1, "고용보험 이전 판본·확인 가능한 계산", "employment", "historical_replay_and_current_fallback"],
    [STAFF_EMPLOYMENT_RULES_R3, "고용보험 지급 보수 예상액", "employment", "payment_remuneration_estimate"],
    [annual.industrialAccident, "일반 근로자의 산재보험 부담 주체", "industrialAccident", "employer_liability"],
  ];
  for (const [rule, label, target, usage] of insuranceRules) {
    await add(rule, { label, kind: "social_insurance", target, usage, applicability: copy(coverage),
      verifiedOn: annual.verifiedOn, sources: sourceList(rule.sources),
      dependencies: [{ id: annual.id, dataSha256: annualHash }] });
  }
  const content = { schema: STAFF_PAYROLL_BASIS_CATALOG_SCHEMA, purpose: "bundled_basis_inventory",
    hashScope: "exported_rule_data_only", verificationMeaning: "recorded_check_date_not_a_new_legal_review",
    resources: [grid, { id: annual.id, dataSha256: annualHash, kind: "annual_social_insurance_rules", applicability: copy(coverage) }], entries };
  return { ...content, catalogSha256: await hash(content) };
}
