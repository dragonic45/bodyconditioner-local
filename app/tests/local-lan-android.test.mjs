import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";

const base = new URL("../src-tauri/gen/android/app/", import.meta.url);
const read = file => readFileSync(new URL(file, base), "utf8").replaceAll("\r\n", "\n");
const android = name => read("src/main/java/kr/co/bodyconditioner/charting/demo/" + name + ".kt");
const plugin = android("PairedHubPlugin");
const gradle = read("build.gradle.kts");
const manifest = read("src/main/AndroidManifest.xml");

function command(name) {
  const pos = plugin.indexOf("  fun " + name + "(invoke: Invoke) {");
  assert.notEqual(pos, -1, name);
  const end = plugin.indexOf("\n  }", pos);
  assert.ok(end > pos, name);
  return plugin.slice(pos, end);
}

test("Android 로컬판은 명시적 별도 설치이며 밀도 변경만 기존 화면 갱신으로 처리한다", () => {
  assert.match(gradle, /gradleProperty\("bcLocalOnly"\)\.orNull\?\.toBooleanStrict\(\) \?: false/);
  assert.match(gradle, /require\(!localOnly \|\| \(!staffPrivateInPlace && !fieldVisitDevelopment\)\)/);
  assert.match(gradle, /buildConfigField\("boolean", "BC_LOCAL_ONLY", localOnly\.toString\(\)\)/);
  assert.match(gradle, /applicationId = "kr\.co\.bodyconditioner\.charting\.demo"/);
  assert.match(gradle, /if \(localOnly\) applicationIdSuffix = "\.local"\s+else if \(fieldVisitDevelopment\)[^\n]+\s+else if \(staffPrivateInPlace\) applicationIdSuffix = "\.debug"/);
  assert.match(gradle, /"bcDensityConfig"\] = if \(localOnly\) "\|density" else ""/);
  assert.match(manifest, /android:configChanges="orientation\|keyboardHidden\|keyboard\|screenSize\|locale\|smallestScreenSize\|screenLayout\|uiMode\$\{bcDensityConfig\}"/);
  const activity = android("MainActivity");
  assert.match(activity, /onConfigurationChanged\(newConfig: Configuration\) \{\s*super\.onConfigurationChanged\(newConfig\)\s*frameResumer\.requestFrame\(\)\s*}/);
  assert.match(activity, /onPause\(\) \{\s*fieldForeground = false\s*privacyScreen\.pause\(\)[^}]*staffFieldGate\.close\(\)/);
  assert.match(plugin, /if \(gate\.occupied\(\)\) activity\.window\.addFlags\(android\.view\.WindowManager\.LayoutParams\.FLAG_SECURE\)/);
});

test("본사·개인 로그인과 외부 연동 명령은 인자나 통신 처리 전에 거부한다", () => {
  for (const name of [
    "hubEmailLogin", "hubSocialLogin", "hubStaffPrivate", "mobileWorkspace", "openFieldVisitMap",
    "closeRequestExchange", "storeTrialExchange", "storePlanExchange",
    "storeDeviceUsageStatus", "storeDeviceLeaseRenew", "storeDeviceLeaseRelease",
  ]) {
    assert.match(command(name), /\{\s*if \(BuildConfig\.BC_LOCAL_ONLY\) return invoke\.reject\(/, name);
  }
  assert.match(plugin, /val prepareRelay = !BuildConfig\.BC_LOCAL_ONLY && reserveStaffRelaySettingsCheck\(\)/);
  assert.match(plugin, /val checkPrivate = !BuildConfig\.BC_LOCAL_ONLY && reserveAutomaticStaffPrivateCheck\(\)/);
  assert.match(plugin, /fun staffPrivateRoute[^{]+\{\s*if \(BuildConfig\.BC_LOCAL_ONLY\) return null/);
  assert.match(plugin, /fun postStaffPrivate[^{]+\{\s*if \(BuildConfig\.BC_LOCAL_ONLY\) throw HubException/);
  assert.match(plugin, /if \(BuildConfig\.BC_LOCAL_ONLY && \(centralLogin \|\| path == StaffPrivateConnectionPolicy\.RELAY_SETTINGS\)\)/);
});

test("로컬 저장은 직원의 기기 권한을 확인하고 본사·PC 요청을 만들지 않는다", () => {
  for (const [commandName, statusOnly] of [["storeWorkEntitlementExchange", false], ["storeWorkEntitlementStatus", true]]) {
    assert.ok(command(commandName).split("{", 2)[1].trimStart()
      .startsWith("if (BuildConfig.BC_LOCAL_ONLY) return localStoreWork(invoke, statusOnly = " + statusOnly + ")"));
  }
  const body = plugin.slice(plugin.indexOf("  private fun localStoreWork("), plugin.indexOf("  fun storeWorkEntitlementExchange("));
  for (const part of ["LocalStoreWorkProtocol.validate(", "synchronized(authStateLock)",
    "ensureAuthenticationEntryAllowed(readOnly = true)", "localAuthorization ?: throw", "LocalStoreWorkProtocol.requireStaff(",
    "LocalLanPolicy.fieldPackage(", "lanDirectoryVerificationPending", "centralSessionActive", "pcCurrentSessionRevision",
    "offlineAuthStore.currentBenefitAuthorityVerified(", "LocalStoreWorkProtocol.requireOnlineGrant(", "decryptGrant()",
    "manager.isDeviceLocked", "staffFieldGate.occupied()", "shopPresence.requireVisible()",
    "LocalStoreWorkProtocol.reply(expected, currentBenefitBinding())"]) assert.ok(body.includes(part), part);
  assert.doesNotMatch(body + android("LocalStoreWorkProtocol"),
    /runNetworkCommand|signedPost|activeRequestGrant\(|openConnection\(|prefs\.edit\(|\/store-work-entitlement\//);
});

test("기기 등록과 PIN은 분리하고 매장 Wi-Fi에서만 서버 인증과 준비 요청을 보낸다", () => {
  assert.match(plugin, /fun allowsFieldVisitPairing\(realmId: String\) =\s*if \(BuildConfig\.BC_LOCAL_ONLY\) realmId == "demo-paired-fold"\s*else fieldVisitDevelopmentApk == \(realmId == FIELD_VISIT_DEVELOPMENT_REALM\)/);
  assert.match(plugin, /if \(!allowsFieldVisitPairing\(advertised\.realmId\)\) return@mapNotNull null/);
  assert.match(plugin, /if \(BuildConfig\.BC_LOCAL_ONLY && !allowsFieldVisitPairing\(offer\.realmId\)\) throw HubException\("REALM_MISMATCH"\)/);
  assert.match(plugin, /LanApprovalProtocol\.validateComparisonResponse\(/);
  assert.match(plugin, /LanApprovalProtocol\.validateStatusResponse\(/);
  assert.match(plugin, /TRANSPORT_WIFI\)\s*&& \(!BuildConfig\.BC_LOCAL_ONLY \|\| !caps\.hasTransport\(NetworkCapabilities\.TRANSPORT_VPN\)\)/);
  assert.match(plugin, /if \(!LocalLanPolicy\.permitsTarget\(target, HUB_PORT\)\)[^\n]+\s*if \(!isReadyWifiNetwork\(wifiNetwork\)\)[^\n]+\s*return wifiNetwork\.openConnection\(target\.toURL\(\), Proxy\.NO_PROXY\)/);
  assert.match(command("hubAuthenticate"), /signedPost\(offer, "\/auth\/v1\/login", body\)[\s\S]+offlineAuthStore\.authenticate\([\s\S]+localAuthorization = durableAuthorization/);
  assert.match(command("hubLocalAuthenticate"), /offlineAuthStore\.authenticate\([\s\S]+localAuthorization = verified/);
  assert.match(plugin, /fun decryptGrant\(\): JSONObject \{\s*if \(BuildConfig\.BC_LOCAL_ONLY\) \{[^}]+LocalLanPolicy\.matchesPinSession\([^}]+throw HubException\("AUTH_REQUIRED"\)/);
  assert.match(plugin, /fun fieldBinding\(\)[^}]+LocalLanPolicy\.fieldPackage\(activity\.packageName, BuildConfig\.DEBUG\)[^}]+requireCustomerHome\(customerSignatureBinding\(\)\)/);
  assert.match(plugin, /fun fieldPost\([^{]+\{[^}]+currentLanWifiNetworkOrNull\(\)[^}]+signHubRequest\([^}]+HubTrust\.StoredCertificate/);
  const field = command("staffField");
  assert.match(field, /BuildConfig\.BC_LOCAL_ONLY\) fieldCheck\(!input\.has\("workspaceId"\) && action != "archive"/);
  assert.match(field, /"transfer" -> session\.transfer/);
  const session = android("StaffFieldSession");
  assert.match(session, /row = access\.local\(name,pin\)[\s\S]+FIELD_NOT_PREPARED/);
  assert.match(session, /fun transfer\([^{]+\{\s*current\(\)\s*fieldCheck\(online && pending == null\)\s*return transfers\.perform\(request\)/);
});

test("등록 태블릿의 원음 요청과 직원·고객 대기 및 마이크 권한 검사는 유지한다", () => {
  assert.match(manifest, /android\.permission\.RECORD_AUDIO/);
  assert.match(manifest, /android:foregroundServiceType="microphone"/);
  const recording = command("liveCaption");
  assert.doesNotMatch(recording, /BC_LOCAL_ONLY/);
  assert.match(recording, /"tablet-arm" -> armTabletCaption/);
  assert.match(recording, /"claim" -> \{\s*customerHandoff\.policy\.requireStaffEntry\(\)\s*if \(getPermissionState\(CONSULTATION_MICROPHONE_PERMISSION_ALIAS\) == PermissionState\.GRANTED\)/);
  assert.match(plugin, /customerHandoff\.policy\.requireCustomerHome\(wait\.binding\)/);
});
