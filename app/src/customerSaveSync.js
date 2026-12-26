// Scheduling hints only. Durable records/outbox remain authoritative after an
// app exit, failed attempt or cleared session. Never store payloads in this queue.
export function createCustomerSaveSyncQueue() {
  const customers = new Set();
  let background = false;
  let consecutiveCustomers = 0;
  return {
    request(customerId = null) {
      if (customerId) customers.add(String(customerId));
      background = true;
    },
    hasPending() { return customers.size > 0 || background; },
    take() {
      if (customers.size && (consecutiveCustomers < 3 || !background)) {
        const customerId = customers.values().next().value;
        customers.delete(customerId);
        consecutiveCustomers++;
        return { scope: "customer", customerId, reason: "customer_save" };
      }
      if (background) {
        background = false;
        consecutiveCustomers = 0;
        return { scope: "current_device", reason: "workspace_background_save" };
      }
      return null;
    },
    clear() { customers.clear(); background = false; consecutiveCustomers = 0; },
  };
}
