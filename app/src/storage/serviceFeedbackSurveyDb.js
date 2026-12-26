import { STORE_NAMES as S } from '../domain/clinic.js';
import { canonicalizeJson } from '../domain/deviceSync.js';
import { getStaffWorkRole } from '../domain/masterStoreAccess.js';
import { feedbackFailure, SERVICE_FEEDBACK_QUESTION_VERSION, validateServiceFeedbackCommand, validateServiceFeedbackRecord, validateServiceFeedbackAnswers, validateServiceFeedbackQuestions } from '../domain/serviceFeedbackSurvey.js';
import { requestToPromise, transactionDone } from './clinicDb.js';
import { assertStrictTransaction } from './durableTransactions.js';
import { assertShopWriteAllowed } from '../shopPrivacy.js';

// A local-only namespace in the existing durable KV store. No schema upgrade,
// outbox, peer delivery, customer link or separate unarchived database.
const prefix = context => `local-service-feedback:v1:${encodeURIComponent(context.realmId ?? 'local')}:${encodeURIComponent(context.actor.storeId)}:`;
const draftKey = context => `${prefix(context)}draft:${encodeURIComponent(context.actor.id)}`;
const recordKey = (context, id) => `${prefix(context)}saved:${id}`;
function authorize(context, { draftPreservation = false } = {}) {
  context.assertCurrent?.();
  const actor = context.actor;
  if (context.edition !== 'store' || actor?.authenticated !== true || !actor.id || !actor.storeId
    || !['director', 'therapist'].includes(getStaffWorkRole(actor)) || !['desktop_client', 'windows_tablet'].includes(context.deviceKind)) {
    throw feedbackFailure('SERVICE_FEEDBACK_AUTH', '현재 매장 PC에서 직원으로 로그인한 뒤 후기를 확인해주세요.');
  }
  // The content remains customer work even though its envelope is in syncMeta.
  // Existing typed draft preservation has the same limited privacy exception
  // as other recovery drafts; it never posts a completed record.
  if (!draftPreservation) assertShopWriteAllowed([S.intakes]);
}
export function assertServiceFeedbackCurrent(context) { authorize(context); return { storeId: context.actor.storeId }; }
function transaction(db, mode = 'readonly') {
  if (!db) throw feedbackFailure('SERVICE_FEEDBACK_STORAGE', '이 PC의 자료 보관 준비를 확인해주세요.');
  const tx = db.transaction([S.syncMeta], mode, mode === 'readwrite' ? { durability: 'strict' } : undefined);
  if (mode === 'readwrite') assertStrictTransaction(tx);
  const done = transactionDone(tx); done.catch(() => {});
  return { tx, store: tx.objectStore(S.syncMeta), done };
}
function savedRow(row, context) {
  if (!row || row.schema !== 'BC-LOCAL-SERVICE-FEEDBACK-ROW-1' || row.realmId !== (context.realmId ?? null)
    || row.storeId !== context.actor.storeId || row.id !== recordKey(context, row.record?.id) || typeof row.command !== 'string') {
    throw feedbackFailure('SERVICE_FEEDBACK_STORAGE', '후기 보관 형식을 확인하지 못했습니다. 원문을 덮어쓰지 않았습니다.');
  }
  const value = validateServiceFeedbackRecord(row.record);
  const original={schema:'BC-SERVICE-FEEDBACK-COMMAND-1',id:value.id,questionVersion:value.questionVersion,questions:value.questions,answers:value.answers,answeredAt:value.answeredAt};
  if(row.command!==canonicalizeJson(original))throw feedbackFailure('SERVICE_FEEDBACK_STORAGE','후기 원문과 보관 요청이 다릅니다. 원문을 덮어쓰지 않았습니다.');
  if (value.status !== 'saved' || value.storeId !== context.actor.storeId) throw feedbackFailure('SERVICE_FEEDBACK_SCOPE', '다른 매장의 후기를 표시할 수 없습니다.');
  return value;
}
export async function listServiceFeedbackSurveys(db, context) {
  authorize(context); const { store, done } = transaction(db), start = `${prefix(context)}saved:`;
  const rows = await requestToPromise(store.getAll(IDBKeyRange.bound(start, `${start}\uffff`))); await done; authorize(context);
  return rows.map(row => savedRow(row, context)).sort((a, b) => b.savedAt.localeCompare(a.savedAt) || b.id.localeCompare(a.id));
}
export async function readServiceFeedbackSurvey(db, id, context) {
  authorize(context); const { store, done } = transaction(db);
  const row = await requestToPromise(store.get(recordKey(context, id))); await done; authorize(context);
  return row ? savedRow(row, context) : null;
}
export async function saveServiceFeedbackSurvey(db, input, context) {
  authorize(context); const command = validateServiceFeedbackCommand(input), original = canonicalizeJson(command);
  const { tx, store, done } = transaction(db, 'readwrite');
  try {
    const key = recordKey(context, command.id), previous = await requestToPromise(store.get(key)); authorize(context);
    if (previous) {
      const record = savedRow(previous, context);
      if (previous.command !== original || record.operator.id !== context.actor.id) throw feedbackFailure('SERVICE_FEEDBACK_REQUEST_CHANGED', '같은 보관 요청의 답변이나 입력 담당이 다릅니다. 기존 후기는 유지했습니다.');
      await done; authorize(context); return record;
    }
    const now = context.now?.() ?? new Date().toISOString();
    const record = validateServiceFeedbackRecord({ schema: 'BC-SERVICE-FEEDBACK-1', id: command.id, storeId: context.actor.storeId,
      storeName: context.storeName ?? '', questionVersion: command.questionVersion, questions: command.questions, answers: command.answers,
      answeredAt: command.answeredAt, savedAt: now, operator: { id: context.actor.id, displayName: context.actor.displayName ?? context.actor.name ?? '' }, inputMode: 'store_pc', status: 'saved' });
    authorize(context); store.add({ id: key, schema: 'BC-LOCAL-SERVICE-FEEDBACK-ROW-1', storeId: record.storeId, realmId: context.realmId ?? null, command: original, record });
    await done; authorize(context); return structuredClone(record);
  } catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
}
export async function readServiceFeedbackDraft(db, context) {
  authorize(context); const { store, done } = transaction(db), key = draftKey(context);
  const row = await requestToPromise(store.get(key)); await done; authorize(context);
  if (!row) return null;
  if (row.schema !== 'BC-LOCAL-SERVICE-FEEDBACK-DRAFT-1' || row.id !== key || row.operatorId !== context.actor.id || row.storeId !== context.actor.storeId
    || row.realmId !== (context.realmId ?? null)) throw feedbackFailure('SERVICE_FEEDBACK_STORAGE', '이 직원의 후기 초안을 확인하지 못했습니다.');
  validateServiceFeedbackAnswers(row.answers); validateServiceFeedbackQuestions(row.questions);
  if(typeof row.questionVersion!=='string'||!row.questionVersion)throw feedbackFailure('SERVICE_FEEDBACK_INVALID','후기 초안의 질문 버전을 확인해주세요.');
  if (row.pendingCommand) { validateServiceFeedbackCommand(row.pendingCommand); if(canonicalizeJson(row.pendingCommand.answers)!==canonicalizeJson(row.answers)||canonicalizeJson(row.pendingCommand.questions)!==canonicalizeJson(row.questions))throw feedbackFailure('SERVICE_FEEDBACK_INVALID','후기 초안과 보관 요청의 원문이 다릅니다.'); }
  return structuredClone(row);
}
export async function saveServiceFeedbackDraft(db, input, context) {
  authorize(context, { draftPreservation: true });
  const answers = validateServiceFeedbackAnswers(input.answers), questions = validateServiceFeedbackQuestions(input.questions);
  const pendingCommand = input.pendingCommand ? validateServiceFeedbackCommand(input.pendingCommand) : null;
  if(input.questionVersion!==SERVICE_FEEDBACK_QUESTION_VERSION||pendingCommand&&(canonicalizeJson(pendingCommand.answers)!==canonicalizeJson(answers)||canonicalizeJson(pendingCommand.questions)!==canonicalizeJson(questions)))throw feedbackFailure('SERVICE_FEEDBACK_INVALID','후기 초안과 보관 요청의 원문이 다릅니다. 기존 초안은 유지됩니다.');
  const { tx, store, done } = transaction(db, 'readwrite');
  try {
    authorize(context, { draftPreservation: true });
    store.put({ id: draftKey(context), schema: 'BC-LOCAL-SERVICE-FEEDBACK-DRAFT-1', operatorId: context.actor.id, storeId: context.actor.storeId,
      realmId: context.realmId ?? null, questionVersion: input.questionVersion, questions, answers, pendingCommand, updatedAt: context.now?.() ?? new Date().toISOString() });
    await done; authorize(context, { draftPreservation: true }); return { saved: true };
  } catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
}
export async function clearServiceFeedbackDraft(db, context) {
  authorize(context); const { store, done } = transaction(db, 'readwrite'); store.delete(draftKey(context)); await done; authorize(context);
}
