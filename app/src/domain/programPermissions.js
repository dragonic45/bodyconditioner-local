import {
  ClinicDataError,
  DATA_ERROR_CODES,
  MANAGER_ROLES,
  VERIFIED_STAFF_AUTHORIZATION_SOURCES,
} from "./returnCyclesBenefits.js";
import { isPairedLocalActor, isPairedLocalAuthorizationSource } from "./offlineAuthorization.js";

// Local-first saves must enforce the same catalog author boundary as the hub.
// Keep the original actor/grant on the outbox; a later transport user is not
// the author of an already recorded catalog edit.
export function assertProgramMutationActor(actor) {
  if (!String(actor?.id ?? "").trim()
    || actor.authenticated !== true
    || !MANAGER_ROLES.includes(actor.role)
    || !VERIFIED_STAFF_AUTHORIZATION_SOURCES.includes(actor.authorizationSource)
    || (isPairedLocalAuthorizationSource(actor.authorizationSource) && !isPairedLocalActor(actor))) {
    throw new ClinicDataError(
      DATA_ERROR_CODES.FORBIDDEN,
      "프로그램·시간·가격 변경은 로그인한 본사 또는 실장·원장만 가능합니다.",
    );
  }
  return actor;
}
