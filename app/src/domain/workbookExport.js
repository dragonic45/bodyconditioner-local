import { XML, contentTypes, coreProperties, relationships, storedZip, xmlText, visualLines } from './employeeAccessDocuments/package.js';
import { shopDateKey } from '../shopDate.js';

const S = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
export const XLSX_MEDIA_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const text = value => {
  const result = String(value ?? '');
  if (result.length > 32767) throw new Error('한 셀의 내용이 Excel 한도를 넘습니다. 조회 범위를 나누어주세요.');
  return xmlText(result.replace(/_x([0-9a-f]{4})_/gi, '_x005F_x$1_'));
};
const column = index => { let result = ''; for (let n = index + 1; n; n = Math.floor((n - 1) / 26)) result = String.fromCharCode(65 + (n - 1) % 26) + result; return result; };
const numeric = value => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER;
function cell(value, ref, type = 'text', style = 0) {
  if (value === null || value === undefined || value === '') return `<c r="${ref}" s="${style}"/>`;
  if (type === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const date = new Date(`${value}T00:00:00Z`);
    if (Number.isFinite(+date) && date.toISOString().slice(0, 10) === value && value >= '1900-03-01')
      return `<c r="${ref}" s="5"><v>${+date / 86400000 + 25569}</v></c>`;
  }
  if (['number', 'money', 'percent'].includes(type) && numeric(value)) return `<c r="${ref}" s="${type === 'percent' ? 6 : Number.isInteger(value) ? 4 : 7}"><v>${value}</v></c>`;
  // All caller text is inlineStr, including =, +, -, @ and leading zero IDs.
  // Only this module emits formulas; no formula objects cross the API.
  return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${text(value)}</t></is></c>`;
}
const styles = XML + `<styleSheet xmlns="${S}"><numFmts count="4"><numFmt numFmtId="164" formatCode="#,##0;[Red]-#,##0"/><numFmt numFmtId="165" formatCode="yyyy-mm-dd"/><numFmt numFmtId="166" formatCode="0.0%"/><numFmt numFmtId="167" formatCode="#,##0.00;[Red]-#,##0.00"/></numFmts>`
  + '<fonts count="3"><font><sz val="11"/><name val="맑은 고딕"/></font><font><b/><sz val="18"/><name val="맑은 고딕"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="맑은 고딕"/></font></fonts>'
  + '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF244868"/><bgColor indexed="64"/></patternFill></fill></fills>'
  + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="8">'
  + [[49,0,0],[49,1,0],[49,2,2],[49,0,0],[164,0,0],[165,0,0],[166,0,0],[167,0,0]].map(([numFmtId,fontId,fillId]) => `<xf numFmtId="${numFmtId}" fontId="${fontId}" fillId="${fillId}" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>`).join('')
  + '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

function worksheet(sheet, scope, timestamp) {
  const columns = sheet.columns;
  if (!columns?.length || columns.length > 16384 || !Array.isArray(sheet.rows) || sheet.rows.length > 1048568 || sheet.rows.some(r => !Array.isArray(r) || r.length !== columns.length)) throw new Error('Excel 행·열 한도를 확인해주세요. 조회 범위를 나누어주세요.');
  const lastCol = column(columns.length - 1), end = Math.max(6, 6 + sheet.rows.length);
  const row = (values, index, header = false) => `<row r="${index}" ht="${Math.min(409,Math.max(32,...values.map((value,i) => visualLines(String(value ?? ''),Math.min(80,columns[i]?.width ?? 24)*0.8-2)*17+8)))}" customHeight="1">${values.map((value, i) => cell(value, `${column(i)}${index}`, header ? 'text' : columns[i]?.type, header ? 2 : 0)).join('')}</row>`;
  const merged = (value, index, style = 3) => `<row r="${index}" ht="${index === 1 ? 38 : 32}" customHeight="1">${cell(value, `A${index}`, 'text', style)}</row>`;
  const rows = [merged(sheet.title, 1, 1), merged(`조회 범위: ${scope}`, 2), merged(`추출 시각: ${timestamp} (한국 시간)`, 3), merged(sheet.note || '현재 화면의 조회 자료입니다. 빈칸은 미입력 또는 확인되지 않은 값입니다.', 4), row(columns.map(c => c.label), 6, true),
    ...sheet.rows.map((values, i) => row(values, i + 7))];
  const totals = columns.map((c, i) => {
    const values = sheet.rows.map(r => r[i]).filter(numeric);
    if (!c.total || !values.length) return i === 0 ? cell('필터 적용 합계', `A${end + 1}`) : '';
    const ref = `${column(i)}${end + 1}`, formula = `SUBTOTAL(109,${column(i)}7:${column(i)}${end})`, sum = values.reduce((a,b) => a + b, 0);
    if (!numeric(sum)) throw new Error('합계의 숫자 범위를 확인해주세요.');
    return `<c r="${ref}" s="4"><f>${formula}</f><v>${sum}</v></c>`;
  });
  if (columns.some(c => c.total) && sheet.rows.length) rows.push(`<row r="${end + 1}" ht="32" customHeight="1">${totals.join('')}</row>`);
  return XML + `<worksheet xmlns="${S}"><dimension ref="A1:${lastCol}${end + 1}"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="6" topLeftCell="A7" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A7" sqref="A7"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="24"/><cols>`
    + columns.map((c,i) => `<col min="${i+1}" max="${i+1}" width="${Math.max(10, Math.min(80, c.width ?? (c.type === 'money' ? 20 : 24)))}" customWidth="1"/>`).join('')
    + `</cols><sheetData>${rows.join('')}</sheetData><autoFilter ref="A6:${lastCol}${end}"/>`
    + (columns.length > 1 ? `<mergeCells count="4">${[1,2,3,4].map(i => `<mergeCell ref="A${i}:${lastCol}${i}"/>`).join('')}</mergeCells>` : '')
    + '<pageMargins left="0.3" right="0.3" top="0.5" bottom="0.5" header="0.2" footer="0.2"/><pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>';
}

export function createWorkbook({ title, scope, sheets, now = new Date(), notes = [] }) {
  if (!sheets?.length || sheets.length > 100) throw new Error('내려받을 표를 확인해주세요.');
  const date = new Date(now); if (!Number.isFinite(+date)) throw new Error('추출 시각을 확인해주세요.');
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone:'Asia/Seoul', hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23' }).formatToParts(date).map(p => [p.type,p.value]));
  const timestamp = `${shopDateKey(date)} ${parts.hour}:${parts.minute}:${parts.second}`;
  const all = [{ title: '내려받기 안내', columns: [{ label: '항목', width: 24 }, { label: '내용', width: 95 }], rows: [
    ['문서', title], ['조회 범위', scope], ['추출 시각', `${timestamp} (한국 시간)`], ['용도', 'Excel에서 보관·필터·분석하는 사본입니다. 프로그램으로 다시 가져오는 파일이 아닙니다.'],
    ['합계', '표 아래 SUBTOTAL은 Excel 자동필터에 따라 다시 계산됩니다. 빈칸은 계산에서 제외되므로 미확인 값이 있으면 전체 금액으로 확정하지 마세요. 원본 기록은 바뀌지 않습니다.'], ['미확인 값', '빈칸은 미입력·미확인 또는 해당 없음입니다. 0으로 바꾸지 않았습니다.'],
    ['자료 보관', '고객 정보가 포함될 수 있습니다. 필요한 사람에게만 공유하고 안전한 위치에 보관해주세요.'], ...notes.map(note => ['범위 안내', note])], note: '저장된 조회 결과의 사본 · 자동 필터와 틀 고정 포함' }, ...sheets];
  const names = all.map((s,i) => `${i ? `${i}. ` : ''}${s.title}`.replace(/[\[\]:*?/\\]/g, ' ').slice(0,31).replace(/[\uD800-\uDBFF]$/u,'').replace(/^'+|'+$/g,''));
  const entries = [
    ['[Content_Types].xml', contentTypes([['xl/workbook.xml','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml'],['xl/styles.xml','application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml'],['docProps/core.xml','application/vnd.openxmlformats-package.core-properties+xml'],...all.map((_,i) => [`xl/worksheets/sheet${i+1}.xml`,'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml'])])],
    ['_rels/.rels', relationships([['rId1','officeDocument/2006/relationships/officeDocument','xl/workbook.xml'],['rId2','package/2006/relationships/metadata/core-properties','docProps/core.xml']])], ['docProps/core.xml', coreProperties(title)],
    ['xl/workbook.xml', XML + `<workbook xmlns="${S}" xmlns:r="${R}"><bookViews><workbookView/></bookViews><sheets>${names.map((name,i) => `<sheet name="${xmlText(name)}" sheetId="${i+1}" r:id="rId${i+1}"/>`).join('')}</sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`],
    ['xl/_rels/workbook.xml.rels', relationships([...all.map((_,i) => [`rId${i+1}`,'officeDocument/2006/relationships/worksheet',`worksheets/sheet${i+1}.xml`]),[`rId${all.length+1}`,'officeDocument/2006/relationships/styles','styles.xml']])], ['xl/styles.xml',styles],
    ...all.map((sheet,i) => [`xl/worksheets/sheet${i+1}.xml`,worksheet(sheet,scope,timestamp)])];
  const bytes=storedZip(entries);
  if (bytes.length > 32*1024*1024) throw new Error('파일이 32MB를 넘습니다. 조회 기간이나 목록 범위를 나누어 내려받아주세요.');
  return { bytes, filename: `바디컨디셔너-${String(title).replace(/[\\/:*?"<>|\u0000-\u001f]/g,' ').slice(0,60)}-${shopDateKey(date)}.xlsx` };
}
