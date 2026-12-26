// Display only: all amounts come from the existing validated settlement projection.
export function visitSettlementView(workspace, visitId = '') {
  const charges = workspace.charges.filter(row => !visitId || row.visitId === visitId);
  const chargeIds = new Set(charges.map(row => row.id));
  const originals = (workspace.entries ?? []).filter(row => row.kind === 'charge' ? chargeIds.has(row.id)
    : ['cash', 'benefit'].includes(row.kind) && chargeIds.has(row.command.chargeId));
  const originalIds = new Set(originals.map(row => row.id));
  const entries = !visitId ? workspace.entries ?? [] : (workspace.entries ?? []).filter(row => originalIds.has(row.id)
    || row.kind === 'reverse' && originalIds.has(row.command.originalEntryId));
  const live = charges.filter(row => row.status !== 'void');
  const total = field => live.some(row => !Number.isSafeInteger(row[field]) || row[field] < 0) ? null
    : live.reduce((sum, row) => sum === null || !Number.isSafeInteger(sum + row[field]) ? null : sum + row[field], 0);
  return { charges, entries, totals: { charged: total('amount'), cashApplied: total('cashApplied'), benefitApplied: total('benefitApplied'), outstanding: total('outstanding') },
    state: !live.length ? 'unconfirmed' : live.some(row => row.status === 'review_required') ? 'review_required'
      : live.every(row => row.status === 'settled') ? 'settled' : 'outstanding' };
}
