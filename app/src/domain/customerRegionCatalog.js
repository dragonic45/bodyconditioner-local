// Public reference data only. Selecting a region does not save a customer,
// authorize statistical use, or send anything to headquarters.
export const CUSTOMER_REGION_CATALOG_SCHEMA = "customer-region-catalog-v1";
export const CUSTOMER_REGION_CODE_SYSTEM = "kr-legal-dong";
export const CUSTOMER_REGION_SOURCE_URL = "https://www.code.go.kr/stdcode/regCodeL.do";

const fail = () => { throw Object.assign(new Error("지역 기준 자료를 확인해주세요."), { code: "CUSTOMER_REGION_CATALOG_INVALID" }); };
const codeValid = value => typeof value === "string" && /^[1-9]\d{9}$/.test(value);
const nameValid = value => typeof value === "string" && value.length > 0 && value.length <= 150
  && value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
const dayValid = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const levelOf = code => code.endsWith("00000000") ? "province"
  : code.endsWith("00000") ? "district" : code.endsWith("00") ? "locality" : "ri";
const sorted = values => Object.freeze([...values].sort((a, b) => a.name.localeCompare(b.name, "ko") || a.code.localeCompare(b.code)));

export function compileCustomerRegionCatalog(tsv, { retrievedOn, sourceTextSha256 } = {}) {
  if (typeof tsv !== "string" || tsv.length > 10000000 || !dayValid(retrievedOn)
    || typeof sourceTextSha256 !== "string" || !/^[a-f0-9]{64}$/.test(sourceTextSha256)) fail();
  const lines = tsv.replace(/^\uFEFF/u, "").split(/\r\n|\r|\n/u);
  while (lines.at(-1) === "") lines.pop();
  if (lines.shift() !== "법정동코드\t법정동명\t폐지여부" || !lines.length || lines.length > 100000) fail();
  const seen = new Set(), regions = [];
  for (const line of lines) {
    const fields = line.split("\t");
    const [code, sourceName, state] = fields;
    // The official export includes trailing spaces on several current names.
    // Normalize only surrounding ASCII spaces; keep the hash of the untouched source.
    const name = sourceName?.replace(/^ +| +$/gu, "");
    if (fields.length !== 3 || !codeValid(code) || !nameValid(name)
      || !["존재", "폐지"].includes(state) || seen.has(code)) fail();
    seen.add(code);
    // Ri and street/address details are outside the approved selection level.
    if (levelOf(code) !== "ri") regions.push([code, name, state === "존재" ? "active" : "retired"]);
  }
  regions.sort((a, b) => a[0].localeCompare(b[0]));
  const snapshot = { schema: CUSTOMER_REGION_CATALOG_SCHEMA, codeSystem: CUSTOMER_REGION_CODE_SYSTEM,
    version: `${CUSTOMER_REGION_CODE_SYSTEM}:${sourceTextSha256}`, retrievedOn,
    source: { url: CUSTOMER_REGION_SOURCE_URL, textSha256: sourceTextSha256, rows: lines.length }, regions };
  createCustomerRegionCatalog(snapshot);
  return snapshot;
}

export function createCustomerRegionCatalog(snapshot) {
  if (snapshot?.schema !== CUSTOMER_REGION_CATALOG_SCHEMA || snapshot.codeSystem !== CUSTOMER_REGION_CODE_SYSTEM
    || !dayValid(snapshot.retrievedOn) || snapshot.source?.url !== CUSTOMER_REGION_SOURCE_URL
    || typeof snapshot.source.textSha256 !== "string" || !/^[a-f0-9]{64}$/.test(snapshot.source.textSha256)
    || snapshot.version !== `${CUSTOMER_REGION_CODE_SYSTEM}:${snapshot.source.textSha256}`
    || !Number.isSafeInteger(snapshot.source.rows) || snapshot.source.rows > 100000
    || !Array.isArray(snapshot.regions) || !snapshot.regions.length || snapshot.regions.length > snapshot.source.rows) fail();
  const byCode = new Map(), provinceMap = new Map(), districtMap = new Map(), localityMap = new Map();
  for (const row of snapshot.regions) {
    if (!Array.isArray(row) || row.length !== 3) fail();
    const [code, fullName, state] = row, level = codeValid(code) ? levelOf(code) : null;
    if (!level || level === "ri" || !nameValid(fullName) || !["active", "retired"].includes(state) || byCode.has(code)) fail();
    byCode.set(code, Object.freeze({ code, fullName, state, level, name: fullName.split(" ").at(-1),
      provinceCode: code.slice(0, 2), districtCode: code.slice(0, 5) }));
  }
  for (const row of byCode.values()) {
    if (row.state !== "active" || row.level !== "locality") continue;
    const district = byCode.get(`${row.districtCode}00000`), provinceName = row.fullName.split(" ")[0];
    // Sejong has no separate 3600000000 parent. Province selector keys are
    // prefixes, not invented official region records; district keys follow the source.
    if (!district || district.state !== "active" || district.level !== "district"
      || district.fullName.split(" ")[0] !== provinceName || !row.fullName.startsWith(`${district.fullName} `)) fail();
    const province = provinceMap.get(row.provinceCode);
    if (province && province.name !== provinceName) fail();
    provinceMap.set(row.provinceCode, Object.freeze({ code: row.provinceCode, name: provinceName }));
    districtMap.set(row.districtCode, Object.freeze({ code: row.districtCode, provinceCode: row.provinceCode,
      name: district.fullName === provinceName ? provinceName : district.fullName.slice(provinceName.length + 1) }));
    if (!localityMap.has(row.districtCode)) localityMap.set(row.districtCode, []);
    localityMap.get(row.districtCode).push(row);
  }
  if (!provinceMap.size) fail();
  const provinces = sorted(provinceMap.values()), districts = new Map();
  for (const province of provinces) districts.set(province.code, sorted([...districtMap.values()].filter(row => row.provinceCode === province.code)));
  for (const [key, values] of localityMap) localityMap.set(key, sorted(values));
  const empty = Object.freeze([]), version = snapshot.version, retrievedOn = snapshot.retrievedOn;
  return Object.freeze({ version, retrievedOn, codeSystem: CUSTOMER_REGION_CODE_SYSTEM,
    selectableCount: [...localityMap.values()].reduce((count, rows) => count + rows.length, 0),
    provinces: () => provinces,
    districts: provinceCode => districts.get(provinceCode) ?? empty,
    localities: districtCode => localityMap.get(districtCode) ?? empty,
    lookup: code => byCode.get(code) ?? null,
    select(code) {
      const row = byCode.get(code);
      if (!row || row.state !== "active" || row.level !== "locality") {
        throw Object.assign(new Error("현재 목록에서 읍·면·동을 선택해주세요."), { code: "CUSTOMER_REGION_SELECTION_INVALID" });
      }
      return Object.freeze({ codeSystem: CUSTOMER_REGION_CODE_SYSTEM, code: row.code, fullName: row.fullName,
        catalogVersion: version, catalogRetrievedOn: retrievedOn });
    },
    selectionState(value) {
      if (value === null || value === undefined) return "empty";
      if (value.codeSystem !== CUSTOMER_REGION_CODE_SYSTEM || !codeValid(value.code) || !nameValid(value.fullName)
        || typeof value.catalogVersion !== "string" || !dayValid(value.catalogRetrievedOn)) return "unrecognized";
      const current = byCode.get(value.code);
      if (!current || current.level !== "locality") return "unrecognized";
      if (current.state === "retired") return "retired";
      if (current.fullName !== value.fullName || value.catalogVersion !== version || value.catalogRetrievedOn !== retrievedOn) return "older_snapshot";
      return "current";
    },
  });
}
