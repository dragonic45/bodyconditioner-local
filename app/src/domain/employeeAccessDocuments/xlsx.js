import { XML, contentTypes, coreProperties, relationships, storedZip, textChunks, visualLines, xmlText } from "./package.js";

const S = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const excelText = value => xmlText(value.replace(/_x([0-9a-f]{4})_/gi, "_x005F_x$1_"));
const columnName = index => { let name = ""; for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + (n - 1) % 26) + name; return name; };

const styles = XML + `<styleSheet xmlns="${S}">`
  + '<fonts count="3"><font><sz val="11"/><color rgb="FF20344A"/><name val="맑은 고딕"/><family val="2"/></font><font><b/><sz val="18"/><color rgb="FF183653"/><name val="맑은 고딕"/><family val="2"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="맑은 고딕"/><family val="2"/></font></fonts>'
  + '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF244868"/><bgColor indexed="64"/></patternFill></fill></fills>'
  + '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left style="thin"><color rgb="FFD2DDE8"/></left><right style="thin"><color rgb="FFD2DDE8"/></right><top style="thin"><color rgb="FFD2DDE8"/></top><bottom style="thin"><color rgb="FFD2DDE8"/></bottom><diagonal/></border></borders>'
  + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
  + '<cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="49" fontId="2" fillId="2" borderId="1" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="49" fontId="0" fillId="0" borderId="1" xfId="0" applyAlignment="1" applyNumberFormat="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1" applyNumberFormat="1"><alignment vertical="top" wrapText="1"/></xf></cellXfs>'
  + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

function worksheet(name, widths) {
  const rows = [], merges = []; let frozen = 0;
  const totalWidth = widths.reduce((sum, value) => sum + value, 0);
  function row(values, style = 4, merged = false) {
    const index = rows.length + 1;
    if (index > 1048576) throw new Error("엑셀의 최대 행 수를 넘었습니다. 기간을 나누어 준비해주세요.");
    // Conservative height and bounded chunks avoid Excel's 409-point row cap.
    const lines = Math.max(1, ...values.map((value, col) => visualLines(value, (merged ? totalWidth : widths[col]) * 0.8 - 2)));
    const height = Math.min(409, Math.max(style === 1 ? 34 : 24, lines * (style === 1 ? 25 : 17) + 12));
    rows.push(`<row r="${index}" ht="${height}" customHeight="1">` + values.map((value, col) => `<c r="${columnName(col)}${index}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${excelText(value)}</t></is></c>`).join("") + "</row>");
    if (merged && widths.length > 1) merges.push(`A${index}:${columnName(widths.length - 1)}${index}`);
  }
  function text(value, style = 4) {
    for (const chunk of textChunks(value, totalWidth * (style === 1 ? 0.48 : 0.8) - 2, style === 1 ? 10 : 18)) row([chunk], style, true);
  }
  function table(columns, records) {
    text("긴 내용은 같은 자료 번호의 다음 행에 이어집니다. 이어진 셀을 순서대로 읽어주세요.");
    row(["자료 번호", ...columns], 2); frozen = rows.length;
    for (let index = 0; index < records.length; index++) {
      const parts = records[index].map((value, col) => textChunks(value, widths[col + 1] * 0.8 - 2));
      const count = Math.max(1, ...parts.map(chunks => chunks.length));
      for (let continuation = 0; continuation < count; continuation++) row([String(index + 1), ...parts.map(chunks => chunks[continuation] ?? "")], 3);
    }
  }
  function finish() {
    const last = rows.length;
    return { name, xml: XML + `<worksheet xmlns="${S}"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><dimension ref="A1:${columnName(widths.length - 1)}${last}"/><sheetViews><sheetView workbookViewId="0">`
      + (frozen ? `<pane ySplit="${frozen}" topLeftCell="A${frozen + 1}" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A${frozen + 1}" sqref="A${frozen + 1}"/>` : '<selection activeCell="A1" sqref="A1"/>')
      + '</sheetView></sheetViews><sheetFormatPr defaultRowHeight="24"/><cols>'
      + widths.map((width, col) => `<col min="${col + 1}" max="${col + 1}" width="${width}" customWidth="1"/>`).join("") + `</cols><sheetData>${rows.join("")}</sheetData>`
      + (merges.length ? `<mergeCells count="${merges.length}">${merges.map(ref => `<mergeCell ref="${ref}"/>`).join("")}</mergeCells>` : "")
      + '<pageMargins left="0.3" right="0.3" top="0.5" bottom="0.5" header="0.2" footer="0.2"/>'
      + `<pageSetup paperSize="9" orientation="${widths.length > 4 ? "landscape" : "portrait"}" fitToWidth="1" fitToHeight="0"/></worksheet>` };
  }
  return { row, text, table, finish };
}

export function employeeAccessXlsx(document, { overviewSheetName = "열람 안내", limitsHeading = "범위와 주의사항" } = {}) {
  const overview = worksheet(overviewSheetName, [74]);
  overview.text(document.title, 1);
  document.details.forEach(([label, value]) => overview.text(`${label}: ${value}`));
  overview.text(limitsHeading, 2);
  document.limits.forEach(line => overview.text(line));
  const sheets = [overview.finish()];
  for (const [index, section] of document.sections.entries()) {
    const title = section.title.replace(/[\[\]:*?/\\]/g, " ").replace(/^'+|'+$/g, "");
    const name = `${index + 1}. ${title}`.slice(0, 31).replace(/[\uD800-\uDBFF]$/u, "").replace(/'+$/g, "");
    const defaults = section.columns.length === 2 ? [28, 74]
      : section.columns.length === 3 ? [23, 34, 45]
      : section.columns.length === 4 ? [27, 35, 23, 29]
      : section.columns.map(() => 28);
    if (defaults.length + 1 > 16384) throw new Error("엑셀의 최대 열 수를 넘었습니다. 자료를 다시 준비해주세요.");
    const sheet = worksheet(name, section.columns.length ? [12, ...defaults] : [74]);
    sheet.text(section.title, 1);
    sheet.text(section.note);
    if (section.columns.length) sheet.table(section.columns, section.rows);
    if (section.emptyText) sheet.text(section.emptyText);
    sheets.push(sheet.finish());
  }
  return storedZip([
    ["[Content_Types].xml", contentTypes([
      ["xl/workbook.xml", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"],
      ["xl/styles.xml", "application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"],
      ["docProps/core.xml", "application/vnd.openxmlformats-package.core-properties+xml"],
      ...sheets.map((_, index) => [`xl/worksheets/sheet${index + 1}.xml`, "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"]),
    ])],
    ["_rels/.rels", relationships([["rId1", "officeDocument/2006/relationships/officeDocument", "xl/workbook.xml"], ["rId2", "package/2006/relationships/metadata/core-properties", "docProps/core.xml"]])],
    ["docProps/core.xml", coreProperties(document.title)],
    ["xl/workbook.xml", XML + `<workbook xmlns="${S}" xmlns:r="${R}"><bookViews><workbookView/></bookViews><sheets>`
      + sheets.map((sheet, index) => `<sheet name="${xmlText(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("") + "</sheets></workbook>"],
    ["xl/styles.xml", styles],
    ["xl/_rels/workbook.xml.rels", relationships([
      ...sheets.map((_, index) => [`rId${index + 1}`, "officeDocument/2006/relationships/worksheet", `worksheets/sheet${index + 1}.xml`]),
      [`rId${sheets.length + 1}`, "officeDocument/2006/relationships/styles", "styles.xml"],
    ])],
    ...sheets.map((sheet, index) => [`xl/worksheets/sheet${index + 1}.xml`, sheet.xml]),
  ]);
}
