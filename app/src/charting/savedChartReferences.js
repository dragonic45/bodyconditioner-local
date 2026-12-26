import { projectRecord } from './notebookModel.js';

// Read current saved source rows, never a recovered draft or an incoming live preview.
// A removed/restricted source must disappear immediately from the reference pane.
export function savedChartReferences(records, { customerId, activeId = null, restrictedIds = new Set(), visits = [] }) {
  return records.filter(row => row.customerId === customerId && row.id !== activeId
    && !row.deletedAt && !restrictedIds.has(row.id))
    .map(row => projectRecord(row, visits))
    .sort((a, b) => b.date.localeCompare(a.date) || b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
}
