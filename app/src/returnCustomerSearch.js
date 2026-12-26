function compactName(value) {
  return String(value ?? "").trim().toLocaleLowerCase("ko-KR").replace(/\s+/g, "");
}

function phoneDigits(value) {
  return String(value ?? "").replace(/\D/g, "");
}

function matchScore(customer, nameTerm, phoneTerm) {
  const name = compactName(customer?.name);
  const phone = phoneDigits(customer?.phoneNormalized || customer?.phone);
  if ((nameTerm && name === nameTerm) || (phoneTerm && phone === phoneTerm)) return 0;
  if ((nameTerm && name.startsWith(nameTerm)) || (phoneTerm && phone.startsWith(phoneTerm))) return 1;
  return 2;
}

export function findReturnCustomers(customers = [], query = "") {
  const rawQuery = String(query ?? "").trim();
  if (!rawQuery) return [];
  const nameTerm = compactName(rawQuery);
  const phoneTerm = phoneDigits(rawQuery);

  return customers
    .map((customer, index) => ({ customer, index }))
    .filter(({ customer }) => {
      if (!customer || customer.deletedAt) return false;
      const name = compactName(customer.name);
      const phone = phoneDigits(customer.phoneNormalized || customer.phone);
      return (Boolean(nameTerm) && name.includes(nameTerm))
        || (Boolean(phoneTerm) && phone.includes(phoneTerm));
    })
    .sort((left, right) => (
      matchScore(left.customer, nameTerm, phoneTerm) - matchScore(right.customer, nameTerm, phoneTerm)
      || left.index - right.index
    ))
    .map(({ customer }) => customer);
}

