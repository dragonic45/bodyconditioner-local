// Keep measurements inside the existing records map. Older clients preserve
// unknown record keys on an ordinary open/edit/save without a schema migration.
export const MEASUREMENT_VIEWS = { front: "체형 전면", back: "체형 후면", sides: "좌·우 측면", face: "얼굴 피부", tmj: "악관절" };
export const isMeasurement = (value) => value?.kind === "measurement" && value.schemaVersion === 1;
export const isMeasurementKey = (key) => /^measurement:[\w-]+$/.test(key);

export function measurementRows(records = {}) {
  return Object.entries(records).filter(([key, value]) => isMeasurementKey(key) && isMeasurement(value))
    .map(([id, value]) => ({ ...value, id, value: String(value.value ?? "") }));
}

export function applyMeasurementRows(records, rows) {
  const ids = new Set();
  const values = rows.map((row, index) => {
    const label = String(row.label ?? "").trim();
    const unit = String(row.unit ?? "").trim();
    const raw = String(row.value ?? "").trim();
    if (!isMeasurementKey(row.id) || ids.has(row.id)) throw new Error("측정 항목을 다시 열어주세요. 기존 기록은 유지됩니다.");
    ids.add(row.id);
    if (!MEASUREMENT_VIEWS[row.viewId]) throw new Error(`${index + 1}번째 측정 위치를 선택해주세요.`);
    if (!label || label.length > 60) throw new Error(`${index + 1}번째 항목명을 60자 이내로 입력해주세요.`);
    if (!raw || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw) || !Number.isFinite(Number(raw))) throw new Error(`${index + 1}번째 측정값을 숫자로 입력해주세요. 0도 입력할 수 있습니다.`);
    if (!unit || unit.length > 12) throw new Error(`${index + 1}번째 단위를 12자 이내로 입력해주세요.`);
    return [row.id, { schemaVersion: 1, kind: "measurement", viewId: row.viewId, label, value: Number(raw), unit }];
  });
  const next = Object.fromEntries(Object.entries(records ?? {}).filter(([key, value]) => !(isMeasurementKey(key) && isMeasurement(value))));
  return Object.assign(next, Object.fromEntries(values));
}

export function resetQuickRecordsForView(records, viewId, fields) {
  const keys = new Set(fields.map((field) => `${viewId}-${field}`));
  return Object.fromEntries(Object.entries(records).filter(([key]) => !keys.has(key)));
}

export function describeMeasurement(value) {
  return `${MEASUREMENT_VIEWS[value.viewId] ?? "측정"} · ${value.label}: ${value.value} ${value.unit}`;
}
