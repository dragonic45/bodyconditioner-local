import { calculateAge } from './domain/clinic.js';
import { customerContactLabel, matchesCustomerIdentity } from './domain/customerIdentityLabel.js';
import { isCustomerListArchived, isVerifiedTestListCustomer } from './domain/customerListArchive.js';
import { normalizeStaffWorkDate } from './staffRoute.js';

export const customerListSortOptions = [
  { value: 'recent', label: '최근 방문순' },
  { value: 'name', label: '이름 가나다순' },
  { value: 'phone', label: '전화번호순' },
  { value: 'registered', label: '최근 등록순' },
];

const customerNameOrder = new Intl.Collator('ko', { numeric: true });
const phoneText = (customer) => String(customer.phone ?? '').trim() || String(customer.phoneNormalized ?? '').trim();

export function buildCustomerListRows(customers = [], visits = [], now = new Date()) {
  const visitsByCustomer = new Map();

  visits.forEach((visit) => {
    if (!visit?.customerId || visit.deletedAt) return;
    const current = visitsByCustomer.get(visit.customerId) ?? [];
    current.push({ visit, day: normalizeStaffWorkDate(visit.date) });
    visitsByCustomer.set(visit.customerId, current);
  });

  return customers
    .filter((customer) => customer && !customer.deletedAt && !customer.archivedAt && !isCustomerListArchived(customer))
    .map((customer) => {
      const customerVisits = (visitsByCustomer.get(customer.id) ?? []).sort((left, right) =>
        (right.day ?? '').localeCompare(left.day ?? '')
          || String(right.visit.createdAt ?? '').localeCompare(String(left.visit.createdAt ?? ''))
          || String(right.visit.id ?? '').localeCompare(String(left.visit.id ?? '')));
      const latestVisit = customerVisits[0] ?? null;
      const visitCount = customerVisits.length;
      const visitDates = [...new Set(customerVisits.map(({ day }) => day).filter(Boolean))];
      const age = calculateAge(customer.birth, now);
      const legacyAge = customer.age !== null && customer.age !== undefined && String(customer.age).trim() !== '' ? Number(customer.age) : null;
      const ageDisplay = age !== null ? `만 ${age}세` : Number.isInteger(legacyAge) && legacyAge >= 0 ? `${legacyAge}세` : '나이 미입력';
      const phone = phoneText(customer);

      return {
        ...customer,
        ageDisplay,
        isTestCustomer: isVerifiedTestListCustomer(customer),
        phoneDisplay: phone ? customerContactLabel({ phone }) : '미등록',
        latestVisitId: latestVisit?.visit.id ?? null,
        lastVisitDisplay: latestVisit?.day ?? (visitCount ? '방문일 확인 필요' : '방문 기록 없음'),
        visitDisplay: visitCount > 0 ? `${visitCount}회 방문` : "방문 기록 없음",
        visitCount,
        visitDates,
      };
    });
}

export function filterCustomerListRows(rows = [], query = "", { group = 'all', visitDate = '' } = {}) {
  const normalizedQuery = String(query ?? "").trim().toLowerCase();
  if (!normalizedQuery && group === 'all' && !visitDate) return rows;
  const phoneQuery = /^[\d\s-]+$/.test(normalizedQuery) ? normalizedQuery.replace(/\D/g, "") : "";

  return rows.filter((customer) => {
    if (group !== 'all' && (group === 'test') !== Boolean(customer.isTestCustomer)) return false;
    if (visitDate && !customer.visitDates?.includes(visitDate)) return false;
    if (!normalizedQuery) return true;
    const textMatches = [
      customer.name,
      customer.phone,
      customer.phoneNormalized,
      customer.concern,
      customer.lastVisitDisplay,
    ].some((value) => String(value ?? "").toLowerCase().includes(normalizedQuery));
    return matchesCustomerIdentity(customer, normalizedQuery) || textMatches || Boolean(phoneQuery && [customer.phone, customer.phoneNormalized]
      .some((value) => String(value ?? "").replace(/\D/g, "").includes(phoneQuery)));
  });
}
export function sortCustomerListRows(rows = [], order = 'recent') {
  const time = value => {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : -Infinity;
  };
  const phoneDigits = row => phoneText(row).replace(/\D/g, '') || String(row.phoneNormalized ?? '').replace(/\D/g, '');
  return [...rows].sort((a, b) => {
    let difference = 0;
    if (order === 'phone') {
      const phoneA = phoneDigits(a), phoneB = phoneDigits(b);
      difference = phoneA && phoneB ? phoneA.localeCompare(phoneB) : Number(!phoneA) - Number(!phoneB);
    } else if (order === 'registered') difference = time(b.createdAt) - time(a.createdAt);
    else if (order !== 'name') difference = time(b.lastVisitDisplay) - time(a.lastVisitDisplay);
    return difference || customerNameOrder.compare(a.name ?? '', b.name ?? '') || String(a.id).localeCompare(String(b.id));
  });
}
