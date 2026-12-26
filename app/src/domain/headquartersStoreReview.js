import { buildHeadquartersDailyAnalytics } from "./headquartersDailyAnalytics.js";
import { businessOriginalMatches } from "./headquartersBusinessScope.js";
import { validateCatalogShare } from "./storeCatalogShare.js";
import { dailyCloseData, dailyCloseRevision } from "./employeeDailyCloseCleanup.js";

// A headquarters review is a projection of received, manager-confirmed copies.
// It must not fall back to the headquarters PC's empty customer/booking stores.
// No care-completion, unique monthly-customer or future-booking count can be
// inferred from these day-close sales and reservation aggregates.
export function buildHeadquartersStoreReview({ storeId, month, today, rows = [], catalogs = [], knownStoreIds = [] }) {
  if (!knownStoreIds.includes(storeId)) throw new Error("검토할 연결 매장을 다시 선택해주세요.");
  const analytics = buildHeadquartersDailyAnalytics({ rows: rows.filter(row => row.sourceStoreId === storeId),
    anchor: month, today, storeId, knownStoreIds: [storeId] });
  const copies = catalogs.filter(row => row.sourceStoreId === storeId);
  if (copies.length > 1) throw new Error("공유 설정의 현재 사본을 다시 확인해주세요.");
  const catalog = copies[0] ?? null;
  if (catalog) {
    validateCatalogShare(catalog.share);
    if (!businessOriginalMatches(catalog, catalog.share.storeId)) throw new Error("공유 설정의 원래 매장이 다릅니다.");
  }
  const days = analytics.current.rows;
  const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, booked: days.length ? 0 : null, cancelled: days.length ? 0 : null }));
  const programs = new Map();
  const programKey = (sourceId, programId) => JSON.stringify([sourceId, programId]);
  for (const program of catalog?.share.snapshot.programs ?? []) programs.set(programKey(catalog.share.storeId, program.id), {
    key: programKey(catalog.share.storeId, program.id), programId: program.id, name: program.name, catalogProgram: program,
    soldAmount: days.length ? 0 : null, soldQuantity: days.length ? 0 : null, saleNames: [],
  });
  for (const row of days) {
    const close = dailyCloseData(row);
    for (const hour of close.snapshot.reservations.hours) {
      hours[hour.hour].booked += hour.booked;
      hours[hour.hour].cancelled += hour.cancelled;
    }
    for (const program of close.snapshot.programs) {
      // The same central shop may later link a replacement local store. A
      // coincidentally identical local program ID is not a verified mapping.
      const key = programKey(close.storeId, program.programId);
      const item = programs.get(key) ?? { key, programId: program.programId, name: program.name, catalogProgram: null,
        soldAmount: 0, soldQuantity: 0, saleNames: [] };
      item.soldAmount += program.amount;
      item.soldQuantity += program.quantity;
      if (!item.saleNames.includes(program.name)) item.saleNames.push(program.name);
      programs.set(key, item);
    }
  }
  const cancelled = days.length ? days.reduce((total, row) => total + dailyCloseData(row).snapshot.reservations.cancelled, 0) : null;
  const dayRows = [...days].sort((a, b) => b.businessDate.localeCompare(a.businessDate));
  return { storeId, month, catalog, received: analytics.current.received, expected: analytics.current.expected,
    amount: analytics.current.observedAmount, booked: analytics.current.booked, cancelled, hours,
    programs: [...programs.values()].sort((a, b) => (b.soldAmount ?? -1) - (a.soldAmount ?? -1) || a.name.localeCompare(b.name, "ko")),
    days: dayRows.map(row => ({ date: row.businessDate, revision: dailyCloseRevision(row), confirmedAt: row.retainedView?.originalRef.confirmedAt ?? row.close.confirmedAt,
      receivedAt: row.receivedAt ?? null, amount: dailyCloseData(row).snapshot.total.amount })),
    fullPeriod: !analytics.provisional && analytics.current.complete,
  };
}
