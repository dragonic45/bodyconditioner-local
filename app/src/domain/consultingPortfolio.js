import { buildCareRecordByVisitId } from "./clinic.js";

export function normalizeProgramTargets(value = []) {
  if (!Array.isArray(value) || value.length > 100) throw new Error("프로그램 목표는 100개 이내로 설정해주세요.");
  const used = new Set();
  return value.map(row => {
    const programId = String(row?.programId ?? "").trim(), targetVisits = Number(row?.targetVisits), expectedSpend = Number(row?.expectedSpend);
    if (!programId || programId.length > 160 || used.has(programId) || !Number.isSafeInteger(targetVisits) || targetVisits < 0 || targetVisits > 10000
      || !Number.isSafeInteger(expectedSpend) || expectedSpend < 0 || expectedSpend > 10000000) throw new Error("프로그램 중복·목표 횟수·예상 금액을 확인해주세요.");
    used.add(programId); return { programId, targetVisits, expectedSpend };
  });
}

// This projection stays on the store PC. It never enters the HQ report payload.
// A sale of a multi-use pass is not a completed visit; bookings are not care.
export function programCareActivity({ storeId, month, visits = [], careRecords = [], appointments = [], today }) {
  const counts = new Map(), visitIndex = new Map(visits.filter(row => row.storeId === storeId && !row.deletedAt && row.date?.startsWith(month)).map(row => [row.id, row]));
  const item = programId => { if (!counts.has(programId)) counts.set(programId, { programId, completed: 0, scheduled: 0 }); return counts.get(programId); };
  for (const record of buildCareRecordByVisitId(careRecords).values()) {
    const visit = visitIndex.get(record.visitId);
    if (record.storeId !== storeId || record.status !== "complete" || !visit || visit.customerId !== record.customerId) continue;
    for (const programId of new Set((record.performedCareItems ?? []).map(row => row.programId).filter(Boolean))) item(programId).completed += 1;
  }
  for (const appointment of appointments) {
    if (appointment.storeId !== storeId || appointment.deletedAt || appointment.status === "cancelled" || !appointment.date?.startsWith(month) || appointment.date < today) continue;
    for (const programId of new Set((appointment.segments ?? []).map(row => row.programId).filter(Boolean))) item(programId).scheduled += 1;
  }
  return [...counts.values()];
}

export function buildProgramConsulting({ plan, programs = [], activity = [], prices = [], storeId }) {
  if (!plan) return { rows: [], plannedRevenue: 0, plannedMinutes: 0, capacityMinutes: null };
  const rows = (plan.programTargets ?? []).map(target => {
    const program = programs.find(row => row.storeId === storeId && row.id === target.programId);
    const counts = activity.find(row => row.programId === target.programId);
    const completed = counts?.completed ?? 0, scheduled = counts?.scheduled ?? 0;
    const region = String(plan.region ?? "").trim();
    const references = prices.filter(row => row.storeId === storeId && row.active !== false && row.programId === target.programId
      && (!region || String(row.region ?? "").trim() === region) && row.duration > 0 && Number.isSafeInteger(row.price));
    const normalized = references.map(row => Math.round(row.price * 60 / row.duration)).sort((a, b) => a - b);
    const median = normalized.length ? normalized.length % 2 ? normalized[Math.floor(normalized.length / 2)] : Math.round((normalized[normalized.length / 2 - 1] + normalized[normalized.length / 2]) / 2) : null;
    return { ...target, name: program?.name ?? "기존 프로그램", active: !!program && !program.deletedAt && program.active !== false,
      duration: program?.duration ?? null, completed, scheduled, remaining: Math.max(0, target.targetVisits - completed),
      plannedRevenue: target.targetVisits * target.expectedSpend, priceReferenceCount: references.length, priceReferenceMedian: median,
      priceReferenceDates: references.map(row => row.observedDate).sort(), currentHourlyPrice: program?.duration > 0 ? Math.round(program.price * 60 / program.duration) : null };
  });
  return { rows, plannedRevenue: rows.reduce((n, row) => n + row.plannedRevenue, 0),
    plannedMinutes: rows.every(row => Number.isFinite(row.duration)) ? rows.reduce((n, row) => n + row.duration * row.targetVisits, 0) : null,
    capacityMinutes: plan.workingDays * plan.workingMinutes * plan.resources };
}
