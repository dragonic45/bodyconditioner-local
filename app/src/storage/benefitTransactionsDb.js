import { STORE_NAMES } from "../domain/clinic.js";
import { makeBenefitTransaction } from "../domain/benefitTransactions.js";
import { requestToPromise } from "./clinicDb.js";

// Must be called inside the same readwrite transaction as accounts and ledger.
// No backfill, transport queue, receipt, or current-balance replacement here.
export async function appendBenefitTransaction(transaction, input, context) {
  const record = makeBenefitTransaction(input, context);
  await requestToPromise(transaction.objectStore(STORE_NAMES.benefitTransactions).add(record));
  return record;
}
