import { canonicalizeJson as json } from "./deviceSync.js";
import { findBenefitBasisReceipt } from "./benefitWriteBasis.js";
import { benefitRemaining } from "./benefitUsagePolicy.js";
import { calculateBenefitUsage } from "./benefitUsage.js";

function limitWarnings(account, entries) {
  if (account.type !== "membership") return [];
  const history = entries.filter(e => e.accountId === account.id);
  const warnings = [];
  for (const month of new Set(history.map(e => String(e.occurredAt).slice(0, 7)))) {
    const usage = calculateBenefitUsage(history, account.id, `${month}-01`);
    if (account.monthlyLimit !== null && account.monthlyLimit !== undefined && usage.monthly > account.monthlyLimit)
      warnings.push({ kind: "monthly", month, used: usage.monthly, limit: account.monthlyLimit });
  }
  const period = calculateBenefitUsage(history, account.id, "2000-01-01").period;
  if (account.periodLimit !== null && account.periodLimit !== undefined && period > account.periodLimit)
    warnings.push({ kind: "period", used: period, limit: account.periodLimit });
  return warnings;
}

// A display-only comparison from exact PC receipts, not disconnection clocks or
// matching counts. No synthetic "common" acknowledgement is ever persisted.
export function buildBenefitUsageSummary(account, { receipts, transactions, latest, projectedIds, projectedEntries = [], complete }) {
  const all = new Map(transactions.map(tx => [tx.id, tx]));
  for (const row of receipts) if (row.kind === "transaction") all.set(row.original.id, row.original);
  const related = [...all.values()].filter(tx => tx.mutations.some(m => m.accountId === account.accountId));
  const anchors = new Map();
  for (const tx of related) {
    const basis = tx.writeBases?.find(b => b.accountId === account.accountId);
    if (!basis) continue;
    const row = findBenefitBasisReceipt(receipts, basis.anchor);
    if (!row || !["applied", "adopted"].includes(row.receipt.status)) continue;
    const projection = row.receipt.projections.find(p => p.accountId === account.accountId);
    if (!projection) continue;
    const key = json(basis.anchor);
    if (!anchors.has(key)) anchors.set(key, { key, projection, devices: new Set(), pending: false });
    const value = anchors.get(key); value.devices.add(tx.deviceId);
    if (!latest.has(tx.id) || latest.get(tx.id).receipt.status !== "applied") value.pending = true;
  }
  const ordered = [...anchors.values()].sort((a, b) => b.projection.serverRevision - a.projection.serverRevision);
  const anchor = ordered.find(a => a.devices.size > 1) ?? [...ordered].reverse().find(a => a.pending) ?? ordered[0];
  const balance = benefitRemaining(account.provisionalValue);
  let warnings = [], countsUnverified = false;
  try { warnings = limitWarnings(account.originalAccount, projectedEntries); }
  catch { countsUnverified = true; } // Preserve unknown history as unknown, never a fabricated zero.
  if (!anchor) return { ...balance, baselineValue: null, common: false, deviceChanges: [], partial: true,
    reviewCount: account.issues.length, known: false, warnings, countsUnverified };

  const after = [], originalEntries = new Map();
  for (const tx of related) for (const entry of [...tx.entries, ...tx.references]) originalEntries.set(entry.id, entry);
  let reviewCount = 0;
  for (const tx of related) {
    const receipt = latest.get(tx.id)?.receipt;
    const projection = receipt?.projections.find(p => p.accountId === account.accountId);
    if (receipt?.status === "applied" && projection?.serverRevision > anchor.projection.serverRevision && receipt.code !== "BASELINE_COVERED") after.push(tx);
    else if (!receipt && projectedIds.has(tx.id)) after.push(tx);
    else if (receipt && receipt.status !== "applied" && !receipt.resolution) reviewCount++;
  }
  const seen = new Set(), devices = new Map();
  for (const tx of after) for (const entry of tx.entries.filter(e => e.accountId === account.accountId)) {
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    // A restoration belongs to the device that recorded that actual use, not
    // to the device on which the correction button happened to be pressed.
    const original = entry.usageDelta < 0 ? originalEntries.get(entry.originalEntryId) : null;
    const deviceId = original?.deviceId ?? entry.deviceId;
    if (!devices.has(deviceId)) devices.set(deviceId, { deviceId, usage: 0, delta: 0, entryIds: [] });
    const value = devices.get(deviceId);
    value.usage += entry.usageDelta; value.delta += entry.delta; value.entryIds.push(entry.id);
  }
  return { ...balance, known: true, baselineValue: anchor.projection.currentValue, common: anchor.devices.size > 1,
    baselineRevision: anchor.projection.serverRevision, deviceChanges: [...devices.values()], reviewCount,
    warnings, countsUnverified, partial: !complete || countsUnverified || account.receiptCollectionPending || account.provisionalValue === null };
}
