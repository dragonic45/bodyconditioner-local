// Versioned organization settings, not a store's current-period application or
// a device-slot grant. A missing value remains undecided, never unlimited/zero.
export const HQ_OPERATING_SETTINGS_SCHEMA = "BC-HQ-OPERATING-SETTINGS-1";
export const HQ_OPERATING_SETTINGS_ID = "operating-settings";
export const DEVICE_POLICY_SCHEMA = "BC-STORE-DEVICE-POLICY-1";
export const PAPER_POLICY_SCHEMA = "BC-CUSTOMER-PAPER-POLICY-2";
export const LEGACY_PAPER_POLICY_SCHEMA = "BC-CUSTOMER-PAPER-POLICY-1";
export const DEVICE_POLICY_TRIAL_ID = "trial30";
export const DEVICE_POLICY_PLAN_IDS = Object.freeze(["free", "light", "middle1", "middle2", "middle3", "hard"]);
export const DEVICE_POLICY_LIMIT_IDS = Object.freeze([DEVICE_POLICY_TRIAL_ID, ...DEVICE_POLICY_PLAN_IDS]);
export const PAPER_PREFILL_FIELDS = Object.freeze(["name", "birth", "phone"]);
export const PAPER_RETENTION_ANCHORS = Object.freeze({ related_use_end: "관련 이용 종료일", recorded_or_updated_at: "해당 항목 입력·수정일" });
const exact = (value, fields) => value && typeof value === "object" && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value)) && Object.keys(value).sort().join() === [...fields].sort().join();
const id = value => typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,159}$/.test(value);
const count = value => value === null || Number.isSafeInteger(value) && value >= 0;
const stamp = value => typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
export const operatingSettingsError = () => { throw Object.assign(new Error("HQ_OPERATING_SETTINGS_INVALID"), { code: "HQ_OPERATING_SETTINGS_INVALID" }); };
export const defaultPaperRetention = () => ({ occupation: { months: 36, startsFrom: "related_use_end" }, visitSource: { months: 12, startsFrom: "recorded_or_updated_at" } });
export function validateCustomerPaperPolicy(p) {
  const legacy = p?.schema === LEGACY_PAPER_POLICY_SCHEMA;
  if (!exact(p, ["schema", "mode", "prefillFields", "appliesFrom", ...(!legacy ? ["ancillaryRetention"] : [])])
    || ![PAPER_POLICY_SCHEMA, LEGACY_PAPER_POLICY_SCHEMA].includes(p.schema) || !["blank", "customer_basic"].includes(p.mode)
    || p.appliesFrom !== "next_preparation" || !Array.isArray(p.prefillFields) || p.prefillFields.length !== 3
    || p.prefillFields.some((field, i) => field !== PAPER_PREFILL_FIELDS[i])) operatingSettingsError();
  if (!legacy && (!exact(p.ancillaryRetention, ["occupation", "visitSource"]) || Object.values(p.ancillaryRetention).some(item =>
    !exact(item, ["months", "startsFrom"]) || !Number.isSafeInteger(item.months) || item.months < 1 || !Object.hasOwn(PAPER_RETENTION_ANCHORS, item.startsFrom)))) operatingSettingsError();
  return p;
}
// A preparation-time interpretation, never a rewrite of an old central record.
export function effectiveCustomerPaperPolicy(p = null) {
  if (p) validateCustomerPaperPolicy(p);
  return { schema: PAPER_POLICY_SCHEMA, mode: p?.mode ?? "blank", prefillFields: [...PAPER_PREFILL_FIELDS], appliesFrom: "next_preparation",
    ancillaryRetention: structuredClone(p?.ancillaryRetention ?? defaultPaperRetention()) };
}

// Only a proposed initial editor value. The server never creates this record
// on read/startup and the UI must distinguish it from an acknowledged save.
export function proposedOperatingSettings() {
  return { devicePolicy: { schema: DEVICE_POLICY_SCHEMA, counting: "concurrent", appliesFrom: "new_or_next_period",
    limits: DEVICE_POLICY_LIMIT_IDS.map(planId => ({ planId, pc: null, smart: null })) },
  paperPolicy: effectiveCustomerPaperPolicy() };
}

function validateDevicePolicy(value, { allowLegacy = false } = {}) {
  const ids = allowLegacy && Array.isArray(value?.limits) && value.limits.length === DEVICE_POLICY_PLAN_IDS.length ? DEVICE_POLICY_PLAN_IDS : DEVICE_POLICY_LIMIT_IDS;
  if (!exact(value, ["schema", "counting", "appliesFrom", "limits"])
    || value.schema !== DEVICE_POLICY_SCHEMA || value.counting !== "concurrent" || value.appliesFrom !== "new_or_next_period"
    || !Array.isArray(value.limits) || value.limits.length !== ids.length
    || value.limits.some((row, i) => !exact(row, ["planId", "pc", "smart"]) || row.planId !== ids[i] || !count(row.pc) || !count(row.smart))
    ) operatingSettingsError();
  return value;
}

// Preparation-time interpretation for editors and new period snapshots. It
// never rewrites old saved records that did not yet have the trial row.
export function effectiveDevicePolicy(policy = null) {
  if (policy) validateDevicePolicy(policy, { allowLegacy: true });
  const byId = new Map((policy?.limits ?? []).map(row => [row.planId, row]));
  return { schema: DEVICE_POLICY_SCHEMA, counting: "concurrent", appliesFrom: "new_or_next_period",
    limits: DEVICE_POLICY_LIMIT_IDS.map(planId => { const row = byId.get(planId); return { planId, pc: row?.pc ?? null, smart: row?.smart ?? null }; }) };
}

export function validateOperatingSettingsInput(value) {
  const d = value?.devicePolicy, p = value?.paperPolicy;
  if (!exact(value, ["devicePolicy", "paperPolicy"])) operatingSettingsError();
  validateDevicePolicy(d);
  validateCustomerPaperPolicy(p);
  return value;
}
export function validateOperatingSettingsRecord(value, organizationId) {
  if (!exact(value, ["schema", "id", "organizationId", "revision", "settings", "updatedAt", "updatedBy"])
    || value.schema !== HQ_OPERATING_SETTINGS_SCHEMA || value.id !== HQ_OPERATING_SETTINGS_ID
    || !id(organizationId) || value.organizationId !== organizationId || !id(value.updatedBy)
    || !Number.isSafeInteger(value.revision) || value.revision < 1 || !stamp(value.updatedAt)) operatingSettingsError();
  if (!exact(value.settings, ["devicePolicy", "paperPolicy"])) operatingSettingsError();
  validateDevicePolicy(value.settings?.devicePolicy, { allowLegacy: true }); validateCustomerPaperPolicy(value.settings?.paperPolicy); return value;
}
export function validateOperatingSettingsResult(value, organizationId) {
  if (!exact(value, ["settings", "directoryRevision"]) || !Number.isSafeInteger(value.directoryRevision) || value.directoryRevision < 1) operatingSettingsError();
  if (value.settings !== null) validateOperatingSettingsRecord(value.settings, organizationId);
  return value;
}
