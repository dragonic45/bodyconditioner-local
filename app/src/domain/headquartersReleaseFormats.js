// Observed declarations from packaged source. These are not an installation,
// migration, rollback or cross-device compatibility decision.
const common = [
  { id: "deviceSync", path: "src/domain/deviceSyncVersion.js", symbol: "DEVICE_SYNC_CONTRACT_VERSION" },
  { id: "customerWorkspace", path: "src/domain/customerWorkspaceVersion.js", symbol: "CUSTOMER_WORKSPACE_VERSION" },
  { id: "localHub", path: "server/local-hub/sqliteHub.js", symbol: "LOCAL_HUB_SCHEMA_VERSION" },
  { id: "security", path: "server/local-hub/syntheticSecurityStore.js", symbol: "SYNTHETIC_SECURITY_SCHEMA_VERSION" },
];
const store = [
  { id: "workroom", path: "server/local-hub/mobileWorkroomHub.js", symbol: "MOBILE_WORKROOM_HUB_SCHEMA_VERSION" },
  { id: "benefit", path: "server/local-hub/benefitLedger.js", symbol: "BENEFIT_LEDGER_SCHEMA_VERSION" },
  { id: "audio", path: "server/local-hub/audioStore.js", symbol: "AUDIO_SCHEMA_VERSION" },
];
// Preserve already signed evidence from before the shared leaf declarations.
const previousSources = { deviceSync: "src/domain/deviceSync.js", customerWorkspace: "src/domain/customerWorkspaceSync.js" };
const exact = (value, keys) => !!value && typeof value === "object" && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value))
  && Object.keys(value).sort().join() === [...keys].sort().join();
const fail = () => { throw Object.assign(new Error("HQ_RELEASE_FORMAT_DECLARATIONS_INVALID"), { code: "HQ_RELEASE_FORMAT_DECLARATIONS_INVALID" }); };
export function releaseFormatSources(edition) {
  if (!["store", "headquarters"].includes(edition)) fail();
  return [...common, ...(edition === "store" ? store : [])].map(source => ({ ...source })).sort((a, b) => a.id < b.id ? -1 : 1);
}
export function validateReleaseFormatDeclarations(value, edition) {
  const sources = releaseFormatSources(edition);
  if (!exact(value, sources.map(source => source.id))
    || !sources.every(source => Number.isSafeInteger(value[source.id]) && value[source.id] > 0)) fail();
  return value;
}
export function validateReleaseFormatVerification(value, edition, evidence) {
  if (!exact(value, ["method", "declarations", "sources"]) || value.method !== "packaged_source_literals") fail();
  validateReleaseFormatDeclarations(value.declarations, edition);
  const sources = releaseFormatSources(edition), prefix = edition === "store" ? "paired-hub" : "resources/headquarters";
  if (!Array.isArray(value.sources) || value.sources.length !== sources.length) fail();
  for (let i = 0; i < sources.length; i++) {
    const required = sources[i], source = value.sources[i];
    const accepted = [required.path, previousSources[required.id]].filter(Boolean);
    if (!exact(source, ["id", "path", "bytes", "sha256"]) || source.id !== required.id || !accepted.some(path => source.path === `${prefix}/${path}`)
      || !Number.isSafeInteger(source.bytes) || source.bytes < 1 || typeof source.sha256 !== "string" || !/^[a-f0-9]{64}$/u.test(source.sha256)) fail();
    const file = evidence.extractedPackage.files.find(item => item.path === source.path);
    const baseline = evidence.comparison.baselines.find(item => item.source === "project" && item.path === source.path.slice(prefix.length + 1));
    if (!file || !baseline || !evidence.comparison.comparedPaths.includes(source.path)
      || file.bytes !== source.bytes || file.sha256 !== source.sha256
      || baseline.bytes !== source.bytes || baseline.sha256 !== source.sha256) fail();
  }
  return value;
}
