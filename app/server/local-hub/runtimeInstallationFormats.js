import { DEVICE_SYNC_CONTRACT_VERSION } from "../../src/domain/deviceSync.js";
import { CUSTOMER_WORKSPACE_VERSION } from "../../src/domain/customerWorkspaceSync.js";
import { validateReleaseFormatDeclarations } from "../../src/domain/headquartersReleaseFormats.js";
import { LOCAL_HUB_SCHEMA_VERSION } from "./sqliteHub.js";
import { SYNTHETIC_SECURITY_SCHEMA_VERSION } from "./syntheticSecurityStore.js";
import { MOBILE_WORKROOM_HUB_SCHEMA_VERSION } from "./mobileWorkroomHub.js";
import { BENEFIT_LEDGER_SCHEMA_VERSION } from "./benefitLedger.js";
import { AUDIO_SCHEMA_VERSION } from "./audioStore.js";

const fail = () => { throw Object.assign(new Error("HQ_RELEASE_INSTALL_FORMATS_UNAVAILABLE"), { code: "HQ_RELEASE_INSTALL_FORMATS_UNAVAILABLE" }); };
// Executing declarations plus metadata from instances already owned by this
// authenticated hub. This does not open, migrate or read any record payload.
export function readRuntimeInstallationFormats({ hub, securityStore, mobileWorkroomHub, benefitService, audioStore }) {
  const declarations = { deviceSync: DEVICE_SYNC_CONTRACT_VERSION, customerWorkspace: CUSTOMER_WORKSPACE_VERSION,
    localHub: LOCAL_HUB_SCHEMA_VERSION, security: SYNTHETIC_SECURITY_SCHEMA_VERSION, workroom: MOBILE_WORKROOM_HUB_SCHEMA_VERSION,
    benefit: BENEFIT_LEDGER_SCHEMA_VERSION, audio: AUDIO_SCHEMA_VERSION };
  try {
    for (const [key, model] of Object.entries({ localHub: hub, security: securityStore, workroom: mobileWorkroomHub, benefit: benefitService, audio: audioStore })) {
      if (typeof model?.readSchemaVersion !== "function" || model.readSchemaVersion() !== declarations[key]) fail();
    }
    return { ...validateReleaseFormatDeclarations(declarations, "store") };
  } catch { fail(); }
}
