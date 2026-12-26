import { getCurrentSaleRecords, getSaleBusinessDate } from './domain/salesAnalytics.js';

const parentId = (entry) => entry.originalRecordId ?? entry.originalEntryId ?? null;
export const saleActionLabel = (entry) => ({ post: '최초 기록', correct: '정정', cancel: '취소', restore: '복원' }[entry.action]
  ?? { posted: '최초 기록', corrected: '정정', reversed: '취소' }[entry.status] ?? '기록');

// Read-only projection of stored links. Never match by date, program or amount.
export function buildSaleHistory(records = [], entryId) {
  if (entryId === null || entryId === undefined) return null;
  const available = records.filter((row) => row?.id !== null && row?.id !== undefined);
  const selected = available.find((row) => String(row.id) === String(entryId));
  if (!selected) return null;
  const sameScope = available.filter((row) => String(row.customerId) === String(selected.customerId)
    && String(row.storeId ?? '') === String(selected.storeId ?? ''));
  const byId = new Map(sameScope.map((row) => [String(row.id), row]));
  let root = selected;
  const ancestors = new Set();
  let incomplete = false;
  while (parentId(root)) {
    if (ancestors.has(String(root.id))) { incomplete = true; break; }
    ancestors.add(String(root.id));
    const parent = byId.get(String(parentId(root)));
    if (!parent) { incomplete = true; break; }
    root = parent;
  }
  const childrenById = new Map();
  for (const row of sameScope) {
    const parent = parentId(row);
    if (parent === null) continue;
    const children = childrenById.get(String(parent)) ?? [];
    children.push(row); childrenById.set(String(parent), children);
  }
  for (const children of childrenById.values()) children.sort((a, b) => String(a.createdAt ?? a.occurredAt ?? '').localeCompare(String(b.createdAt ?? b.occurredAt ?? '')) || String(a.id).localeCompare(String(b.id)));
  const events = [], seen = new Set(), stack = [root];
  while (stack.length) {
    const row = stack.pop();
    const id = String(row.id);
    if (seen.has(id)) { incomplete = true; continue; }
    seen.add(id);
    events.push({ entry: row, previous: byId.get(String(parentId(row))) ?? null, label: saleActionLabel(row) });
    stack.push(...(childrenById.get(id) ?? []).slice().reverse());
  }
  const current = getCurrentSaleRecords(events.map(({ entry }) => entry));
  return { events, currentIds: current.map((row) => String(row.id)), incomplete,
    businessDate: getSaleBusinessDate(root, sameScope) };
}
