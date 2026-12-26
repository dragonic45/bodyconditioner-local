import { BundleError } from "./programBundles.js";

const fail = (code, message) => { throw new BundleError(code, message); };
// A new immutable agreement replaces remaining components only. Historical
// purchases, consumed entries and the original prices are retained unchanged.
export function prepareBundleExchange(purchase, input, accounts, programs, storeId) {
  if (!purchase || purchase.storeId !== storeId || input.purchaseId !== purchase.id) fail("STORE", "현재 매장의 구매 내역을 선택해주세요.");
  if (!Array.isArray(input.lines) || !input.lines.length || input.lines.length > 12) fail("INPUT", "변경 후 구성은 1~12개로 선택해주세요.");
  const before = purchase.lines.map(line => {
    const account = accounts.find(a => a.id === line.benefitAccountId);
    if (!account || account.storeId !== storeId || account.customerId !== purchase.customerId || account.deletedAt
      || !Number.isSafeInteger(account.currentValue) || account.currentValue < 0) fail("BALANCE", "변경할 혜택의 잔여를 먼저 확인해주세요.");
    const expected = input.expected?.[account.id];
    if (expected?.revision !== account.revision || expected?.currentValue !== account.currentValue) fail("STALE", "다른 기기에서 사용한 내역이 있습니다. 잔여 구성을 다시 확인해주세요.");
    return account;
  });
  if (!before.some(a => a.currentValue > 0)) fail("EMPTY", "교환할 잔여 횟수가 없습니다. 새 상품 등록을 이용해주세요.");
  const lines = input.lines.map((line, index) => {
    const program = programs.find(p => p.id === line.programId && p.storeId === storeId && !p.deletedAt && p.active !== false);
    if (!program || !Number.isSafeInteger(Number(line.quantity)) || Number(line.quantity) < 1 || Number(line.quantity) > 999) fail("PROGRAM", "프로그램과 횟수를 확인해주세요.");
    if (line.programRevision !== (program.revision ?? 0)) fail("STALE", "프로그램이 바뀌었습니다. 시간과 가격을 다시 확인해주세요.");
    return { slotId: `exchange-${index}`, slotName: program.name, programId: program.id, name: program.name,
      category: program.category ?? "미분류", quantity: Number(line.quantity), duration: Number(program.duration),
      unitPrice: Number(program.price), programRevision: program.revision ?? 0 };
  });
  const priceDifference = Number(input.priceDifference), reason = String(input.reason ?? "").trim();
  if (!Number.isSafeInteger(priceDifference) || Math.abs(priceDifference) > 1000000000 || !reason || reason.length > 1000) fail("INPUT", "차액과 변경 사유를 확인해주세요.");
  if (input.confirmed !== true) fail("CONFIRM", "사용 이력 보존·남은 구성·차액을 확인해주세요.");
  return { before, lines, priceDifference, reason, purchase };
}

export function currentBundlePurchases(purchases) {
  const superseded = new Set(purchases.map(p => p.exchange?.previousPurchaseId).filter(Boolean));
  return purchases.filter(p => !superseded.has(p.id));
}

export function bundleAppointmentSegments(purchase, accounts, programs, settings) {
  return purchase.lines.filter(line => accounts.some(a => a.id === line.benefitAccountId && a.currentValue > 0))
    .map(line => {
      const program = programs.find(p => p.id === line.programId && !p.deletedAt && p.active !== false);
      if (!program) fail("PROGRAM", "사용 중지한 구성은 예약 프로그램을 다시 선택해주세요.");
      return { programId: program.id, duration: Number(program.duration), buffer: Number(program.preparationMinutes) || 0,
        therapistId: settings.therapists.find(t => t.active)?.id ?? "", roomId: settings.rooms.find(r => r.active)?.id ?? "",
        benefitAccountId: line.benefitAccountId, bundlePurchaseId: purchase.id };
    });
}
