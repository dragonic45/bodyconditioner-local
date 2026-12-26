import { isSyncEligibleCustomer } from "./customerWorkspaceSync.js";

// This is reversible list housekeeping, not deletion or sync enrollment.
export function isTestCustomerArchiveCandidate(customer) {
  return Boolean(customer && !customer.deletedAt
    && (customer.source === "seed" || isSyncEligibleCustomer(customer)));
}

// Manual test registrations/imports keep their original identity and sync rules.
// This list is only offered after a manager explicitly chooses the local mode.
export function isRegisteredTestArchiveCandidate(customer) {
  return Boolean(customer && !customer.deletedAt && !isTestCustomerArchiveCandidate(customer));
}

export function isCustomerListArchived(customer) {
  return customer?.listArchive?.version === 1 && customer.listArchive.archived === true;
}

export function isVerifiedTestListCustomer(customer) {
  if (!customer || customer.deletedAt) return false;
  const archive = customer.listArchive;
  // Ordinary PC and paired registrations can use the same sync identity.
  const explicitlyArchived = archive?.version === 1 && typeof archive.archived === 'boolean'
    && (archive.localTestConfirmed === true || /^CUSTOMER-LIST-[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(archive.eventId ?? ''));
  return explicitlyArchived || customer.source === 'seed'
    || (customer.source === 'synthetic-sync-customer' && isSyncEligibleCustomer(customer));
}

export function customerArchiveKind(customer) {
  return isSyncEligibleCustomer(customer) ? "연동 테스트 · 동기화 후 반영"
    : customer.source === "seed" ? "예시 · 이 기기에서 정리" : "직접 등록·가져온 자료 · 시험용인지 직접 확인";
}
