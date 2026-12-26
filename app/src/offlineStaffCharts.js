import { STORE_NAMES as S } from './domain/clinic.js';
import { pairedActorMatchesStatus } from './domain/offlineAuthorization.js';
import { getLocalCanonicalAvailability } from './pairedSessionLifecycle.js';
import { isCustomerListArchived } from './domain/customerListArchive.js';
import { activeCustomerUseTargets } from './domain/customerDataUseControl.js';
import { customerUseControlRows } from './storage/customerDataUseControlDb.js';
import { requestToPromise as read } from './storage/clinicDb.js';
import { updatePrivateChartDraft } from './storage/chartNotebook.js';
import { DEVICE_SYNC_STATE_ID } from './storage/deviceSyncDb.js';
import { validChartDay } from './domain/chartDocuments.js';
import { hasLocalDraft } from './charting/notebookModel.js';

export function offlineDenied() {
  return Object.assign(new Error('직원 인증과 담당 범위를 다시 확인해 주세요. 기기에 보관된 기록은 지우지 않았습니다.'), { code: 'OFFLINE_CHART_SCOPE' });
}

const current = (value, now) => value == null || Date.parse(value) > now;
export function mayReadOfflineCharts({ actor, status, deviceId, staff, presence, now = Date.now() }) {
  return !!(actor?.authenticated === true && actor.id && actor.storeId && actor.storeId === status?.storeId
    && ['therapist', 'director'].includes(actor.role)
    && deviceId && actor.deviceId === deviceId && actor.realmId === status.realmId
    && presence?.protected === false && !status.customerOnly && !status.reauthRequired && !status.recoveryReviewRequired
    && status.authorityRecoveryState !== 'review_required'
    && getLocalCanonicalAvailability(status, { deviceId, allowWhileConnected: true }).available
    && pairedActorMatchesStatus(actor, status)
    && staff?.id === actor.id && staff.storeId === actor.storeId && staff.role === actor.role
    && staff.employmentState === 'active' && !staff.deletedAt && staff.localCredentialAvailable === true
    && current(status.centralSessionExpiresAt, now) && current(actor.centralSessionExpiresAt, now)
    && (actor.authorizationSource !== 'paired-native-local-pin' || current(actor.grantExpiresAt, now))
    && current(status.localAuthorizationExpiresAt, now) && current(staff.localCredentialExpiresAt, now));
}

function bookingOwner(row, settings, now) {
  if (row.status !== 'booked' || !validChartDay(row.date) || !Number.isInteger(row.end)
    || row.end < 1 || row.end > 1440 || Date.parse(row.date + 'T00:00:00+09:00') + row.end * 60000 <= now
    || !row.segments?.length || settings?.storeId !== row.storeId) return null;
  const ids = row.segments.map(part => settings.therapists?.find(person =>
    person.id === part.therapistId && person.active === true)?.staffId);
  if (!ids[0] || ids.some(id => id !== ids[0]) || row.fieldVisit && row.fieldVisit.staffId !== ids[0]) return null;
  return ids[0];
}

const chartOwner = row => row.responsibleStaffId || row.createdByStaffId || row.payload?.document?.authorId;
const valid = (row, now) => !row.deletedAt && !row.archivedAt && !row.revokedAt && current(row.expiresAt, now);
const docId = id => /^CHART-DOC-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id);

// A cancellation, reassignment or tombstone can supersede a prior assignment.
// Never infer responsibility from a name, the last editor or the device author.
export function projectOfflineCharts({ actor, customers, visits, charts, appointments, settings, controls = [],
  drafts = new Map(), now = Date.now(), detail = false }) {
  const result = [];
  const groups = new Map();
  const sameStore = row => row.storeId === actor.storeId && (!row.realmId || row.realmId === actor.realmId);
  for (const customer of customers) {
    if (customer?.id && sameStore(customer) && valid(customer, now) && !isCustomerListArchived(customer))
      groups.set(customer.id, { customer, evidence: [], visits: new Map(), charts: [] });
  }
  const group = row => sameStore(row) && groups.get(row.customerId);
  const add = (target, row, owner, time, kind) => {
    const at = Date.parse(time);
    target.evidence.push({ at: Number.isFinite(at) ? at : Infinity,
      owner: valid(row, now) && Number.isFinite(at) && at <= now ? owner : null, kind });
  };
  for (const visit of visits) {
    const target = group(visit);
    if (!target) continue;
    if (valid(visit, now) && visit.responsibleStaffId === actor.id && visit.id) target.visits.set(visit.id, visit);
    if (visit.responsibleStaffId || visit.deletedAt)
      add(target, visit, visit.responsibleStaffId, visit.updatedAt ?? visit.visitedAt ?? visit.createdAt, '방문');
  }
  for (const row of appointments) {
    const target = group(row);
    if (target && row.syncDisposition !== 'local_original_only')
      add(target, row, bookingOwner(row, settings, now), row.updatedAt ?? row.createdAt, '예약');
  }
  const existingIds = new Set(charts.map(row => row.id));
  for (const row of charts) {
    const target = group(row);
    if (!target) continue;
    const owner = chartOwner(row);
    const visitAllowed = !row.visitId || target.visits.has(row.visitId);
    if (owner || row.deletedAt) add(target, row, visitAllowed ? owner : null,
      row.deletedAt || row.responsibleStaffId ? row.updatedAt : row.createdAt ?? row.updatedAt, '차트');
    if (valid(row, now) && visitAllowed
      && (owner === actor.id || !owner && row.visitId)
      && (!row.payload?.document?.authorId || row.payload.document.authorId === actor.id)
      && (!row.createdByStaffId || row.createdByStaffId === actor.id)) target.charts.push(row);
  }
  const restrictions = activeCustomerUseTargets(controls, { storeId: actor.storeId });
  for (const [id, item] of groups) {
    const { customer, evidence } = item;
    const blocked = restrictions.filter(row => row.customerId === id);
    if (blocked.some(row => [S.customers, S.visits, S.chartSessions, S.localAppointments].includes(row.storeName))) continue;
    evidence.sort((a, b) => b.at - a.at);
    const latest = evidence[0];
    if (latest && evidence.some(row => row.at === latest.at && row.owner !== actor.id)) continue;
    const owned = new Map(item.charts.map(row => [row.id, row]));
    const records = (drafts.get(id)?.records ?? []).filter(row => row && !row.legacy && !row.remoteDeleted && !row.trashed
      && !row.deletedAt && docId(row.id) && (!row.visitId || item.visits.has(row.visitId))
      && (!existingIds.has(row.id) || owned.has(row.id))
      && (!row.storeId || row.storeId === actor.storeId) && (!row.deviceId || row.deviceId === actor.deviceId)
      && (!row.realmId || row.realmId === actor.realmId) && current(row.expiresAt, now)
      && (!row.saved || row.saved.storeId === actor.storeId && row.saved.customerId === id && owned.has(row.id)
        && row.saved.id === row.id && !row.saved.deletedAt)
      && (!row.customerId || row.customerId === id) && (!row.authorId || row.authorId === actor.id)
      && row.draft?.content?.blocks && hasLocalDraft(row));
    if (!latest && !records.length) continue;
    const label = { id, name: customer.name, reason: latest?.kind ?? '내 초안', draftCount: records.length };
    if (!detail) { result.push(label); continue; }
    const eligibleVisits = [...item.visits.values()].sort((a,b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    result.push({ ...label, visitId: eligibleVisits[0]?.id ?? null, visitIds: [...item.visits.keys()],
      charts: item.charts, drafts: { version: 1, records }, assigned: !!latest });
  }
  return result;
}

const scopeStores = [S.syncState, S.syncMeta, S.localAppointmentSettings, S.localAppointments,
  S.customers, S.visits, S.chartSessions];

// Never return data to an editor that locked during a read.
export async function readOfflineCharts(db, { actor, assertCurrent }, customerId = null) {
  assertCurrent();
  const scope = await readScope(db.transaction(scopeStores, 'readonly'), actor, customerId);
  assertCurrent();
  return scope;
}

async function readScope(tx, actor, customerId) {
  const store = name => tx.objectStore(name);
  const related = name => read(customerId ? store(name).index('customerId').getAll(customerId) : store(name).getAll());
  const [profile, meta, settings, appointments, customers, visits, charts] = await Promise.all([
    read(store(S.syncState).get(DEVICE_SYNC_STATE_ID)), read(store(S.syncMeta).getAll()),
    read(store(S.localAppointmentSettings).get(actor.storeId)),
    read(store(S.localAppointments).index('storeId').getAll(actor.storeId)),
    customerId ? read(store(S.customers).get(customerId)).then(row => [row]) : read(store(S.customers).getAll()),
    related(S.visits), related(S.chartSessions),
  ]);
  if (!profile?.hubConfigured || profile.realmId !== actor.realmId || profile.deviceId !== actor.deviceId) throw offlineDenied();
  const byKey = new Map(meta.filter(row => row.localOnly === true).map(row => [row.id, row.value]));
  const drafts = new Map();
  for (const customer of customers) {
    if (!customer || customer.storeId !== actor.storeId) continue;
    const key = 'chart-notebook:v1:' + JSON.stringify(['drafts', actor.realmId, actor.storeId, actor.id, actor.deviceId, customer.id]);
    const value = byKey.get(key);
    if (value?.version === 1 && Array.isArray(value.records)) drafts.set(customer.id, value);
  }
  const list = projectOfflineCharts({ actor, customers, visits, charts, appointments, settings,
    controls: customerUseControlRows(meta, actor.realmId), drafts, detail: !!customerId });
  if (!customerId) return list;
  if (list.length !== 1 || list[0].id !== customerId) throw offlineDenied();
  return list[0];
}

export function assertOfflineRecord(scope, draft) {
  const base = scope.charts.find(row => row.id === draft?.recordId);
  if (!draft?.document || !docId(draft.recordId) || Object.hasOwn(draft, 'lifecycleAction')
    || draft.visitId && !scope.visitIds.includes(draft.visitId)
    || base && (base.visitId ?? null) !== (draft.visitId ?? null)
    || !base && draft.expectedRevision !== 0
    || !scope.assigned && !scope.drafts.records.some(row => row.id === draft.recordId)) throw offlineDenied();
}

// The same employee's notebook can also hold records excluded from this view.
// Save only one edited row and never replace a filtered-out record or sibling.
export async function checkpointOfflineChart(db, access, customerId, record, draft) {
  // Admit a single immutable, local edit while the session is live. A lock can
  // hide the UI immediately without losing this input or allowing another one.
  access.assertCurrent();
  const { id, storeId, realmId, deviceId, authenticated } = access.actor;
  const actor = { id, storeId, realmId, deviceId, authenticated };
  if (!customerId || !draft || record && (record.id !== draft.recordId
    || (record.visitId ?? null) !== (draft.visitId ?? null))) throw offlineDenied();
  const edit = structuredClone(record);
  const request = structuredClone(draft);
  const context = { customerId, actor, realmId, deviceId, scope: 'drafts' };
  return updatePrivateChartDraft(db, context, scopeStores, async (tx, prior) => {
    const scope = await readScope(tx, actor, customerId);
    assertOfflineRecord(scope, request);
    if (prior && (prior.version !== 1 || !Array.isArray(prior.records))) throw offlineDenied();
    const records = prior?.records ?? [];
    if (records.some(row => row.id === request.recordId) && !scope.drafts.records.some(row => row.id === request.recordId))
      throw offlineDenied();
    const next = records.filter(row => row.id !== request.recordId);
    if (edit) next.push(edit);
    else access.assertCurrent(); // Clearing a checkpoint still needs a live session.
    return { version: 1, records: next };
  }, edit ? undefined : () => access.assertCurrent());
}
