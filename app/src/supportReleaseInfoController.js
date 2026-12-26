import { SUPPORT_RELEASE_INFO_ACTION, validateSupportResponse } from "./domain/headquartersSupport.js";

const denied = new Set(["HQ_FORBIDDEN", "HQ_AUTH_FORBIDDEN", "HQ_AUTH_LOGIN_REQUIRED", "HQ_DIRECTORY_LOGIN_REQUIRED",
  "HQ_SUPPORT_CONTEXT_CHANGED", "HQ_BUSINESS_SCOPE_CHANGED", "HQ_AUTHORITY_REVIEW_CHANGED", "HQ_AUTHORITY_LINK_REQUIRED", "HQ_SUPPORT_NOT_FOUND", "HQ_FEATURE_CONFIGURATION_INVALID"]);
export const supportReleaseInfoAccessChanged = code => denied.has(code) || /^HQ_(AUTH_|MASTER_|PC_)/u.test(code);
const empty = () => ({ items: [], revision: null, nextCursor: null, observedAt: null, busy: false, stale: false, error: null });

// A view-only observation. No release receipt or install/resolve operation is
// cached here; switching tickets/accounts invalidates every pending response.
export function createSupportReleaseInfoController({ getApi, binding, storeId, ticketId, onChange }) {
  let state = empty(), generation = 0, active = true;
  const targetBinding = structuredClone(binding);
  const publish = value => { state = value; if (active) onChange(structuredClone(state)); };
  async function read(more = false) {
    if (!active || state.busy || more && !state.nextCursor) return;
    const run = ++generation, previous = structuredClone(state);
    const request = { action: SUPPORT_RELEASE_INFO_ACTION, storeId, ticketId, cursor: more ? previous.nextCursor : null };
    publish({ ...state, busy: true, stale: state.observedAt !== null, error: null });
    try {
      const result = await getApi().read({ binding: structuredClone(targetBinding), request });
      if (!active || run !== generation) return;
      validateSupportResponse(request, result);
      if (more && result.revision !== previous.revision) throw Object.assign(new Error("HQ_SUPPORT_RELEASE_CHANGED"), { code: "HQ_SUPPORT_RELEASE_CHANGED" });
      const items = result.items.map(item => ({ ...item, observedAt: result.observedAt }));
      publish({ items: more ? [...previous.items, ...items] : items, revision: result.revision,
        nextCursor: result.nextCursor, observedAt: result.observedAt, busy: false, stale: false, error: null });
    } catch (error) {
      if (!active || run !== generation) return;
      const code = error?.code ?? "HQ_CONNECTION_FAILED";
      publish(supportReleaseInfoAccessChanged(code) ? { ...empty(), error: code }
        : { ...previous, busy: false, stale: previous.observedAt !== null, error: code,
          nextCursor: code === "HQ_SUPPORT_RELEASE_CHANGED" || code === "HQ_SUPPORT_RELEASE_CURSOR_INVALID" ? null : previous.nextCursor });
    }
  }
  return { read, snapshot: () => structuredClone(state), dispose() { active = false; generation++; state = empty(); } };
}
