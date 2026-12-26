import { validateStoreSubscriptionView, storeSubscriptionError } from "./storeSubscription.js";

const fail = code => storeSubscriptionError(code);
const publicView = view => ({ ...view, registration: null });

export function createStorePaymentMethodChangeFlow(view) {
  const current = validateStoreSubscriptionView(view);
  if (!current.status.subscription || current.status.paymentMethod.state !== "registered") fail("HQ_STORE_PAYMENT_METHOD_NOT_REGISTERED");
  return { open: true, step: "confirm", requestId: null, registration: null, recoverOnly: false,
    organizationId: current.status.organizationId, storeId: current.status.storeId, subscriptionView: publicView(current) };
}

export function beginStorePaymentMethodChange(flow, createId = () => crypto.randomUUID()) {
  if (!flow || !["confirm", "pending", "reauthentication"].includes(flow.step)) fail("HQ_STORE_PAYMENT_METHOD_REGISTRATION_INVALID");
  const restart = flow.step === "reauthentication";
  return { ...flow, step: "pending", requestId: restart || !flow.requestId ? createId() : flow.requestId,
    registration: restart ? null : flow.registration, recoverOnly: restart ? false : flow.recoverOnly };
}

export function isStorePaymentMethodChangeComplete(view, requestId) {
  return !!requestId && view?.freshness === "current" && view.status?.paymentMethod?.state === "registered"
    && view.status.paymentMethod.lastRequestId === requestId;
}

export function storePaymentMethodChangeFailure(flow, error) {
  const code = error?.code ?? error?.message;
  const reauthentication = code === "HQ_STORE_PAYMENT_METHOD_REAUTHENTICATION_REQUIRED";
  return { ...flow, step: reauthentication ? "reauthentication" : "pending",
    registration: reauthentication ? null : flow.registration,
    recoverOnly: code !== "HQ_STORE_PAYMENT_METHOD_REGISTRATION_PENDING" };
}

// A registered old card remains visible while replacement is pending. Completion
// belongs only to this request; neither opening the page nor recovery starts billing.
export async function runStorePaymentMethodChange(flow, { exchange, register, requireCurrent, onProgress = () => {} }) {
  requireCurrent();
  if (!flow?.requestId || typeof exchange !== "function" || typeof register !== "function") fail("HQ_STORE_PAYMENT_METHOD_REGISTRATION_REQUIRED");
  let current = flow;
  const accept = value => {
    requireCurrent();
    const next = validateStoreSubscriptionView(value);
    if (next.status.storeId !== flow.storeId || next.status.organizationId !== flow.organizationId) fail("HQ_STORE_PAYMENT_METHOD_SCOPE_CHANGED");
    current = { ...current, subscriptionView: publicView(next) };
    onProgress(current);
    return next;
  };
  const complete = view => isStorePaymentMethodChangeComplete(view, flow.requestId)
    ? { ...current, step: "complete", registration: null, recoverOnly: false } : null;

  // Query central truth before touching the saved native authentication result.
  let view = accept(await exchange({ action: "status" }));
  if (complete(view)) return complete(view);
  let registration = current.registration;
  if (!registration) {
    requireCurrent();
    view = accept(await exchange({ action: "preparePaymentMethodRegistration", requestId: flow.requestId, confirmed: true }));
    if (complete(view)) return complete(view);
    registration = view.registration;
  }
  if (!registration || registration.requestId !== flow.requestId) fail("HQ_STORE_PAYMENT_METHOD_SCOPE_CHANGED");
  current = { ...current, registration };
  requireCurrent();
  onProgress(current);
  view = accept(await register({ registration, recoverOnly: current.recoverOnly || !registration.clientKey }));
  const result = complete(view);
  if (!result) fail("HQ_STORE_PAYMENT_METHOD_REGISTRATION_PENDING");
  return result;
}
