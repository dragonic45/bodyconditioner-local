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

test("기기 등록과 일반 PIN은 매장 LAN에서 분리하고 담당 차트 전용 전송과 구분한다", () => {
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
  assert.doesNotMatch(command("hubAuthenticate") + command("hubLocalAuthenticate") + command("hubLanApproval"),
    /fieldPost\(|StaffHttpsRelayTunnel|FIELD_RELAY|provisionRelay|storedFieldRelay\(/);
  const binding = plugin.slice(plugin.indexOf("  private fun fieldBinding("), plugin.indexOf("  private fun fieldRelayKey("));
  assert.match(binding, /fieldActivity\.fieldForeground[\s\S]+!manager\.isDeviceLocked && !manager\.isKeyguardLocked && hasCompleteIdentityProfile\(\)/);
  assert.match(binding, /BuildConfig\.BC_LOCAL_ONLY && \(!manager\.isDeviceSecure \|\| home \|\| isLocalCustomerTablet\)/);
  assert.match(binding, /requireCustomerHome\(customerSignatureBinding\(\)\)[\s\S]+lanDirectoryVerificationPending[\s\S]+volatileOnly = volatileOnly/);
  const field = command("staffField");
  assert.match(field, /BuildConfig\.BC_LOCAL_ONLY\) fieldCheck\(!input\.has\("workspaceId"\) && action != "archive"/);
  assert.match(field, /"transfer" -> session\.transfer/);
  const session = android("StaffFieldSession");
  assert.match(session, /row = access\.local\(name,pin\)[\s\S]+FIELD_NOT_PREPARED/);
  assert.match(session, /fun transfer\([^{]+\{\s*current\(\)\s*fieldCheck\(online && pending == null\)\s*return transfers\.perform\(request\)/);
});

test("외부 직원 연결은 등록 PC의 LAN 준비 뒤 셀룰러 또는 선택한 외부 Wi-Fi에서 서명된 담당 차트 경로를 한 번 호출한다", () => {
  const network = plugin.slice(plugin.indexOf("  private fun fieldRelayNetwork("), plugin.indexOf("  private fun fieldPost("));
  const send = plugin.slice(plugin.indexOf("  private fun fieldPost("), plugin.indexOf("  fun mobileWorkspace("));
  const policy = plugin.slice(plugin.indexOf("internal object LocalFieldRelayPolicy"));
  for (const part of ["cm.activeNetwork", "TRANSPORT_CELLULAR", "TRANSPORT_WIFI", "TRANSPORT_VPN",
    "NET_CAPABILITY_INTERNET", "NET_CAPABILITY_VALIDATED"]) assert.ok(network.includes(part), part);
  assert.match(policy, /!vpn && !\(cell && wifi\)[\s\S]+if \(!viaRelay && !cell\) return false[\s\S]+\(cell \|\| wifi\) && internetVerified/);
  assert.match(network, /activeNetwork \?: run \{\s*fieldCheck\(!viaRelay,/);
  assert.match(send, /fieldCheck\(!viaRelay \|\| external != null,[\s\S]+fieldRelayNetwork\(viaRelay\) == external/);
  assert.match(send, /BuildConfig\.BC_LOCAL_ONLY && owner\.binding\.localAssigned[\s\S]+if \(local\) fieldRelayNetwork\(viaRelay\) else null/);
  assert.match(send, /if \(external != null\) storedFieldRelay\(\) \?: throw [^\n]+ else null\s+val network = external \?: currentLanWifiNetworkOrNull\(\) \?: throw/);
  assert.match(send, /prepareRequest\(path,owner,body,profile,external != null\)[\s\S]+signHubRequest\(profile,path,body\)[\s\S]+StaffHttpsRelayTunnel\.open\(it,network\)[\s\S]+HubTrust\.StoredCertificate[\s\S]+centralAssertCurrent = current,fieldOwner = owner/);
  assert.equal(send.match(/postJsonWithPeerCertificate\(/g)?.length, 1);
  assert.doesNotMatch(send, /rediscover|signedPost\(|postStaffPrivate|activeRequestGrant|connectStoreNetwork|retryOnConnectionFailure/);
  assert.match(policy, /const val PATH = "\/staff\/v2\/field"/);
  assert.match(policy, /requireRequest\(path,owner,body,profile\)\s+if \(external \|\| body\.opt\("action"\) != "open"\) return false\s+body\.put\("provisionRelay",true\)/);
  assert.match(policy, /"assigned-charts-v1","assigned-preview-v1","assigned-import-v1"/);
  assert.match(policy, /response\.remove\("relay"\)[\s\S]+!lanOpen[\s\S]+StaffHttpsRelayRoute::parse/);
  const field = command("staffField");
  assert.match(field, /binding\.volatileOnly\) fieldCheck\(input\.opt\("local"\) == false/);
  assert.match(field, /session\.open\(input\)[\s\S]+session\.current\(\)[\s\S]+saveFieldRelay\(it\.route,session::current\)/);
  assert.doesNotMatch(field, /put\("(?:relay|url|route|key)"/);
  assert.match(plugin, /put\("localFieldRelayReady", paired && storedFieldRelay\(\) != null\)/);
  assert.match(plugin, /cipher\.init\(Cipher\.ENCRYPT_MODE,fieldRelayKey\(true\)\)\s+cipher\.updateAAD\(fieldRelayScope\(registration\)\)/);
  assert.match(send, /code == "DEVICE_REVOKED"[\s\S]+remove\(FIELD_RELAY_DATA\)\.remove\(FIELD_RELAY_IV\)/);
});

test("외부 Wi-Fi 선택은 현재 직원의 온라인 시작 한 번에 귀속되고 PC·저장소에 전달되지 않는다", () => {
  const field = command("staffField");
  const choice = plugin.slice(plugin.indexOf("  fun takeChoice("), plugin.indexOf("  fun useRelay("));
  assert.match(choice, /localBuild && input\.opt\("action"\) == "open" && input\.opt\("local"\) == false/);
  assert.match(choice, /input\.opt\("viaRelay"\) == true[\s\S]+setOf\("action","sessionId","staffId","pin","local","viaRelay"\)[\s\S]+input\.remove\("viaRelay"\)/);
  assert.match(field, /val viaRelay = LocalFieldRelayPolicy\.takeChoice\(input,BuildConfig\.BC_LOCAL_ONLY\)[\s\S]+if \(action == "open"\) \{[\s\S]+val session = StaffFieldSession\([\s\S]+fieldPost\(body,owner,viaRelay,check\)/);
  assert.equal((plugin.match(/fieldPost\(/g) || []).length, 2);
  assert.doesNotMatch(plugin, /put(?:Boolean|String)?\("viaRelay"|var viaRelay|var fieldRelayNetwork/);
  assert.doesNotMatch(android("StaffFieldSession") + android("CustomerSignatureHandoffPolicy"), /viaRelay|provisionRelay|StaffHttpsRelayTunnel/);
});

test("직원 터널은 PC 인증서와 현재 요청을 본문 전에 검사하고 주소 변경·자동 재전송을 금지한다", () => {
  const http = plugin.slice(plugin.indexOf("  private fun postJsonWithPeerCertificate("), plugin.indexOf("  private fun canRediscoverAfter("));
  assert.match(http, /if \(fieldTunnel != null\)[\s\S]+BuildConfig\.BC_LOCAL_ONLY && path == LocalFieldRelayPolicy\.PATH && signed != null[\s\S]+fieldOwner\?\.binding\?\.localAssigned == true[\s\S]+LocalLanPolicy\.permitsTarget/);
  assert.match(http, /host == "127\.0\.0\.1"[\s\S]+leaf\.checkValidity\(\)[\s\S]+leaf == offer\.certificate\(\)/);
  assert.match(http, /connection\.instanceFollowRedirects = false[\s\S]+peer\.checkValidity\(\)[\s\S]+spkiSha256\(peer\) == offer\.spkiSha256 && peer == offer\.certificate\(\)[\s\S]+centralAssertCurrent\(\); it\.write\(bytes\)/);
  assert.match(http, /fieldOwner\.abort = [\s\S]+fieldTunnel\?\.close\(\)[\s\S]+connection\.disconnect\(\)/);
  const tunnel = android("StaffHttpsRelay");
  for (const part of ['uri.scheme == "wss"', 'uri.rawPath == "/charting-relay/v1"', 'uri.rawQuery == null',
    'network.socketFactory','network.getAllByName(hostname)', '.proxy(Proxy.NO_PROXY)', '.followRedirects(false)',
    '.followSslRedirects(false)', '.retryOnConnectionFailure(false)']) assert.ok(tunnel.includes(part),part);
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
