// Public provider configuration only. API secrets and billing keys never belong here.
const exact = (v, keys) => v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).sort().join() === [...keys].sort().join();
const uuid = v => typeof v === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(v);
const publicId = (v, prefix) => typeof v === "string" && new RegExp(`^${prefix}-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$`, "i").test(v);
export const isBillingProvider = value => ["toss-billing", "portone-billing"].includes(value);
export function isPortOneBillingConfiguration(v) {
  return exact(v, ["provider", "storeId", "channelKey", "liveMode"]) && v.provider === "portone-billing"
    && publicId(v.storeId, "store") && publicId(v.channelKey, "channel-key") && typeof v.liveMode === "boolean";
}
export function isStorePaymentMethodRegistration(v) {
  if (!uuid(v?.requestId) || !uuid(v?.customerKey)) return false;
  if (v.provider === "portone-billing") return exact(v, ["provider", "requestId", "customerKey", "storeId", "channelKey", "liveMode"])
    && isPortOneBillingConfiguration({ provider: v.provider, storeId: v.storeId, channelKey: v.channelKey, liveMode: v.liveMode });
  const hasClientKey = Object.hasOwn(v, "clientKey");
  return v.provider === "toss-billing" && exact(v, ["provider", "requestId", "customerKey", ...(hasClientKey ? ["clientKey"] : [])])
    && (!hasClientKey || typeof v.clientKey === "string" && /^(test|live)_ck(?:_[A-Za-z0-9_-]{1,180})?$/.test(v.clientKey));
}
