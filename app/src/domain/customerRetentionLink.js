import { retentionDeadline } from "./employeeRetention.js";
import { customerCopyDay as day, customerCopyId as id, hashHeadquartersCustomerValue as hash } from "./headquartersCustomerScope.js";

// Local business facts only. This is neither an authenticated HQ scope nor
// consent, receive authority, a cleanup receipt, or a transmission decision.
export const CUSTOMER_RETENTION_LINK_SCHEMA = "customer-retention-link-local-v1";
export const CUSTOMER_RETENTION_MONTHS = 36;
export const retentionLinkFail = (code = "CUSTOMER_RETENTION_INVALID") => {
  throw Object.assign(new Error(code), { code });
};
const fail = retentionLinkFail;
const ids = values => {
  if (!Array.isArray(values) || values.some(value => !id(value))) fail();
  if (new Set(values).size !== values.length) fail();
  return [...values].sort();
};
const text = value => typeof value === "string" && value.length <= 400 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value);
export const customerRetentionKey = (storeId, customerId) => `customer-retention-links:${JSON.stringify([storeId, customerId])}`;
export const customerRetentionRecordKey = (storeName, recordId) => JSON.stringify([storeName, recordId]);
export const customerRetentionFingerprint = hash;

export function normalizeCustomerRetentionInput(input) {
  if (!input || !id(input.customerId) || !id(input.intentId) || !id(input.modelFingerprint)) fail();
  const episodeIds = ids(input.episodeIds ?? []), visitIds = ids(input.visitIds ?? []), accountIds = ids(input.accountIds ?? []);
  const originalRecordKeys = ids(input.originalRecordKeys ?? []);
  if (!episodeIds.length && !visitIds.length && !originalRecordKeys.length) fail("CUSTOMER_RETENTION_SELECTION_REQUIRED");
  const careFacts = (input.careFacts ?? []).map(fact => {
    if (!id(fact.visitId) || !day(fact.serviceDate)) fail();
    return { visitId: fact.visitId, serviceDate: fact.serviceDate };
  });
  if (new Set(careFacts.map(f => f.visitId)).size !== careFacts.length) fail();
  const passFacts = (input.passFacts ?? []).map(fact => {
    if (!accountIds.includes(fact.accountId) || !["closed", "ongoing", "unverified"].includes(fact.state)
      || (fact.state === "closed" ? !day(fact.date) : fact.date !== null)
      || !["confirmed_date", "valid_until"].includes(fact.dateBasis ?? "confirmed_date")) fail();
    return { accountId: fact.accountId, state: fact.state, date: fact.date, dateBasis: fact.dateBasis ?? "confirmed_date" };
  });
  if (new Set(passFacts.map(f => f.accountId)).size !== passFacts.length) fail();
  const passRelation = input.passRelation ?? (accountIds.length ? "selected" : "unverified");
  if (!["selected", "not_applicable", "unverified"].includes(passRelation)
    || passRelation === "selected" && !accountIds.length || passRelation !== "selected" && accountIds.length) fail();
  const notice = input.noticeEvidence ?? { state: "unverified", label: "", appliedDate: null, reference: "" };
  if (!["recorded", "unverified"].includes(notice.state) || !text(notice.label) || !text(notice.reference)
    || (notice.appliedDate !== null && !day(notice.appliedDate))
    || notice.state === "recorded" && (!notice.label.trim() || !notice.appliedDate)) fail();
  if (notice.state === "recorded" && notice.label.includes("2026-10-07.1")) fail("CUSTOMER_RETENTION_NOTICE_HQ_EXCLUDED");
  return { customerId: input.customerId, intentId: input.intentId, modelFingerprint: input.modelFingerprint,
    linkId: input.linkId ?? null, expectedRevision: input.expectedRevision ?? null,
    episodeIds, visitIds, originalRecordKeys, accountIds, careFacts, passFacts, passRelation,
    noticeEvidence: { state: notice.state, label: notice.label.trim(), appliedDate: notice.appliedDate,
      reference: notice.reference.trim(), policyCandidateId: notice.policyCandidateId ?? null } };
}

export function relatedRetentionVisits(link, model) {
  return model.visits.filter(visit => !visit.deletedAt && (link.visitIds.includes(visit.id) || link.episodeIds.includes(visit.episodeId)));
}

export function calculateCustomerRetentionLink(link, model, asOfDate) {
  if (!day(asOfDate)) fail();
  const reasons = [], dates = [], observed = [];
  let ongoing = false;
  const observe = (name, row) => {
    if (row) observed.push({ storeName: name, recordId: row.id, revision: row.revision ?? null,
      fingerprint: hash(row) });
  };
  for (const episodeId of link.episodeIds) {
    const episode = model.episodes.find(row => row.id === episodeId && !row.deletedAt);
    if (!episode) reasons.push("RELATED_CARE_MISSING");
    else if (episode.status === "active") ongoing = true;
    else if (episode.status !== "complete") reasons.push("RELATED_CARE_STATE_UNVERIFIED");
    observe("careEpisodes", episode);
  }
  const visits = relatedRetentionVisits(link, model);
  for (const visitId of link.visitIds) if (!visits.some(row => row.id === visitId)) reasons.push("RELATED_VISIT_MISSING");
  let completedCareCount = 0;
  for (const visit of visits) {
    observe("visits", visit);
    const record = model.careRecords.find(row => row.visitId === visit.id && !row.deletedAt);
    observe("careRecords", record);
    if (!record || record.status !== "complete") {
      if (link.visitIds.includes(visit.id)) reasons.push("SERVICE_FACT_UNVERIFIED");
      continue;
    }
    completedCareCount += 1;
    const fact = link.careFacts.find(value => value.visitId === visit.id);
    // An intake date or a click timestamp is not a service date. A changed
    // visit date invalidates the earlier confirmation; ordinary text edits do not.
    if (!fact || fact.visitDate !== visit.date) reasons.push("SERVICE_DATE_UNVERIFIED");
    else dates.push(fact.serviceDate);
  }
  if (!completedCareCount && !ongoing) reasons.push("SERVICE_FACT_UNVERIFIED");
  if (link.passRelation === "unverified") reasons.push("RELATED_PASS_UNVERIFIED");
  if (model.entries.some(entry => !entry.deletedAt && visits.some(visit => visit.id === entry.visitId)
    && !link.accountIds.includes(entry.accountId) && !(link.passObservedEntryIds ?? []).includes(entry.id))) {
    reasons.push("RELATED_PASS_RELATION_CHANGED");
  }
  for (const accountId of link.accountIds) {
    const account = model.accounts.find(row => row.id === accountId && !row.deletedAt);
    observe("benefitAccounts", account);
    const fact = link.passFacts.find(value => value.accountId === accountId);
    const exchanged = model.purchases.some(p => !p.deletedAt && p.exchange?.retiredAccounts?.some(a => a.accountId === accountId));
    if (!account) reasons.push("RELATED_PASS_MISSING");
    else if (account.syncState && account.syncWritable !== true) reasons.push("RELATED_PASS_CURRENT_UNVERIFIED");
    else if (exchanged) reasons.push("RELATED_PASS_EXCHANGE_REVIEW");
    else if (!fact || fact.state === "unverified") reasons.push("RELATED_PASS_UNVERIFIED");
    else if (fact.dateBasis === "valid_until") {
      if (!day(account.validUntil)) reasons.push("RELATED_PASS_END_UNVERIFIED");
      else if (account.validUntil > asOfDate) ongoing = true;
      else dates.push(account.validUntil);
    } else if (fact.validUntil !== (account.validUntil ?? null) || fact.accountStatus !== account.status) reasons.push("RELATED_PASS_END_CHANGED");
    else if (fact.state === "ongoing") ongoing = true;
    else dates.push(fact.date);
  }
  const selected = new Set(link.originalRecordKeys);
  const relatedVisitIds = new Set(visits.map(row => row.id));
  const originals = model.originals.filter(row => selected.has(row.key) || relatedVisitIds.has(row.visitId) || link.episodeIds.includes(row.episodeId));
  for (const key of selected) if (!originals.some(row => row.key === key && !row.deletedAt)) reasons.push("ORIGINAL_MISSING");
  const uniqueReasons = [...new Set(reasons)];
  const state = uniqueReasons.length ? "held" : ongoing ? "ongoing" : dates.length ? "dated" : "held";
  const anchorDate = state === "dated" ? [...dates].sort().at(-1) : null;
  return { state, reasons: uniqueReasons, anchorDate, endsAt: anchorDate ? retentionDeadline(anchorDate, CUSTOMER_RETENTION_MONTHS) : null,
    months: CUSTOMER_RETENTION_MONTHS, expired: anchorDate ? asOfDate > retentionDeadline(anchorDate, CUSTOMER_RETENTION_MONTHS) : false,
    observed, originalRefs: originals.filter(row => !row.deletedAt).map(row => ({ storeName: row.storeName, recordId: row.recordId,
      revision: row.revision ?? null, fingerprint: row.fingerprint })),
    noticeState: link.noticeEvidence.state === "recorded" ? "recorded_local_fact" : "unverified" };
}

export const customerRetentionReasonLabel = reason => ({
  RELATED_CARE_MISSING: "연결한 관리주기를 찾을 수 없습니다", RELATED_CARE_STATE_UNVERIFIED: "관리 상태 확인이 필요합니다",
  RELATED_VISIT_MISSING: "연결한 방문을 찾을 수 없습니다", SERVICE_FACT_UNVERIFIED: "실제 관리 완료 사실을 확인해주세요",
  SERVICE_DATE_UNVERIFIED: "실제 관리일을 확인해주세요", RELATED_PASS_UNVERIFIED: "관련 이용권을 확인해주세요",
  RELATED_PASS_MISSING: "연결한 이용권을 찾을 수 없습니다", RELATED_PASS_END_UNVERIFIED: "이용권 종료 사실을 확인해주세요",
  RELATED_PASS_CURRENT_UNVERIFIED: "이용권의 현재 확정 내역을 확인해주세요", RELATED_PASS_EXCHANGE_REVIEW: "교환 뒤 관련 이용권을 확인해주세요",
  RELATED_PASS_END_CHANGED: "변경된 이용권 종료 사실을 확인해주세요", ORIGINAL_MISSING: "연결한 원문을 찾을 수 없습니다",
  RELATED_PASS_RELATION_CHANGED: "같은 관리 범위의 새 이용권 사용 관계를 확인해주세요",
}[reason] ?? "관련 사실을 확인해주세요");
