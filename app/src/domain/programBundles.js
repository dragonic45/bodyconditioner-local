import { normalizeActor } from "./returnCyclesBenefits.js";
import { isCustomerListArchived } from "./customerListArchive.js";

export class BundleError extends Error {
  constructor(code, message) { super(message); this.name = "BundleError"; this.code = code; }
}
const fail = (code, message) => { throw new BundleError(code, message); };
const text = (value, label, max = 120) => {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) fail("INPUT", `${label}을 확인해주세요.`);
  return value.trim();
};
const integer = (value, label, min = 0, max = 1000000000) => {
  if ((typeof value !== "number" && typeof value !== "string") || String(value).trim() === ""
    || !Number.isSafeInteger(Number(value)) || Number(value) < min || Number(value) > max) fail("INPUT", `${label}을 확인해주세요.`);
  return Number(value);
};
export function assertBundleActor(actor, { deviceKind, manager = false, readOnly = false } = {}) {
  const verified = normalizeActor(actor, { managerOnly: manager });
  if (!verified.authenticated || typeof actor?.storeId !== "string" || !actor.storeId.trim()) fail("AUTH", "직원 로그인 후 다시 시도해주세요.");
  if (!readOnly && !["desktop_client", "windows_tablet"].includes(deviceKind)) fail("PC_ONLY", "결합상품 등록은 현재 PC에서 사용할 수 있습니다.");
  return { ...actor, ...verified };
}
export function normalizeBundle(draft, previous, programs, storeId) {
  if (previous && (previous.storeId !== storeId || draft.revision !== previous.revision)) fail("STALE", "상품이 변경되었습니다. 편집 내용을 보관한 뒤 목록을 다시 확인해주세요.");
  if (!previous && draft.revision !== 0) fail("STALE", "새 상품부터 다시 열어주세요.");
  if (draft.storeId && draft.storeId !== storeId) fail("STORE", "현재 매장 상품만 변경할 수 있습니다.");
  const name = text(draft.name, "상품명", 80), price = integer(draft.price, "상품 가격");
  if (!["fixed", "selectable"].includes(draft.kind)) fail("INPUT", "고정형 또는 선택형을 선택해주세요.");
  if (!Array.isArray(draft.slots) || !draft.slots.length || draft.slots.length > 20) fail("INPUT", "상품 구성은 1~20개까지 등록해주세요.");
  const ids = new Set();
  const slots = draft.slots.map((slot) => {
    const id = text(slot.id, "구성 번호");
    if (ids.has(id)) fail("INPUT", "구성 번호가 겹칩니다. 해당 구성을 다시 추가해주세요.");
    ids.add(id);
    if (!Array.isArray(slot.programIds) || !slot.programIds.length || slot.programIds.length > 20
      || new Set(slot.programIds).size !== slot.programIds.length
      || (draft.kind === "fixed" && slot.programIds.length !== 1)) fail("INPUT", "고정형은 구성당 한 프로그램, 선택형은 후보 프로그램을 지정해주세요.");
    const programIds = slot.programIds.map((value) => {
      const programId = text(value, "프로그램 번호");
      const p = programs.find((item) => String(item.id) === programId && item.storeId === storeId && !item.deletedAt);
      if (!p) fail("PROGRAM", "현재 매장에 없는 프로그램이 포함돼 있습니다.");
      // Existing hidden components remain editable/archivable, but may not be newly introduced.
      if (p.active === false && !previous?.slots.some((old) => old.id === id && old.programIds.includes(programId))) fail("PROGRAM", "숨긴 프로그램은 새 구성에 추가할 수 없습니다.");
      return programId;
    });
    return { id, name: text(slot.name, "구성 이름", 60), quantity: integer(slot.quantity, "구성 횟수", 1, 999), programIds };
  });
  return { id: text(draft.id, "상품 번호"), storeId, name, price, kind: draft.kind, slots, active: draft.active !== false,
    revision: (previous?.revision ?? 0) + 1 };
}

// No price allocation or financial event is inferred here. The agreed purchase is a frozen configuration.
export function prepareBundlePurchase(bundle, input, programs, customer, storeId) {
  if (!bundle || bundle.storeId !== storeId || bundle.active === false) fail("BUNDLE", "사용 가능한 매장 상품을 다시 선택해주세요.");
  if (bundle.revision !== input.bundleRevision) fail("STALE", "상품 구성이 변경되었습니다. 최신 구성과 가격을 확인해주세요.");
  if (!customer || customer.storeId !== storeId || customer.deletedAt || isCustomerListArchived(customer)) fail("CUSTOMER", "현재 매장의 사용 중인 고객을 선택해주세요.");
  if (input.confirmed !== true || input.confirmedPrice !== bundle.price) fail("CONFIRM", "고객·구성·가격을 확인한 뒤 체크해주세요.");
  const selections = input.selections ?? {};
  if (Object.keys(selections).some((id) => !bundle.slots.some((slot) => slot.id === id))) fail("INPUT", "변경 전 선택 항목이 남아 있습니다. 구성을 다시 확인해주세요.");
  const lines = bundle.slots.map((slot) => {
    const programId = slot.programIds.length === 1 ? slot.programIds[0] : selections[slot.id];
    if ((selections[slot.id] && selections[slot.id] !== programId) || !slot.programIds.includes(programId)) fail("SELECTION", `${slot.name}의 프로그램을 선택해주세요.`);
    const program = programs.find((p) => String(p.id) === programId && p.storeId === storeId && !p.deletedAt && p.active !== false);
    if (!program) fail("PROGRAM", "선택한 프로그램을 사용할 수 없습니다. 최신 상품을 확인해주세요.");
    if (input.programRevisions?.[programId] !== (program.revision ?? 0)) fail("STALE", "프로그램 시간·가격이 변경되었습니다. 내용을 다시 확인해주세요.");
    return { slotId: slot.id, slotName: slot.name, programId, name: text(program.name, "프로그램명"), category: program.category ?? "미분류",
      duration: integer(program.duration, "관리 시간", 1, 1440), unitPrice: integer(program.price, "프로그램 기준 가격"),
      quantity: slot.quantity, programRevision: program.revision ?? 0 };
  });
  return { customerId: customer.id, customerName: customer.name, storeId, bundleId: bundle.id, bundleRevision: bundle.revision,
    bundleName: bundle.name, kind: bundle.kind, agreedPrice: bundle.price, bundleSnapshot: structuredClone(bundle), lines };
}

export function bundleIntentFingerprint(input, actorId) {
  const sorted = (value) => Object.fromEntries(Object.entries(value ?? {}).sort(([a], [b]) => a.localeCompare(b)));
  return JSON.stringify({ actorId, bundleId: input.bundleId, bundleRevision: input.bundleRevision, customerId: input.customerId,
    selections: sorted(input.selections), programRevisions: sorted(input.programRevisions), confirmedPrice: input.confirmedPrice, confirmed: input.confirmed });
}
