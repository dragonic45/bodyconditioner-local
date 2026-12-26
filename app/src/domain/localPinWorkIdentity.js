// This is only the identity-state condition for an already authenticated,
// currently linked local PIN author. Callers still check the PC signature/grant,
// store scope, role, employment and authorization version. It never authorizes
// a central password login or a manager/master operation.
export const allowsLocalPinWorkIdentity = person => person?.identityState === "ready"
  || person?.role === "therapist" && person.identityState === "pending_activation";
