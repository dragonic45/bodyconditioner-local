// These fields describe a local balance snapshot, not the purchased terms.
// Keep client provisional views and the PC's immutable-term check identical.
const mutable = new Set(["currentValue", "revision", "updatedAt", "deviceId", "lastIntentId", "lastActorId", "lastActorRole", "actorAuthenticated", "authorizationSource"]);
export const benefitAccountTerms = account => Object.fromEntries(Object.entries(account).filter(([key]) => !mutable.has(key)));
