import { createHash } from 'node:crypto';
import { makeDatedChartRecord, validChartDay, validateChartBlocks } from '../../src/domain/chartDocuments.js';
import { canonicalizeJson, createSyncOperation } from '../../src/domain/deviceSync.js';
import { CUSTOMER_WORKSPACE_STORE_NAME as workspace } from '../../src/domain/customerWorkspaceSync.js';

const session = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const transfer = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
const id = value => typeof value === 'string' && !!value && value.length <= 160 && value.trim() === value
  && !/[\u0000-\u001f\u007f]/u.test(value);
const exact = (obj, keys) => !!obj && typeof obj === 'object' && !Array.isArray(obj)
  && Object.keys(obj).length === keys.length && keys.every(key => Object.hasOwn(obj,key));
const digest = value => createHash('sha256').update(canonicalizeJson(value)).digest('hex');
function fail(code = 'ASSIGNED_CHART_DENIED', statusCode = 403) {
  throw Object.assign(new Error(code), {code, statusCode});
}
const conflict = () => fail('ASSIGNED_IMPORT_CONFLICT', 409);
const invalid = () => fail('INVALID_ASSIGNED_REQUEST', 400);
const tooLarge = () => fail('ASSIGNED_IMPORT_TOO_LARGE', 413);
const drawingViews = new Set(['front','back','sides','face','tmj']);
const markKeys = new Set(['id','tool','points','symptom','severity','color','label','size','text']);
const normalized = n => Number.isFinite(n) && n >= 0 && n <= 1;

// The canvas produces normalized point primitives, not image data, draft
// histories, unattached notes, or references to other records.
function validateDrawings(views) {
  const malformed = () => fail('INVALID_ASSIGNED_DRAWING', 400);
  if (!views || typeof views !== 'object' || Array.isArray(views)) malformed();
  let count = 0, points = 0;
  for (const [view, marks] of Object.entries(views)) {
    if (!drawingViews.has(view) || !Array.isArray(marks)) malformed();
    const seen = new Set();
    count += marks.length;
    if (count > 2048) tooLarge();
    for (const mark of marks) {
      if (!mark || !id(mark.id) || seen.has(mark.id) || Object.keys(mark).some(key => !markKeys.has(key))
        || !['brush','line','point','text'].includes(mark.tool) || !Array.isArray(mark.points)
        || !mark.points.length || (mark.tool !== 'brush' && mark.points.length !== (mark.tool === 'line' ? 2 : 1))
        || ('symptom' in mark && (typeof mark.symptom !== 'string' || !/^[a-z0-9_-]{1,64}$/i.test(mark.symptom)))
        || ('color' in mark && (typeof mark.color !== 'string' || !/^#[a-f0-9]{6}$/i.test(mark.color)))
        || ('severity' in mark && (!Number.isInteger(mark.severity) || mark.severity < 0 || mark.severity > 5))
        || ('size' in mark && (!Number.isFinite(mark.size) || mark.size < 1 || mark.size > 128))
        || ('label' in mark && (typeof mark.label !== 'string' || mark.label.length > 160))
        || ('text' in mark && typeof mark.text !== 'string')
        || (mark.tool === 'text' && !mark.text?.trim())) malformed();
      seen.add(mark.id);
      points += mark.points.length;
      if (points > 16384) tooLarge();
      for (const point of mark.points) {
        if (!exact(point, ['x','y']) || !normalized(point.x) || !normalized(point.y)) malformed();
      }
    }
  }
  return count;
}

function validate(request) {
  const {version, sessionId, sequence, action, customerId, visitId, transferId, document} = request;
  const keys = ['version','sessionId','sequence','action','customerId','visitId','transferId'];
  if (action === 'commit') keys.push('document');
  if (!exact(request, keys) || version !== 1 || !['status','commit'].includes(action)
    || !id(customerId) || customerId === 'assigned' || !id(visitId)
    || typeof sessionId !== 'string' || !session.test(sessionId)
    || !Number.isSafeInteger(sequence) || sequence < 1 || typeof transferId !== 'string' || !transfer.test(transferId)) invalid();
  if (action === 'status') return;
  if (!exact(document, ['date','blocks','annotationsByView'])
    || typeof document.date !== 'string' || !validChartDay(document.date) || !validateChartBlocks(document.blocks)
    || !document.blocks.every(block => exact(block, ['id','text','bold','color','size'])
      || (block.kind === 'paragraph' && exact(block, ['id','text','bold','color','size','kind'])))) invalid();
  const marks = validateDrawings(document.annotationsByView);
  if (!marks && !document.blocks.some(block => block.text.trim())) invalid();
  if (Buffer.byteLength(JSON.stringify(request)) > 384 * 1024) tooLarge();
}

// Stamp the private operation envelope, never the synced chart or the response.
// No login ticket, reusable grant, new plaintext copy or independent receipt DB.
function binding(actor, request) {
  const {realmId,storeId,staffId,deviceId,authorityInstanceId,grantEpoch,deviceFingerprint} = actor;
  if (!id(authorityInstanceId) || !Number.isSafeInteger(grantEpoch) || grantEpoch < 1) fail();
  return 'assigned-import-v1:' + digest([realmId,storeId,staffId,deviceId,authorityInstanceId,grantEpoch,
    deviceFingerprint,request.customerId,request.visitId,request.transferId]);
}

// Called only after the listener checked its private approval or field ticket.
export async function importAssignedChart({hub, request, current}) {
  validate(request);
  const {version,customerId,visitId,sessionId,sequence,transferId,document} = request;
  const operationId = transferId.toLowerCase(), recordId = 'CHART-DOC-' + transferId;
  const initial = current();
  const {head,actor} = initial;
  if (typeof hub.assignedChartReceipt !== 'function') fail('ASSIGNED_IMPORT_UNCONFIRMED',503);
  const {realmId,storeId,staffId,deviceId,at} = actor;
  const source = binding(actor, request);
  const stamp = document ? source + ':' + digest([source,document]) : null;
  const respond = committed => ({ok:true,version,realmId,storeId,customerId,sessionId,sequence,
    syntheticDataOnly:!actor.localAssigned,realCustomerDataAllowed:actor.localAssigned,staffId,visitId,transferId,
    state:committed ? 'committed' : 'absent',recordId:committed ? recordId : null});

  function inspect(live = current()) {
    if (binding(live.actor, request) !== source || live.actor.authVersion !== actor.authVersion
      || live.actor.role !== actor.role) fail();
    let saved;
    try { saved = hub.assignedChartReceipt(operationId); }
    catch { fail('ASSIGNED_IMPORT_UNCONFIRMED',503); }
    // A chart from another request (including a normal PC save) is never a receipt.
    let match;
    for (const item of hub.listRecordHeads(workspace)) {
      for (const row of item.payload?.chartSessions ?? []) {
        if (String(row?.id).toLowerCase() !== recordId.toLowerCase()) continue;
        if (match || item.recordId !== customerId) conflict();
        match = row;
      }
    }
    if (saved === null) {
      if (match) conflict();
      return {committed:false, head:live.head};
    }
    if (typeof saved !== 'string' || !saved.startsWith(source + ':') || (stamp && stamp !== saved)) conflict();
    if (match?.id !== recordId || match.visitId !== visitId || match.createdByStaffId !== staffId
      || match.payload?.document?.origin !== 'mobile' || match.payload.document.authorId !== staffId
      || !live.assignment.customer.charts.some(item => item.id === recordId)) conflict();
    return {committed:true,head:live.head};
  }

  const first = inspect(initial);
  if (!document || first.committed) return respond(first.committed);
  if (!Number.isSafeInteger(head.revision) || head.revision < 1 || !Number.isSafeInteger(head.revision + 1)
    || head.payload.metadata?.customerUseProjection) conflict();
  const record = makeDatedChartRecord(customerId, {recordId,visitId,expectedRevision:0,document,annotationsByView:document.annotationsByView},
    {actor:{id:staffId,displayName:actor.displayName,authenticated:true},deviceId,storeId,origin:'mobile',now:new Date(at)});
  const payload = {...head.payload,updatedAt:record.updatedAt,chartSessions:[...head.payload.chartSessions,record]};
  // Compare the original head again under BEGIN IMMEDIATE, after all asynchronous hashing.
  const assertAssignedImport = () => {
    const check = inspect();
    if (check.committed || check.head.revision !== head.revision || check.head.operationId !== head.operationId
      || check.head.payloadHash !== head.payloadHash) conflict();
    return true;
  };
  try {
    const operation = await createSyncOperation({realmId,deviceId,deviceSeq:sequence,actorId:staffId,authGrantId:stamp,
      storeName:workspace,recordId:customerId,baseRevision:head.revision,clientRevision:head.revision+1,payload},
      {operationId,now:record.createdAt});
    const result = await hub.push({contractVersion:1,realmId,deviceId,operations:[operation]}, {assertAssignedImport});
    if (inspect().committed) return respond(true);
    const ack = result?.acknowledgements?.[0];
    if (ack?.errorCode === 'BATCH_TOO_LARGE') tooLarge();
    if (ack?.status === 'rejected' || ack?.status === 'conflict') conflict();
    fail('ASSIGNED_IMPORT_UNCONFIRMED',503);
  } catch (error) {
    // A lost acknowledgement can follow a durable COMMIT. Resolve from the same journal only.
    if (['ASSIGNED_IMPORT_CONFLICT','ASSIGNED_CHART_DENIED','ASSIGNED_IMPORT_TOO_LARGE'].includes(error?.code)) throw error;
    if (inspect().committed) return respond(true);
    if (error?.code === 'BATCH_TOO_LARGE') tooLarge();
    fail('ASSIGNED_IMPORT_UNCONFIRMED',503);
  }
}
