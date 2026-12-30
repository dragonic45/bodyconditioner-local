#!/usr/bin/env node

import { copyFile, cp, mkdir, readFile, rm, stat, lstat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join, resolve, relative, isAbsolute, sep } from "node:path";
import { spawnSync } from "node:child_process";
import { isBuiltin } from "node:module";
import { fileURLToPath } from "node:url";
import { verifyPairedHubStartup } from "./verify-paired-hub-startup.mjs";
import { QR_UPSTREAM_LICENSE } from "./lib/thirdPartyNotices.mjs";
import { pinAndroidApkTools, verifyAndroidApkSignature } from "./lib/androidApkVerification.mjs";
import { createPayrollBasisReleaseAsset } from "./lib/staffPayrollBasisRelease.mjs";
import { STAFF_PAYROLL_BASIS_ASSET } from "../src/domain/headquartersPayrollBasis.js";
import { localHubSourcePlan, assertLocalHubStage, localHubOverrides, speechModules } from "./lib/localHubRuntime.mjs";

const nodeMajor = Number.parseInt(process.versions.node.split(".")[0], 10);
const args = process.argv.slice(2);
const usage = "Usage: stage-paired-hub-runtime.mjs [--local-only] [--check | [--android-apk=PATH] [--require-platform-release]]";
const seenOptions = new Set();
for (const arg of args) {
  const option = arg.startsWith("--android-apk=") ? "--android-apk" : arg;
  if (!["--local-only", "--check", "--android-apk", "--require-platform-release"].includes(option)
    || seenOptions.has(option) || (option === "--android-apk" && (!arg.startsWith("--android-apk=") || !arg.slice("--android-apk=".length).trim()))) {
    throw new Error(usage);
  }
  seenOptions.add(option);
}
const checkOnly = seenOptions.has("--check");
const localOnly = seenOptions.has("--local-only");
let expectedAndroidPackageId = "kr.co.bodyconditioner.charting.demo.debug";
if (localOnly) expectedAndroidPackageId = "kr.co.bodyconditioner.charting.demo.local";
if (checkOnly && args.length !== (localOnly ? 2 : 1)) throw new Error(usage);
if (localOnly && seenOptions.has("--store-development-speech")) throw new Error(usage);
const androidApkArg = args.find(arg => arg.startsWith("--android-apk="))?.slice("--android-apk=".length)
  ?? (localOnly ? process.env.BC_LOCAL_ANDROID_APK?.trim() : undefined);
const requirePlatformRelease = seenOptions.has("--require-platform-release");
if (!localOnly) throw new Error('Only --local-only is supported in this source release.');

if (!Number.isInteger(nodeMajor) || nodeMajor < 24) {
  throw new Error(`Fold 연결 도우미는 node:sqlite가 포함된 Node 24 이상으로 빌드해야 합니다. 현재 ${process.version}`);
}

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const runtimeRoot = join(projectRoot, "src-tauri", "resources", localOnly ? "paired-hub-local" : "paired-hub");
const serverTarget = join(runtimeRoot, "server", "local-hub");
const headquartersTarget = join(runtimeRoot, "server", "headquarters");
const scriptTarget = join(runtimeRoot, "scripts");
const domainTarget = join(runtimeRoot, "src", "domain");
const qrModuleSource = join(projectRoot, "node_modules", "qrcode-generator");
const qrModuleTarget = join(runtimeRoot, "node_modules", "qrcode-generator");
const runtimeNodeModules = Object.freeze(["@peculiar/asn1-asym-key", "@peculiar/asn1-cms", "@peculiar/asn1-csr", "@peculiar/asn1-ecc",
  "@pinojs/redact", "@zone-eu/mailsplit", "atomic-sleep", "encoding-japanese",
  "iconv-lite", "imapflow", "ip-address", "libbase64",
  "libmime", "libqp", "on-exit-leak-free", "pino",
  "pino-abstract-transport", "pino-std-serializers", "postal-mime", "process-warning",
  "quick-format-unescaped", "real-require", "safe-stable-stringify", "safer-buffer",
  "smart-buffer", "socks", "sonic-boom", "split2",
  "thread-stream",
  "@peculiar/asn1-pfx", "@peculiar/asn1-pkcs8", "@peculiar/asn1-pkcs9", "@peculiar/asn1-rsa", "@peculiar/asn1-schema",
  "@peculiar/asn1-x509", "@peculiar/asn1-x509-attr", "@peculiar/asn1-x509-post-quantum", "@peculiar/utils", "@peculiar/x509",
  "asn1js", "pvtsutils", "pvutils", "reflect-metadata", "tslib", "tsyringe"]);
const androidPackageTarget = join(runtimeRoot, "server", "android-package");
const androidApkToolingWork = join(asciiTempRoot(), localOnly ? "bodyconditioner-local-android-stage-apk" : "bodyconditioner-android-stage-apk");
const defaultAndroidSdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || "";
const defaultBuildTools = join(defaultAndroidSdk, "build-tools", "36.0.0");
const defaultJava = process.env.JAVA_HOME
  ? join(process.env.JAVA_HOME, "bin", process.platform === "win32" ? "java.exe" : "java")
  : "java.exe";
const serverFiles = [
  "administratorCredentialCustody.js",
  "administratorCredentialStorage.js",
  "administratorIdentityAccess.js",
  "administratorIdentityBridge.js",
  "administratorIdentityBrowser.js",
  "administratorIdentityJournal.js",
  "androidInstallPortal.js",
  "androidPackageService.js",
  "androidTrialPackageHost.js",
  "appointmentPaging.js",
  "appointmentReceiver.js",
  "appointmentSyncService.js",
  "assignedChartExport.js",
  "assignedChartImport.js",
  "audioService.js",
  "audioStore.js",
  "recordingHistory.js",
  "authenticatedSyncAdapter.js",
  "benefitBaselineAdoption.js",
  "benefitCustomerMemoCleanup.js",
  "benefitLedger.js",
  "benefitLedgerValidation.js",
  "benefitSyncService.js",
  "bookingCalendarApi.js",
  "bookingCalendarOutbox.js",
  "bookingGmailOrigin.js",
  "bookingGoogle.js",
  "bookingGoogleAuth.js",
  "bookingNaver.js",
  "bookingSourceStore.js",
  "bookingSyncService.js",
  "centralAccountClosureBridge.js",
  "centralEmailEntryStorage.js",
  "centralLoginLane.js",
  "centralSocialLoginBridge.js",
  "centralSocialLoginStorage.js",
  "chartLiveRelay.js",
  "clinicArchiveService.js",
  "clinicRecoveryService.js",
  "closeRequestService.js",
  "customerBusinessSurveyIntake.js",
  "customerDataRequestDeviceResults.js",
  "customerDataRequestEditProjection.js",
  "customerDataRequestManagedProjection.js",
  "customerDataRequestService.js",
  "customerDataUseControl.js",
  "customerDevicePresentations.js",
  "customerPortalRequests.js",
  "customerSelfIntakeService.js",
  "customerSignatureRuntime.js",
  "customerSignatureService.js",
  "customerSurveyReceiver.js",
  "customerTerminalLedgerAccess.js",
  "customerTerminalSessions.js",
  "desktopAppSessions.js",
  "desktopAuthorityServices.js",
  "desktopBridge.js",
  "desktopChannel.js",
  "desktopEntryConfiguration.js",
  "desktopSignedPcRoutes.js",
  "directStoreOffice.js",
  "directorPinRecovery.js",
  "directoryAuthority.js",
  "emergencyAuthorization.js",
  "expiredCentralLogin.js",
  "firstRunRecovery.js",
  "httpServer.js",
  "index.js",
  "lanApprovalSession.js",
  "liveCaptionService.js",
  "pcApiController.js", "pcApiBudget.js", "pcApiSpeech.js",
  "managedEmployeeAccessFileGuard.js",
  "managedEmployeeAccessFiles.js",
  "managedStaffPayStatementFiles.js",
  "masterActorGrants.js",
  "mobileAccountAuthorization.js",
  "mobileCentralLoginBridge.js",
  "mobileWorkroomHub.js",
  "nearbyDiscoveryServer.js",
  "lanServiceAdvertisement.js",
  "offlineOnly.js",
  "pairedTlsServer.js",
  "pairingQrPage.js",
  "pcAutomaticLogin.js",
  "pcEmailSessionStore.js",
  "pcLocalWorkCredentials.js",
  "pcSessionRelease.js",
  "pcSignInJournal.js",
  "recordingBackend.js",
  "runtimeInstallationFormats.js",
  "sajuTrialNative.js",
  "scheduledNoticeOfflineScope.js",
  "sqliteHub.js",
  "staffEnrollment.js",
  "staffFieldAccess.js",
  "localFieldRelay.js",
  "staffHttpsRelay.js",
  "staffPinRecovery.js",
  "storeSelfRegistrationBridge.js",
  "syntheticSecurityStore.js",
  "windowsSignInRegistry.js",
  "workroomAuthorityClient.js",
  "workroomReferenceProjection.js"
];

const integrationFiles = [];
const headquartersFiles = [
  "storeWorkEntitlementNative.js",
  "accountHistoryRetirement.js",
  "connectionPackage.js",
  "directoryAuthorityProjection.js",
  "directoryIdentityLinkSource.js",
  "employeeBackupCleanupFiles.js",
  "employeeBackupPrivateStorage.js",
  "pcEnrollmentStorage.js",
  "releaseTransferNative.js",
  "releaseVerificationProof.js",
  "serverCertificateRenewal.js",
  "storageInspection.js",
  "supabase/deploymentProfile.js"
];

const scriptLibraryFiles = [
  "androidApkVerification.mjs",
  "androidClientFormats.mjs",
  "androidCompiledFormats.mjs",
  "androidPackageVerification.mjs",
  "androidReleaseVerification.mjs",
  "desktopEntryRelease.mjs",
  "embeddedClientFormats.mjs",
  "headquartersCertificates.mjs",
  "headquartersFirstConnectionSecrets.mjs",
  "headquartersRuntimePackage.mjs",
  "localRecoveryConfiguration.mjs",
  "localRecoveryHelperServer.mjs",
  "nsisExtractionVerification.mjs",
  "receivedAndroidPackageSource.mjs",
  "releaseFormatDeclarations.mjs",
  "releaseTransferFiles.mjs",
  "releaseTransferHttp.mjs",
  "releaseTransferJobs.mjs",
  "releaseVerification.mjs",
  "releaseVerificationJobCustody.mjs",
  "releaseVerificationProducer.mjs",
  "staffPayrollBasisManifest.mjs",
  "staffPayrollBasisRelease.mjs",
  "windowsAuthenticodeVerification.mjs",
  "windowsAuthenticodeVerification.ps1",
  "windowsInstallerProtocol.mjs"
];
const verificationScripts = [
  "stage-suite-addons.mjs",
  "start-local-recovery-helper.mjs",
  "verify-paired-hub-startup.mjs"
];
const recoveryUiFiles = ["index.html", "app.js", "style.css"];

const domainFiles = [
  "administratorIdentityRecovery.js",
  "appointmentMigration.js",
  "appointmentResolution.js",
  "appointmentSyncProtocol.js",
  "appointmentVisit.js",
  "benefitAccountTerms.js",
  "benefitBaselineReview.js",
  "benefitCustomerMemoCleanup.js",
  "benefitNativeProtocol.js",
  "benefitResolution.js",
  "benefitSyncProtocol.js",
  "benefitSyncReplica.js",
  "benefitTransactions.js",
  "benefitUsage.js",
  "benefitUsagePolicy.js",
  "benefitUsageSummary.js",
  "benefitWriteBasis.js",
  "bookingCalendarPlan.js",
  "bookingNotice.js",
  "businessSurveySubmission.js",
  "centralSessionPolicy.js",
  "centralSocialMembership.js",
  "chartDocuments.js",
  "chartLive.js",
  "closeRequestProtocol.js",
  "customerAccountOverview.js",
  "customerDataRequestCleanup.js",
  "customerDataRequestDeviceResults.js",
  "customerDataRequestFingerprint.js",
  "customerDataRequestGeneralInformation.js",
  "customerDataRequestLedger.js",
  "customerDataRequestManagedProof.js",
  "customerDataRequestProtocol.js",
  "customerDataRequestSyncProtocol.js",
  "customerDataUseControl.js",
  "customerHeadquartersRequestDraft.js",
  "customerLedger.js",
  "customerListArchive.js",
  "customerPaperPolicy.js",
  "customerSelfIntake.js",
  "customerSelfIntakePresentation.js",
  "customerSelfIntakeSubmission.js",
  "customerSignatureConsent.js",
  "customerSignatures.js",
  "customerSurveyEncryption.js",
  "customerTerminalLedger.js",
  "customerTerminalSearch.js",
  "customerWorkspaceVersion.js",
  "dailyCloseContract.js",
  "dailyCloseSourceBasis.js",
  "deviceSyncVersion.js",
  "employeeAccessFiles.js",
  "employeeDataCases.js",
  "fieldVisit.js",
  "headquartersAndroidClientFormats.js",
  "headquartersAndroidFormats.js",
  "headquartersAndroidInstallation.js",
  "headquartersAndroidRelease.js",
  "headquartersAuthentication.js",
  "headquartersClientFormats.js",
  "headquartersCustomerAccess.js",
  "headquartersCustomerScope.js",
  "headquartersDirectory.js",
  "headquartersMasterSession.js",
  "headquartersOperatingSettings.js",
  "headquartersPayrollBasis.js",
  "headquartersPc.js",
  "headquartersPcRenewal.js",
  "headquartersReceivedFileVerification.js",
  "headquartersReleaseCatalog.js",
  "headquartersReleaseEvidence.js",
  "headquartersReleaseFormats.js",
  "headquartersReleaseInstallation.js",
  "headquartersReleaseRegistration.js",
  "headquartersReleaseTransfer.js",
  "headquartersSupport.js",
  "headquartersSupportAttachments.js",
  "headquartersSupportDiagnostics.js",
  "headquartersUpdateReview.js",
  "localAppointments.js",
  "localPinWorkIdentity.js",
  "localRuntime.js",
  "masterStoreAccess.js",
  "mobileWorkroom.js",
  "noticeRequestScheduling.js",
  "offlineAuthorization.js",
  "pcAccountLifecycle.js",
  "programCopyPolicy.js",
  "programCopyUsage.js",
  "publicDesktopSubscription.js",
  "returnCyclesBenefits.js",
  "serviceFeedbackSurvey.js",
  "staffBonusPeriods.js",
  "staffBonusWithholding.js",
  "staffPayStatementFiles.js",
  "staffPayrollBasisCatalog.js",
  "staffSocialInsuranceRules.js",
  "staffWithholding.js",
  "staffWithholdingTable.js",
  "storeBillingProvider.js",
  "storeBusinessHardEntitlement.js",
  "storeIdentity.js",
  "storePlanGrant.js",
  "storePlans.js",
  "storePresentation.js",
  "storeReleasePolicy.js",
  "storeSubscription.js",
  "storeSubscriptionPricePolicy.js",
  "storeTrial.js",
  "storeUsage.js",
  "storeWorkEntitlement.js",
  "voiceRecording.js",
  "webServiceFeedback.js",
  "websiteAccount.js",
  "websiteMemberProfile.js",
  "windowsInstallationResult.js"
];

const sharedFiles = [
  "ai-advice/adviceMemoryContract.js",
  "ai-advice/approvedSummaryContract.js",
  "operatorConnectionHelp.js",
  "program-design/programCopyContract.js",
  "shopDate.js",
  "syncDiagnostics.js"
];

const stagedServers = localOnly ? serverFiles.filter(name => !speechModules.has(name)) : serverFiles;
const stagedDomains = localOnly ? domainFiles.filter(name => name !== "liveCaption.js") : domainFiles;
const overrides = localOnly ? await localHubOverrides(projectRoot) : new Map();
const sourceCheck = await verifySourceDependencies();
const desktopEntryAssets = new Map();
if (checkOnly) {
  if (localOnly) console.log("Local-only runtime: original audio enabled, optional PC OpenAI connection, local transcription model and private relay excluded.");
  console.log(`Paired-hub source dependencies verified: ${sourceCheck.sources} sources, ${sourceCheck.packages} packages. No resources changed; no service started.`);
  process.exit(0);
}

if (localOnly) await assertLocalHubStage(runtimeRoot);

async function stageSource(name) {
  const target = join(runtimeRoot, name);
  if (overrides.has(name)) await writeFile(target, overrides.get(name), "utf8");
  else await copyFile(join(projectRoot, name), target);
}

const [packageMetadata, platformRelease] = await Promise.all([
  readFile(join(projectRoot, "package.json"), "utf8").then(JSON.parse),
  // A local development build takes its Android identity from its own package,
  // never from the online channel's pinned .demo.debug release.
  localOnly && !requirePlatformRelease ? null
    : readFile(join(projectRoot, "src-tauri", "platform-release.json"), "utf8").then(JSON.parse),
]);
if (!localOnly || requirePlatformRelease) validatePlatformRelease(platformRelease);
if (requirePlatformRelease) {
  const [tauriConfig, windowsConfig] = await Promise.all([
    readFile(join(projectRoot, "src-tauri", "tauri.conf.json"), "utf8").then(JSON.parse),
    readFile(join(projectRoot, "src-tauri", "tauri.windows.conf.json"), "utf8").then(JSON.parse),
  ]);
  validatePlatformConfiguration({ packageMetadata, platformRelease, tauriConfig, windowsConfig });
}

let androidPackage;
if (localOnly) {
  if (androidApkArg) await assertFile(resolve(androidApkArg), "Local Android source APK");
  else androidPackage = await validateExistingAndroidPackage();
}

await Promise.all([
  mkdir(serverTarget, { recursive: true }),
  mkdir(headquartersTarget, { recursive: true }),
  mkdir(scriptTarget, { recursive: true }),
  mkdir(domainTarget, { recursive: true }),
  mkdir(qrModuleTarget, { recursive: true }),
  mkdir(androidPackageTarget, { recursive: true }),
]);

await Promise.all(stagedServers.map(name => stageSource(`server/local-hub/${name}`)));
await stageSource("server/local-hub/pcApiDemo.pcm");

// Drop only these generated public assets when the next build omits them.
// An installed PC's profile and private configuration are never touched.
if (!localOnly) for (const channel of ['stable', 'validation']) for (const filename of ['central-email-entry.config.json', 'store-self-registration.config.json']) {
  await rm(join(serverTarget, 'entry-config', channel, filename), { force: true });
}
for (const [name, bytes] of desktopEntryAssets) {
  const target = join(runtimeRoot, name);
  await mkdir(dirname(target), { recursive: true }); await writeFile(target, bytes);
}

// The public central server starts only from its own service bundle. Remove
// the obsolete staged entry, not any installed application or operational file.
if (!localOnly) await rm(join(headquartersTarget, "start.mjs"), { force: true });
await Promise.all(headquartersFiles.map(async name => {
  const target = join(headquartersTarget, name);
  await mkdir(dirname(target), { recursive: true });
  await copyFile(join(projectRoot, "server", "headquarters", name), target);
}));
await Promise.all(integrationFiles.map(async name => {
  const target = join(runtimeRoot, 'server', 'integrations', name);
  await mkdir(dirname(target), { recursive: true });
  await copyFile(join(projectRoot, 'server', 'integrations', name), target);
}));
await copyFile(
  join(projectRoot, "scripts", "start-paired-synthetic-hub.mjs"),
  join(scriptTarget, "start-paired-synthetic-hub.mjs"),
);
await Promise.all(verificationScripts.map(name => copyFile(join(projectRoot, "scripts", name), join(scriptTarget, name))));
await mkdir(join(scriptTarget, "recovery-helper-ui"), { recursive: true });
await Promise.all(recoveryUiFiles.map(name => copyFile(join(projectRoot, "scripts", "recovery-helper-ui", name), join(scriptTarget, "recovery-helper-ui", name))));

await mkdir(join(scriptTarget, "lib"), { recursive: true });
await Promise.all(scriptLibraryFiles.map(name =>
  copyFile(join(projectRoot, "scripts", "lib", name), join(scriptTarget, "lib", name))));
await copyFile(
  join(projectRoot, "src", "domain", "deviceSync.js"),
  join(domainTarget, "deviceSync.js"),
);
await copyFile(
  join(projectRoot, "src", "domain", "customerWorkspaceSync.js"),
  join(domainTarget, "customerWorkspaceSync.js"),
);

await Promise.all(stagedDomains.map(name => stageSource(`src/domain/${name}`)));

await Promise.all(sharedFiles.map(async name => {
  const target = join(runtimeRoot, "src", name);
  await mkdir(dirname(target), { recursive: true });
  await copyFile(join(projectRoot, "src", name), target);
}));
await copyFile(process.execPath, join(runtimeRoot, "bodyconditioner-paired-hub.exe"));

const nodeLicensePath = join(dirname(process.execPath), "LICENSE");
try {
  await copyFile(nodeLicensePath, join(runtimeRoot, "NODE-LICENSE.txt"));
} catch {
  throw new Error(`Node 배포 라이선스 파일을 찾지 못했습니다: ${nodeLicensePath}`);
}

await Promise.all([
  copyFile(join(qrModuleSource, "package.json"), join(qrModuleTarget, "package.json")),
  copyFile(join(qrModuleSource, "README.md"), join(qrModuleTarget, "README.md")),
  cp(join(qrModuleSource, "dist"), join(qrModuleTarget, "dist"), { recursive: true, force: true }),
]);
const qrMetadata = JSON.parse(await readFile(join(qrModuleSource, "package.json"), "utf8"));
const qrLicense = await readFile(join(projectRoot, QR_UPSTREAM_LICENSE.file));
if (qrMetadata.version !== QR_UPSTREAM_LICENSE.version || createHash("sha256").update(qrLicense).digest("hex") !== QR_UPSTREAM_LICENSE.sha256) {
  throw new Error("QR 실행 모듈의 버전별 라이선스 전문을 확인해 주세요.");
}
await copyFile(join(projectRoot, QR_UPSTREAM_LICENSE.file), join(qrModuleTarget, "LICENSE"));

for (const packageName of runtimeNodeModules) {
  await stageNodeModule(packageName);
}

await writeFile(join(runtimeRoot, "package.json"), `${JSON.stringify({
  name: "bodyconditioner-paired-hub-runtime",
  private: true,
  type: "module",
}, null, 2)}\n`, "utf8");

await writeFile(join(runtimeRoot, STAFF_PAYROLL_BASIS_ASSET), await createPayrollBasisReleaseAsset());

if (androidApkArg) {
  androidPackage = await stageAndroidPackage(
    resolve(androidApkArg),
    requirePlatformRelease ? platformRelease.android : null,
  );
} else if (!androidPackage) {
  androidPackage = await validateExistingAndroidPackage();
}
if (requirePlatformRelease) {
  validateAndroidRelease(androidPackage, platformRelease.android);
}

await writeFile(join(runtimeRoot, "runtime-manifest.json"), `${JSON.stringify({
  runtime: "Node.js",
  nodeVersion: process.versions.node,
  appPackageVersion: packageMetadata.version,
  windowsAppVersion: platformRelease?.windows.version ?? packageMetadata.version,
  embeddedAndroidVersionName: localOnly ? androidPackage.versionName : platformRelease.android.versionName,
  embeddedAndroidVersionCode: localOnly ? androidPackage.versionCode : platformRelease.android.versionCode,
  purpose: "synthetic Fold pairing helper bundled with the Windows demo installer",
  syntheticDataOnly: true,
  realCustomerDataAllowed: false,
  ...(localOnly ? { localOnly: true } : {}),
}, null, 2)}\n`, "utf8");
if (localOnly) await assertLocalHubStage(runtimeRoot);
verifyPairedHubStartup(runtimeRoot);
console.log(`Fold 연결 도우미 런타임 준비·독립 시작 검사 완료: ${runtimeRoot}`);

async function stageNodeModule(packageName) {
  if (!/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i.test(packageName)) {
    throw new Error(`Invalid runtime module name: ${packageName}`);
  }
  const source = join(projectRoot, "node_modules", ...packageName.split("/"));
  const modulesRoot = resolve(runtimeRoot, "node_modules");
  const target = resolve(modulesRoot, ...packageName.split("/"));
  const inside = relative(modulesRoot, target);
  if (!inside || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
    throw new Error(`Runtime module target is outside the staging directory: ${packageName}`);
  }
  await assertFile(join(source, "package.json"), `${packageName} package.json`);
  await rm(target, { recursive: true, force: true });
  await mkdir(dirname(target), { recursive: true });
  await cp(source, target, { recursive: true, force: true });
}

// Validate the explicit copy plan before any generated directory is changed.
// Literal dynamic imports and the explicitly listed background worker are
// included; this reads source/package metadata and never imports business code.
async function verifySourceDependencies() {
  const planned = localHubSourcePlan([
    ...stagedServers.map(name => `server/local-hub/${name}`),
    ...headquartersFiles.map(name => `server/headquarters/${name}`),
    ...integrationFiles.map(name => `server/integrations/${name}`),
    ...stagedDomains.map(name => `src/domain/${name}`),
    ...sharedFiles.map(name => `src/${name}`),
    ...scriptLibraryFiles.map(name => `scripts/lib/${name}`),
    ...verificationScripts.map(name => `scripts/${name}`),
    ...recoveryUiFiles.map(name => `scripts/recovery-helper-ui/${name}`),
    "src/domain/deviceSync.js", "src/domain/customerWorkspaceSync.js",
    "scripts/start-paired-synthetic-hub.mjs",
  ]);
  const packages = new Set([...runtimeNodeModules, "qrcode-generator"]);
  if (packages.size !== runtimeNodeModules.length + 1) throw new Error("Duplicate paired-hub runtime package");
  for (const name of planned) {
    if (name === "scripts/lib/windowsAuthenticodeVerification.ps1" || ["scripts/recovery-helper-ui/index.html", "scripts/recovery-helper-ui/style.css"].includes(name)) {
      const file = join(projectRoot, name), info = await lstat(file);
      if (!info.isFile() || info.isSymbolicLink()) throw new Error("Windows verifier must be a regular managed script");
      await readFile(file); continue; // Fixed data asset; never parse it as JS imports.
    }
    if (!/^(scripts|server|src)\/[a-zA-Z0-9_./-]+\.(mjs|js)$/.test(name) || name.split("/").includes(".."))
      throw new Error(`Unexpected paired-hub source: ${name}`);
    const source = overrides.get(name) ?? await readFile(join(projectRoot, name), "utf8");
    for (const match of source.matchAll(/\b(?:from\s+|import\s*\(\s*|import\s+)["']([^"']+)["']/g)) {
      const specifier = match[1];
      if (isBuiltin(specifier)) continue;
      if (!specifier.startsWith(".")) {
        const packageName = specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/");
        if (!packages.has(packageName)) throw new Error(`${name} -> unstaged runtime package: ${specifier}`);
        continue;
      }
      const dependency = relative(projectRoot, resolve(dirname(join(projectRoot, name)), specifier)).split(sep).join("/");
      if (!planned.has(dependency)) throw new Error(`${name} -> unstaged paired-hub dependency: ${dependency}`);
    }
  }
  for (const name of packages) {
    const metadata = JSON.parse(await readFile(join(projectRoot, "node_modules", ...name.split("/"), "package.json"), "utf8"));
    if (metadata.name !== name) throw new Error(`Runtime package name differs: ${name}`);
    for (const dependency of Object.keys({ ...metadata.dependencies, ...metadata.optionalDependencies })) {
      if (!packages.has(dependency)) throw new Error(`${name} -> unstaged runtime package: ${dependency}`);
      await assertFile(join(projectRoot, "node_modules", ...dependency.split("/"), "package.json"), dependency);
    }
  }
  return { sources: planned.size, packages: packages.size };
}

async function validateExistingAndroidPackage() {
  const [apk, manifest] = await Promise.all([
    assertFile(join(androidPackageTarget, "app.apk"), "Android update app.apk"),
    assertFile(join(androidPackageTarget, "manifest.json"), "Android update manifest.json"),
  ]);
  const metadata = JSON.parse(await readFile(manifest, "utf8"));
  if (metadata.fileName !== "app.apk" || metadata.syntheticDataOnly !== true || metadata.realCustomerDataAllowed !== false) {
    throw new Error("Android update manifest has invalid synthetic-data boundaries.");
  }
  if (metadata.packageId !== expectedAndroidPackageId) {
    throw new Error(`Android update manifest packageId must be ${expectedAndroidPackageId}.`);
  }
  assertHex64(metadata.sha256, "Android update manifest sha256");
  assertHex64(metadata.signerSha256, "Android update manifest signerSha256");
  if (localOnly && (!Number.isSafeInteger(metadata.versionCode) || metadata.versionCode < 1
      || typeof metadata.versionName !== "string" || !metadata.versionName.trim()
      || !Array.isArray(metadata.abi) || !metadata.abi.includes("arm64-v8a"))) {
    throw new Error("Local Android update metadata is invalid.");
  }
  const actual = await fileMetadata(apk);
  if (metadata.bytes !== actual.bytes || normalizeHex(metadata.sha256) !== actual.sha256) {
    throw new Error("Android update manifest does not match app.apk bytes/SHA256.");
  }
  return metadata;
}

async function stageAndroidPackage(apkPath, expectedRelease = null) {
  await assertFile(apkPath, "Android source APK");
  await mkdir(androidApkToolingWork, { recursive: true });
  const toolingApk = join(androidApkToolingWork, "source.apk");
  await copyFile(apkPath, toolingApk);
  const actual = await fileMetadata(toolingApk);
  const packageInfo = extractPackageInfo(toolingApk);
  const signerSha256 = await extractSignerSha256(toolingApk, actual, expectedRelease?.signerSha256 ?? null);
  if (packageInfo.packageId !== expectedAndroidPackageId) {
    throw new Error(`Android source APK packageId must be ${expectedAndroidPackageId}.`);
  }
  assertHex64(signerSha256, "Android source APK signer SHA-256");
  const metadata = {
    packageId: packageInfo.packageId,
    versionName: packageInfo.versionName,
    versionCode: packageInfo.versionCode,
    bytes: actual.bytes,
    sha256: actual.sha256,
    signerSha256,
    abi: packageInfo.abi,
    fileName: "app.apk",
    syntheticDataOnly: true,
    realCustomerDataAllowed: false,
  };
  if (metadata.versionCode <= 0 || !metadata.abi.includes("arm64-v8a")) {
    throw new Error("Android source APK must be an arm64 Body Conditioner package.");
  }
  if (expectedRelease) validateAndroidRelease(metadata, expectedRelease);
  await copyFile(toolingApk, join(androidPackageTarget, "app.apk"));
  await writeFile(join(androidPackageTarget, "manifest.json"), `${JSON.stringify(metadata, null, 2)}\n`, "utf8");
  console.log(`Android 업데이트 APK 고정 번들 준비 완료: ${metadata.packageId} ${metadata.versionName}/${metadata.versionCode}`);
  return metadata;
}

function validatePlatformRelease(release) {
  const android = release?.android;
  if (release?.schemaVersion !== 1
      || typeof release?.windows?.version !== "string"
      || typeof android?.versionName !== "string"
      || !Number.isSafeInteger(android?.versionCode)
      || android.versionCode < 1
      || android?.packageId !== expectedAndroidPackageId
      || !Array.isArray(android?.abi)
      || android.abi.length !== 1
      || android.abi[0] !== "arm64-v8a"
      || !Number.isSafeInteger(android?.bytes)
      || android.bytes < 1) {
    throw new Error("플랫폼 릴리스 metadata가 올바르지 않습니다.");
  }
  assertHex64(android.sha256, "Platform Android sha256");
  assertHex64(android.signerSha256, "Platform Android signerSha256");
}

function validatePlatformConfiguration({ packageMetadata, platformRelease, tauriConfig, windowsConfig }) {
  if (packageMetadata.version !== platformRelease.windows.version
      || windowsConfig.version !== platformRelease.windows.version) {
    throw new Error("Windows 패키지 버전이 플랫폼 릴리스 metadata와 다릅니다.");
  }
  if (tauriConfig.version !== platformRelease.android.versionName
      || tauriConfig.bundle?.android?.versionCode !== platformRelease.android.versionCode) {
    throw new Error("Android 빌드 입력 버전이 플랫폼 릴리스 metadata와 다릅니다.");
  }
}

function validateAndroidRelease(metadata, expected) {
  const sameAbi = Array.isArray(metadata?.abi)
    && metadata.abi.length === expected.abi.length
    && metadata.abi.every((value, index) => value === expected.abi[index]);
  if (metadata?.packageId !== expected.packageId
      || metadata?.versionName !== expected.versionName
      || metadata?.versionCode !== expected.versionCode
      || metadata?.bytes !== expected.bytes
      || normalizeHex(metadata?.sha256) !== normalizeHex(expected.sha256)
      || normalizeHex(metadata?.signerSha256) !== normalizeHex(expected.signerSha256)
      || !sameAbi) {
    throw new Error("Windows 설치본의 Android APK가 고정된 플랫폼 릴리스와 다릅니다.");
  }
}

async function assertFile(path, label) {
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) {
    throw new Error(`${label} file is missing: ${path}`);
  }
  return path;
}

async function fileMetadata(path) {
  const bytes = (await stat(path)).size;
  const contents = await readFile(path);
  return {
    bytes,
    sha256: createHash("sha256").update(contents).digest("hex").toUpperCase(),
  };
}

function extractPackageInfo(apkPath) {
  const aapt = process.env.ANDROID_AAPT || join(defaultBuildTools, "aapt.exe");
  const result = runTool(aapt, ["dump", "badging", apkPath]);
  const packageLine = result.stdout.split(/\r?\n/).find((line) => line.startsWith("package:")) ?? "";
  const nativeCodeLine = result.stdout.split(/\r?\n/).find((line) => line.startsWith("native-code:")) ?? "";
  const packageId = matchSingle(packageLine, /name='([^']+)'/, "package name");
  const versionName = matchSingle(packageLine, /versionName='([^']+)'/, "versionName");
  const versionCode = Number.parseInt(matchSingle(packageLine, /versionCode='(\d+)'/, "versionCode"), 10);
  const abi = [...nativeCodeLine.matchAll(/'([^']+)'/g)].map((match) => match[1]);
  return { packageId, versionName, versionCode, abi };
}

async function extractSignerSha256(apkPath, actual, expectedSigner) {
  const apksignerJar = process.env.ANDROID_APKSIGNER_JAR || join(defaultBuildTools, "lib", "apksigner.jar");
  const tools = await pinAndroidApkTools({ javaPath: resolve(defaultJava), apksignerPath: resolve(apksignerJar) });
  const result = await verifyAndroidApkSignature({ apkPath: resolve(apkPath), expectedBytes: actual.bytes,
    expectedSha256: actual.sha256.toLowerCase(), expectedSignerSha256: expectedSigner === null ? null : expectedSigner.toLowerCase(), tools });
  return result.verifiedSignerSha256.toUpperCase();
}

function matchSingle(text, pattern, label) {
  const match = text.match(pattern);
  if (!match) throw new Error(`Unable to read Android APK ${label}.`);
  return match[1];
}

function runTool(command, args) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(`${command} failed: ${result.error?.message || result.stderr || result.stdout}`);
  }
  return {
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

function normalizeHex(value) {
  return String(value).trim().replaceAll(":", "").toUpperCase();
}

function assertHex64(value, label) {
  const normalized = String(value).trim().toUpperCase();
  if (!/^[0-9A-F]{64}$/.test(normalized)) {
    throw new Error(`${label} must be a 64-character SHA-256 hex digest.`);
  }
  return normalized;
}

function asciiTempRoot() {
  const candidates = [
    process.env.TEMP,
    process.env.TMP,
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Temp") : null,
    "C:\\Windows\\Temp",
  ].filter(Boolean);
  return candidates.find((candidate) => /^[\x00-\x7F]+$/.test(candidate)) ?? projectRoot;
}
