#!/usr/bin/env node
import { advertiseWaitingPC } from "../server/local-hub/lanServiceAdvertisement.js";
import { LOCAL_RUNTIME, PC_STT_PREVIEW } from "../src/domain/localRuntime.js";
import { DESKTOP_CHANNEL } from "../server/local-hub/desktopChannel.js";

import { readFile } from "node:fs/promises";
import { X509Certificate, createPublicKey } from "node:crypto";
import { assertPairedTlsHost, STAFF_PRIVATE_PORT } from "../server/local-hub/pairedTlsServer.js";
import { readStaffRelayConfiguration, staffRelayPhoneSettings, startStaffRelayConnector } from '../server/local-hub/staffHttpsRelay.js';
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createAndroidInstallPortal,
  createAndroidPackageService,
  createAudioService,
  createAudioStore,
  createBenefitSyncService,
  createAppointmentSyncService,
  createCloseRequestService,
  createLocalHub,
  createMobileWorkroomHub,
  createSyntheticSecurityStore,
  startDesktopBridgeServer,
  startPairedHubDiscoveryServer,
  startPairedSyntheticTlsServer,
} from "../server/local-hub/index.js";
import { createLanApprovalSession } from "../server/local-hub/lanApprovalSession.js";
import { createCustomerSignatureRuntime } from "../server/local-hub/customerSignatureRuntime.js";
import { createClinicArchiveService, authorityArchiveSources } from "../server/local-hub/clinicArchiveService.js";
import {
  DESKTOP_PAIRING_QR_PORT,
  openPairingQrPage,
  startPairingQrPage,
} from "../server/local-hub/pairingQrPage.js";

const DEFAULT_REALM = "demo-paired-local";
const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 0;
const READY_PREFIX = "READY ";
const STOPPED_PREFIX = "STOPPED ";
import { createPcApiController } from '../server/local-hub/pcApiController.js';
import { createLiveCaptionEngine, createLiveCaptionService } from '../server/local-hub/liveCaptionService.js';

// The native local-only launcher must never start an older online-capable helper.
if (process.env.BC_LOCAL_ONLY_HUB === '1' && !LOCAL_RUNTIME) {
  throw new Error('LOCAL_ONLY_HUB_REQUIRED');
}

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ANDROID_PACKAGE_DIR = resolve(SCRIPT_DIR, "..", "server", "android-package");

const HELP_TEXT = `
바디컨디셔너 paired synthetic TLS 허브

사용법:
  node scripts/start-paired-synthetic-hub.mjs --db <hub.sqlite> --security-db <security.sqlite> --pepper-file <pepper.bin> --cert <cert.pem> --key <key.pem> [options]

옵션:
  --help, -h                   도움말 표시
  --host <ip>                  정확한 loopback/RFC1918 IPv4. 일반 LAN(Ethernet/Wi-Fi) 최대 2회. 기본값 ${DEFAULT_HOST}
  --hotspot-host <ip>          선택형 매장 핫스폿의 정확한 RFC1918 IPv4. 최대 1회
  --port <0-65535>             기본값 0은 빈 ephemeral port
  --realm <demo-...>           합성 Realm. 기본값 ${DEFAULT_REALM}
  --db <path>                  합성 동기화 SQLite 경로
  --security-db <path>         합성 보안 SQLite 경로
  --audio-db <path>            암호화 음성 SQLite 경로. 기본값 <security-db>.audio.sqlite
  --pepper-file <path>         32 bytes 이상 security pepper 파일
  --cert <path>                paired TLS 인증서 PEM
  --key <path>                 paired TLS private key PEM
  --staff-id <id>              합성 fixture 또는 수동 복구에 사용할 director/hq staffId
  --parent-pid <pid>           설치형 앱 종료를 감지해 연결 도우미도 함께 종료
  --desktop-only              매장 LAN 없이 PC 내부 업무만 실행. TLS·기기 검색·QR은 열지 않음
  --desktop-device <path>      PC loopback 브리지 장치 신원 파일. 기본값 <security-db>.desktop-device.json
  --android-package-dir <path> Android 업데이트 제공용 고정 manifest.json/app.apk 디렉터리. 기본값 server/android-package
  --synthetic-fixture-staff    해당 staffId가 없을 때만 demo director로 생성
  --open-pairing-qr            Windows 기본 브라우저로 loopback QR 연결 화면 열기
  --show-manual-recovery       관리자 복구용 Offer·8자리 코드·SPKI를 콘솔에 표시

PIN 입력:
  BC_PAIRING_PIN 환경변수 또는 대화형 secure prompt를 사용합니다. 콘솔에는 출력하지 않습니다.

안전 경계:
  - demo Realm만 허용
  - 합성 programs 및 BC-SYNTH 고객 작업공간 데이터만 허용
  - 실고객 데이터 금지
  - 운영 인증서/키/백업/암호화 저장소가 아니며 실매장 고객자료 입력 금지
`.trim();

function readOptionValue(argumentsList, index, optionName) {
  const value = argumentsList[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new Error(`${optionName} 뒤에 값을 입력해야 합니다.`);
  }
  return value;
}

function parseArguments(argumentsList) {
  const options = {
    help: false,
    hosts: [],
    hotspotHost: null,
    port: DEFAULT_PORT,
    realmId: DEFAULT_REALM,
    syntheticFixtureStaff: false,
    openPairingQr: false,
    showManualRecovery: false,
    parentPid: null,
    desktopOnly: false,
    androidPackageDir: DEFAULT_ANDROID_PACKAGE_DIR,
  };
  const required = new Set(["--db", "--security-db", "--pepper-file", "--cert", "--key"]);
  const seen = new Set();

  for (let index = 0; index < argumentsList.length; index += 1) {
    const argument = argumentsList[index];
    if (argument === "--help" || argument === "-h") {
      options.help = true;
      continue;
    }
    if (argument === "--synthetic-fixture-staff") {
      options.syntheticFixtureStaff = true;
      continue;
    }
    if (argument === "--open-pairing-qr") {
      options.openPairingQr = true;
      continue;
    }
    if (argument === "--show-manual-recovery") {
      options.showManualRecovery = true;
      continue;
    }
    if (argument === "--desktop-only") {
      if (options.desktopOnly) throw new Error("--desktop-only 옵션은 한 번만 사용할 수 있습니다.");
      options.desktopOnly = true;
      continue;
    }

    let optionName;
    let value;
    const equalsIndex = argument.indexOf("=");
    if (argument.startsWith("--") && equalsIndex > -1) {
      optionName = argument.slice(0, equalsIndex);
      value = argument.slice(equalsIndex + 1);
    } else if (argument.startsWith("--")) {
      optionName = argument;
      value = readOptionValue(argumentsList, index, optionName);
      index += 1;
    } else {
      throw new Error(`지원하지 않는 인자입니다: ${argument}`);
    }

    if (![
      "--host",
      "--hotspot-host",
      "--port",
      "--realm",
      "--db",
      "--security-db",
      "--audio-db",
      "--pepper-file",
      "--cert",
      "--key",
      "--staff-id",
      "--parent-pid",
      "--desktop-device",
      "--android-package-dir",
    ].includes(optionName)) {
      throw new Error(`지원하지 않는 옵션입니다: ${optionName}`);
    }
    if (seen.has(optionName) && optionName !== "--host") {
      throw new Error(`${optionName} 옵션은 한 번만 사용할 수 있습니다.`);
    }
    seen.add(optionName);
    required.delete(optionName);

    if (optionName === "--host") {
      if (options.hosts.includes(value)) throw new Error("--host는 중복할 수 없습니다.");
      if (options.hosts.length >= 2) throw new Error("--host는 일반 LAN 최대 2개만 지정할 수 있습니다.");
      options.hosts.push(value);
    }
    if (optionName === "--hotspot-host") options.hotspotHost = value;
    if (optionName === "--db") options.databasePath = value;
    if (optionName === "--security-db") options.securityDatabasePath = value;
    if (optionName === "--audio-db") options.audioDatabasePath = value;
    if (optionName === "--pepper-file") options.pepperFile = value;
    if (optionName === "--cert") options.certPath = value;
    if (optionName === "--key") options.keyPath = value;
    if (optionName === "--staff-id") options.staffId = value;
    if (optionName === "--desktop-device") options.desktopIdentityPath = value;
    if (optionName === "--android-package-dir") options.androidPackageDir = value;
    if (optionName === "--parent-pid") {
      const parentPid = Number(value);
      if (!Number.isInteger(parentPid) || parentPid < 1) {
        throw new Error("--parent-pid는 1 이상의 정수여야 합니다.");
      }
      options.parentPid = parentPid;
    }
    if (optionName === "--realm") {
      if (!/^demo-[a-z0-9][a-z0-9._-]{0,63}$/i.test(value)) {
        throw new Error("--realm은 demo- 접두사와 영문·숫자·점·밑줄·하이픈만 사용해야 합니다.");
      }
      options.realmId = value;
    }
    if (optionName === "--port") {
      const port = Number(value);
      if (!Number.isInteger(port) || port < 0 || port > 65_535) {
        throw new Error("--port는 0부터 65535 사이의 정수여야 합니다.");
      }
      options.port = port;
    }
  }

  if (options.desktopOnly && !options.help) {
    if (options.hosts.length || options.hotspotHost || seen.has("--port")
      || options.openPairingQr || options.showManualRecovery || options.syntheticFixtureStaff) {
      throw new Error("--desktop-only에는 네트워크·QR·시험 직원 생성 옵션을 함께 사용할 수 없습니다.");
    }
    if (!options.parentPid || !/^[a-f0-9]{64}$/i.test(process.env.BC_DESKTOP_BRIDGE_TOKEN ?? "")) {
      throw new Error("PC 내부 실행에는 부모 앱과 보호된 실행 연결이 필요합니다.");
    }
  }
  if (!options.help && required.size > 0) {
    throw new Error(`필수 옵션이 없습니다: ${[...required].join(", ")}`);
  }
  if (!options.help && (options.syntheticFixtureStaff || options.showManualRecovery) && !options.staffId) {
    throw new Error("--synthetic-fixture-staff 또는 --show-manual-recovery에는 --staff-id가 필요합니다.");
  }
  if (!options.desktopOnly && options.hosts.length === 0 && !options.hotspotHost) options.hosts.push(DEFAULT_HOST);
  if (options.hotspotHost && options.hosts.includes(options.hotspotHost)) {
    throw new Error("--hotspot-host는 --host와 중복할 수 없습니다.");
  }
  return options;
}

async function readPin() {
  const envPin = String(process.env.BC_PAIRING_PIN ?? "").trim();
  if (envPin) return envPin;
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error("BC_PAIRING_PIN 환경변수 또는 대화형 터미널 PIN 입력이 필요합니다.");
  }
  const readline = await import("node:readline/promises");
  const terminal = await import("node:tty");
  const mutableStdout = new terminal.WriteStream(process.stdout.fd);
  mutableStdout.muted = false;
  const rl = readline.createInterface({
    input: process.stdin,
    output: mutableStdout,
    terminal: true,
  });
  const originalWrite = mutableStdout.write.bind(mutableStdout);
  mutableStdout.write = (chunk, encoding, callback) => {
    if (mutableStdout.muted) return originalWrite("*", encoding, callback);
    return originalWrite(chunk, encoding, callback);
  };
  try {
    mutableStdout.muted = true;
    const pin = await rl.question("Pairing PIN: ");
    mutableStdout.muted = false;
    process.stdout.write("\n");
    return pin.trim();
  } finally {
    rl.close();
  }
}

function readStoreWifi() {
  const ssid = String(process.env.BC_STORE_WIFI_SSID ?? "").trim();
  const passphrase = String(process.env.BC_STORE_WIFI_PASSPHRASE ?? "");
  if (!ssid && !passphrase) return null;
  if (!ssid || !passphrase) {
    throw new Error("매장 전용망 이름과 보안값은 함께 제공되어야 합니다.");
  }
  if (Buffer.byteLength(ssid, "utf8") > 32) {
    throw new Error("매장 전용망 이름이 너무 깁니다.");
  }
  if (passphrase.length < 8 || passphrase.length > 63 || !/^[\x20-\x7e]+$/.test(passphrase)) {
    throw new Error("매장 전용망 보안값 형식이 올바르지 않습니다.");
  }
  return { ssid, passphrase };
}

function readTestLoopbackPorts() {
  if (process.env.BC_TEST_EPHEMERAL_LOOPBACK_PORTS !== "1") return null;
  if (!process.env.NODE_TEST_CONTEXT) {
    throw new Error("BC_TEST_EPHEMERAL_LOOPBACK_PORTS는 Node 테스트 프로세스에서만 사용할 수 있습니다.");
  }
  return { desktopBridgePort: 0, pairingQrPort: 0 };
}

async function main() {
  let options;
  try {
    options = parseArguments(process.argv.slice(2));
  } catch (error) {
    console.error(`실행 인자 오류: ${error.message}`);
    console.error("도움말: node scripts/start-paired-synthetic-hub.mjs --help");
    process.exitCode = 1;
    return;
  }
  if (options.help) {
    console.log(HELP_TEXT);
    return;
  }

  const fieldVisitValidationLan = DESKTOP_CHANNEL.validation && process.env.BC_FIELD_VISIT_VALIDATION_LAN === "1"
    && Boolean(options.parentPid) && /^[a-f0-9]{64}$/i.test(process.env.BC_DESKTOP_BRIDGE_TOKEN ?? "");
  const validationLanPort = 43281;
  if (DESKTOP_CHANNEL.validation && (options.realmId !== DESKTOP_CHANNEL.storeRealm ||
    !options.desktopOnly && (!fieldVisitValidationLan || options.port !== validationLanPort ||
      !options.hosts.length || options.hosts.includes(DEFAULT_HOST) || options.hotspotHost ||
      options.openPairingQr || options.showManualRecovery || options.syntheticFixtureStaff))) {
    throw new Error("VALIDATION_DESKTOP_ONLY_REQUIRED");
  }
  if (DESKTOP_CHANNEL.publicRelease && (!options.desktopOnly || options.realmId !== DESKTOP_CHANNEL.storeRealm)) {
    throw new Error("PUBLIC_DESKTOP_ONLY_REQUIRED");
  }

  let hub;
  let mobileWorkroomHub;
  let securityStore;
  let audioStore;
  let liveCaptionService;
  let benefitService;
  let appointmentService;
  let closeRequestService;
  let customerDataRequestService;
  let customerSignatureService;
  let tlsServers = [];
  let staffPrivateServer;
  let staffRelayConnector;
  let localFieldGroup;
  async function closeFieldNetwork() {
    const group = localFieldGroup;
    localFieldGroup = null;
    if (!group) return;
    group.closed = true;
    group.field?.close();
    await group.connector?.close();
  }
  let stopAdvertising;
  let discoveryServer;
  let desktopBridge;
  let androidInstallPortal;
  let qrPage;
  let lanApprovalSession;
  let parentWatch = null;
  let closingPromise = null;
  let networkUpdate = null;
  let controlBuffer = "";
  let controlPending = false;
  let controlTask = null;

  async function shutdown(reason, requestedExitCode = 0) {
    if (closingPromise) return closingPromise;
    closingPromise = (async () => {
      let closeError = null;
      if (controlTask) await controlTask.catch(() => {});
      if (parentWatch) {
        clearInterval(parentWatch);
        parentWatch = null;
      }
      if (qrPage) {
        try {
          await qrPage.close();
        } catch (error) {
          closeError = error;
        }
      }
      stopAdvertising?.();
      if (discoveryServer) {
        try {
          await discoveryServer.close();
        } catch (error) {
          closeError ??= error;
        }
      }
      if (desktopBridge) {
        try {
          await desktopBridge.close();
        } catch (error) {
          closeError ??= error;
        }
      }
      if (androidInstallPortal) {
        try {
          await androidInstallPortal.close();
        } catch (error) {
          closeError ??= error;
        }
      }
      for (const tlsServer of [...tlsServers].reverse()) {
        try {
          await tlsServer.close();
        } catch (error) {
          closeError ??= error;
        }
      }
      try { await closeFieldNetwork(); } catch (error) { closeError ??= error; }
      staffRelayConnector?.close();
      if (staffPrivateServer) {
        try { await staffPrivateServer.close({ force: true }); }
        catch (error) { closeError ??= error; }
      }
      for (const resource of [mobileWorkroomHub, customerSignatureService, customerDataRequestService, closeRequestService, appointmentService, benefitService, liveCaptionService, audioStore, securityStore, hub]) {
        if (!resource) continue;
        try {
          resource.close();
        } catch (error) {
          closeError ??= error;
        }
      }
      const exitCode = closeError ? 1 : requestedExitCode;
      if (closeError) console.error(`paired TLS 허브 종료 오류: ${closeError.message}`);
      console.log(`${STOPPED_PREFIX}${JSON.stringify({
        event: "paired-synthetic-hub-stopped",
        reason,
        exitCode,
      })}`);
      process.exitCode = exitCode;
      if (process.connected) process.disconnect();
      // The native parent intentionally keeps this pipe open while the helper
      // runs. After cleanup it must no longer keep a failed startup alive.
      if (!process.stdin.isTTY) process.stdin.destroy();
    })();
    return closingPromise;
  }

  process.once("SIGINT", () => { void shutdown("SIGINT", 0); });
  process.once("SIGTERM", () => { void shutdown("SIGTERM", 0); });
  if (!process.stdin.isTTY) {
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      controlBuffer += chunk;
      if (Buffer.byteLength(controlBuffer, "utf8") > 16_384) {
        controlBuffer = "";
        return;
      }
      let end;
      while ((end = controlBuffer.indexOf("\n")) !== -1) {
        const line = controlBuffer.slice(0, end);
        controlBuffer = controlBuffer.slice(end + 1);
        let message;
        try { message = JSON.parse(line); } catch { continue; }
        const requestId = typeof message?.requestId === "string" && /^[a-f0-9]{64}$/.test(message.requestId)
          ? message.requestId : null;
        if (!requestId) continue;
        const reply = (ok) => console.log(`NETWORK_UPDATED ${JSON.stringify({ requestId, ok })}`);
        if (!networkUpdate || controlPending || closingPromise) { reply(false); continue; }
        controlPending = true;
        controlTask = networkUpdate(message).then(() => reply(true), () => reply(false))
          .finally(() => { controlPending = false; });
      }
    });
    process.stdin.resume();
    process.stdin.once("end", () => {
      void shutdown("PARENT_STDIN_CLOSED", 0).finally(() => process.exit());
    });
  }
  process.on("message", (message) => {
    if (message?.type === "shutdown") void shutdown(message.reason || "IPC_SHUTDOWN", 0);
  });
  if (options.parentPid) {
    parentWatch = setInterval(() => {
      try {
        process.kill(options.parentPid, 0);
      } catch {
        void shutdown("PARENT_EXITED", 0).finally(() => process.exit());
      }
    }, 2_000);
    parentWatch.unref();
  }

  try {
    const storeWifi = readStoreWifi();
    const testLoopbackPorts = readTestLoopbackPorts();
    const staffPrivateEligible = !LOCAL_RUNTIME && process.platform === "win32" && options.realmId === DESKTOP_CHANNEL.storeRealm
      && !DESKTOP_CHANNEL.publicRelease && !DESKTOP_CHANNEL.validation && !options.syntheticFixtureStaff
      && options.parentPid && /^[a-f0-9]{64}$/i.test(process.env.BC_DESKTOP_BRIDGE_TOKEN ?? "");
    const staffRelayConfig = staffPrivateEligible
      ? await readStaffRelayConfiguration(resolve(dirname(options.securityDatabasePath), 'staff-https-relay.json')).catch(() => {
        console.warn('STAFF_RELAY_CONFIGURATION_INVALID');
        return null;
      }) : null;
    const [securityPepper, initialCert, key] = await Promise.all([
      readFile(options.pepperFile),
      options.desktopOnly ? null : readFile(options.certPath, "utf8"),
      options.desktopOnly ? null : readFile(options.keyPath, "utf8"),
    ]);
    if (securityPepper.length < 32) {
      throw new Error("security pepper 파일은 최소 32 bytes 이상이어야 합니다.");
    }

    hub = createLocalHub({
      databasePath: options.databasePath,
      realmId: options.realmId,
    });
    // One journal is shared by every LAN listener and the desktop broker.
    // Domain ledgers remain owned by their separate authority services.
    mobileWorkroomHub = createMobileWorkroomHub({
      databasePath: `${options.databasePath}.workroom.sqlite`,
      realmId: options.realmId,
    });
    securityStore = createSyntheticSecurityStore({
      databasePath: options.securityDatabasePath,
      realmId: options.realmId,
      securityPepper,
    });
    audioStore = createAudioStore({
      databasePath: options.audioDatabasePath ?? `${options.securityDatabasePath}.audio.sqlite`,
      realmId: options.realmId,
      securityPepper,
    });
    const audioService = createAudioService({ audioStore, securityStore, hub });
    liveCaptionService = createLiveCaptionService({ audioStore, realmId: options.realmId,
      openAi: LOCAL_RUNTIME && !PC_STT_PREVIEW && !!options.securityDatabasePath
        ? createPcApiController(options.securityDatabasePath + '.pc-budget.sqlite') : null,
      engine: LOCAL_RUNTIME && !PC_STT_PREVIEW ? null : createLiveCaptionEngine(resolve(SCRIPT_DIR, '..', 'chart-speech')),
      readTabletReceipt: input => customerSignatureService?.readTabletRecordingReceipt(input) });
    benefitService = createBenefitSyncService({ hub, securityStore, databasePathPrefix: `${options.databasePath}.benefits` });
    customerSignatureService = createCustomerSignatureRuntime({ hub, securityStore, benefitService,
      beforeTabletHandoff: context => liveCaptionService.beforeTabletHandoff(context) });
    appointmentService = createAppointmentSyncService({ hub, securityStore, databasePath: `${options.databasePath}.appointments.sqlite` });
    closeRequestService = createCloseRequestService({ hub, securityStore, databasePath: `${options.databasePath}.close-requests.sqlite` });
    customerDataRequestService = benefitService.customerDataRequests;
    let networkBindings = [
      ...options.hosts.map((host, index) => ({
        host,
        networkKind: "regular-lan",
        label: index === 0 ? "일반 매장 네트워크" : "일반 매장 네트워크 2",
      })),
      ...(options.hotspotHost ? [{
        host: options.hotspotHost,
        networkKind: "hotspot",
        label: "매장 전용 핫스폿",
      }] : []),
    ];
    if (options.syntheticFixtureStaff) {
      const existing = securityStore.listStaffDirectory({ includeInactive: true })
        .find((staff) => staff.id === options.staffId);
      if (!existing) {
        const fixturePin = await readPin();
        await securityStore.createOrUpdateStaff({
          staffId: options.staffId,
          displayName: options.staffId,
          storeId: "STORE-DEFAULT",
          role: "director",
          employmentState: "active",
          pin: fixturePin,
        });
      }
    }
    lanApprovalSession = createLanApprovalSession({
      discoverySummary: () => discoveryServer?.summary(),
      onWaiting: ({ endpoint, isWaiting }) => {
        stopAdvertising?.();
        if (!LOCAL_RUNTIME || DESKTOP_CHANNEL.publicRelease || DESKTOP_CHANNEL.validation ||
            options.realmId !== DESKTOP_CHANNEL.storeRealm || options.syntheticFixtureStaff ||
            process.platform !== "win32" || !options.parentPid) return;
        const hosts = tlsServers.filter((server, index) =>
          networkBindings[index]?.networkKind === "regular-lan" && (!endpoint || endpoint === server.endpoint)
        ).map(server => new URL(server.endpoint).hostname);
        stopAdvertising = advertiseWaitingPC({ hosts, isWaiting });
      },
      getServerContext: (requestedEndpoint) => {
        const selected = requestedEndpoint
          ? tlsServers.find((candidate) => candidate.endpoint === requestedEndpoint)
          : tlsServers[0];
        if (!selected) return null;
        return {
          endpoint: requestedEndpoint ? selected.endpoint : null,
          realmId: selected.realmId,
          storeId: "STORE-DEFAULT",
          authorityInstanceId: securityStore.getDiagnostics().authorityInstanceId,
          hubSpkiSha256: selected.certificate.spkiSha256,
        };
      },
      validateManagerBinding: (binding) => desktopBridge?.resolveLanApprovalManagerBinding(binding) ?? false,
      issuePairingBootstrap: ({ managerBinding, binding }) => {
        const issued = securityStore.issueLanPairingCodeForAuthGrant({
          authGrantId: managerBinding.authGrantId,
          deviceId: managerBinding.deviceId,
          staffId: managerBinding.staffId,
          storeId: managerBinding.storeId,
          binding,
        });
        if (!issued.ok) throw Object.assign(new Error("LAN 승인용 pairing code를 발급하지 못했습니다."), { code: issued.errorCode });
        const target = tlsServers.find((candidate) => candidate.endpoint === binding.endpoint);
        if (!target) throw new Error("LAN 승인 TLS listener를 찾지 못했습니다.");
        return target.createPairingOfferFromIssuedCode(issued);
      },
      invalidatePairingCode: (input) => securityStore.invalidateLanPairingCode(input),
    });
    const androidPackageService = createAndroidPackageService({ packageDir: options.androidPackageDir });
    const networkTargets = [];
    async function startNetwork(cert, port) {
      const local = LOCAL_RUNTIME && !DESKTOP_CHANNEL.publicRelease && !DESKTOP_CHANNEL.validation
        && options.realmId === DESKTOP_CHANNEL.storeRealm;
      const fieldEligible = local && process.platform === 'win32' && !options.syntheticFixtureStaff
        && options.parentPid && /^[a-f0-9]{64}$/i.test(process.env.BC_DESKTOP_BRIDGE_TOKEN ?? '');
      localFieldGroup = local ? {
        configPath: fieldEligible ? resolve(dirname(options.securityDatabasePath),'local-field-relay.json') : null,
      } : null;
      const listenerKey = key ?? (networkBindings.length ? await readFile(options.keyPath, "utf8") : null);
      for (const binding of networkBindings) {
        const firstPort = tlsServers[0]?.port ?? port;
        tlsServers.push(await startPairedSyntheticTlsServer({
          hub,
          localAssigned: local,
          localFieldGroup,
          staffFieldEnabled: (LOCAL_RUNTIME || process.env.BC_STORE_DIRECT_OFFICE === "1") && !DESKTOP_CHANNEL.publicRelease
            && !DESKTOP_CHANNEL.validation && options.realmId === DESKTOP_CHANNEL.storeRealm,
          mobileWorkroomHub,
          securityStore,
          host: binding.host,
          port: firstPort,
          key: listenerKey,
          cert,
          audioService,
          liveCaptionService,
          benefitService,
          appointmentService,
          closeRequestService,
          customerSignatureService,
          storeTrialExchange: LOCAL_RUNTIME ? null : (request, requesterDeviceId, assertCurrent) => {
            if (!desktopBridge) throw Object.assign(new Error("HQ_DIRECTORY_NOT_CONFIGURED"), { code: "HQ_DIRECTORY_NOT_CONFIGURED" });
            return desktopBridge.storeTrialExchange(request, requesterDeviceId, assertCurrent);
          },
          mobileCentralLoginExchange: LOCAL_RUNTIME ? null : (request, requesterDeviceId, assertCurrent) => {
            if (!desktopBridge) throw Object.assign(new Error("HQ_DIRECTORY_NOT_CONFIGURED"), { code: "HQ_DIRECTORY_NOT_CONFIGURED" });
            return desktopBridge.mobileCentralLoginExchange(request, requesterDeviceId, assertCurrent);
          },
          storePlanExchange: LOCAL_RUNTIME ? null : (request, requesterDeviceId, assertCurrent) => {
            if (!desktopBridge) throw Object.assign(new Error("HQ_DIRECTORY_NOT_CONFIGURED"), { code: "HQ_DIRECTORY_NOT_CONFIGURED" });
            return desktopBridge.storePlanExchange(request, requesterDeviceId, assertCurrent);
          },
          // The bridge restricts LAN requests to authenticated local staff role checks.
          storeWorkEntitlementExchange: (request, requesterDeviceId, assertCurrent) => {
            if (!desktopBridge) throw Object.assign(new Error("HQ_DIRECTORY_NOT_CONFIGURED"), { code: "HQ_DIRECTORY_NOT_CONFIGURED" });
            return desktopBridge.storeWorkEntitlementExchange(request, requesterDeviceId, assertCurrent);
          },
          androidPackageDir: options.androidPackageDir,
          androidTrialPackageService: LOCAL_RUNTIME ? null : {
            status: body => {
              if (!desktopBridge) throw Object.assign(new Error("ANDROID_TRIAL_UNAVAILABLE"), { code: "ANDROID_TRIAL_UNAVAILABLE", statusCode: 503 });
              return desktopBridge.androidTrialPackageService.status(body);
            },
            chunk: (body, input) => {
              if (!desktopBridge) throw Object.assign(new Error("ANDROID_TRIAL_UNAVAILABLE"), { code: "ANDROID_TRIAL_UNAVAILABLE", statusCode: 503 });
              return desktopBridge.androidTrialPackageService.chunk(body, input);
            },
            recheck: (body, input) => {
              if (!desktopBridge) throw Object.assign(new Error("ANDROID_TRIAL_UNAVAILABLE"), { code: "ANDROID_TRIAL_UNAVAILABLE", statusCode: 503 });
              return desktopBridge.androidTrialPackageService.recheck(body, input);
            },
          },
          lanApprovalSession,
          staffRelaySettings: staffRelayConfig ? () => staffRelayConnector ? staffRelayPhoneSettings(staffRelayConfig) : null : null,
        }));
      }
      const tlsServer = tlsServers[0];
      if (tlsServer) discoveryServer = await startPairedHubDiscoveryServer({
        endpoints: tlsServers.map((server, index) => ({
          endpoint: server.endpoint,
          networkKind: networkBindings[index].networkKind,
          label: networkBindings[index].label,
        })),
        realmId: tlsServer.realmId,
        spkiSha256: tlsServer.certificate.spkiSha256,
        ...(fieldVisitValidationLan ? { port: 43283 } : {}),
      });
      if (tlsServer && !fieldVisitValidationLan) androidInstallPortal = createAndroidInstallPortal({
        hosts: networkBindings,
        androidPackageService,
      });
      networkTargets.splice(0, networkTargets.length, ...tlsServers.map((server, index) => ({
        endpoint: server.endpoint, host: server.host, ...networkBindings[index],
      })));
    }
    await startNetwork(initialCert, options.port);
    desktopBridge = await startDesktopBridgeServer({
      hub,
      audioStore,
      releaseTransferAllowedStorageOrigins: process.env.BC_RELEASE_STORAGE_ORIGINS ? JSON.parse(process.env.BC_RELEASE_STORAGE_ORIGINS) : [],
      mobileWorkroomHub,
      securityStore,
      identityPath: options.desktopIdentityPath ?? `${options.securityDatabasePath}.desktop-device.json`,
      androidPackageDir: options.androidPackageDir,
      androidPackageService,
      androidInstallPortal: Object.fromEntries(["status", "openSession", "closeSession"].map((method) => [method, (...args) => {
        if (!androidInstallPortal) throw Object.assign(new Error("휴대폰 설치 페이지를 사용할 수 없습니다."), {
          code: "ANDROID_INSTALL_PORTAL_UNAVAILABLE", statusCode: 503,
        });
        return androidInstallPortal[method](...args);
      }])),
      networkTargets,
      audioService,
      liveCaptionService,
      benefitService,
      appointmentService,
      closeRequestService,
      customerDataRequestService,
      customerSignatureService,
      archiveService: createClinicArchiveService({ root: resolve(dirname(options.securityDatabasePath), "archive-work"), edition: "store", realmId: options.realmId,
        recovery: { baseRoot: process.env.BC_RECOVERY_ROOT, currentSet: process.env.BC_RECOVERY_SET ?? "" },
        sources: authorityArchiveSources({ ...options, identityPath: options.desktopIdentityPath }) }),
      lanApprovalSession,
      staffPrivateIngressAvailable: () => Boolean(staffPrivateServer),
      port: testLoopbackPorts?.desktopBridgePort,
    });
    async function startStaffPrivate(cert, certificatePath = options.certPath) {
      if (!staffPrivateEligible) return;
      try {
        const [privateKey, certificate] = await Promise.all([
          key ?? readFile(options.keyPath, "utf8"), cert ?? readFile(certificatePath, "utf8"),
        ]);
        staffPrivateServer = await startPairedSyntheticTlsServer({ hub, securityStore, benefitService, appointmentService,
          host: "127.0.0.1", port: STAFF_PRIVATE_PORT, key: privateKey, cert: certificate, staffPrivateOnly: true,
          staffFieldEnabled: process.env.BC_STORE_DIRECT_OFFICE === "1" && !DESKTOP_CHANNEL.publicRelease });
        if (staffRelayConfig) staffRelayConnector = startStaffRelayConnector(staffRelayConfig, staffPrivateServer.port);
      } catch {
        // A missing private ingress never prevents normal PC or store Wi-Fi use.
        console.warn("STAFF_PRIVATE_INGRESS_UNAVAILABLE");
      }
    }
    await startStaffPrivate(initialCert);
    async function startNetworkPresentation() {
      const tlsServer = tlsServers[0];
      const pairingQrPort = testLoopbackPorts?.pairingQrPort ?? (fieldVisitValidationLan ? 43282 : DESKTOP_PAIRING_QR_PORT);
      if (!tlsServer) {
        console.log(`${READY_PREFIX}${JSON.stringify({
          event: "paired-synthetic-hub-ready", topology: "desktop-only",
          host: null, port: null, endpoint: null, endpoints: [], endpointTargets: [],
          networkReadiness: { pcServicesReady: true, phoneReachability: "unavailable",
            externalRemoteAccess: false, regularLanListenerCount: 0, hotspotListenerCount: 0 },
          broadTlsBind: false, realmId: options.realmId, spkiSha256: null,
          pairingQrUrl: null, discoveryPort: null, expiresAt: null,
          desktopBridgeUrl: desktopBridge.url, desktopBridgeTokenSource: desktopBridge.tokenSource,
          syntheticDataOnly: true, realCustomerDataAllowed: false,
        })}`);
        return;
      }
      if (pairingQrPort !== 0 && tlsServer.port === pairingQrPort) {
        throw new Error(`TLS 허브 포트 ${pairingQrPort}은 PC 설정 QR 화면이 사용합니다. 다른 -Port 값을 사용하세요.`);
      }
      async function createPairingSnapshot() {
        const issued = desktopBridge.issuePairingCodeForCurrentManager();
        const nextOffer = tlsServer.createPairingOfferFromIssuedCode(issued);
        return {
          pairingBootstrap: nextOffer.pairingBootstrap,
          expiresAt: nextOffer.expiresAt,
          hubEndpoint: tlsServer.endpoint,
          networkKind: networkBindings[0].networkKind,
          endpointLabel: networkBindings[0].label,
        };
      }

      let offer = null;
      if (options.showManualRecovery) {
        const managerPin = await readPin();
        offer = await tlsServer.createPairingOffer({
          managerStaffId: options.staffId,
          managerPin,
        });
      }
      qrPage = await startPairingQrPage({
        localAssigned: LOCAL_RUNTIME && options.realmId === DESKTOP_CHANNEL.storeRealm,
        pairingBootstrap: offer?.pairingBootstrap,
        expiresAt: offer?.expiresAt,
        hubEndpoint: offer ? tlsServer.endpoint : undefined,
        networkKind: networkBindings[0].networkKind,
        endpointLabel: networkBindings[0].label,
        port: pairingQrPort,
        createPairingSnapshot,
        authorizePairingAccess: () => desktopBridge.assertCurrentManagerPairingAccess(),
        registerNearbyBootstrap: (snapshot) => {
          for (const server of tlsServers) server.registerNearbyPairingBootstrap(snapshot);
        },
        storeWifi,
      });
      if (options.openPairingQr) {
        openPairingQrPage(qrPage.url);
      }

      console.log("[BC paired synthetic TLS 허브]");
      console.log(LOCAL_RUNTIME && options.realmId === DESKTOP_CHANNEL.storeRealm
        ? "로컬판에서 등록한 기기의 담당 차트만 직원 차팅으로 보냅니다."
        : "경고: 합성 데이터만 사용할 수 있습니다. 실고객 이름·전화번호·상담·차팅 기록 입력 금지.");
      console.log(`Realm: ${tlsServer.realmId}`);
      console.log(`Endpoint: ${tlsServer.endpoint}`);
      console.log(`QR 연결 화면: ${qrPage.url}`);
      console.log(`PC loopback 브리지: ${desktopBridge.url}`);
      console.log(offer
        ? `QR 만료: ${offer.expiresAt}`
        : "새 기기 연결 QR: PC에서 인증된 실장·원장/HQ가 명시적으로 열 때 발급");
      if (options.showManualRecovery) {
        console.log("[관리자용 수동 복구 정보 · 외부 공유 금지]");
        console.log(`SPKI fingerprint: ${tlsServer.certificate.spkiSha256}`);
        console.log(`Pairing code: ${offer.pairingCode}`);
        console.log(`Offer: ${offer.offer}`);
      } else {
        console.log("수동 복구 정보는 기본 출력하지 않습니다. 필요하면 --show-manual-recovery로 새 연결을 시작하세요.");
      }
      console.log(`${READY_PREFIX}${JSON.stringify({
        event: "paired-synthetic-hub-ready",
        host: tlsServer.host,
        port: tlsServer.port,
        endpoint: tlsServer.endpoint,
        endpoints: tlsServers.map((server) => server.endpoint),
        endpointTargets: tlsServers.map((server, index) => ({
          endpoint: server.endpoint,
          host: server.host,
          networkKind: networkBindings[index].networkKind,
          label: networkBindings[index].label,
        })),
        topology: options.hosts.length > 0
          ? (options.hotspotHost ? "regular-lan-first-hotspot-fallback" : "regular-lan-first")
          : "hotspot-only",
        networkReadiness: {
          pcServicesReady: true,
          phoneReachability: "unverified",
          externalRemoteAccess: false,
          regularLanListenerCount: options.hosts.length,
          hotspotListenerCount: options.hotspotHost ? 1 : 0,
        },
        broadTlsBind: false,
        realmId: tlsServer.realmId,
        spkiSha256: tlsServer.certificate.spkiSha256,
        pairingQrUrl: qrPage.url,
        desktopBridgeUrl: desktopBridge.url,
        desktopBridgeTokenSource: desktopBridge.tokenSource,
        discoveryPort: discoveryServer.port,
        expiresAt: offer?.expiresAt ?? null,
        syntheticDataOnly: true,
        realCustomerDataAllowed: false,
      })}`);
    }
    async function closeNetwork() {
      lanApprovalSession.invalidateForManagerChange();
      await closeFieldNetwork();
      stopAdvertising?.();
      networkTargets.splice(0);
      // Cancel endpoint-bound offers without ending any employee session.
      for (const resource of [qrPage, discoveryServer, androidInstallPortal, ...tlsServers].filter(Boolean)) {
        await resource.close({ force: true });
      }
      qrPage = null; discoveryServer = null; androidInstallPortal = null; tlsServers = [];
    }
    networkUpdate = async (message) => {
      if (!options.parentPid || DESKTOP_CHANNEL.validation && !fieldVisitValidationLan
        || !/^[a-f0-9]{64}$/i.test(process.env.BC_DESKTOP_BRIDGE_TOKEN ?? "")
        || Object.keys(message).sort().join() !== "certificatePath,hosts,hotspotHost,port,requestId,type"
        || message.type !== "update-network" || !Array.isArray(message.hosts) || message.hosts.length > 2
        || message.hosts.some(host => typeof host !== "string")
        || !(message.hotspotHost === null || typeof message.hotspotHost === "string")
        || !Number.isInteger(message.port) || message.port < 0 || message.port > 65_535
        || typeof message.certificatePath !== "string"
        || dirname(resolve(message.certificatePath)) !== dirname(resolve(options.certPath))
        || fieldVisitValidationLan && (message.port !== validationLanPort || message.hotspotHost !== null || message.hosts.includes(DEFAULT_HOST))) {
        throw new Error("INVALID_NETWORK_UPDATE");
      }
      const hosts = [...message.hosts, ...(message.hotspotHost === null ? [] : [message.hotspotHost])];
      if (new Set(hosts).size !== hosts.length) throw new Error("INVALID_NETWORK_UPDATE");
      for (const host of hosts) assertPairedTlsHost(host);
      const cert = hosts.length ? await readFile(message.certificatePath, "utf8") : null;
      if (cert) {
        const certificate = new X509Certificate(cert);
        const publicKey = createPublicKey(key ?? await readFile(options.keyPath, "utf8"));
        if (certificate.publicKey.export({ type: "spki", format: "der" }).compare(publicKey.export({ type: "spki", format: "der" })) !== 0
          || Date.parse(certificate.validFrom) > Date.now() || Date.parse(certificate.validTo) <= Date.now()
          || hosts.some(host => certificate.checkIP(host) !== host)) throw new Error("INVALID_NETWORK_CERTIFICATE");
      }
      if (closingPromise) throw new Error("HUB_CLOSING");
      await closeNetwork();
      networkBindings = [
        ...message.hosts.map((host, index) => ({ host, networkKind: "regular-lan", label: index === 0 ? "일반 매장 네트워크" : "일반 매장 네트워크 2" })),
        ...(message.hotspotHost === null ? [] : [{ host: message.hotspotHost, networkKind: "hotspot", label: "매장 전용 핫스폿" }]),
      ];
      options.hosts = [...message.hosts]; options.hotspotHost = message.hotspotHost;
      options.showManualRecovery = false; options.openPairingQr = false;
      try {
        await startNetwork(cert, message.port);
        staffRelayConnector?.close();
        staffRelayConnector = null;
        if (staffPrivateServer) {
          await staffPrivateServer.close({ force: true });
          staffPrivateServer = null;
        }
        await startStaffPrivate(cert, message.certificatePath);
        if (closingPromise) throw new Error("HUB_CLOSING");
        await startNetworkPresentation();
      } catch (error) {
        await closeNetwork();
        throw error;
      }
    };
    await startNetworkPresentation();
  } catch (error) {
    console.error(`paired synthetic TLS 허브 시작 실패: ${error.message}`);
    await shutdown("STARTUP_ERROR", 1);
  }
}

await main();
