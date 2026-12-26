import { createHash } from "node:crypto";
import { canonicalizeJson } from "../../src/domain/deviceSync.js";

export const WORKROOM_REFERENCE_PROJECTION_VERSION = 2;

function text(value) {
  return String(value ?? "").trim();
}

function positiveInteger(value, fallback = 0) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : fallback;
}

function sameStore(value, storeId, fallback = true) {
  const candidate = text(value?.storeId);
  return candidate ? candidate === storeId : fallback;
}

function stable(items) {
  return items.sort((left, right) => String(left.id).localeCompare(String(right.id), "ko"));
}

function customerProjection(payload, storeId) {
  const customer = payload?.customer ?? payload;
  const id = text(customer?.id ?? payload?.customerId ?? payload?.id);
  if (!id || !sameStore(payload, storeId) || !sameStore(customer, storeId)) return null;
  const phone = text(customer?.phone ?? customer?.phoneNumber ?? customer?.contact);
  return {
    id,
    displayName: text(customer?.displayName ?? customer?.name) || id,
    phoneLast4: phone.replace(/\D/gu, "").slice(-4) || null,
    active: customer?.archived !== true && customer?.deleted !== true,
  };
}

function visitProjections(payload, customerId, storeId) {
  if (!Array.isArray(payload?.visits)) return [];
  return payload.visits.flatMap((visit) => {
    const id = text(visit?.id ?? visit?.visitId);
    const owner = text(visit?.customerId) || customerId;
    if (!id || owner !== customerId || !sameStore(visit, storeId)) return [];
    return [{
      id,
      customerId,
      occurredAt: text(visit?.occurredAt ?? visit?.visitedAt ?? visit?.startAt ?? visit?.date) || null,
      status: text(visit?.status) || "unknown",
      responsibleStaffId: text(visit?.responsibleStaffId ?? visit?.therapistId) || null,
    }];
  });
}

function programProjection(payload, recordId, storeId) {
  const program = payload?.program ?? payload;
  const id = text(program?.id ?? recordId);
  if (!id || !sameStore(program, storeId)) return null;
  return {
    id,
    displayName: text(program?.displayName ?? program?.name) || id,
    minutes: positiveInteger(program?.minutes ?? program?.durationMinutes ?? program?.duration, 0),
    preparationMinutes: positiveInteger(program?.preparationMinutes ?? program?.bufferBeforeMinutes, 0),
    color: text(program?.color) || "blue",
    active: program?.active !== false && program?.archived !== true,
  };
}

function staffProjection(staff, storeId) {
  const id = text(staff?.id ?? staff?.staffId);
  if (!id || text(staff?.storeId) !== storeId) return null;
  const employmentState = text(staff?.employmentState ?? staff?.employment_state) || "active";
  return {
    id,
    displayName: text(staff?.displayName ?? staff?.name) || id,
    role: text(staff?.role),
    active: employmentState === "active",
  };
}

export function createWorkroomReferenceProjector({ hub, securityStore, now = () => new Date() } = {}) {
  if (typeof hub?.listRecordHeads !== "function" || typeof securityStore?.listStaffDirectory !== "function") {
    throw new TypeError("reference projector requires hub heads and staff directory");
  }

  function snapshot({ storeId = "STORE-DEFAULT" } = {}) {
    const normalizedStoreId = text(storeId);
    if (!normalizedStoreId) throw new TypeError("storeId is required");
    const customerHeads = hub.listRecordHeads("customerWorkspaces");
    const programHeads = hub.listRecordHeads("programs");
    const allStaff = securityStore.listStaffDirectory({ includeInactive: true });
    const customers = [];
    const visits = [];
    for (const head of customerHeads) {
      if (head.tombstone) continue;
      const customer = customerProjection(head.payload, normalizedStoreId);
      if (!customer) continue;
      customers.push(customer);
      visits.push(...visitProjections(head.payload, customer.id, normalizedStoreId));
    }
    const programs = programHeads.flatMap((head) => {
      if (head.tombstone) return [];
      const program = programProjection(head.payload, head.recordId, normalizedStoreId);
      return program ? [program] : [];
    });
    const staff = allStaff.flatMap((value) => {
      const projected = staffProjection(value, normalizedStoreId);
      return projected ? [projected] : [];
    });
    const revision = Math.max(1,
      customerHeads.filter((head) => head.tombstone || sameStore(head.payload, normalizedStoreId))
        .reduce((sum, head) => sum + positiveInteger(head.revision, 0), 0)
      + programHeads.filter((head) => head.tombstone || sameStore(head.payload?.program ?? head.payload, normalizedStoreId))
        .reduce((sum, head) => sum + positiveInteger(head.revision, 0), 0)
      + allStaff.filter((member) => text(member?.storeId) === normalizedStoreId)
        .reduce((sum, member) => sum + positiveInteger(member.authVersion ?? member.staffAuthVersion, 1), 0));
    const timestamp = typeof now === "function" ? now() : now;
    const generatedAt = timestamp instanceof Date ? timestamp.toISOString() : new Date(timestamp).toISOString();
    const projection = {
      contractVersion: WORKROOM_REFERENCE_PROJECTION_VERSION,
      projectionType: "reservation_reference_catalog",
      realmId: hub.realmId,
      storeId: normalizedStoreId,
      revision,
      complete: true,
      generatedAt,
      staff: stable(staff),
      customers: stable(customers),
      programs: stable(programs),
      visits: stable(visits),
    };
    return Object.freeze({
      ...projection,
      fingerprint: `sha256:${createHash("sha256").update(canonicalizeJson(projection)).digest("base64url")}`,
    });
  }

  return Object.freeze({ snapshot });
}
