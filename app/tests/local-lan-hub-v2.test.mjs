import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { selectDiscoveryEndpoint } from "../server/local-hub/nearbyDiscoveryServer.js";

const [runtime, launcher, discovery, android, nearbyTlsPin] = await Promise.all([
  readFile(new URL("../src-tauri/src/paired_fold_hub_runtime.rs", import.meta.url), "utf8"),
  readFile(new URL("../scripts/start-paired-synthetic-hub.mjs", import.meta.url), "utf8"),
  readFile(new URL("../server/local-hub/nearbyDiscoveryServer.js", import.meta.url), "utf8"),
  readFile(new URL("../src-tauri/gen/android/app/src/main/java/kr/co/bodyconditioner/charting/demo/PairedHubPlugin.kt", import.meta.url), "utf8"),
  readFile(new URL("../src-tauri/gen/android/app/src/main/java/kr/co/bodyconditioner/charting/demo/NearbyBootstrapTlsPin.kt", import.meta.url), "utf8"),
]);

test("PC helper keeps up to two physical LANs and one explicit hotspot as distinct exact TLS hosts", () => {
  assert.match(runtime, /select_network_topology/);
  assert.match(runtime, /GetAdaptersAddresses/);
  assert.match(runtime, /GetIfEntry2/);
  assert.match(runtime, /IF_TYPE_ETHERNET_CSMACD \| IF_TYPE_IEEE80211/);
  assert.match(runtime, /candidate\.hardware_interface/);
  assert.match(runtime, /candidate\.has_ipv4_gateway/);
  assert.match(runtime, /process\.network_identity == network_identity/);
  assert.doesNotMatch(runtime, /UdpSocket::bind|1, 1, 1, 1/);
  assert.match(runtime, /ordered_hosts\.push\(address\)/);
  assert.match(runtime, /primary_path:\s*if lan_host\.is_some\(\)\s*\{\s*"lan"/);
  assert.match(runtime, /for host in &topology\.lan_hosts/);
  assert.match(runtime, /command\.args\(\["--host", &host\.to_string\(\)\]\)/);
  assert.match(runtime, /command\.args\(\["--hotspot-host", &host\.to_string\(\)\]\)/);
  assert.match(runtime, /exact_host_tls_only: true/);
  assert.match(runtime, /plain_http_allowed: false/);
  assert.doesNotMatch(runtime, /--host"\s*,\s*"0\.0\.0\.0/);

  assert.match(launcher, /options\.hosts\.length >= 2/);
  assert.match(launcher, /options\.hosts\.map\(\(host, index\)/);
  assert.match(launcher, /networkKind: "regular-lan"/);
  assert.match(launcher, /networkKind: "hotspot"/);
  assert.match(launcher, /tlsServers\.map\(\(server\) => server\.endpoint\)/);
  assert.match(launcher, /broadTlsBind: false/);
  assert.doesNotMatch(launcher, /startPairedSyntheticTlsServer\(\{[^}]*host:\s*"0\.0\.0\.0"/s);
});

test("Fold tries the current LAN before the encrypted store hotspot without clearing trust", () => {
  const currentWifi = android.indexOf("private fun currentWifiNetwork()");
  const currentLan = android.indexOf("currentLanWifiNetworkOrNull()", currentWifi);
  const storedFallback = android.indexOf("decryptStoredNetworkOrNull()", currentWifi);
  assert.ok(currentWifi >= 0 && currentLan > currentWifi && storedFallback > currentLan);

  const rediscover = android.indexOf("private fun rediscoverHub(");
  const rediscoverLan = android.indexOf("currentLanWifiNetworkOrNull()", rediscover);
  const rediscoverStore = android.indexOf("decryptStoredNetworkOrNull()", rediscover);
  assert.ok(rediscover >= 0 && rediscoverLan > rediscover && rediscoverStore > rediscoverLan);
  const selectLan = android.indexOf("private fun currentLanWifiNetworkOrNull()");
  const selectLanBody = android.slice(selectLan, android.indexOf("private fun isWifiEnabled", selectLan));
  assert.match(selectLanBody, /StoreNetworkConnectionPolicy\.selectVerifiedLan/);
  assert.ok(selectLanBody.indexOf("selectVerifiedLan") < selectLanBody.indexOf("connectivityManager.allNetworks"),
    'a live profile-bound verified LAN must be reused before SSID/enumeration fallback');
  assert.match(selectLanBody, /hasCompleteIdentityProfile\(\) && hasVerifiedCurrentProfileAuthority\(\)/);
  assert.match(selectLanBody, /temporaryStoreNetwork = storeNetworkLease\?\.network/);
  assert.match(android, /rediscoverPairingOnNetwork\(bootstrap\.pairing, hotspotNetwork\)/);
  assert.match(android, /offer\.copy\([\s\S]*endpoint = discovered\.endpoint/);

  const rediscoveryBody = android.slice(rediscover, android.indexOf("private fun probeHubCandidate", rediscover));
  assert.doesNotMatch(rediscoveryBody, /remove\("deviceId"\)|remove\("encryptedGrant"\)|clearAuthenticationState/);
});

test("UDP discovery advertises the closest exact HTTPS endpoint and never customer data", () => {
  assert.match(discovery, /selectDiscoveryEndpoint/);
  assert.match(discovery, /selectedTarget\.endpoint/);
  assert.match(discovery, /syntheticDataOnly: true/);
  assert.match(discovery, /realCustomerDataAllowed: false/);
  assert.equal(selectDiscoveryEndpoint(["https://0.0.0.0:43181"], "192.168.1.10"), null);
  assert.equal(selectDiscoveryEndpoint(["https://8.8.8.8:43181"], "192.168.1.10"), null);
  assert.doesNotMatch(discovery, /TOKEN_PATTERN|validateNearbyToken|request\.token/);

  const udpFunctionStart = android.indexOf("private fun discoverHubViaUdp(");
  const udpFunctionEnd = android.indexOf("private fun parseUdpDiscoveryResponse", udpFunctionStart);
  const udpFunction = android.slice(udpFunctionStart, udpFunctionEnd);
  assert.ok(udpFunctionStart >= 0 && udpFunctionEnd > udpFunctionStart);
  assert.match(udpFunction, /put\("marker", HUB_DISCOVERY_MARKER\)/);
  assert.match(udpFunction, /put\("nonce", nonce\)/);
  assert.doesNotMatch(udpFunction, /token|pin|customer|grant/i);

  const pinnedTlsProbeStart = android.indexOf("private fun probeNearbyPairingBootstrap(");
  const pinnedTlsProbeEnd = android.indexOf("private fun currentWifiNetwork", pinnedTlsProbeStart);
  const pinnedTlsProbe = android.slice(pinnedTlsProbeStart, pinnedTlsProbeEnd);
  assert.match(pinnedTlsProbe, /token/);
  assert.match(pinnedTlsProbe, /spkiPrefix/);
  assert.match(android, /NearbyBootstrapTlsPin\.sslContext\(spkiPrefix\)\.socketFactory/);
  assert.match(nearbyTlsPin, /leaf\.checkValidity\(\)/);
  assert.match(nearbyTlsPin, /MessageDigest\.getInstance\("SHA-256"\)\.digest\(leaf\.publicKey\.encoded\)/);
  assert.match(nearbyTlsPin, /MessageDigest\.isEqual\(digest\.copyOfRange\(0, SPKI_PREFIX_BYTES\), expectedPrefix\)/);
});
