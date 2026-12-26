import { saveCustomerBasic, saveIntake, upsertLatestChartSession, upsertCareRecord, completeCareRecord, saveSalesProposal, recordInternalSale, reverseInternalSale, correctInternalSale, saveProgram, deleteProgram, confirmVoiceSummary } from './clinicDb.js';
import { saveChartNotebook } from './chartNotebook.js';
import { consumeBenefits, registerBenefitAccount, postBenefitAdjustment, reverseBenefitEntry, correctBenefitEntry,
  mutateSharedNote, commitReturnVisitCycle, completeCareEpisode, upsertReturnCheckIn } from './returnCyclesBenefitsDb.js';
import { saveLocalAppointment, saveLocalAppointmentSettings } from './localAppointmentsDb.js';
import { saveLocalEditDraft } from './editDrafts.js';
import { saveProgramBundle, registerBundlePurchase, loadProgramBundles } from './programBundlesDb.js';
import { exchangeBundlePurchase } from './bundleExchangeDb.js';
import { STORE_NAMES, makeCareRecordId } from '../domain/clinic.js';
import { deleteCustomerLocally } from './customerDeletionDb.js';
import { assertCustomerDataRequestWriteAllowed } from './customerDataRequestWriteGuard.js';
import { transactionDone } from './clinicDb.js';
import { saveCustomerRegions } from './clinicDb.js';
import { saveCashLedgerEntry } from './cashLedgerDb.js';
import { saveCustomerSettlementEntry } from './customerSettlementDb.js';
import { saveCustomerLedgerEvent } from './customerLedgerDb.js';
import { isZeroManagementRecord } from '../domain/customerLedger.js';
import { assertBusinessVerificationWriteAllowed, isBusinessVerificationWrite } from './businessVerificationWriteGuard.js';

const benefitMutations = { 'benefit-use': consumeBenefits, 'benefit-register': registerBenefitAccount,
  'benefit-adjust': postBenefitAdjustment, 'benefit-reverse': reverseBenefitEntry, 'benefit-correct': correctBenefitEntry };
const customerMutations = { 'shared-note': mutateSharedNote, 'return-cycle': commitReturnVisitCycle, 'episode-complete': completeCareEpisode,
  'return-checkin': upsertReturnCheckIn, 'sale-proposal': saveSalesProposal, 'sale-record': recordInternalSale,
  'sale-reverse': reverseInternalSale, 'sale-correct': correctInternalSale };

export async function applyStorageEdit(db, edit, storageReceipt, context) {
  if (db.name !== edit.database || context.actor.id !== edit.actorId || context.actor.storeId !== edit.storeId) throw new Error('STORAGE_EDIT_AUTH_REQUIRED');
  const { args, deviceId, origin } = edit.payload;
  if (!Array.isArray(args) || !deviceId) throw new Error('STORAGE_EDIT_INVALID');
  const options = { actor: context.actor, deviceId, now: edit.createdAt, storageReceipt, assertCurrent: context.assertCurrent,
    deviceKind: 'desktop_client', realmId: context.realmId, requireBusinessWorkEntitlement: context.requireBusinessWorkEntitlement === true,
    businessWorkEntitlementOrganizationId: context.businessWorkEntitlementOrganizationId ?? null,
    businessWorkEntitlementStoreId: context.businessWorkEntitlementStoreId ?? null,
    assertBusinessWorkEntitlement: context.assertBusinessWorkEntitlement,
    businessWorkEntitlementProof: context.businessWorkEntitlementProof ?? edit.payload.businessWorkEntitlementProof ?? null,
    readSelfIntakeSource: context.readSelfIntakeSource,
    businessWorkEntitlementLocalOperation: context.businessWorkEntitlementLocalOperation === true
      || context.requireBusinessWorkEntitlement !== true && edit.payload.businessWorkEntitlementLocalOperation === true };
  if (isBusinessVerificationWrite(edit.kind)) assertBusinessVerificationWriteAllowed(options, edit.kind);
  await assertStorageEditDoesNotReplayCleanedTarget(db, edit, context);
  if (benefitMutations[edit.kind]) {
    const benefitWrite = edit.kind === 'benefit-register' ? undefined : await context.prepareBenefitWrite?.(args[0].customerId);
    context.assertCurrent?.(); return benefitMutations[edit.kind](db, args[0], { ...options, benefitWrite });
  }
  if (customerMutations[edit.kind]) return customerMutations[edit.kind](db, args[0], options);
  switch (edit.kind) {
    case 'customer-delete': return deleteCustomerLocally(db, args[0], options);
    case 'cash-ledger': return saveCashLedgerEntry(db, args[0], options);
    case 'customer-settlement': {
      if (!args[0]?.operation) return saveCustomerSettlementEntry(db, args[0], options);
      const input = args[0];
      const needsBalance = !isZeroManagementRecord(input) && !(input.operation === 'topup' && input.accountId === null);
      const benefitWrite = needsBalance ? await context.prepareBenefitWrite?.(input.customerId) : undefined;
      context.assertCurrent?.(); return saveCustomerLedgerEvent(db, input, { ...options, benefitWrite });
    }
    case 'customer-basic': return saveCustomerBasic(db, args[0], options);
    case 'customer-regions': return saveCustomerRegions(db, args[0], options);
    case 'chart': return upsertLatestChartSession(db, args[0], args[1], { ...options, origin, storageBasis: edit.payload.chartBasis });
    case 'intake': return saveIntake(db, args[0], { ...options, storageBasis: edit.payload.customerBasis, voiceIntakeDraftId: edit.payload.voiceIntakeDraftId ?? null,
      customerId: edit.payload.customerId ?? null, appointmentSelection: edit.payload.appointmentSelection ?? null, intakeRequestId: edit.payload.intakeRequestId ?? null,
      receivedIntake: edit.payload.receivedIntake ?? null });
    case 'care': return upsertCareRecord(db, args[0], args[1], args[2], { ...options, storageBasis: edit.payload.careBasis });
    case 'care-complete': return completeCareRecord(db, args[0], args[1], args[2], { ...options, storageBasis: edit.payload.careBasis });
    case 'voice-summary': return confirmVoiceSummary(db, args[0], options);
    case 'chart-draft': return saveChartNotebook(db, { ...args[0], actor: context.actor, storageReceipt, windowId: edit.windowId, stagedAt: edit.createdAt }, args[1]);
    case 'edit-draft': return saveLocalEditDraft(db, { ...args[0], windowId: edit.windowId, storageReceipt, stagedAt: edit.createdAt }, args[1]);
    case 'appointment': return saveLocalAppointment(db, args[0], options);
    case 'appointment-settings': return saveLocalAppointmentSettings(db, args[0], options);
    case 'program': return saveProgram(db, args[0], { ...options, storageBasis: edit.payload.programBasis });
    case 'program-delete': return deleteProgram(db, args[0], { ...options, storageBasis: edit.payload.programBasis });
    case 'bundle': return saveProgramBundle(db, args[0], options);
    case 'bundle-purchase': return registerBundlePurchase(db, args[0], options);
    case 'bundle-exchange': {
      const loaded = await loadProgramBundles(db, options), purchase = loaded.purchases.find(p => p.id === args[0].purchaseId);
      const benefitWrite = purchase ? await context.prepareBenefitWrite?.(purchase.customerId) : undefined;
      context.assertCurrent?.(); return exchangeBundlePurchase(db, args[0], { ...options, benefitWrite });
    }
    default: throw new Error('STORAGE_EDIT_INVALID');
  }
}

async function assertStorageEditDoesNotReplayCleanedTarget(db, edit, context) {
  const args = edit?.payload?.args;
  if (!Array.isArray(args)) return;
  let check = null;
  if (edit.kind === 'chart') {
    const customerId = edit.payload.customerId ?? args[0];
    const draft = args[1] ?? {};
    const recordId = draft.document ? draft.recordId : (edit.payload.chartBasis?.id ?? draft.recordId);
    if (recordId) check = { storeName: STORE_NAMES.chartSessions, recordId, customerId, baseRevision: edit.payload.chartBasis?.revision ?? draft.expectedRevision ?? null };
  } else if (edit.kind === 'care' || edit.kind === 'care-complete') {
    const customerId = args[0];
    const visitId = args[1];
    const draft = args[2] ?? {};
    if (visitId) check = { storeName: STORE_NAMES.careRecords, recordId: makeCareRecordId(visitId), customerId, baseRevision: edit.payload.careBasis?.revision ?? draft.expectedRevision ?? null };
  }
  if (!check?.customerId) return;
  const tx = db.transaction(STORE_NAMES.syncMeta, 'readonly');
  const done = transactionDone(tx);
  try {
    await assertCustomerDataRequestWriteAllowed(tx, {
      ...check,
      storeId: context.actor?.storeId ?? edit.storeId ?? null,
    });
    await done;
  } finally {
    await done.catch(() => undefined);
  }
}
