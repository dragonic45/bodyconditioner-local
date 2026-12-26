import { STORE_NAMES as S } from "../domain/clinic.js";
import { canonicalizeJson, sha256Base64Url } from "../domain/deviceSync.js";
import { requestToPromise as req, transactionDone } from "./clinicDb.js";
const fail = () => { throw Object.assign(new Error("예약 자료의 수신 순서를 다시 확인해야 합니다. 기존 예약은 보관됩니다."), { code: "APPOINTMENT_PAGE_INVALID" }); };
const equal = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
export async function collectAppointmentPage(db, response, context) {
  if (!response.page) return response;
  const page = response.page;
  if (response.storeId !== context.actor.storeId || typeof page.id !== "string" || !/^[a-zA-Z0-9-]{1,160}$/.test(page.id) || !/^[A-Za-z0-9_-]{43}$/.test(page.hash)
    || ![response.cursor, page.totalRecords, page.totalDecisions, page.recordOffset, page.decisionOffset].every(n => Number.isSafeInteger(n) && n >= 0)
    || page.totalRecords > 100000 || page.totalDecisions > 10000 || !Array.isArray(response.records) || !Array.isArray(response.decisions)
    || page.recordOffset + response.records.length > page.totalRecords || page.decisionOffset + response.decisions.length > page.totalDecisions) fail();
  const next = { id: page.id, recordOffset: page.recordOffset + response.records.length, decisionOffset: page.decisionOffset + response.decisions.length };
  const finished = next.recordOffset === page.totalRecords && next.decisionOffset === page.totalDecisions;
  if ((finished ? page.next !== null : !equal(page.next, next)) || (!finished && !response.records.length && !response.decisions.length)) fail();
  const id = `appointment-page:${canonicalizeJson([context.realmId, context.actor.storeId, page.id])}`;
  const binding = { cursor: response.cursor, initialized: response.initialized, settings: response.settings, hash: page.hash, totalRecords: page.totalRecords, totalDecisions: page.totalDecisions };
  context.assertCurrent?.();
  const tx = db.transaction(S.appointmentReplicaState, "readwrite"), done = transactionDone(tx); done.catch(() => {});
  let state;
  try {
    const store = tx.objectStore(S.appointmentReplicaState), old = await req(store.get(id));
    const staged = (await req(store.index("storeId").getAll(context.actor.storeId))).filter(row => row.kind === "appointment-page" && row.id !== id).sort((a, b) => b.createdAt - a.createdAt);
    for (const [index, row] of staged.entries()) if (index >= 2 || row.createdAt < Date.now() - 15 * 60 * 1000) store.delete(row.id);
    if (old && !equal(old.binding, binding)) fail();
    if (!old && (page.recordOffset !== 0 || page.decisionOffset !== 0)) fail();
    state = old ?? { id, kind: "appointment-page", storeId: context.actor.storeId, binding, records: [], decisions: [], fragments: [], createdAt: Date.now(), bytes: 0 };
    const signature = awaitPageSignature(response);
    const previous = state.fragments.find(item => item.recordOffset === page.recordOffset && item.decisionOffset === page.decisionOffset);
    if (previous) { if (previous.signature !== signature) fail(); }
    else {
      if (state.records.length !== page.recordOffset || state.decisions.length !== page.decisionOffset) fail();
      state.records.push(...response.records); state.decisions.push(...response.decisions);
      state.fragments.push({ recordOffset: page.recordOffset, decisionOffset: page.decisionOffset, signature }); state.bytes += new TextEncoder().encode(signature).length;
      if (state.bytes > 64 * 1024 * 1024) fail();
      context.assertCurrent?.(); store.put(state);
    }
    await done;
  } catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
  context.assertCurrent?.();
  if (state.records.length !== page.totalRecords || state.decisions.length !== page.totalDecisions) return null;
  const full = { storeId: response.storeId, cursor: response.cursor, initialized: binding.initialized, settings: binding.settings, records: state.records, decisions: state.decisions };
  if (await sha256Base64Url(canonicalizeJson(full)) !== page.hash) fail();
  context.assertCurrent?.(); return full;
}
// Synchronous canonical signature keeps the IDB transaction live. The final
// bounded snapshot digest is checked outside it, before advancing the cursor.
const awaitPageSignature = response => canonicalizeJson(response);
export async function removeAppointmentPages(db, response, context) {
  if (!response.page) return;
  context.assertCurrent?.();
  const tx = db.transaction(S.appointmentReplicaState, "readwrite"), done = transactionDone(tx);
  tx.objectStore(S.appointmentReplicaState).delete(`appointment-page:${canonicalizeJson([context.realmId, context.actor.storeId, response.page.id])}`);
  await done;
}
