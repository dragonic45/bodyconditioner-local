import { canonicalizeJson } from "./deviceSync.js";

const fail = () => { throw Object.assign(new Error("본사 계정 또는 자료의 연결 범위가 바뀌었습니다. 다시 연결을 확인해주세요."), { code: "HQ_BUSINESS_SCOPE_CHANGED" }); };
const equal = (a, b) => canonicalizeJson(a ?? null) === canonicalizeJson(b ?? null);
// Source store IDs come from the approved native authority, whose opaque ID
// contract differs from centrally allocated directory IDs. Scope equality and
// current store permissions below remain exact.
const sourceStoreIdValid = value => typeof value === "string" && value === value.trim()
  && value.length > 0 && value.length <= 256 && !/[\u0000-\u001f\u007f]/.test(value);
export const businessBinding = context => context.centralBusiness?.binding ?? null;
export function businessRowVisible(row, context) {
  if (!context.centralBusiness) return !row.businessBinding;
  const central = context.centralBusiness;
  return !!central.binding && equal(row.businessBinding, central.binding) && row.businessActorId === context.actor.id
    && (!row.sourceStoreId || central.storeIds.includes(row.sourceStoreId))
    && (!row.targetStoreId || central.storeIds.includes(row.targetStoreId));
}
export function businessOwnership(context) {
  if (!context.centralBusiness) return {};
  if (!businessBinding(context)) fail();
  return { businessBinding: structuredClone(businessBinding(context)), businessActorId: context.actor.id };
}
export function businessCacheId(prefix, context, ...parts) {
  const binding = businessBinding(context);
  if (!binding) fail();
  return `${prefix}:${JSON.stringify([context.actor.storeId, context.actor.id, binding.organizationId, binding.accountId,
    binding.authorizationVersion, binding.destinationId, ...parts])}`;
}
export function requireBusinessRow(row, context) { if (!businessRowVisible(row, context)) fail(); }
export function requireBusinessBinding(expected, context) { if (!equal(expected, businessBinding(context))) fail(); }
export function businessOwnStore(context) {
  return context.centralBusiness ? context.centralBusiness.storeId : context.actor.storeId;
}
export function validateBusinessScope(scope, context, storeId) {
  const binding = businessBinding(context);
  if (!binding || !scope || Object.keys(scope).sort().join() !== "organizationId,schema,sourceStoreId,storeId"
    || scope.schema !== "BC-HQ-BUSINESS-SCOPE-1" || scope.organizationId !== binding.organizationId
    || scope.storeId !== storeId || !sourceStoreIdValid(scope.sourceStoreId) || !context.centralBusiness.storeIds.includes(storeId)) fail();
  return scope;
}
// Authenticated response provenance is distinct from the CURRENT staff mapping.
// The original local ID/hash may predate a mapping change and must not be edited.
export function validateBusinessOrigin(origin, context, storeId, sourceStoreId, hash) {
  if (!origin || Object.keys(origin).sort().join() !== "hash,organizationId,schema,sourceStoreId,storeId"
    || origin.schema !== "BC-HQ-BUSINESS-ORIGIN-1" || origin.organizationId !== businessBinding(context)?.organizationId
    || origin.storeId !== storeId || origin.sourceStoreId !== sourceStoreId || origin.hash !== hash
    || !sourceStoreIdValid(sourceStoreId) || !/^[a-f0-9]{64}$/.test(hash ?? "")) fail();
  return structuredClone(origin);
}
export function businessOriginalMatches(row, originalStoreId) {
  if (!row.businessBinding) return row.sourceStoreId === originalStoreId;
  return row.origin?.schema === "BC-HQ-BUSINESS-ORIGIN-1" && row.origin.organizationId === row.businessBinding.organizationId
    && row.origin.storeId === row.sourceStoreId && row.origin.sourceStoreId === originalStoreId && row.origin.hash === row.hash;
}
