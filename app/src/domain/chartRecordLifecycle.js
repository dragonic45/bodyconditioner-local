import { DEFAULT_STORE_ID } from './clinic.js';
import { getStaffWorkRole } from './masterStoreAccess.js';

const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
export const isRestorableChart = record => !!record?.deletedAt
  && record.chartTrash?.version === 1 && record.chartTrash.state === 'trashed'
  && record.chartTrash.trashedAt === record.deletedAt && !!record.chartTrash.trashedBy
  && !record.dataRequestRedacted && !record.dataRequestLocalCleanup;

export function canManageChartRecord(record, actor) {
  if (!record || !actor?.id || actor.authenticated !== true
    || (record.storeId ?? DEFAULT_STORE_ID) !== actor.storeId) return false;
  const role = getStaffWorkRole(actor);
  return role === 'director' || (role === 'therapist'
    && (record.createdByStaffId ?? record.payload?.document?.authorId) === actor.id);
}

// Reversible chart trash is distinct from customer-request erasure. Keep the
// exact text, images, authorship and visit link; never restore an erasure shell.
export function changeChartRecordLifecycle(record, customerId, intent, { actor, deviceId, now = new Date() } = {}) {
  if (!record || record.id !== intent.recordId || record.customerId !== customerId)
    fail('CHART_NOT_FOUND', '선택한 고객의 차트를 찾지 못했습니다. 목록을 다시 확인해 주세요.');
  if (!canManageChartRecord(record, actor) || !deviceId)
    fail('CHART_ACTION_FORBIDDEN', '매장관리자 또는 이 기록을 작성한 직원만 삭제·복구할 수 있습니다.');
  if (!Number.isSafeInteger(intent.expectedRevision) || intent.expectedRevision !== record.revision)
    fail('STALE_REVISION', '다른 기기에서 기록이 바뀌었습니다. 현재 기록을 확인한 뒤 다시 선택해 주세요.');
  if (!['trash', 'restore'].includes(intent.lifecycleAction))
    fail('INVALID_CHART_ACTION', '차트 삭제·복구 동작을 확인해 주세요.');
  if (record.dataRequestRedacted || record.dataRequestLocalCleanup)
    fail('CHART_NOT_RESTORABLE', '고객 요청으로 정리한 원문은 차트 휴지통에서 되살릴 수 없습니다.');
  if (intent.lifecycleAction === 'trash' && record.deletedAt)
    fail('CHART_ALREADY_TRASHED', '이미 삭제된 차트입니다. 휴지통을 확인해 주세요.');
  if (intent.lifecycleAction === 'restore' && !isRestorableChart(record))
    fail('CHART_NOT_RESTORABLE', '이 기능으로 삭제한 차트만 복구할 수 있습니다.');
  const iso = new Date(now).toISOString(), trash = intent.lifecycleAction === 'trash';
  const next = { ...structuredClone(record), revision: record.revision + 1,
    updatedAt: iso, deviceId, lastEditedByStaffId: actor.id, deletedAt: trash ? iso : null,
    chartTrash: trash ? { version: 1, state: 'trashed', trashedAt: iso, trashedBy: actor.id }
      : { ...structuredClone(record.chartTrash), state: 'restored', restoredAt: iso, restoredBy: actor.id } };
  delete next.editFence;
  return next;
}
