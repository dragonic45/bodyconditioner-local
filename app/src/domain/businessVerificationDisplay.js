import { canonicalizeJson } from "./deviceSync.js";

const same = (a, b) => canonicalizeJson(a ?? null) === canonicalizeJson(b ?? null);
const summary = ({ checkedAt, proofHashes, displayChanged, ...value }) => value;

// A display hint only: the caller has already validated and committed every
// cleanup proof. It cannot grant access, skip a proof or replace business rows.
export function businessVerificationDisplay(context, receipts) {
  const central = context.centralBusiness, actor = context.actor;
  if (central?.role !== "hq" || !central.binding || !Array.isArray(central.stores) || !Array.isArray(receipts)
    || receipts.some(row => !row || row.displayChanged !== false || row.status !== "applied" || row.unverified !== 0)) return null;
  return { schema: "BC-BUSINESS-VERIFICATION-DISPLAY-1", actorId: actor.id, actorStoreId: actor.storeId,
    authGrantId: actor.authGrantId ?? null, businessBinding: structuredClone(central.binding),
    authorizedStores: structuredClone(central.stores), centralRole: central.role, receipts };
}

export function applyBusinessVerificationDisplay(workspace, actor, detail) {
  if (detail?.schema !== "BC-BUSINESS-VERIFICATION-DISPLAY-1" || !workspace?.connection?.central
    || !workspace.businessBinding || workspace.centralRole !== "hq" || detail.centralRole !== "hq"
    || detail.actorId !== actor?.id || detail.actorStoreId !== actor?.storeId || detail.authGrantId !== (actor?.authGrantId ?? null)
    || !same(workspace.businessBinding, detail.businessBinding) || !Array.isArray(workspace.authorizedStores)
    || !same(workspace.authorizedStores, detail.authorizedStores) || !Array.isArray(detail.receipts)
    || !Array.isArray(workspace.financialCopyResults)) return null;
  const replacements = new Map();
  for (const item of detail.receipts) {
    if (!item) return null;
    const { displayChanged, ...receipt } = item;
    const previous = workspace.financialCopyResults.find(row => row.id === receipt.id);
    if (displayChanged !== false || receipt.status !== "applied" || receipt.unverified !== 0 || !previous
      || receipt.storeId !== actor.storeId || receipt.organizationId !== workspace.businessBinding.organizationId
      || !workspace.authorizedStores.some(store => store.id === receipt.sourceStoreId)
      || !Number.isFinite(Date.parse(receipt.checkedAt)) || receipt.checkedAt < previous.checkedAt
      || !same(summary(previous), summary(receipt)) || replacements.has(receipt.id)) return null;
    replacements.set(receipt.id, receipt);
  }
  return { ...workspace, financialCopyResults: workspace.financialCopyResults.map(row => replacements.get(row.id) ?? row) };
}
