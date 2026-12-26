// Display aids only: persisted IDs remain internal record links.
export function customerContactLabel(customer) {
  const raw = String(customer.phone || customer.phoneNormalized || '').trim();
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 11) return `${digits.slice(0, 3)}-${digits.slice(3, 7)}-${digits.slice(7)}`;
  if (digits.length === 10 && digits.startsWith('02')) return `02-${digits.slice(2, 6)}-${digits.slice(6)}`;
  if (digits.length === 10) return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
  if (raw) return raw;
  const birth = customer.birth || customer.birthDate || customer.birthdate || '';
  return birth ? `${birth} · 연락처 미등록` : '연락처 미등록';
}

export function customerIdentityLabel(customer) {
  return `${customer.name || '이름 미입력'} · ${customerContactLabel(customer)}`;
}

export function matchesCustomerIdentity(customer, query) {
  const value = String(query ?? '').trim().toLocaleLowerCase('ko-KR');
  const digits = value.replace(/\D/g, '');
  return !value || [customer.name, customerContactLabel(customer), customer.birth, customer.birthDate, customer.birthdate]
    .some(part => String(part ?? '').toLocaleLowerCase('ko-KR').includes(value))
    || String(customer.name ?? '').replace(/\s/g, '').toLocaleLowerCase('ko-KR').includes(value.replace(/\s/g, ''))
    || digits.length > 0 && /^[-\d\s()+./]+$/.test(value)
      && [customer.phone, customer.phoneNormalized, customer.birth, customer.birthDate, customer.birthdate]
        .some(part => String(part ?? '').replace(/\D/g, '').includes(digits));
}

// Search only the caller's existing local directory; this does not grant access.
export function availableCustomerChoices(customers = [], { storeId, includeArchived = true } = {}) {
  return customers.filter(row => row && !row.deletedAt && (includeArchived || (!row.archivedAt && !(row.listArchive?.version === 1 && row.listArchive.archived === true)))
    && (!storeId || !row.storeId || row.storeId === storeId));
}
