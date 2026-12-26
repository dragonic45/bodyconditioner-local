import { releaseRegistrationExact as exact, releaseRegistrationHashValid as hash } from './headquartersReleaseRegistration.js';
import { validateAndroidCompiledFormats } from './headquartersAndroidFormats.js';
import { validateAndroidInstallationEvidence } from './headquartersAndroidInstallation.js';

export const ANDROID_RUNTIME_INFO_SCHEMA = 'BC-ANDROID-RUNTIME-INFO-1';
export const ANDROID_UPDATE_OBSERVATION_SCHEMA = 'BC-ANDROID-UPDATE-OBSERVATION-1';
export const ANDROID_UPDATE_OBSERVATION_SEMANTICS = Object.freeze({ purpose: 'current_device_observation_only',
  installationApproval: 'not_recorded', installation: 'not_started' });
const positive = n => Number.isSafeInteger(n) && n > 0;
const sameFormats = (a, b) => Object.keys(a).every(key => a[key] === b[key]);
const fail = () => { throw Object.assign(new Error('ANDROID_RUNTIME_INFO_INVALID'), { code: 'ANDROID_RUNTIME_INFO_INVALID' }); };
const formatsValid = value => exact(value, ['clinicDatabase', 'deviceSync', 'customerWorkspace']) && Object.values(value).every(positive);

// Observations only. Native format declarations do not certify existing native
// documents, a migration, current account authority, or an installation result.
export function validateAndroidRuntimeInfo(value) {
  if (!exact(value, ['schema', 'platform', 'package', 'currentSignerSha256', 'nativeFormats', 'clientFormats', 'abi'])
    || value.schema !== ANDROID_RUNTIME_INFO_SCHEMA || value.platform !== 'android' || value.abi !== 'arm64-v8a'
    || !exact(value.package, ['packageId', 'versionName', 'versionCode'])
    || typeof value.package.packageId !== 'string' || value.package.packageId.length > 255
    || !/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/u.test(value.package.packageId)
    || typeof value.package.versionName !== 'string' || !value.package.versionName.length || value.package.versionName.length > 160
    || value.package.versionName.trim() !== value.package.versionName || /[\u0000-\u001f\u007f\u2028\u2029]/u.test(value.package.versionName)
    || !positive(value.package.versionCode) || !Array.isArray(value.currentSignerSha256)
    || value.currentSignerSha256.length < 1 || value.currentSignerSha256.length > 32
    || !value.currentSignerSha256.every((item, index, list) => hash(item) && (index === 0 || list[index - 1] < item))
    || !formatsValid(value.clientFormats)) fail();
  try { validateAndroidCompiledFormats(value.nativeFormats); } catch { fail(); }
  return value;
}

export function validateAndroidUpdateObservation(value) {
  if (!exact(value, ['schema', 'native', 'rendererFormats', 'openedClinicDatabaseVersion', 'semantics'])
    || value.schema !== ANDROID_UPDATE_OBSERVATION_SCHEMA || !formatsValid(value.rendererFormats)
    || !positive(value.openedClinicDatabaseVersion)
    || !exact(value.semantics, Object.keys(ANDROID_UPDATE_OBSERVATION_SEMANTICS))
    || !Object.entries(ANDROID_UPDATE_OBSERVATION_SEMANTICS).every(([key, expected]) => value.semantics[key] === expected)) fail();
  validateAndroidRuntimeInfo(value.native);
  return value;
}

// The candidate retains its exact registration/receipt identity. This comparison
// is not a persisted grant: future offering/installing must freshly authenticate
// the target and recheck the file, authority, drafts, and unsent documents.
export function compareAndroidUpdateObservation(request, evidence, observation) {
  validateAndroidInstallationEvidence(request, evidence);
  validateAndroidUpdateObservation(observation);
  const current = observation.native, candidate = evidence.androidPackage;
  const issues = [];
  if (candidate.packageId !== current.package.packageId) issues.push('ANDROID_UPDATE_PACKAGE_MISMATCH');
  if (!candidate.abi.includes(current.abi)) issues.push('ANDROID_UPDATE_ABI_MISMATCH');
  // Current registered candidates are single-signer. A past certificate or one
  // member of a multiple-signer set must not count as an exact current match.
  if (current.currentSignerSha256.length !== 1 || current.currentSignerSha256[0] !== evidence.expectedSignerSha256)
    issues.push('ANDROID_UPDATE_CURRENT_SIGNER_MISMATCH');
  if (!sameFormats(current.nativeFormats, evidence.androidCompiledFormatVerification.formats)) issues.push('ANDROID_UPDATE_NATIVE_FORMATS_MISMATCH');
  if (!sameFormats(current.clientFormats, observation.rendererFormats)
    || observation.openedClinicDatabaseVersion !== current.clientFormats.clinicDatabase)
    issues.push('ANDROID_UPDATE_CURRENT_CLIENT_FORMATS_MISMATCH');
  const expectedClient = evidence.androidClientFormatVerification?.report.formats;
  if (!expectedClient) issues.push('ANDROID_UPDATE_CANDIDATE_CLIENT_FORMATS_UNAVAILABLE');
  else if (!sameFormats(current.clientFormats, expectedClient)) issues.push('ANDROID_UPDATE_CLIENT_FORMATS_MISMATCH');
  return {
    schema: 'BC-ANDROID-UPDATE-COMPARISON-1',
    reference: Object.fromEntries(['organizationId', 'storeId', 'requestId', 'transferId', 'receiveId', 'jobId'].map(key => [key, evidence[key]])),
    registration: { ...evidence.registration }, apkSha256: evidence.apkFile.sha256,
    state: issues.length ? 'requires_review' : 'metadata_matched', issues,
    versionRelation: candidate.versionCode > current.package.versionCode ? 'newer' : candidate.versionCode === current.package.versionCode ? 'same' : 'older',
    semantics: { purpose: 'observed_metadata_comparison_only', installationApproval: 'not_recorded', installation: 'not_started' },
  };
}
