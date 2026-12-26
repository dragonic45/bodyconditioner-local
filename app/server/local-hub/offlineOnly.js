// This edition has no central account, payment, inference or remote approval servers.
// Disabled operations fail closed. No local authority is synthesized here.
function unavailable() {
  throw Object.assign(new Error('Online services are not part of the local edition'), { code: 'LOCAL_ONLY' });
}
function closedService() {
  return Object.freeze({ handle: unavailable, invalidate() {}, reset() {}, close() {} });
}
export const CENTRAL_EMAIL_ENTRY_SCHEMA = "BC-CENTRAL-EMAIL-ENTRY-1";
export const CENTRAL_SOCIAL_ENTRY_SCHEMA = "BC-CENTRAL-SOCIAL-ENTRY-1";
export const DIRECTOR_PIN_RECOVERY_SCHEMA = "BC-DIRECTOR-PIN-RECOVERY-1";
export const createCloseRedeliveryInbox = unavailable;
export const createCloseRedeliveryWorker = unavailable;
export const createDailyCloseCustody = unavailable;
export const createDirectoryAuthorityFollower = unavailable;
export const createDirectoryCredentials = unavailable;
export const createDirectoryGateway = () => unavailable;
export const createHeadquartersConnectionSetup = closedService;
export const createHeadquartersPreparedConnectionSetup = closedService;
export const createPcEnrollmentEntry = unavailable;
export const createPcEnrollmentIssuerEntry = closedService;
export const createProtectedPcEnrollmentIssuerLoader = () => unavailable;
export const createSajuTrialLocalProvider = unavailable;
export const defaultPcEnrollmentIssuerConfigPath = () => null;
export const directorySourceKeyFingerprint = unavailable;
export const exchangeEmployeeDocuments = unavailable;
export const exchangeStorePlanGrant = unavailable;
export const exchangeStoreSubscription = unavailable;
export const exchangeStoreTrial = unavailable;
export const loadHeadquartersConnection = unavailable;
export const readCustomerPaperPolicy = unavailable;
export const recoveryEmailAddress = unavailable;
export const registeredPcInstallationContext = () => null;
export const validateCentralEmailEntryRequest = unavailable;
export const validateCentralSocialEntryRequest = unavailable;
export const verifyHeadquartersPcCertificate = unavailable;
export const verifyMobileAccountProofSignature = unavailable;
