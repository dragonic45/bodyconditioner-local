import { canonicalizeJson } from "./domain/deviceSync.js";

export function chartAnnotations(record, viewId) {
  const values = record?.payload?.annotationsByView?.[viewId];
  return Array.isArray(values) ? values : [];
}

// This is a view filter, never a merge or a mutation of either original.
export function differentChartAnnotations(local = [], hub = []) {
  const localById = new Map(local.map((item) => [item.id, item]));
  const hubById = new Map(hub.map((item) => [item.id, item]));
  const counts = (items) => {
    const result = new Map();
    for (const item of items) result.set(item.id, (result.get(item.id) ?? 0) + 1);
    return result;
  };
  const localCounts = counts(local);
  const hubCounts = counts(hub);
  const unambiguous = (id) => Boolean(id) && localCounts.get(id) === 1 && hubCounts.get(id) === 1;
  const equal = (a, b) => Boolean(a && b) && canonicalizeJson(a) === canonicalizeJson(b);
  return {
    local: local.filter((item) => !unambiguous(item.id) || !equal(item, hubById.get(item.id))),
    hub: hub.filter((item) => !unambiguous(item.id) || !equal(item, localById.get(item.id))),
  };
}

export function chartComparisonViews(views, local, hub) {
  const domains = new Set([local?.activeDomain ?? local?.domain ?? local?.payload?.domain, hub?.activeDomain ?? hub?.domain ?? hub?.payload?.domain]);
  return views.filter((view) => domains.has(view.domain)
    || chartAnnotations(local, view.id).length > 0 || chartAnnotations(hub, view.id).length > 0);
}
