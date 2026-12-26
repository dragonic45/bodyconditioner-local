import { STAFF_PAY_STATEMENT_SCHEMA, staffPayStatementFail } from "./staffPayStatement.js";
import { STAFF_INSURANCE_DEDUCTION_LABELS, validateStaffInsuranceDeductions } from "./staffInsuranceDeductions.js";
import { EMPLOYEE_ACCESS_FORMATS } from "./employeeAccessDocuments.js";
import { employeeAccessDocx } from "./employeeAccessDocuments/docx.js";
import { employeeAccessHwpx } from "./employeeAccessDocuments/hwpx.js";
import { employeeAccessXlsx } from "./employeeAccessDocuments/xlsx.js";
import { documentText } from "./employeeAccessDocuments/package.js";

export const STAFF_PAY_STATEMENT_FORMATS = Object.freeze(Object.fromEntries(
  ["hwpx", "docx", "xlsx"].map(format => [format, EMPLOYEE_ACCESS_FORMATS[format]]),
));
const MAX_WON = 1_000_000_000_000;
const amountKeys = ["grossWon", "taxableAmountWon", "paidAmountWon", "nationalTaxWon", "localIncomeTaxWon"];
const metadata = Object.freeze({ overviewSheetName: "명세서 안내", limitsHeading: "확인 안내" });
const fail = (message, code = "PAY_STATEMENT_DOCUMENT_INVALID") => staffPayStatementFail(code, message);
const object = (value, required, optional = []) => value && typeof value === "object" && !Array.isArray(value)
  && required.every(key => Object.hasOwn(value, key))
  && Reflect.ownKeys(value).every(key => typeof key === "string" && [...required, ...optional].includes(key));
const money = value => Number.isSafeInteger(value) && value >= 0 && value <= MAX_WON;
const sum = values => values.reduce((total, value) => total + BigInt(value), 0n);
const won = value => `${value.toLocaleString("ko-KR")}원`;
const date = value => typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value) && value >= "1900-01-01"
  && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

function text(value) {
  if (typeof value !== "string" || !value.trim() || value.length > 160 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value))
    fail("명세서에 표시할 이름·항목·계산 설명을 확인해주세요.");
  try { return documentText(value); }
  catch { fail("명세서의 표시 문구에 문서로 표현할 수 없는 문자가 있습니다."); }
}

function named(value, optional) {
  if (!object(value, ["name"], [optional])) fail("명세서의 지급자와 대상 표시 정보를 확인해주세요.");
  const result = { name: text(value.name) };
  if (Object.hasOwn(value, optional)) result[optional] = text(value[optional]);
  return result;
}

function calculation(value, amountWon) {
  if (value?.method === "fixed" && object(value, ["method"])) return "정액 지급";
  if (value?.method === "specified" && object(value, ["method", "description"])) return text(value.description);
  if (!object(value, ["method", "unit", "numerator", "denominator", "unitAmountWon", "rounding"]) || value.method !== "quantity"
    || !["days", "hours", "items"].includes(value.unit) || !Number.isSafeInteger(value.numerator) || value.numerator < 0 || value.numerator > 1_000_000
    || !Number.isSafeInteger(value.denominator) || value.denominator < 1 || value.denominator > 1_000_000 || !money(value.unitAmountWon)
    || !["exact_won", "floor_won"].includes(value.rounding)) fail("지급 항목의 실제 계산방법이 빠졌거나 올바르지 않습니다.");
  const numerator = BigInt(value.numerator) * BigInt(value.unitAmountWon), denominator = BigInt(value.denominator);
  if (numerator / denominator !== BigInt(amountWon) || value.rounding === "exact_won" && numerator % denominator !== 0n)
    fail("명세서의 계산방법과 실제 지급 항목 금액이 다릅니다.", "PAY_STATEMENT_DOCUMENT_AMOUNT_INVALID");
  const quantity = value.denominator === 1 ? value.numerator.toLocaleString("ko-KR") : `${value.numerator}/${value.denominator}`;
  const unit = { days: "일", hours: "시간", items: "건" }[value.unit];
  return `${quantity}${unit} × ${won(value.unitAmountWon)}\n${value.rounding === "floor_won" ? "원 미만 버림" : "원 단위 정확 계산"}`;
}

// Revalidate the display contract; ready is not authority or proof of a current
// database record. The storage boundary must assert freshness around this call.
function visibleDocument(prepared) {
  if (prepared?.schema !== STAFF_PAY_STATEMENT_SCHEMA || prepared.status !== "ready"
    || !Array.isArray(prepared.missingFacts) || prepared.missingFacts.length)
    fail("빠진 명세서 사실을 확인한 뒤 자료를 다시 준비해주세요.", "PAY_STATEMENT_DOCUMENT_NOT_READY");
  const display = prepared.display, actual = prepared.actual;
  if (!object(display, ["issuer", "recipient", "relationship", "paidOn", "amounts", "earningsItems", "deductionItems"])
    || !["employee", "independent_contractor"].includes(display.relationship) || !date(display.paidOn))
    fail("명세서의 표시 범위·자료 성격·실제 지급일을 확인해주세요.");
  const issuer = named(display.issuer, "registrationNumber"), recipient = named(display.recipient, "employeeNumber"), amounts = display.amounts;
  if (!object(amounts, [...amountKeys, "deductionTotalWon"]) || ![...amountKeys, "deductionTotalWon"].every(key => money(amounts[key]))
    || amounts.taxableAmountWon > amounts.grossWon || amounts.paidAmountWon > amounts.grossWon
    || amounts.grossWon - amounts.paidAmountWon !== amounts.deductionTotalWon)
    fail("명세서의 지급 총액·공제 합계·실수령액이 맞지 않습니다.", "PAY_STATEMENT_DOCUMENT_AMOUNT_INVALID");
  if (!actual || actual.paidOn !== display.paidOn || !object(actual.amounts, amountKeys)
    || !amountKeys.every(key => actual.amounts[key] === amounts[key]))
    fail("표시 자료와 기록된 실제 지급 사실이 다릅니다. 다시 준비해주세요.", "PAY_STATEMENT_DOCUMENT_SOURCE_MISMATCH");
  let actualBreakdown;
  try { actualBreakdown = validateStaffInsuranceDeductions(actual.deductionBreakdown, actual.amounts); }
  catch { fail("기록된 실제 공제 세부를 확인해주세요. 미확인 내역은 0원으로 출력하지 않습니다."); }
  if (!Array.isArray(display.earningsItems) || display.earningsItems.length > 50 || !Array.isArray(display.deductionItems))
    fail("명시한 실제 지급 항목과 공제 세부가 필요합니다.");
  const earnings = Array.from(display.earningsItems, item => {
    if (!object(item, ["label", "amountWon", "calculation"]) || !money(item.amountWon)) fail("실제 지급 항목의 이름·금액·계산방법을 확인해주세요.");
    return { label: text(item.label), amountWon: item.amountWon, method: calculation(item.calculation, item.amountWon) };
  });
  const insurance = [], others = [], taxes = new Map();
  const deductions = Array.from(display.deductionItems, item => {
    const isInsurance = item?.kind === "social_insurance";
    if (!object(item, ["kind", "label", "amountWon", ...(isInsurance ? ["insurance", "coverageMonth"] : [])]) || !money(item.amountWon))
      fail("실제 공제 항목의 표시와 금액을 확인해주세요.");
    const label = text(item.label);
    if (isInsurance) {
      if (typeof item.insurance !== "string" || !Object.hasOwn(STAFF_INSURANCE_DEDUCTION_LABELS, item.insurance)
        || typeof item.coverageMonth !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(item.coverageMonth) || item.coverageMonth.startsWith("0000")
        || label !== STAFF_INSURANCE_DEDUCTION_LABELS[item.insurance])
        fail("보험 공제 종류와 표시 이름이 다릅니다.");
      insurance.push({ insurance: item.insurance, coverageMonth: item.coverageMonth, amountWon: item.amountWon });
    } else if (item.kind === "other") others.push(item.amountWon);
    else if (["income_tax", "local_income_tax"].includes(item.kind)) {
      if (taxes.has(item.kind) || label !== (item.kind === "income_tax" ? "소득세" : "개인지방소득세")) fail("세금 공제 항목이 중복되거나 표시가 다릅니다.");
      taxes.set(item.kind, item.amountWon);
    } else fail("확인되지 않은 공제 항목 종류입니다.");
    return { label, amountWon: item.amountWon, coverageMonth: isInsurance ? item.coverageMonth : "해당 없음" };
  });
  const actualInsurance = new Map(actualBreakdown.insuranceItems.map(item => [`${item.insurance}:${item.coverageMonth}`, item.amountWon]));
  const insuranceKeys = insurance.map(item => `${item.insurance}:${item.coverageMonth}`);
  if (new Set(insuranceKeys).size !== insurance.length || insurance.length !== actualInsurance.size
    || insurance.some((item, index) => actualInsurance.get(insuranceKeys[index]) !== item.amountWon)
    || sum(others) !== BigInt(actualBreakdown.otherDeductionWon)
    || taxes.get("income_tax") !== amounts.nationalTaxWon || taxes.get("local_income_tax") !== amounts.localIncomeTaxWon)
    fail("명세서의 공제 세부와 실제 기록된 세금·보험·기타 공제가 다릅니다.", "PAY_STATEMENT_DOCUMENT_SOURCE_MISMATCH");
  if (sum(earnings.map(item => item.amountWon)) !== BigInt(amounts.grossWon)
    || sum(deductions.map(item => item.amountWon)) !== BigInt(amounts.deductionTotalWon))
    fail("명세서의 항목 합계와 실제 지급·공제 합계가 다릅니다.", "PAY_STATEMENT_DOCUMENT_AMOUNT_INVALID");
  const employee = display.relationship === "employee";
  return {
    title: employee ? "급여명세서" : "보수 지급내역서", paidOn: display.paidOn,
    details: [["지급자", issuer.name], ...(issuer.registrationNumber ? [["사업장 번호", issuer.registrationNumber]] : []),
      [employee ? "직원" : "수령자", recipient.name], ...(recipient.employeeNumber ? [["표시 번호", recipient.employeeNumber]] : []), ["실제 지급일", display.paidOn]],
    sections: [
      { title: "지급 요약", note: "과세대상 금액은 지급 총액에 포함된 금액으로, 별도로 더하지 않습니다.", columns: ["구분", "금액"],
        rows: [["지급 총액", won(amounts.grossWon)], ["과세대상 금액", won(amounts.taxableAmountWon)], ["공제 합계", won(amounts.deductionTotalWon)], ["실수령액", won(amounts.paidAmountWon)]] },
      { title: "지급 항목과 계산방법", note: "기록된 실제 지급 한 건에 대해 명시한 항목과 계산방법입니다.", columns: ["지급 항목", "금액", "계산방법"],
        rows: earnings.map(item => [item.label, won(item.amountWon), item.method]), emptyText: earnings.length ? "" : "기록된 실제 지급 총액은 0원이며, 명시한 지급 항목이 없습니다." },
      { title: "실제 공제 세부", note: "해당 지급 기록에 명시된 공제 항목입니다.", columns: ["공제 항목", "금액", "보험 적용 월"],
        rows: deductions.map(item => [item.label, won(item.amountWon), item.coverageMonth]) },
    ],
    limits: ["기록된 공제 내역이며 세금·보험료의 납부 완료를 증명하지 않습니다.", "파일 생성과 수령자에게 실제로 전달한 사실은 별개입니다."],
  };
}

function previewText(document) {
  const lines = [document.title, ...document.details.map(([label, value]) => `${label}: ${value}`), ""];
  for (const section of document.sections) lines.push(section.title, section.note, section.columns.join(" | "),
    ...section.rows.map(row => row.join(" | ")), ...(section.emptyText ? [section.emptyText] : []), "");
  return [...lines, metadata.limitsHeading, ...document.limits].join("\r\n");
}

// Memory bytes only: this function does not read/write a database, issue a
// document, save a managed copy, or record actual delivery.
export function staffPayStatementDocumentFile(prepared, format = "docx") {
  if (typeof format !== "string" || !Object.hasOwn(STAFF_PAY_STATEMENT_FORMATS, format))
    fail("지원하지 않는 명세서 파일 형식입니다.", "PAY_STATEMENT_DOCUMENT_FORMAT_INVALID");
  const document = visibleDocument(prepared), { extension, mimeType } = STAFF_PAY_STATEMENT_FORMATS[format];
  const bytes = format === "hwpx" ? employeeAccessHwpx(document, previewText(document), metadata)
    : format === "docx" ? employeeAccessDocx(document, metadata) : employeeAccessXlsx(document, metadata);
  return { format, extension, mimeType, filename: `${document.title}-${document.paidOn}.${extension}`, bytes };
}
