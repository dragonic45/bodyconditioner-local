import { isHeadquartersActor } from "./masterStoreAccess.js";
import { getActiveSaleRecords, getSaleBusinessDate, summarizeSalesBasis } from "./salesAnalytics.js";
import { normalizeActor } from "./returnCyclesBenefits.js";
import { normalizeProgramTargets } from "./consultingPortfolio.js";

const clean = (value, length = 160) => String(value ?? "").trim().slice(0, length);
export function assertBusinessActor(context, { hq = false } = {}) {
  const actor = normalizeActor(context.actor, { managerOnly: true });
  if (!actor.authenticated || (hq && !isHeadquartersActor(actor))) throw new Error("현재 관리 권한으로 다시 로그인해주세요.");
  if (!["desktop_client", "windows_tablet"].includes(context.deviceKind)) throw new Error("매장 전체 운영 관리는 PC에서 진행해주세요.");
  context.assertCurrent?.(); return actor;
}
export function businessMonth(value) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(value ?? "")) throw new Error("확인할 연월을 선택해주세요.");
  return value;
}
const summary = rows => {
  const s = summarizeSalesBasis(rows);
  return { records: s.recordCount, customers: s.customerIds.size, amount: s.recordCount ? s.internalSaleAmount : null, discount: s.recordCount ? s.discountAmount : null };
};

// Explicit projection only. No source records, customer IDs, notes or dates of
// individual visits are included in a headquarters report.
export function buildStoreBusinessReport({ storeId, month, sales = [], programs = [], staff = [], appointments = [], now = new Date().toISOString() }) {
  businessMonth(month);
  const allSales = sales.filter(r => r.storeId === storeId);
  const active = getActiveSaleRecords(allSales).filter(r => getSaleBusinessDate(r, allSales).startsWith(month));
  const byStaff = new Map(), byProgram = new Map();
  for (const row of active) {
    const id = row.responsibleStaffId ?? row.salesStaffId ?? "unassigned";
    if (!byStaff.has(id)) byStaff.set(id, []); byStaff.get(id).push(row);
    for (const line of row.lines ?? [row]) {
      const pid = line.programId, prev = byProgram.get(pid) ?? { programId: pid, name: clean(line.nameSnapshot ?? programs.find(p => p.id === pid)?.name ?? "미지정"), amount: 0, quantity: 0 };
      prev.amount += Number(line.internalSaleAmount ?? 0); prev.quantity += Number(line.quantity ?? 1); byProgram.set(pid, prev);
    }
  }
  const bookings = appointments.filter(r => r.storeId === storeId && r.date?.startsWith(month));
  const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, booked: 0, cancelled: 0 }));
  for (const r of bookings) { const hour = Math.floor(r.start / 60); if (hours[hour]) hours[hour][r.status === "cancelled" ? "cancelled" : "booked"] += 1; }
  return { schema: "BC-HQ-AGGREGATE-1", storeId, month, generatedAt: now, basis: "manual_internal_sales", scope: "this_pc_records",
    total: summary(active), programs: [...byProgram.values()],
    staff: [...byStaff].map(([id, rows]) => ({ staffId: id, name: clean(staff.find(s => s.id === id)?.name ?? staff.find(s => s.id === id)?.displayName ?? "담당 미지정"), ...summary(rows) })),
    reservations: { count: bookings.length, booked: bookings.filter(r => r.status !== "cancelled").length, cancelled: bookings.filter(r => r.status === "cancelled").length, hours },
    catalog: programs.filter(p => p.storeId === storeId && !p.deletedAt).map(p => ({ id: p.id, name: clean(p.name), category: clean(p.category), price: Number(p.price), duration: Number(p.duration), active: p.active !== false, revision: p.revision })),
  };
}

export function normalizeBusinessDraft(input, context) {
  const actor = assertBusinessActor(context, { hq: input.kind === "policy" });
  if (input.kind === "automation") {
    if (typeof input.enabled !== "boolean" || ![5, 15, 30].includes(Number(input.intervalMinutes))) throw new Error("자동 확인 간격을 선택해주세요.");
    return { kind: "automation", storeId: actor.storeId, enabled: input.enabled, intervalMinutes: Number(input.intervalMinutes) };
  }
  if (input.kind === "plan") {
    const number = (key, min, max) => { const n = Number(input[key]); if (!Number.isSafeInteger(n) || n < min || n > max) throw new Error("목표 금액·일수·시간을 확인해주세요."); return n; };
    return { kind: "plan", region: clean(input.region || "범서읍 굴화리"), month: businessMonth(input.month),
      revenueTarget: number("revenueTarget", 0, 1000000000), expectedSpend: number("expectedSpend", 1, 10000000),
      workingDays: number("workingDays", 1, 31), workingMinutes: number("workingMinutes", 1, 1440),
      resources: number("resources", 1, 100), averageDuration: number("averageDuration", 1, 720),
      programTargets: normalizeProgramTargets(input.programTargets), storeId: actor.storeId };
  }
  if (input.kind === "price") {
    const url = new URL(input.sourceUrl);
    if (!["https:", "http:"].includes(url.protocol)) throw new Error("공개 가격 출처의 웹 주소를 입력해주세요.");
    const price = Number(input.price), duration = Number(input.duration);
    if (!clean(input.businessName) || !clean(input.programName) || !Number.isSafeInteger(price) || price < 0 || price > 100000000 || !Number.isSafeInteger(duration) || duration < 1 || duration > 720 || !/^\d{4}-\d{2}-\d{2}$/.test(input.observedDate)) throw new Error("업체·프로그램·가격·시간·확인일을 입력해주세요.");
    return { kind: "price", storeId: actor.storeId, programId: clean(input.programId), region: clean(input.region), businessName: clean(input.businessName), programName: clean(input.programName), category: clean(input.category), price, duration, sourceUrl: url.href, observedDate: input.observedDate, promotion: input.promotion === true, active: input.active !== false };
  }
  if (input.kind === "policy") {
    const price = Number(input.price), duration = Number(input.duration);
    if (!input.programId || !Number.isSafeInteger(input.programRevision) || !Number.isSafeInteger(price) || price < 0 || price > 100000000 || !Number.isSafeInteger(duration) || duration < 1 || duration > 720 || !clean(input.reason)) throw new Error("제안할 프로그램·가격·시간·사유를 확인해주세요.");
    const targetStoreId = clean(input.targetStoreId || actor.storeId);
    if (!/^[a-zA-Z0-9_:.-]{1,160}$/.test(targetStoreId)) throw new Error("제안을 받을 매장을 확인해주세요.");
    const reference = input.catalogReference;
    if (reference !== undefined && (!reference || Object.keys(reference).sort().join() !== "hash,shareId" || !/^[a-zA-Z0-9_:.-]{1,160}$/.test(reference.shareId ?? "") || !/^[0-9a-f]{64}$/.test(reference.hash ?? ""))) throw new Error("공유된 프로그램 사본을 다시 받아주세요.");
    return { kind: "policy", storeId: actor.storeId, targetStoreId, programId: clean(input.programId), programRevision: input.programRevision, programName: clean(input.programName), price, duration, reason: clean(input.reason, 1000), status: "offered",
      ...(reference ? { catalogReference: { ...reference } } : {}) };
  }
  throw new Error("지원하지 않는 운영 작업입니다.");
}

export function buildConsultingPlan(plan, report) {
  if (!plan) return null;
  const targetVisits = Math.ceil(plan.revenueTarget / plan.expectedSpend);
  const maximumVisits = Math.floor(plan.workingDays * plan.workingMinutes * plan.resources / plan.averageDuration);
  const remainingRevenue = report.total.amount == null ? null : Math.max(0, plan.revenueTarget - report.total.amount);
  return { targetVisits, dailyTarget: Math.ceil(targetVisits / plan.workingDays), maximumVisits,
    remainingRevenue, remainingVisits: remainingRevenue == null ? null : Math.ceil(remainingRevenue / plan.expectedSpend),
    capacityExceeded: targetVisits > maximumVisits, booked: report.reservations.booked };
}
