const APPROVED_DEMO_CUSTOMER_ID = "BC-260823-01";

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function cloneRecords(records) {
  if (!isPlainObject(records)) return {};
  return Object.fromEntries(Object.entries(records).map(([key, value]) => [
    key,
    isPlainObject(value) ? { ...value } : value,
  ]));
}

function cloneAnnotationsByView(annotationsByView) {
  if (!isPlainObject(annotationsByView)) return {};
  return Object.fromEntries(Object.entries(annotationsByView).map(([viewId, annotations]) => [
    viewId,
    Array.isArray(annotations)
      ? annotations.map((annotation) => ({
        ...annotation,
        points: Array.isArray(annotation?.points)
          ? annotation.points.map((point) => ({ ...point }))
          : [],
      }))
      : [],
  ]));
}

export function getChartInitializationKey({ customerId, visitId, chartSession }) {
  return JSON.stringify([
    customerId ?? null,
    visitId ?? null,
  ]);
}

export function getChartSessionRemoteSignature({
  customer,
  visitId,
  chartSession,
  programs = [],
  demoMemo = "",
  demoAnnotationsByView = {},
} = {}) {
  const state = createChartWorkspaceInitialState({
    customer,
    visitId,
    chartSession,
    programs,
    demoMemo,
    demoAnnotationsByView,
  });
  const matchesCustomer = !chartSession?.customerId
    || !customer?.id
    || chartSession.customerId === customer.id;
  const matchesVisit = (chartSession?.visitId ?? null) === (visitId ?? null);
  const scopedChartSession = chartSession && matchesCustomer && matchesVisit ? chartSession : null;
  const draft = buildChartSessionDraft({ visitId, ...state });
  return JSON.stringify({
    sessionId: scopedChartSession?.id ?? null,
    revision: Number(scopedChartSession?.revision) || 0,
    updatedAt: scopedChartSession?.updatedAt ?? null,
    draft,
  });
}

export function getChartSessionRemoteVersion(chartSession = null) {
  return {
    revision: Number(chartSession?.revision) || 0,
    updatedAt: String(chartSession?.updatedAt ?? ""),
  };
}

export function isIncomingChartRemoteOlder(incomingVersion = {}, baselineVersion = {}) {
  const incomingRevision = Number(incomingVersion.revision) || 0;
  const baselineRevision = Number(baselineVersion.revision) || 0;
  if (incomingRevision !== baselineRevision) return incomingRevision < baselineRevision;
  const incomingUpdatedAt = String(incomingVersion.updatedAt ?? "");
  const baselineUpdatedAt = String(baselineVersion.updatedAt ?? "");
  return Boolean(incomingUpdatedAt && baselineUpdatedAt && incomingUpdatedAt < baselineUpdatedAt);
}

export function decideDraftHydration({
  incomingSignature,
  baselineSignature,
  dirty = false,
  saving = false,
} = {}) {
  if (incomingSignature === baselineSignature) return "ignore";
  return dirty || saving ? "defer" : "apply";
}

export function shouldReplaceDraftAfterSave({ savedDraftSignature, currentDraftSignature } = {}) {
  return savedDraftSignature === currentDraftSignature;
}

export function createChartWorkspaceInitialState({
  customer,
  visitId,
  chartSession,
  programs = [],
  demoMemo = "",
  demoAnnotationsByView = {},
}) {
  const matchesCustomer = !chartSession?.customerId
    || !customer?.id
    || chartSession.customerId === customer.id;
  const matchesVisit = (chartSession?.visitId ?? null) === (visitId ?? null);
  const scopedChartSession = chartSession && matchesCustomer && matchesVisit
    ? chartSession
    : null;
  const payload = isPlainObject(scopedChartSession?.payload) ? scopedChartSession.payload : {};
  const useApprovedDemo = !visitId
    && !chartSession
    && customer?.source === "seed"
    && customer?.id === APPROVED_DEMO_CUSTOMER_ID;
  const defaultProgramId = programs[0]?.id;

  return {
    domain: scopedChartSession?.activeDomain ?? "body",
    activeViewId: scopedChartSession?.activeViewId ?? "front",
    records: cloneRecords(payload.records),
    customFields: Array.isArray(payload.customFields) ? [...payload.customFields] : [],
    memo: typeof payload.memo === "string" ? payload.memo : (useApprovedDemo ? demoMemo : ""),
    annotationsByView: cloneAnnotationsByView(
      isPlainObject(payload.annotationsByView)
        ? payload.annotationsByView
        : (useApprovedDemo ? demoAnnotationsByView : {}),
    ),
    selectedPrograms: Array.isArray(payload.selectedPrograms)
      ? [...payload.selectedPrograms]
      : (useApprovedDemo && defaultProgramId != null ? [defaultProgramId] : []),
    assessment: scopedChartSession?.assessment ?? "일반 기록",
  };
}

export function buildChartSessionDraft({
  visitId,
  domain,
  activeViewId,
  assessment,
  records,
  customFields,
  memo,
  annotationsByView,
  selectedPrograms,
}) {
  return {
    visitId: visitId ?? null,
    domain,
    activeViewId,
    assessment,
    records: cloneRecords(records),
    customFields: Array.isArray(customFields) ? [...customFields] : [],
    memo: typeof memo === "string" ? memo : "",
    annotationsByView: cloneAnnotationsByView(annotationsByView),
    selectedPrograms: Array.isArray(selectedPrograms) ? [...selectedPrograms] : [],
  };
}

export function serializeChartSessionDraft(draft = {}) {
  return JSON.stringify(buildChartSessionDraft(draft));
}

export function isChartSessionDraftDirty(initialDraft, currentDraft) {
  return serializeChartSessionDraft(initialDraft) !== serializeChartSessionDraft(currentDraft);
}

export function createSingleFlight() {
  let active = false;

  return {
    isActive: () => active,
    start(task) {
      if (active) return null;
      active = true;
      return Promise.resolve()
        .then(task)
        .finally(() => {
          active = false;
        });
    },
  };
}
