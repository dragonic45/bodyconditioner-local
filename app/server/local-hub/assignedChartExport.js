import { chartLiveRelay } from './chartLiveRelay.js';
import { importAssignedChart } from './assignedChartImport.js';
import { validateChartLiveRequest } from '../../src/domain/chartLive.js';
import { validChartDay, validateChartBlocks } from '../../src/domain/chartDocuments.js';
import { isSyncEligibleCustomer } from '../../src/domain/customerWorkspaceSync.js';
import { isCustomerListArchived } from '../../src/domain/customerListArchive.js';
import { activeCustomerUseTargets } from '../../src/domain/customerDataUseControl.js';

const workspace = 'customerWorkspaces';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = value => typeof value === 'string' && value.length > 0 && value.length <= 160 && value.trim() === value;
const chartId = value => id(value) && value.startsWith('CHART-DOC-') && uuid.test(value.slice(10));
const time = value => typeof value === 'string' ? Date.parse(value) : NaN;
const deadline = row => row.expiresAt == null ? Infinity : time(row.expiresAt);
const valid = (row, at) => !row.deletedAt && !row.archivedAt && !row.revokedAt && !row.tombstone && !row.trashed
  && !row.cancelledAt && !row.canceledAt && !['cancelled','canceled','expired','revoked','deleted'].includes(row.status)
  && deadline(row) > at;
function deny(code = 'ASSIGNED_CHART_DENIED', statusCode = 403) {
  throw Object.assign(new Error(code), { code, statusCode });
}

function authorize({hub, securityStore, grant, body, staffPrivateOnly, now, localAssigned}) {
  const at = +now();
  const {deviceId, requestActorId:staffId, requestAuthGrantId:authGrantId, storeId, realmId} = body;
  if (![deviceId, staffId, authGrantId, storeId, realmId].every(id) || !Number.isFinite(at)
    || hub.boundary?.syntheticDataOnly !== true || hub.realmId !== realmId || securityStore.realmId !== realmId
    || body.syntheticDataOnly !== !localAssigned || body.realCustomerDataAllowed !== localAssigned
    || body.contractVersion !== (localAssigned ? 2 : 1)) deny();
  const input = {deviceId, staffId, authGrantId, storeId};
  const current = staffPrivateOnly ? securityStore.verifyStaffPrivateGrant(input) : securityStore.verifyAuthGrant(input);
  const device = securityStore.getDeviceAuthorizationBinding(deviceId);
  const staff = securityStore.listStaffDirectory({includeInactive:true}).find(person => person.id === staffId);
  if (device?.status !== 'active' || device.customerOnly || device.deviceId !== deviceId || device.realmId !== realmId
    || device.storeId !== storeId || !['android','foldable'].includes(device.platform)
    || !Number.isSafeInteger(device.grantEpoch) || staff?.employmentState !== 'active' || staff.deletedAt
    || staff.storeId !== storeId || !['director','therapist'].includes(staff.role)) deny();
  for (const proof of [grant, current]) {
    if (proof?.ok !== true || proof.kind !== 'request' || proof.realmId !== realmId || proof.staffId !== staffId
      || proof.deviceId !== deviceId || proof.storeId !== storeId || proof.role !== staff.role
      || proof.grantEpoch !== device.grantEpoch || !(time(proof.issuedAt) <= at && time(proof.expiresAt) > at)) deny();
  }
  return {realmId, storeId, staffId, deviceId, at, localAssigned, role:staff.role, displayName:staff.displayName || staffId,
    authVersion:staff.authVersion, grantEpoch:device.grantEpoch, authorityInstanceId:device.authorityInstanceId,
    deviceFingerprint:device.publicKeyFingerprint ?? null,
    until:Math.min(at + 8 * 3600000, time(grant.expiresAt), time(current.expiresAt))};
}

// Copy only the current drawing primitives. Never clone a payload, original, author or edit fence.
function drawings(source = {}) {
  const output = {};
  for (const view of ['front','back','face','tmj','sides']) {
    const marks = source?.[view];
    if (!Array.isArray(marks)) continue;
    output[view] = [];
    for (const mark of marks) {
      if (!id(mark?.id) || !['point','line','brush','text'].includes(mark.tool) || !Array.isArray(mark.points) || !mark.points.length
        || !mark.points.every(p => Number.isFinite(p?.x) && Number.isFinite(p?.y))) continue;
      const item = {tool:mark.tool, points:mark.points.map(({x,y}) => ({x,y}))};
      for (const key of ['id','symptom','severity','color','label','size','text']) {
        if (typeof mark[key] === 'string' || Number.isFinite(mark[key])) item[key] = mark[key];
      }
      output[view].push(item);
    }
  }
  return output;
}

function projectChart(row) {
  const doc = row.payload?.document;
  if (!Number.isSafeInteger(row.revision) || row.revision < 1) return null;
  const {id, customerId, storeId, visitId, revision} = row;
  if (doc == null && id === 'CHART-' + visitId && row.payload) {
    const chart = {id, customerId, storeId, visitId, revision, payload:{annotationsByView:drawings(row.payload.annotationsByView)}};
    if (typeof row.payload.memo === 'string') chart.payload.memo = row.payload.memo;
    if (typeof row.assessment === 'string') chart.assessment = row.assessment;
    for (const key of ['createdAt','updatedAt']) if (Number.isFinite(time(row[key]))) chart[key] = new Date(row[key]).toISOString();
    return chart;
  }
  if (!chartId(row.id) || doc?.version !== 1
    || typeof doc.date !== 'string' || !validChartDay(doc.date) || !['pc','mobile'].includes(doc.origin)
    || !Number.isFinite(time(doc.at)) || !validateChartBlocks(doc.blocks)) return null;
  const blocks = doc.blocks.map(({id,text,bold,color,size,kind}) =>
    ({id,text,bold,color,size,...(kind === 'paragraph' ? {kind} : {})}));
  return {id, customerId, storeId, visitId, revision, payload:{
    document:{version:1, date:doc.date, at:new Date(doc.at).toISOString(), origin:doc.origin, blocks},
    annotationsByView:drawings(row.payload.annotationsByView)}};
}

function conflicts(hub) {
  return new Set(hub.listConflicts().filter(row => row.storeName === workspace && row.status !== 'resolved')
    .map(row => row.recordId));
}

function assigned(hub, head, actor, blocked) {
  const {realmId, storeId, staffId, at} = actor;
  const data = head?.payload, customer = data?.customer, customerId = head?.recordId;
  const same = row => row?.storeId === storeId && (row.realmId == null || row.realmId === realmId)
    && row.synthetic !== false && row.realCustomerDataAllowed !== true;
  if (!id(customerId) || blocked.has(customerId) || head.realmId !== realmId || head.storeName !== workspace
    || head.tombstone !== false || !same(data) || data.synthetic !== true || data.id !== customerId
    || data.customerId !== customerId || (data.schemaVersion ?? data.workspaceVersion) !== 1
    || !valid(data, at) || !same(customer) || !isSyncEligibleCustomer(customer) || customer.id !== customerId
    || !valid(customer, at) || isCustomerListArchived(customer) || typeof customer.name !== 'string' || !customer.name.trim()
    || !Array.isArray(data.visits) || !Array.isArray(data.chartSessions) || !Array.isArray(data.careRecords ?? [])
    || activeCustomerUseTargets(hub.customerDataUseControls(storeId, customerId)).length) return null;

  // A later change or a tie with another owner invalidates the whole assignment.
  // Only a visit can confer access. A chart author or editor never confers it.
  const visits = [], ids = new Set();
  let latest = -Infinity, disputed = false;
  for (const row of data.visits) {
    if (!same(row) || row.customerId !== customerId || !id(row.id) || ids.has(row.id)) return null;
    ids.add(row.id);
    const stamp = time(row.updatedAt ?? row.visitedAt ?? row.createdAt);
    if (!Number.isFinite(stamp) || stamp > at) return null;
    const own = row.responsibleStaffId === staffId && (row.therapistId == null || row.therapistId === staffId)
      && valid(row, at);
    if (stamp > latest) { latest = stamp; disputed = !own; }
    else if (stamp === latest && !own) disputed = true;
    if (own) visits.push({row, stamp});
  }
  if (disputed || !visits.length) return null;
  visits.sort((a,b) => b.stamp - a.stamp || a.row.id.localeCompare(b.row.id));
  const visitIds = new Set();
  let until = Math.min(actor.until, deadline(customer), deadline(data));
  for (const {row} of visits) {
    visitIds.add(row.id);
    until = Math.min(until, deadline(row));
  }
  const charts = [], existing = new Set();
  // The workspace also carries a canonical care owner. It may veto a visit,
  // but care notes, bookings and editor metadata can never grant access.
  for (const care of data.careRecords ?? []) {
    if (visitIds.has(care?.visitId) && (!same(care) || care.customerId !== customerId
      || [care.responsibleStaffId, care.therapistId].some(owner => owner != null && owner !== staffId))) return null;
  }
  for (const row of data.chartSessions) {
    if (!same(row) || row.customerId !== customerId || !id(row.id) || existing.has(row.id)) return null;
    existing.add(row.id);
    if (row.responsibleStaffId && row.responsibleStaffId !== staffId && !(time(row.updatedAt) < latest)) return null;
    if (!visitIds.has(row.visitId) || !valid(row, at)) continue;
    if ([row.responsibleStaffId, row.therapistId, row.createdByStaffId, row.payload?.document?.authorId]
      .some(owner => owner != null && owner !== staffId)) continue;
    const chart = projectChart(row);
    if (chart) {
      charts.push(chart);
      until = Math.min(until, deadline(row));
    }
  }
  return {until, existing, customer:{id:customerId, name:customer.name, visitId:visits[0].row.id,
    visitIds:[...visitIds], charts}};
}

function preview(context, actor, input) {
  const {hub} = context;
  const {customerId, records} = validateChartLiveRequest(input);
  if (records.some(row => !Number.isFinite(time(row.at)))) deny('INVALID_ASSIGNED_REQUEST', 400);
  const references = records.map(({recordId,date,baseRevision}) => ({recordId,date,baseRevision}));
  let visitId;
  // The existing relay invokes this again when a PC reads the preview.
  const stillAuthorized = () => {
    try {
      const current = authorize(context);
      const scope = assigned(hub, hub.getRecordHead(workspace, customerId), current, conflicts(hub));
      if (!scope || (visitId && visitId !== scope.customer.visitId)) return false;
      visitId = scope.customer.visitId;
      return references.every(ref => chartId(ref.recordId) && (ref.baseRevision === 0
        ? !scope.existing.has(ref.recordId)
        : scope.customer.charts.some(chart => chart.id === ref.recordId && chart.revision === ref.baseRevision
          && chart.payload.document.date === ref.date)));
    } catch { return false; }
  };
  if (!stillAuthorized()) deny();
  const newIds = new Set(references.filter(ref => ref.baseRevision === 0).map(ref => ref.recordId));
  if (newIds.size && hub.listRecordHeads(workspace).some(head =>
    head.payload?.chartSessions?.some(row => newIds.has(row.id)))) deny();
  const {storeId, deviceId, staffId, displayName, role} = actor;
  const clean = records.map(({recordId,date,at,baseRevision,blocks}) => ({
    recordId,date,at:new Date(at).toISOString(),baseRevision,
    blocks:blocks.map(({id,text,bold,color,size}) => ({id,text,bold,color,size}))}));
  chartLiveRelay(hub).exchange({...input, records:clean},
    {storeId,deviceId,staffId,displayName,role,origin:'mobile'}, stillAuthorized);
}

// Entry only after the paired TLS handler has verified the signed envelope and nonce.
export function exchangeAssignedCharts({hub, securityStore, body, grant, staffPrivateOnly = false, now = Date.now,
  allowAssignedImport = false, assertFieldCurrent = null, localAssigned = false}) {
  if (localAssigned) {
    if (localAssigned !== true || staffPrivateOnly || typeof assertFieldCurrent !== 'function') deny();
    assertFieldCurrent();
  }
  const {scope, ...input} = body.request;
  const {version, customerId, sessionId, sequence} = input;
  const listing = scope === 'assigned-charts-v1';
  if (scope === 'assigned-import-v1') {
    // Only listener-owned capabilities count. Never accept switches from the signed request body.
    if (allowAssignedImport !== true || (staffPrivateOnly !== true && typeof assertFieldCurrent !== 'function')) deny();
    const context = {hub, securityStore, grant, staffPrivateOnly, now, localAssigned, body};
    return importAssignedChart({hub, request:input, current() {
      if (!staffPrivateOnly) assertFieldCurrent();
      const actor = authorize(context);
      const head = hub.getRecordHead(workspace, customerId);
      const assignment = assigned(hub, head, actor, conflicts(hub));
      if (!assignment || assignment.customer.visitId !== input.visitId) deny();
      return {head, actor, assignment};
    }});
  }
  if (version !== 1 || !id(sessionId) || !uuid.test(sessionId) || !Number.isSafeInteger(sequence) || sequence < 1
    || (listing ? customerId !== 'assigned' || Object.keys(input).length !== 4
      : scope !== 'assigned-preview-v1' || !id(customerId) || customerId === 'assigned')) deny('INVALID_ASSIGNED_REQUEST', 400);
  const {realmId, storeId, deviceId, requestActorId, requestAuthGrantId, syntheticDataOnly, realCustomerDataAllowed, contractVersion} = body;
  const context = {hub, securityStore, grant, staffPrivateOnly, now, localAssigned,
    body:{realmId,storeId,deviceId,requestActorId,requestAuthGrantId,syntheticDataOnly,realCustomerDataAllowed,contractVersion}};
  const actor = authorize(context);
  const output = {ok:true,version,realmId,storeId,customerId,sessionId,sequence,
    syntheticDataOnly:!localAssigned,realCustomerDataAllowed:localAssigned,staffId:actor.staffId};
  if (!listing) {
    preview(context, actor, input);
    return {...output, previews:[]};
  }
  const blocked = conflicts(hub);
  const customers = [];
  let until = actor.until, bytes = 0;
  for (const head of hub.listRecordHeads(workspace)) {
    const item = assigned(hub, head, actor, blocked);
    if (!item) continue;
    bytes += Buffer.byteLength(JSON.stringify(item.customer));
    if (bytes > 512 * 1024) deny('RESPONSE_TOO_LARGE', 413);
    until = Math.min(until, item.until);
    customers.push(item.customer);
  }
  const result = {...output, issuedAt:new Date(actor.at).toISOString(), expiresAt:new Date(until).toISOString(), customers};
  if (Buffer.byteLength(JSON.stringify(result)) > 512 * 1024) deny('RESPONSE_TOO_LARGE', 413);
  if (!(+now() < until)) deny();
  return result;
}
