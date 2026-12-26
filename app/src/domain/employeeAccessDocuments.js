import { employeeAccessEmptyText, employeeDataAccessText } from "./employeeDataAccess.js";
import { documentText, utf8 } from "./employeeAccessDocuments/package.js";
import { employeeAccessDocx } from "./employeeAccessDocuments/docx.js";
import { employeeAccessHwpx } from "./employeeAccessDocuments/hwpx.js";
import { employeeAccessXlsx } from "./employeeAccessDocuments/xlsx.js";

export const EMPLOYEE_ACCESS_FORMATS = Object.freeze({
  txt: Object.freeze({ extension: "txt", mimeType: "text/plain;charset=utf-8", label: "텍스트" }),
  hwpx: Object.freeze({ extension: "hwpx", mimeType: "application/hwp+zip", label: "한글" }),
  docx: Object.freeze({ extension: "docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", label: "워드" }),
  xlsx: Object.freeze({ extension: "xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", label: "엑셀" }),
});

// This is a presentation projection, not an export of the source document object.
// Keep it aligned with employeeDataAccessText: IDs, source versions and central
// response bodies must never enter an Office part, property, preview or filename.
function visibleDocument(document, generatedAt) {
  const text = documentText;
  const sections = document.sections.map(part => {
    const collected = part.status !== "not_collected";
    const columns = collected ? part.columns.map(text) : [];
    const rows = collected ? part.rows.map(row => {
      if (row.length !== columns.length) throw new Error("열람 자료의 표 항목 수가 맞지 않습니다. 자료를 다시 준비해주세요.");
      return row.map(text);
    }) : [];
    return { title: text(part.title), note: text(part.note), columns, rows,
      emptyText: collected && !rows.length ? employeeAccessEmptyText(part) : "" };
  });
  const at = Number.isFinite(Date.parse(generatedAt))
    ? new Date(generatedAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" }) : "시각 미기록";
  return {
    title: "바디컨디셔너 · 직원자료 열람본",
    details: [
      ["대상", text(document.subject.name)],
      [document.centralBusinessReads ? "자료 조회 기간" : "실적·정산 기간", `${text(document.selection.fromMonth)} ~ ${text(document.selection.toMonth)}`],
      ["준비 시각", at],
    ],
    sections,
    limits: document.limits.map(text),
  };
}

export function employeeAccessDocumentFile(document, generatedAt, format = "txt") {
  if (typeof format !== "string" || !Object.hasOwn(EMPLOYEE_ACCESS_FORMATS, format)) {
    throw new Error("지원하지 않는 열람 파일 형식입니다.");
  }
  const metadata = EMPLOYEE_ACCESS_FORMATS[format];
  // Preserve the existing managed TXT contract byte for byte, including its BOM.
  if (format === "txt") return { format, extension: metadata.extension, mimeType: metadata.mimeType,
    bytes: utf8(`\uFEFF${employeeDataAccessText(document, generatedAt)}`) };
  const visible = visibleDocument(document, generatedAt);
  const bytes = format === "docx" ? employeeAccessDocx(visible)
    : format === "xlsx" ? employeeAccessXlsx(visible)
    : employeeAccessHwpx(visible, employeeDataAccessText(document, generatedAt));
  return { format, extension: metadata.extension, mimeType: metadata.mimeType, bytes };
}
