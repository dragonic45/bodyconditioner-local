import { useCallback } from "react";
import { APP_EDITION } from "../domain/appEdition.js";
import { requireBusinessBinding } from "../domain/headquartersBusinessScope.js";
import { getStaffWorkRole } from "../domain/masterStoreAccess.js";
import { createBusinessNativeExchange } from "../native/businessNativeClient.js";
import { createReleaseTransferBusinessClient } from "../native/releaseTransferBusinessClient.js";
import { createReleaseVerificationBusinessClient } from "../native/releaseVerificationBusinessClient.js";
import {
  loadCommunicationsWorkspace, saveCommunicationDraft, reviewCommunicationDraft,
  prepareCommunicationBatch, settleCommunicationTarget, refreshCommunicationReceipts,
  refreshCommunicationSchedule, cancelCommunicationSchedule,
} from "../storage/headquartersCommunicationsDb.js";
import {
  loadReleaseRegistrations, prepareReleaseRegistration, loadReleaseVerificationCandidates,
  verifyReleaseRegistration, stageReleaseRegistrationProof, settleReleaseRegistration,
} from "../storage/headquartersReleaseRegistrationDb.js";
import {
  loadReleaseTransferWorkspace, readReleaseTransfer, queueReleaseTransferJob,
  rememberReleaseTransferJob, queueReleaseTransferFileVerification,
  rememberReleaseTransferFileVerification,
} from "../storage/headquartersReleaseTransferDb.js";
import {
  loadUpdateReviewWorkspace, readUpdateReview, queueUpdateReviewRequest, settleUpdateReviewRequest,
} from "../storage/headquartersUpdateReviewDb.js";

export function useReleaseAndNoticeManagement({
  businessSession, dbRef, pairedHubRef, withBusinessForeground,
}) {
  const loadHeadquartersReleaseRegistrations = useCallback(async actor => {
    const { context } = await businessSession(actor, { readOnly: true }); return loadReleaseRegistrations(dbRef.current, context);
  }, [businessSession]);
  const loadHeadquartersUpdateReviews = useCallback(async actor => {
    const { context } = await businessSession(actor, { readOnly: true }); return loadUpdateReviewWorkspace(dbRef.current, context);
  }, [businessSession]);
  const readHeadquartersUpdateReview = useCallback(async (input, actor) => {
    const { context, exchange } = await businessSession(actor); return readUpdateReview(dbRef.current, input, context, exchange);
  }, [businessSession]);
  const queueHeadquartersUpdateReview = useCallback(async (input, actor) => {
    const { context } = await businessSession(actor); return queueUpdateReviewRequest(dbRef.current, input, context);
  }, [businessSession]);
  const settleHeadquartersUpdateReview = useCallback(async (input, actor) => {
    const { context, exchange } = await businessSession(actor); return settleUpdateReviewRequest(dbRef.current, input, context, exchange);
  }, [businessSession]);
  const prepareHeadquartersReleaseRegistration = useCallback(async (input, actor) => {
    const { context, exchange } = await businessSession(actor); return prepareReleaseRegistration(dbRef.current, input, context, exchange);
  }, [businessSession]);
  const loadHeadquartersReleaseTransfers = useCallback(async actor => {
    const { context } = await businessSession(actor, { readOnly: true }); return loadReleaseTransferWorkspace(dbRef.current, context);
  }, [businessSession]);
  const readHeadquartersReleaseTransfer = useCallback(async (input, actor) => {
    const { context, exchange } = await businessSession(actor); return readReleaseTransfer(dbRef.current, input, context, exchange);
  }, [businessSession]);
  const queueHeadquartersReleaseTransfer = useCallback(async (input, actor) => {
    const { context } = await businessSession(actor); return queueReleaseTransferJob(dbRef.current, input, context);
  }, [businessSession]);
  const rememberHeadquartersReleaseTransfer = useCallback(async (input, actor) => {
    const { context } = await businessSession(actor); return rememberReleaseTransferJob(dbRef.current, input, context);
  }, [businessSession]);
  const queueHeadquartersReleaseTransferFileVerification = useCallback(async (input, actor) => {
    const { context } = await businessSession(actor); return queueReleaseTransferFileVerification(dbRef.current, input, context);
  }, [businessSession]);
  const rememberHeadquartersReleaseTransferFileVerification = useCallback(async (input, actor) => {
    const { context } = await businessSession(actor);
    return rememberReleaseTransferFileVerification(dbRef.current, input, context,
      createReleaseTransferBusinessClient(() => pairedHubRef.current, context));
  }, [businessSession]);
  const runHeadquartersReleaseTransfer = useCallback(async (method, input, actor) => {
    if (!["upload", "receive", "resume", "status", "result", "cancel", "verifyReceived", "fileVerificationStatus", "fileVerificationResult", "installEvidence", "installationStatus", "install"].includes(method)) throw new Error("지원하지 않는 파일 전달 작업입니다.");
    const { context } = await businessSession(actor);
    return createReleaseTransferBusinessClient(() => pairedHubRef.current, context)[method](input);
  }, [businessSession]);
  const manageAndroidTrialUpdate = useCallback(async (input, actor) => {
    if (APP_EDITION !== "store" || pairedHubRef.current.platform !== "windows" || getStaffWorkRole(actor) !== "director"
      || !["status", "select", "withdraw"].includes(input?.action)) {
      throw Object.assign(new Error("현재 매장 PC의 관리자로 확인해주세요."), { code: "HQ_FORBIDDEN" });
    }
    const { context } = await businessSession(actor);
    context.assertCurrent(); requireBusinessBinding(input.binding, context);
    const { binding, action, ...request } = structuredClone(input);
    const result = await createBusinessNativeExchange(() => pairedHubRef.current)({
      ...request, action: `directory.androidTrial.${action}`, storeId: actor.storeId, expectedDirectory: binding,
    });
    context.assertCurrent(); requireBusinessBinding(binding, context); return result;
  }, [businessSession]);
  const loadHeadquartersReleaseVerificationCandidates = useCallback(async (input, actor) => {
    const { context } = await businessSession(actor);
    return loadReleaseVerificationCandidates(input, context, createReleaseVerificationBusinessClient(() => pairedHubRef.current, context));
  }, [businessSession]);
  const verifyHeadquartersReleaseRegistration = useCallback(async (input, actor) => {
    const { context } = await businessSession(actor);
    return verifyReleaseRegistration(dbRef.current, input, context, createReleaseVerificationBusinessClient(() => pairedHubRef.current, context));
  }, [businessSession]);
  const stageHeadquartersReleaseRegistrationProof = useCallback(async (input, actor) => {
    const { context } = await businessSession(actor); return stageReleaseRegistrationProof(dbRef.current, input, context);
  }, [businessSession]);
  const settleHeadquartersReleaseRegistration = useCallback(async (input, actor) => {
    const { context, exchange } = await businessSession(actor); return settleReleaseRegistration(dbRef.current, input, context, exchange);
  }, [businessSession]);
  const loadHeadquartersCommunications = useCallback(actor => withBusinessForeground(async () => {
    const { context, status } = await businessSession(actor, { readOnly: true }); return loadCommunicationsWorkspace(dbRef.current, context, status);
  }), [businessSession, withBusinessForeground]);
  const saveHeadquartersCommunicationDraft = useCallback((input, actor) => withBusinessForeground(async () => {
    const { context } = await businessSession(actor); return saveCommunicationDraft(dbRef.current, input, context);
  }), [businessSession, withBusinessForeground]);
  const reviewHeadquartersCommunicationDraft = useCallback((input, actor) => withBusinessForeground(async () => {
    const { context, exchange } = await businessSession(actor); return reviewCommunicationDraft(dbRef.current, input, context, exchange);
  }), [businessSession, withBusinessForeground]);
  const prepareHeadquartersCommunicationBatch = useCallback((input, actor) => withBusinessForeground(async () => {
    const { context } = await businessSession(actor); return prepareCommunicationBatch(dbRef.current, input, context);
  }), [businessSession, withBusinessForeground]);
  const settleHeadquartersCommunicationTarget = useCallback((input, actor) => withBusinessForeground(async () => {
    const { context, exchange } = await businessSession(actor); return settleCommunicationTarget(dbRef.current, input, context, exchange);
  }), [businessSession, withBusinessForeground]);
  const refreshHeadquartersCommunicationReceipts = useCallback((input, actor) => withBusinessForeground(async () => {
    const { context, exchange } = await businessSession(actor); return refreshCommunicationReceipts(dbRef.current, input, context, exchange);
  }), [businessSession, withBusinessForeground]);
  const refreshHeadquartersCommunicationSchedule = useCallback((input, actor) => withBusinessForeground(async () => {
    const { context, exchange } = await businessSession(actor); return refreshCommunicationSchedule(dbRef.current, input, context, exchange);
  }), [businessSession, withBusinessForeground]);
  const cancelHeadquartersCommunicationSchedule = useCallback((input, actor) => withBusinessForeground(async () => {
    const { context, exchange } = await businessSession(actor); return cancelCommunicationSchedule(dbRef.current, input, context, exchange);
  }), [businessSession, withBusinessForeground]);

  return {
    loadHeadquartersReleaseRegistrations,
    loadHeadquartersUpdateReviews,
    readHeadquartersUpdateReview,
    queueHeadquartersUpdateReview,
    settleHeadquartersUpdateReview,
    prepareHeadquartersReleaseRegistration,
    loadHeadquartersReleaseTransfers,
    readHeadquartersReleaseTransfer,
    queueHeadquartersReleaseTransfer,
    rememberHeadquartersReleaseTransfer,
    queueHeadquartersReleaseTransferFileVerification,
    rememberHeadquartersReleaseTransferFileVerification,
    runHeadquartersReleaseTransfer,
    manageAndroidTrialUpdate,
    loadHeadquartersReleaseVerificationCandidates,
    verifyHeadquartersReleaseRegistration,
    stageHeadquartersReleaseRegistrationProof,
    settleHeadquartersReleaseRegistration,
    loadHeadquartersCommunications,
    saveHeadquartersCommunicationDraft,
    reviewHeadquartersCommunicationDraft,
    prepareHeadquartersCommunicationBatch,
    settleHeadquartersCommunicationTarget,
    refreshHeadquartersCommunicationReceipts,
    refreshHeadquartersCommunicationSchedule,
    cancelHeadquartersCommunicationSchedule,
  };
}
