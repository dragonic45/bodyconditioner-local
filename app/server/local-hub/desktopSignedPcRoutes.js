import { headquartersDeploymentProfile } from "../headquarters/supabase/deploymentProfile.js";

// The native launcher pins this environment value after removing inherited
// BC_* values. Keep the client-only read inside a removable initializer so an
// Edge bundle that drops the native transports never reads process.env.
function nativePrefix() {
  const channel = process.env.BC_DESKTOP_CHANNEL ?? "stable";
  return `/functions/v1/${headquartersDeploymentProfile(channel === "public" ? "stable" : channel).functionName}`;
}
export const DESKTOP_SIGNED_PC_PUBLIC_PREFIX = /* @__PURE__ */ nativePrefix();
