export const CUSTOMER_IMPORT_MAX_BYTES = 2 * 1024 * 1024;
export const CUSTOMER_IMPORT_MAX_ROWS = 1000;

// Header-only template: no example row can accidentally become a real customer.
export const CUSTOMER_IMPORT_TEMPLATE_FILENAME = "바디컨디셔너-고객명단-빈양식.csv";
export const buildCustomerImportTemplate = () => "\uFEFF이름,생년월일,전화번호\r\n";

export async function decodeCustomerImportFile(file) {
  if (!file || file.size > CUSTOMER_IMPORT_MAX_BYTES) throw new Error("CSV 파일은 2MB 이하로 선택해주세요.");
  const bytes = await file.arrayBuffer();
  let text, encoding = "UTF-8";
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch {
    try { text = new TextDecoder("euc-kr", { fatal: true }).decode(bytes); encoding = "CP949"; }
    catch { throw new Error("파일의 문자 형식을 읽지 못했습니다. 엑셀에서 CSV UTF-8 형식으로 다시 저장해주세요."); }
  }
  return { text: text.replace(/^\uFEFF/, ""), encoding };
}

// CSV values are read as text only. Quotes, commas and line breaks never execute.
export function parseCustomerCsv(text) {
  const source = String(text ?? "").replace(/^\uFEFF/, "");
  const rows = [];
  let row = [], value = "", quoted = false, afterQuote = false;
  const finishCell = () => { row.push(value); value = ""; afterQuote = false; };
  const finishRow = () => {
    finishCell();
    if (row.some(cell => cell.trim())) rows.push(row);
    row = [];
    if (rows.length > CUSTOMER_IMPORT_MAX_ROWS + 1) throw new Error("한 번에 고객 1,000명까지 가져올 수 있습니다. 파일을 나누어주세요.");
  };
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (quoted) {
      if (ch === '"' && source[i + 1] === '"') { value += '"'; i += 1; }
      else if (ch === '"') { quoted = false; afterQuote = true; }
      else value += ch;
    } else if (ch === ",") finishCell();
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && source[i + 1] === "\n") i += 1; finishRow(); }
    else if (ch === '"' && !value && !afterQuote) quoted = true;
    else if (afterQuote || ch === '"') throw new Error("CSV 따옴표 형식을 확인해주세요. 엑셀에서 CSV로 다시 저장할 수 있습니다.");
    else value += ch;
  }
  if (quoted) throw new Error("CSV의 닫히지 않은 따옴표를 확인해주세요.");
  if (value || row.length || afterQuote) finishRow();
  if (rows.length < 2) throw new Error("첫 줄에 열 제목, 다음 줄부터 고객 정보를 넣어주세요.");
  const [headers, ...records] = rows;
  if (headers.length > 100 || records.some(record => record.length !== headers.length)) throw new Error("각 줄의 열 개수가 다릅니다. CSV 파일을 확인해주세요.");
  return { headers, records };
}

export function suggestCustomerImportMapping(headers) {
  const find = names => headers.findIndex(header => names.includes(header.trim().replace(/\s/g, "").toLowerCase()));
  return { name: find(["이름", "고객명", "성명", "name"]), birth: find(["생년월일", "생일", "birth", "birthday"]), phone: find(["전화번호", "휴대전화", "휴대폰", "연락처", "phone", "휴대폰번호"]) };
}

export const normalizeImportPhone = value => String(value ?? "").replace(/\D/g, "");

export function normalizeCustomerImportFields(fields, now = new Date()) {
  const rawName = String(fields.name ?? ""), name = rawName.trim();
  const rawBirth = String(fields.birth ?? "").trim(), phoneSource = String(fields.phone ?? ""), rawPhone = phoneSource.trim();
  const birthFormat = /^(?:\d{8}|\d{4}([./-])\d{2}\1\d{2})$/.test(rawBirth);
  const birthDigits = birthFormat ? rawBirth.replace(/[./-]/g, "") : "";
  const phoneFormat = /^[\d ()-]+$/.test(phoneSource);
  const phone = phoneFormat ? rawPhone.replace(/[ ()-]/g, "") : rawPhone;
  let error = "";
  const year = Number(birthDigits.slice(0, 4)), month = Number(birthDigits.slice(4, 6)), day = Number(birthDigits.slice(6, 8));
  const date = new Date(Date.UTC(year, month - 1, day));
  if (!name) error = "이름이 없습니다.";
  else if (name.length > 120 || /[\u0000-\u001f\u007f]/.test(rawName)) error = "이름은 120자 이하이며 줄바꿈·제어문자 없이 입력해주세요.";
  else if (!birthFormat) error = "생년월일은 YYYYMMDD 또는 YYYY-MM-DD·YYYY/MM/DD·YYYY.MM.DD 형식으로 입력해주세요.";
  else if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) error = "생년월일의 실제 날짜를 확인해주세요.";
  else if (date > new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()))) error = "미래의 생년월일은 등록할 수 없습니다. 실제 생년월일을 확인해주세요.";
  else if (!phoneFormat || !/^\d{10,11}$/.test(phone)) error = "전화번호는 숫자 10~11자리와 공백·괄호·하이픈만 사용해주세요. 국가번호는 자동 변환하지 않습니다.";
  return { name, birth: birthFormat ? `${birthDigits.slice(0, 4)}-${birthDigits.slice(4, 6)}-${birthDigits.slice(6)}` : rawBirth, phone, error };
}

async function requestIdFor(storeId, fields) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(["customer-import-v1", storeId, fields.name, fields.birth, fields.phone]))));
  digest[6] = (digest[6] & 15) | 64; digest[8] = (digest[8] & 63) | 128;
  const hex = [...digest.slice(0, 16)].map(value => value.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function hasExistingImportPhone(phone, storeId, customers) {
  return customers.some(customer => customer.storeId === storeId && normalizeImportPhone(customer.phoneNormalized || customer.phone) === phone);
}

export async function prepareCustomerImport({ parsed, mapping, storeId, customers = [], archivedCustomers = [] }) {
  const columns = [mapping.name, mapping.birth, mapping.phone];
  if (columns.some(index => !Number.isInteger(index) || index < 0 || index >= parsed.headers.length) || new Set(columns).size !== 3) throw new Error("이름·생년월일·전화번호에 서로 다른 열을 선택해주세요.");
  const fields = parsed.records.map(record => normalizeCustomerImportFields({ name: record[mapping.name], birth: record[mapping.birth], phone: record[mapping.phone] }));
  const counts = new Map();
  for (const field of fields) if (field.phone) counts.set(field.phone, (counts.get(field.phone) ?? 0) + 1);
  return Promise.all(fields.map(async (field, index) => {
    let issue = field.error, kind = issue ? "invalid" : "ready";
    if (!issue && counts.get(field.phone) > 1) { kind = "duplicate"; issue = "파일 안에 같은 연락처가 있습니다. 개별 등록에서 확인해주세요."; }
    if (!issue && hasExistingImportPhone(field.phone, storeId, [...customers, ...archivedCustomers])) { kind = "duplicate"; issue = "기존·보관 고객의 연락처와 같습니다. 개별 등록에서 확인해주세요."; }
    const { error: _error, ...input } = field;
    return { rowNumber: index + 2, ...input, requestId: await requestIdFor(storeId, field), kind, issue };
  }));
}
