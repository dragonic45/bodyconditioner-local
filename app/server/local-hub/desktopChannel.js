// Chosen by the native executable, never by a browser request or saved preference.
// Unknown channels fail closed instead of falling back to the existing profile.
export function desktopChannelProfile(channel = process.env.BC_DESKTOP_CHANNEL ?? "stable") {
  if (!["stable", "validation", "public"].includes(channel)) throw new Error("DESKTOP_CHANNEL_INVALID");
  const validation = channel === "validation";
  const publicRelease = channel === "public";
  return Object.freeze({ channel, validation, publicRelease,
    storePort: publicRelease ? 43384 : validation ? 43284 : 43184,
    headquartersPort: publicRelease ? 43394 : validation ? 43294 : 43194,
    storeRealm: publicRelease ? "demo-paired-fold-public" : validation ? "demo-paired-fold-validation" : "demo-paired-fold",
    headquartersRealm: publicRelease ? "demo-headquarters-public" : validation ? "demo-headquarters-validation" : "demo-headquarters",
    preparedNamespace: validation ? "headquarters-validation-prepared-connections" : "headquarters-prepared-connections",
  });
}

export const DESKTOP_CHANNEL = desktopChannelProfile();

const publicPaidSurveyActions = new Set([
  "list-intakes", "read-intake", "link-intake", "purge-intakes", "survey-feedback-list", "survey-feedback-read",
]);

export function publicDesktopBridgeAllows(action, input, subscriptionActive = false) {
  if (action.startsWith("android-install-portal-") || ["pairing-qr", "pairing-refresh", "pair", "update-install-prepare",
    "android-package-status", "android-package-chunk", "live-caption"].includes(action)) return false;
  if (action === "appointment-exchange" || action.startsWith("benefit-")) return subscriptionActive;
  if (action !== "customer-signature-exchange") return true;
  const surveyAction = input?.request?.action;
  return surveyAction === "submit-pc-intake" || (subscriptionActive && publicPaidSurveyActions.has(surveyAction));
}
