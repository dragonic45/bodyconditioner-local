// Explicit inquiry permissions. Operating HQ scope alone is never this grant.
export const HQ_CUSTOMER_ACCESS_SCHEMA = "BC-HQ-CUSTOMER-ACCESS-1";
export const HQ_CUSTOMER_ACCESS_PURPOSES = Object.freeze(["direct_counseling", "quality_review"]);
const fail = () => { throw Object.assign(new Error("HQ_CUSTOMER_ACCESS_INVALID"), { code: "HQ_CUSTOMER_ACCESS_INVALID" }); };
const id = value => typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,159}$/.test(value);
const record = value => value && typeof value === "object" && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const exact = (value, keys) => record(value) && Object.keys(value).sort().join() === [...keys].sort().join();
const revision = (value, min = 0) => Number.isSafeInteger(value) && value >= min;
const timestamp = value => typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
function grants(value, maximum = 100) {
  if (!Array.isArray(value) || value.length > maximum || new Set(value.map(item => item?.storeId)).size !== value.length
    || value.some(item => !exact(item, ["storeId", "purposes"]) || !id(item.storeId)
      || !Array.isArray(item.purposes) || !item.purposes.length || item.purposes.length > 2
      || new Set(item.purposes).size !== item.purposes.length || item.purposes.some(purpose => !HQ_CUSTOMER_ACCESS_PURPOSES.includes(purpose)))) fail();
  return value.map(item => ({ storeId: item.storeId, purposes: [...item.purposes].sort() }))
    .sort((a, b) => a.storeId < b.storeId ? -1 : a.storeId > b.storeId ? 1 : 0);
}
export function validateHeadquartersCustomerAccessInput(input) {
  if (!exact(input, ["storeGrants"])) fail();
  return { storeGrants: grants(input.storeGrants) };
}
export function validateHeadquartersCustomerAccessRecord(value, organizationId, accountId) {
  if (!exact(value, ["schema", "id", "organizationId", "accountId", "accountRevision", "revision", "grantAuthorizationVersion", "storeGrants", "updatedAt", "updatedBy"])
    || value.schema !== HQ_CUSTOMER_ACCESS_SCHEMA || value.organizationId !== organizationId || !id(organizationId)
    || value.accountId !== accountId || value.id !== accountId || !id(accountId)
    || !revision(value.accountRevision, 1) || !revision(value.revision, 1) || !revision(value.grantAuthorizationVersion, 1)
    || !timestamp(value.updatedAt) || !id(value.updatedBy)) fail();
  if (JSON.stringify(value.storeGrants) !== JSON.stringify(grants(value.storeGrants))) fail();
  return value;
}
export function validateHeadquartersCustomerAccessResult(value, organizationId, accountId) {
  if (!exact(value, ["schema", "id", "organizationId", "accountId", "accountRevision", "revision", "grantAuthorizationVersion", "canManage", "isRepresentative", "status", "storeGrants", "effectiveStoreGrants", "eligibleStoreIds", "updatedAt", "updatedBy"])
    || value.schema !== HQ_CUSTOMER_ACCESS_SCHEMA || value.organizationId !== organizationId || !id(organizationId)
    || value.accountId !== accountId || value.id !== accountId || !id(accountId) || !revision(value.accountRevision, 1) || !revision(value.revision)
    || typeof value.canManage !== "boolean" || typeof value.isRepresentative !== "boolean"
    || !["representative_ready", "active", "not_configured", "revoked", "account_unavailable", "scope_unavailable", "account_changed", "grant_superseded"].includes(value.status)
    || !(value.grantAuthorizationVersion === null || revision(value.grantAuthorizationVersion, 1))
    || !Array.isArray(value.eligibleStoreIds) || value.eligibleStoreIds.some(item => !id(item))
    || new Set(value.eligibleStoreIds).size !== value.eligibleStoreIds.length
    || JSON.stringify(value.eligibleStoreIds) !== JSON.stringify([...value.eligibleStoreIds].sort())
    || !(value.updatedAt === null || timestamp(value.updatedAt)) || !(value.updatedBy === null || id(value.updatedBy))) fail();
  // An all-store representative follows the current organization; the bound
  // on one explicit staff grant must not cap the organization's store count.
  const maximum = value.isRepresentative ? Infinity : 100;
  const configured = grants(value.storeGrants, maximum), effective = grants(value.effectiveStoreGrants, maximum);
  if (JSON.stringify(configured) !== JSON.stringify(value.storeGrants) || JSON.stringify(effective) !== JSON.stringify(value.effectiveStoreGrants)
    || effective.some(item => !value.eligibleStoreIds.includes(item.storeId)
      || !configured.some(grant => grant.storeId === item.storeId && item.purposes.every(purpose => grant.purposes.includes(purpose))))
    || value.isRepresentative !== (value.status === "representative_ready")
    || value.isRepresentative && (value.canManage || value.revision !== 0 || value.grantAuthorizationVersion !== null)
    || value.isRepresentative && JSON.stringify(configured) !== JSON.stringify(effective)
    || value.status === "active" && (!effective.length || value.revision === 0)
    || value.status === "not_configured" && value.revision !== 0
    || value.status === "revoked" && (configured.length > 0 || value.revision === 0)
    || ["scope_unavailable", "account_changed", "grant_superseded"].includes(value.status) && value.revision === 0
    || !["active", "representative_ready"].includes(value.status) && effective.length > 0
    || value.revision === 0 && (!value.isRepresentative && configured.length > 0 || value.grantAuthorizationVersion !== null || value.updatedAt !== null || value.updatedBy !== null)
    || value.revision > 0 && (value.grantAuthorizationVersion === null || value.updatedAt === null || value.updatedBy === null)) fail();
  return value;
}
