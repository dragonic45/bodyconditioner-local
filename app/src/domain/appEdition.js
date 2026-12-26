// Product identity is selected at build time, never by a query string or a
// stored user preference. Service authorization still enforces HQ privileges.
export const APP_EDITION = import.meta.env?.MODE !== "store-local" && import.meta.env?.VITE_BC_EDITION === "headquarters" ? "headquarters" : "store";
export const LOCAL_DISTRIBUTION = APP_EDITION === "store" && import.meta.env?.MODE === "store-local";
export const PUBLIC_DISTRIBUTION = import.meta.env?.MODE === "store-public";
export const STORE_DEVELOPMENT_DISTRIBUTION = APP_EDITION === "store" && import.meta.env?.MODE === "store-development";
export const DEVELOPMENT_FIELD_VISITS = APP_EDITION === 'store' && !PUBLIC_DISTRIBUTION
  && (LOCAL_DISTRIBUTION || STORE_DEVELOPMENT_DISTRIBUTION || import.meta.env?.VITE_BC_FIELD_VISIT_DEVELOPMENT === 'true');
const publicRestrictedPages = new Set(["today", "appointments", "benefits", "receipts", "sales", "surveys"]);
const publicRestrictedFeatures = new Set(["survey-reading", "appointments", "service-feedback", "ledger"]);
export function editionAllowsPage(edition, page, publicRelease = PUBLIC_DISTRIBUTION) {
  if (LOCAL_DISTRIBUTION && (edition !== "store" || ["market", "store-guide"].includes(page))) return false;
  if (edition === "headquarters") return ["market", "settings"].includes(page);
  return !publicRelease || !publicRestrictedPages.has(page);
}
export function appAllowsFeature(feature, publicRelease = PUBLIC_DISTRIBUTION) {
  return !publicRelease || !publicRestrictedFeatures.has(feature);
}
export function editionAllowsRole(edition, role) {
  if (LOCAL_DISTRIBUTION) return edition === "store" && ["director", "therapist"].includes(role);
  return edition !== "headquarters" || role === "hq";
}
