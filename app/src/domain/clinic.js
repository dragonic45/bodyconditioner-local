import { isMasterStoreActor } from "./masterStoreAccess.js";
import { customers as demoCustomers, initialPrograms } from "../data.js";
import {
  DEFAULT_BENEFIT_SETTINGS,
  DEFAULT_RETURN_CYCLE_SETTINGS,
} from "./returnCyclesBenefits.js";
import { isPairedLocalActor } from "./offlineAuthorization.js";
import { normalizeVoiceSummaryRefs } from "./voiceRecording.js";
import { DEFAULT_STORE_ID } from "./storeIdentity.js";
import { shopDateKey } from "../shopDate.js";
export { DEFAULT_STORE_ID } from "./storeIdentity.js";

export const CLINIC_DB_NAME = "body-conditioner-clinic";
export const PAIRED_CLINIC_DB_NAME = "body-conditioner-clinic-demo-paired-v1";
export const CLOUD_SYNTHETIC_CLINIC_DB_NAME = "body-conditioner-clinic-demo-cloud-v1";
export { CLINIC_DB_VERSION } from "./clinicDbVersion.js";
export const DEVICE_ID_KEY = "body-conditioner.deviceId";
export const SYNTHETIC_CUSTOMER_ID_PREFIX = "BC-SYNTH-";

export const STORE_NAMES = {
  cashLedgerEntries: "cashLedgerEntries",
  customerSettlementEntries: "customerSettlementEntries",
  businessOperations: "businessOperations",
  appointmentTransactions: "appointmentTransactions",
  appointmentReplicaState: "appointmentReplicaState",
  programBundles: "programBundles",
  bundlePurchases: "bundlePurchases",
  bundleEvents: "bundleEvents",
  localAppointments: "localAppointments",
  localAppointmentSettings: "localAppointmentSettings",
  localAppointmentEvents: "localAppointmentEvents",
  customers: "customers",
  visits: "visits",
  intakes: "intakes",
  chartSessions: "chartSessions",
  careRecords: "careRecords",
  careEpisodes: "careEpisodes",
  careEpisodeEvents: "careEpisodeEvents",
  returnCheckIns: "returnCheckIns",
  benefitAccounts: "benefitAccounts",
  benefitLedgerEntries: "benefitLedgerEntries",
  benefitTransactions: "benefitTransactions",
  benefitBaselineReviews: "benefitBaselineReviews",
  benefitSyncReceipts: "benefitSyncReceipts",
  benefitSyncHeads: "benefitSyncHeads",
  benefitSyncEvents: "benefitSyncEvents",
  benefitSyncState: "benefitSyncState",
  sharedNotes: "sharedNotes",
  sharedNoteEvents: "sharedNoteEvents",
  marketInsightPackages: "marketInsightPackages",
  marketInsightAlerts: "marketInsightAlerts",
  marketInsightAlertStates: "marketInsightAlertStates",
  marketInsightAlertVersions: "marketInsightAlertVersions",
  marketInsightReportLinks: "marketInsightReportLinks",
  marketInsightAudits: "marketInsightAudits",
  marketInsightRuntime: "marketInsightRuntime",
  salesProposals: "salesProposals",
  salesLedgerEntries: "salesLedgerEntries",
  staffMembers: "staffMembers",
  staffCredentials: "staffCredentials",
  staffAuthAudits: "staffAuthAudits",
  programs: "programs",
  customerWorkspaces: "customerWorkspaces",
  customerDataRequests: "customerDataRequests",
  settings: "settings",
  syncOutbox: "syncOutbox",
  syncMeta: "syncMeta",
  syncOperations: "syncOperations",
  syncState: "syncState",
  syncConflicts: "syncConflicts",
  syncMigrationState: "syncMigrationState",
};

export function createUuidV4(cryptoImpl = globalThis.crypto) {
  if (typeof cryptoImpl?.randomUUID === "function") return cryptoImpl.randomUUID();
  if (typeof cryptoImpl?.getRandomValues === "function") {
    const bytes = cryptoImpl.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  const random = Math.random().toString(36).slice(2, 10);
  return `00000000-0000-4000-8000-${String(Date.now()).slice(-8).padStart(8, "0")}${random.slice(0, 4)}`;
}

export function makeSyntheticCustomerId(cryptoImpl = globalThis.crypto) {
  return `${SYNTHETIC_CUSTOMER_ID_PREFIX}${createUuidV4(cryptoImpl)}`;
}

export function isSyntheticSyncCustomerId(value) {
  return String(value ?? "").startsWith(SYNTHETIC_CUSTOMER_ID_PREFIX);
}

export const defaultSettings = {
  id: "clinic-settings",
  chartLayout: "detail",
  historyLayout: "split",
  consultationMode: "assisted",
  proposalDisplay: "dry-comparison",
  voiceCapture: {
    enabled: true,
    chunkMinutes: 5,
    sttMode: "background",
  },
  returnCycles: { ...DEFAULT_RETURN_CYCLE_SETTINGS },
  benefits: { ...DEFAULT_BENEFIT_SETTINGS },
  salesAnalytics: {
    reRegistrationWindowDays: 90,
    minimumSampleSize: 10,
  },
  security: {
    pinMaxAttempts: 5,
    pinLockSeconds: 30,
    idleLockMinutes: 10,
    centralSessionHours: 8,
  },
  care: {
    multiTherapistCareEnabled: false,
  },
  updatedAt: null,
  revision: 0,
  deletedAt: null,
};

export function mergeSettingsDefaults(settings = {}) {
  return {
    ...defaultSettings,
    ...settings,
    voiceCapture: { ...defaultSettings.voiceCapture, ...(settings.voiceCapture ?? {}) },
    returnCycles: { ...defaultSettings.returnCycles, ...(settings.returnCycles ?? {}) },
    benefits: { ...defaultSettings.benefits, ...(settings.benefits ?? {}) },
    salesAnalytics: { ...defaultSettings.salesAnalytics, ...(settings.salesAnalytics ?? {}) },
    security: { ...defaultSettings.security, ...(settings.security ?? {}) },
    care: { ...defaultSettings.care, ...(settings.care ?? {}) },
  };
}

const concernLabels = {
  face: "얼굴 균형",
  tmj: "악관절",
  neck: "목·어깨",
  back: "등·허리",
  pelvis: "골반·하체",
  skin: "피부 고민",
  other: "기타·복합 고민",
};

export function normalizePhone(value = "") {
  return String(value).replace(/\D/g, "");
}

export function formatPhone(value = "") {
  const digits = normalizePhone(value);
  if (digits.length === 11) return `${digits.slice(0, 3)}-${digits.slice(3, 7)}-${digits.slice(7)}`;
  if (digits.length === 10) return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
  return value || digits;
}

export function formatBirth(value = "") {
  const digits = String(value).replace(/\D/g, "").slice(0, 8);
  if (digits.length !== 8) return value;
  return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
}

export function calculateAge(birth = "", now = new Date()) {
  const digits = String(birth).replace(/\D/g, "");
  if (digits.length !== 8) return null;
  const year = Number(digits.slice(0, 4));
  const month = Number(digits.slice(4, 6));
  const day = Number(digits.slice(6, 8));
  if (!year || !month || !day) return null;
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() + 1 !== month || parsed.getUTCDate() !== day) return null;
  const today = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  if (parsed > today) return null;
  let age = now.getFullYear() - year;
  const passedBirthday = now.getMonth() + 1 > month || (now.getMonth() + 1 === month && now.getDate() >= day);
  if (!passedBirthday) age -= 1;
  return Math.max(0, age);
}

export function makeEntityId(prefix, now = new Date()) {
  const date = now.toISOString().slice(2, 10).replaceAll("-", "");
  const random = Math.random().toString(36).slice(2, 8).toUpperCase();
  return `${prefix}-${date}-${random}`;
}

export function createDeviceId(storage = globalThis.localStorage) {
  const existing = storage?.getItem?.(DEVICE_ID_KEY);
  if (existing) return existing;
  const generated = globalThis.crypto?.randomUUID?.() ?? `device-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  storage?.setItem?.(DEVICE_ID_KEY, generated);
  return generated;
}

export function withMeta(record, { now = new Date(), deviceId, revision, deletedAt = null } = {}) {
  const iso = typeof now === "string" ? now : now.toISOString();
  return {
    ...record,
    storeId: record.storeId ?? DEFAULT_STORE_ID,
    createdAt: record.createdAt ?? iso,
    updatedAt: iso,
    revision: revision ?? (Number(record.revision) || 0) + 1,
    deletedAt,
    deviceId: deviceId ?? record.deviceId ?? null,
  };
}

export function makeSyncOutboxId(storeName, recordId) {
  return `sync:${storeName}:${recordId}`;
}

export function makeCustomerPhoneMetaId(phone) {
  return `customer-phone:${normalizePhone(phone)}`;
}

export function buildInitialClinicData({ now = new Date(), deviceId = "seed" } = {}) {
  const iso = typeof now === "string" ? now : now.toISOString();
  const customers = demoCustomers.map((customer) => withMeta({
    ...customer,
    storeId: customer.storeId ?? DEFAULT_STORE_ID,
    phoneNormalized: normalizePhone(customer.phone),
    source: "seed",
  }, { now: iso, deviceId, revision: 1 }));
  const programs = initialPrograms.map((program) => withMeta({
    ...program,
    id: String(program.id),
    storeId: program.storeId ?? DEFAULT_STORE_ID,
    source: "seed",
  }, { now: iso, deviceId, revision: 1 }));
  const settings = withMeta({ ...defaultSettings, storeId: DEFAULT_STORE_ID }, { now: iso, deviceId, revision: 1 });

  return { customers, programs, settings };
}

export function customerFromBasic(form, { actor, now = new Date(), deviceId } = {}) {
  const imported = form.dataOrigin === "customer-import";
  const synthetic = !imported && ((actor?.authenticated === true && actor.authorizationSource === "paired-native-pin" && Boolean(actor.authGrantId)) || isMasterStoreActor(actor) || isPairedLocalActor(actor));
  return withMeta({
    id: synthetic ? makeSyntheticCustomerId() : makeEntityId("BC", new Date(now)),
    storeId: actor.storeId,
    name: form.name.trim(),
    birth: formatBirth(form.birth),
    phone: formatPhone(form.phone),
    phoneNormalized: normalizePhone(form.phone),
    createdByStaffId: actor.id,
    source: imported ? "customer-import" : "basic-registration",
    ...(synthetic ? { synthetic: true, syncScope: STORE_NAMES.customerWorkspaces } : {}),
  }, { now, deviceId, revision: 1 });
}

export function customerFromIntake(form, { existingCustomer, now = new Date(), deviceId, storeId = DEFAULT_STORE_ID, syncNewDemoCustomer = false } = {}) {
  const iso = typeof now === "string" ? now : now.toISOString();
  const birth = normalizePhone(form.birth);
  const concerns = (form.concerns ?? []).map((id) => concernLabels[id] ?? id);
  const concernMemo = [
    concerns.join(" · "),
    form.goals?.length ? `목표: ${form.goals.join(" · ")}` : "",
    form.sectionNotes?.concern,
  ].filter(Boolean).join(" / ");
  const id = existingCustomer?.id ?? (syncNewDemoCustomer ? makeSyntheticCustomerId() : makeEntityId("BC", new Date(iso)));
  const isReturn = Boolean(existingCustomer);
  // An unanswered intake field is not an instruction to erase a known profile.
  const profileAnswer = field => typeof form[field] === "string" && form[field].trim()
    ? form[field] : existingCustomer?.[field] ?? "";

  return withMeta({
    ...existingCustomer,
    id,
    ...(!existingCustomer && syncNewDemoCustomer ? {
      synthetic: true,
      syncScope: STORE_NAMES.customerWorkspaces,
      source: "paired-demo-intake",
    } : {}),
    storeId: existingCustomer?.storeId ?? storeId,
    name: form.name.trim(),
    phone: formatPhone(form.phone),
    phoneNormalized: normalizePhone(form.phone),
    birth: formatBirth(birth),
    age: calculateAge(birth, new Date(iso)),
    gender: profileAnswer("gender"),
    job: profileAnswer("job"),
    referral: profileAnswer("referral"),
    visit: isReturn ? "재방문" : "첫 방문",
    lastVisit: shopDateKey(iso),
    concern: concernMemo || "상담 중 확인",
    status: "상담 대기",
  }, { now: iso, deviceId, revision: (Number(existingCustomer?.revision) || 0) + 1 });
}

export function makeVisitFromIntake(customer, form, { now = new Date(), deviceId, actor = null, storeId = DEFAULT_STORE_ID } = {}) {
  const iso = typeof now === "string" ? now : now.toISOString();
  const responsibleStaffId = String(actor?.id ?? form.responsibleStaffId ?? "").trim() || null;
  return withMeta({
    id: makeEntityId("VISIT", new Date(iso)),
    storeId: customer.storeId ?? actor?.storeId ?? storeId,
    customerId: customer.id,
    date: shopDateKey(iso),
    round: customer.visit === "첫 방문" ? "첫 방문" : "재방문",
    status: "intake-complete",
    goals: form.goals ?? [],
    concerns: form.concerns ?? [],
    memo: form.specialNote ?? "",
    responsibleStaffId,
  }, { now: iso, deviceId, revision: 1 });
}

export function makeIntakeRecord(customer, visit, form, { now = new Date(), deviceId, actor = null, storeId = DEFAULT_STORE_ID } = {}) {
  const iso = typeof now === "string" ? now : now.toISOString();
  return withMeta({
    id: makeEntityId("INTAKE", new Date(iso)),
    storeId: visit.storeId ?? customer.storeId ?? actor?.storeId ?? storeId,
    customerId: customer.id,
    visitId: visit.id,
    createdByStaffId: actor?.id ?? visit.responsibleStaffId ?? null,
    language: form.language ?? "ko",
    form: {
      ...form,
      phone: normalizePhone(form.phone),
      birth: normalizePhone(form.birth),
      ...(form.consultationSnapshot ? { consultationSnapshot: structuredClone(form.consultationSnapshot) } : {}),
      ...(form.customAnswers ? { customAnswers: structuredClone(form.customAnswers) } : {}),
    },
  }, { now: iso, deviceId, revision: 1 });
}

export function createIntakeBundle(customers, form, options = {}) {
  const phoneNormalized = normalizePhone(form.phone);
  const storeId = options.actor?.storeId ?? options.storeId ?? DEFAULT_STORE_ID;
  const scoped = customers.filter(customer => !customer.deletedAt && (customer.storeId ?? DEFAULT_STORE_ID) === storeId);
  const existingCustomer = options.customerId ? scoped.find(customer => customer.id === options.customerId) : null;
  if (!options.customerId && scoped.some(customer => normalizePhone(customer.phoneNormalized || customer.phone) === phoneNormalized)) {
    throw Object.assign(new Error("같은 연락처의 고객이 있습니다. 이름과 생년월일을 확인해 고객을 직접 선택해주세요. 작성 내용은 유지됩니다."), { code: "CUSTOMER_SELECTION_REQUIRED" });
  }
  if (options.customerId && !existingCustomer) throw new Error("선택한 고객을 찾지 못했습니다. 작성 내용은 유지됩니다.");
  // The installed client is a separate demo profile. New demo intake follows the
  // normal consultation flow; existing customers still require explicit enrolment.
  const syncNewDemoCustomer = (options.actor?.authenticated === true
    && options.actor.authorizationSource === "paired-native-pin"
    && Boolean(options.actor.authGrantId)) || isMasterStoreActor(options.actor) || isPairedLocalActor(options.actor);
  const customer = customerFromIntake(form, { ...options, existingCustomer, syncNewDemoCustomer });
  const visit = makeVisitFromIntake(customer, form, options);
  if (options.appointmentLink) visit.appointmentLink = structuredClone(options.appointmentLink);
  const intake = makeIntakeRecord(customer, visit, form, options);
  const nextCustomers = existingCustomer
    ? customers.map((item) => item.id === customer.id ? customer : item)
    : [customer, ...customers];

  return { customer, visit, intake, nextCustomers, merged: Boolean(existingCustomer) };
}

export function saveProgramDraft(programs, draft, { now = new Date(), deviceId } = {}) {
  const id = String(draft.id ?? makeEntityId("PGM", typeof now === "string" ? new Date(now) : now));
  const existing = programs.find((program) => String(program.id) === id);
  const program = withMeta({
    ...existing,
    ...draft,
    id,
    storeId: draft.storeId ?? existing?.storeId ?? DEFAULT_STORE_ID,
    tags: Array.isArray(draft.tags) ? draft.tags : [],
    active: draft.active !== false,
  }, { now, deviceId, revision: (Number(existing?.revision) || 0) + 1 });
  const nextPrograms = existing
    ? programs.map((item) => String(item.id) === id ? program : item)
    : [...programs, program];

  return { program, nextPrograms };
}

export function markDeleted(record, { now = new Date(), deviceId } = {}) {
  const iso = typeof now === "string" ? now : now.toISOString();
  return withMeta(record, { now: iso, deviceId, revision: (Number(record?.revision) || 0) + 1, deletedAt: iso });
}

export function makeChartSession(customerId, draft, { existingSession, now = new Date(), deviceId } = {}) {
  const iso = typeof now === "string" ? now : now.toISOString();
  const { editFence: previousFence, ...existingContent } = existingSession ?? {};
  return withMeta({
    ...existingContent,
    id: existingSession?.id ?? (draft.visitId ? `CHART-${draft.visitId}` : makeEntityId("CHART", new Date(iso))),
    storeId: draft.storeId ?? existingSession?.storeId ?? DEFAULT_STORE_ID,
    customerId,
    visitId: draft.visitId ?? existingSession?.visitId ?? null,
    activeDomain: draft.domain,
    activeViewId: draft.activeViewId,
    assessment: draft.assessment,
    ...(draft.editFence ? { editFence: structuredClone(draft.editFence) } : {}),
    payload: {
      records: draft.records ?? {},
      customFields: draft.customFields ?? [],
      memo: draft.memo ?? "",
      annotationsByView: draft.annotationsByView ?? {},
      selectedPrograms: draft.selectedPrograms ?? [],
    },
  }, { now: iso, deviceId, revision: (Number(existingSession?.revision) || 0) + 1 });
}

export function findChartSessionForDraft(sessions, customerId, draft = {}) {
  const customerSessions = sessions.filter((session) => !session.deletedAt && session.customerId === customerId && !session.payload?.document);
  if (draft.visitId) {
    return customerSessions.find((session) => session.visitId === draft.visitId) ?? null;
  }
  return customerSessions.find((session) => !session.visitId) ?? customerSessions[0] ?? null;
}

export function buildChartSessionIndexes(sessions = []) {
  const byVisitId = new Map();
  const unscopedByCustomerId = new Map();
  sessions.forEach((session) => {
    // The legacy detailed editor must never replace an independent document.
    if (session.deletedAt || session.payload?.document) return;
    if (session.visitId) {
      if (!byVisitId.has(session.visitId)) byVisitId.set(session.visitId, session);
      return;
    }
    if (!unscopedByCustomerId.has(session.customerId)) unscopedByCustomerId.set(session.customerId, session);
  });
  return { byVisitId, unscopedByCustomerId };
}

export const CARE_RECORD_STATUSES = Object.freeze(["draft", "complete"]);
export const CARE_ASSESSMENT_TYPES = Object.freeze(["none", "initial", "mid", "final"]);

function hasOwn(record, key) {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function careValue(draft, existingRecord, key, fallback) {
  if (hasOwn(draft, key)) return draft[key];
  if (existingRecord && hasOwn(existingRecord, key)) return existingRecord[key];
  return fallback;
}

function normalizeStringList(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item) => item !== null && item !== undefined && String(item).trim())
    .map((item) => String(item).trim());
}

function normalizePerformedCareItems(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item) => item && item.programId !== null && item.programId !== undefined)
    .map((item) => {
      const duration = item.durationSnapshot;
      const listPrice = item.listPriceSnapshot;
      return {
        programId: String(item.programId).trim(),
        nameSnapshot: String(item.nameSnapshot ?? ""),
        categorySnapshot: String(item.categorySnapshot ?? ""),
        durationSnapshot: duration !== null && duration !== undefined && duration !== "" && Number.isFinite(Number(duration))
          ? Number(duration)
          : null,
        listPriceSnapshot: listPrice !== null && listPrice !== undefined && listPrice !== "" && Number.isFinite(Number(listPrice))
          ? Number(listPrice)
          : null,
      };
    })
    .filter((item) => item.programId);
}

export function makeCareRecordId(visitId) {
  const normalizedVisitId = String(visitId ?? "").trim();
  if (!normalizedVisitId) throw new TypeError("관리 기록에는 방문 ID가 필요합니다.");
  return `CARE-${normalizedVisitId}`;
}

export function makeCareRecord(customerId, visitId, draft = {}, {
  existingRecord,
  now = new Date(),
  deviceId,
  actor = null,
  storeId = DEFAULT_STORE_ID,
  responsibleStaffId = null,
} = {}) {
  const normalizedCustomerId = String(customerId ?? "").trim();
  const normalizedVisitId = String(visitId ?? "").trim();
  if (!normalizedCustomerId) throw new TypeError("관리 기록에는 고객 ID가 필요합니다.");
  const id = makeCareRecordId(normalizedVisitId);
  const status = careValue(draft, existingRecord, "status", "draft");
  const assessmentType = careValue(draft, existingRecord, "assessmentType", "none");
  const responseLevel = careValue(draft, existingRecord, "responseLevel", null);
  const canonicalResponsibleStaffId = String(
    existingRecord?.responsibleStaffId
    ?? responsibleStaffId
    ?? draft.responsibleStaffId
    ?? draft.therapistId
    ?? actor?.id
    ?? "",
  ).trim() || null;
  const editorStaffId = String(actor?.id ?? existingRecord?.lastEditedByStaffId ?? "").trim() || null;
  const { editFence: previousFence, ...existingContent } = existingRecord ?? {};

  if (!CARE_RECORD_STATUSES.includes(status)) {
    throw new RangeError(`지원하지 않는 관리 기록 상태입니다: ${status}`);
  }
  if (!CARE_ASSESSMENT_TYPES.includes(assessmentType)) {
    throw new RangeError(`지원하지 않는 평가 유형입니다: ${assessmentType}`);
  }
  if (responseLevel !== null && (!Number.isInteger(responseLevel) || responseLevel < 1 || responseLevel > 5)) {
    throw new RangeError("고객 반응은 1부터 5까지의 정수 또는 null이어야 합니다.");
  }

  return withMeta({
    ...existingContent,
    id,
    storeId: existingRecord?.storeId ?? draft.storeId ?? storeId,
    customerId: normalizedCustomerId,
    visitId: normalizedVisitId,
    responsibleStaffId: canonicalResponsibleStaffId,
    lastEditedByStaffId: editorStaffId,
    ...(draft.editFence ? { editFence: structuredClone(draft.editFence) } : {}),
    therapistId: canonicalResponsibleStaffId,
    status,
    specialNote: String(careValue(draft, existingRecord, "specialNote", "") ?? ""),
    voiceSummaryRefs: normalizeVoiceSummaryRefs(careValue(draft, existingRecord, "voiceSummaryRefs", []), {
      redactedReferences: existingRecord?.dataRequestRedaction?.voiceSummaryRefs ?? [],
    }),
    beforeNote: String(careValue(draft, existingRecord, "beforeNote", "") ?? ""),
    performedCareItems: normalizePerformedCareItems(
      careValue(draft, existingRecord, "performedCareItems", []),
    ),
    responseLevel,
    responseTags: normalizeStringList(careValue(draft, existingRecord, "responseTags", [])),
    responseNote: String(careValue(draft, existingRecord, "responseNote", "") ?? ""),
    nextVisitNote: String(careValue(draft, existingRecord, "nextVisitNote", "") ?? ""),
    beforeAfterNote: String(careValue(draft, existingRecord, "beforeAfterNote", "") ?? ""),
    recommendedProgramIds: normalizeStringList(
      careValue(draft, existingRecord, "recommendedProgramIds", []),
    ),
    assessmentType,
  }, {
    now,
    deviceId,
    revision: (Number(existingRecord?.revision) || 0) + 1,
  });
}

function isNewerCareRecord(candidate, current) {
  const revisionDifference = (Number(candidate.revision) || 0) - (Number(current.revision) || 0);
  if (revisionDifference !== 0) return revisionDifference > 0;
  return String(candidate.updatedAt ?? "").localeCompare(String(current.updatedAt ?? "")) > 0;
}

export function buildCareRecordByVisitId(records = []) {
  const byVisitId = new Map();
  records.forEach((record) => {
    if (!record?.visitId || record.deletedAt) return;
    const current = byVisitId.get(record.visitId);
    if (!current || isNewerCareRecord(record, current)) byVisitId.set(record.visitId, record);
  });
  return byVisitId;
}
