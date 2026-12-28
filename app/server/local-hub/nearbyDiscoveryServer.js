import { createSocket } from "node:dgram";

export const PAIRED_HUB_DISCOVERY_PORT = 43_183;
export const PAIRED_HUB_DISCOVERY_MARKER = "BCDISC2";

const MAX_DISCOVERY_PACKET_BYTES = 512;
const NONCE_PATTERN = /^[0-9a-f]{16,64}$/;

function normalizeIpv4(address) {
  const value = String(address ?? "").trim().toLowerCase();
  return value.startsWith("::ffff:") ? value.slice(7) : value;
}

function isPrivateIpv4(address) {
  const value = normalizeIpv4(address);
  const octets = value.split(".").map(Number);
  if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
    return false;
  }
  return octets[0] === 10
    || octets[0] === 127
    || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31)
    || (octets[0] === 192 && octets[1] === 168);
}

function ipv4Number(address) {
  const value = normalizeIpv4(address);
  const octets = value.split(".").map(Number);
  if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
    return null;
  }
  return octets.reduce((result, octet) => ((result << 8) | octet) >>> 0, 0);
}

function defaultEndpointLabel(networkKind) {
  return networkKind === "hotspot" ? "매장 전용 핫스폿" : "일반 매장 네트워크";
}

function normalizeEndpointTarget(value) {
  const source = typeof value === "string" ? { endpoint: value } : value;
  const endpoint = String(source?.endpoint ?? source?.url ?? "").trim();
  const networkKind = String(source?.networkKind ?? "regular-lan").trim();
  const label = String(source?.label ?? defaultEndpointLabel(networkKind)).trim();
  if (!endpoint || !["regular-lan", "hotspot"].includes(networkKind) || !label || label.length > 40) return null;
  let url;
  try { url = new URL(endpoint); } catch { return null; }
  if (url.protocol !== "https:" || !isPrivateIpv4(url.hostname) || url.hostname === "0.0.0.0") return null;
  return {
    endpoint: url.toString().replace(/\/$/, ""),
    networkKind,
    label,
  };
}

function selectDiscoveryTarget(endpoints, remoteAddress) {
  const remote = ipv4Number(remoteAddress);
  if (remote === null || !isPrivateIpv4(remoteAddress)) return null;
  return endpoints
    .map(normalizeEndpointTarget)
    .filter(Boolean)
    .map((target) => {
      const host = ipv4Number(new URL(target.endpoint).hostname);
      const distance = (host ^ remote) >>> 0;
      return { ...target, sharedPrefixBits: distance === 0 ? 32 : Math.clz32(distance) };
    })
    .sort((left, right) => right.sharedPrefixBits - left.sharedPrefixBits)[0] ?? null;
}

export function selectDiscoveryEndpoint(endpoints, remoteAddress) {
  return selectDiscoveryTarget(endpoints, remoteAddress)?.endpoint ?? null;
}

function parseDiscoveryRequest(message) {
  if (!Buffer.isBuffer(message) || message.length < 2 || message.length > MAX_DISCOVERY_PACKET_BYTES) return null;
  let body;
  try {
    body = JSON.parse(message.toString("utf8"));
  } catch {
    return null;
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const keys = Object.keys(body).sort();
  if (keys.length !== 2 || keys[0] !== "marker" || keys[1] !== "nonce") return null;
  const marker = String(body.marker ?? "").trim();
  const nonce = String(body.nonce ?? "").trim().toLowerCase();
  if (marker !== PAIRED_HUB_DISCOVERY_MARKER || !NONCE_PATTERN.test(nonce)) return null;
  return { nonce };
}

export async function startPairedHubDiscoveryServer({
  endpoint,
  endpoints,
  realmId,
  spkiSha256,
  port = PAIRED_HUB_DISCOVERY_PORT,
} = {}) {
  const endpointInputs = Array.isArray(endpoints) ? endpoints : [endpoint];
  const normalizedEndpoints = endpointInputs.map(normalizeEndpointTarget);
  const normalizedRealmId = String(realmId ?? "").trim();
  const normalizedSpki = String(spkiSha256 ?? "").trim();
  if (normalizedEndpoints.length < 1 || normalizedEndpoints.length > 3 || normalizedEndpoints.some((value) => !value)) {
    throw new TypeError("UDP discovery requires one to three exact endpoint targets");
  }
  if (new Set(normalizedEndpoints.map((value) => value.endpoint)).size !== normalizedEndpoints.length) {
    throw new TypeError("UDP discovery endpoints must be unique");
  }
  if (normalizedEndpoints.filter((value) => value.networkKind === "regular-lan").length > 2
      || normalizedEndpoints.filter((value) => value.networkKind === "hotspot").length > 1) {
    throw new TypeError("UDP discovery allows up to two regular LAN endpoints and one hotspot endpoint");
  }
  if (!normalizedRealmId.startsWith("demo-") || !normalizedSpki.startsWith("sha256:")) {
    throw new TypeError("UDP discovery requires a demo realm and SPKI fingerprint");
  }
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new TypeError("UDP discovery port must be between 0 and 65535");
  }

  // A wildcard socket may reply over a different interface from the endpoint
  // chosen by prefix similarity. Keep every reply's source bound to the exact
  // advertised TLS host. Clients still pin the discovered peer before use.
  const replySockets = [];
  try {
    for (const target of normalizedEndpoints) {
      const reply = createSocket("udp4");
      replySockets.push({ target, socket: reply });
      await new Promise((resolve, reject) => {
        reply.once("error", reject);
        reply.bind(0, new URL(target.endpoint).hostname, () => {
          reply.removeListener("error", reject);
          resolve();
        });
      });
      reply.on("error", () => {}); // Per-datagram failure is retried by discovery.
    }
  } catch (error) {
    for (const reply of replySockets) { try { reply.socket.close(); } catch {} }
    throw error;
  }
  const socket = createSocket({ type: "udp4", reuseAddr: true });
  const lastReplies = new Map();
  let received = 0, sent = 0;
  const noteReply = error => { if (!error) sent++; };
  socket.on("message", (message, remote) => {
    if (!isPrivateIpv4(remote.address)) return;
    const request = parseDiscoveryRequest(message);
    if (!request) return;
    const now = Date.now();
    if (now - (lastReplies.get(remote.address) ?? 0) < 100) return;
    received++;
    const repeated = now - (lastReplies.get(remote.address) ?? 0) < 3_000;
    lastReplies.delete(remote.address);
    lastReplies.set(remote.address, now);
    if (lastReplies.size > 128) lastReplies.delete(lastReplies.keys().next().value);
    // Do not suppress a reachable Wi-Fi interface merely because an Ethernet
    // address has the same prefix. At most three configured exact hosts answer.
    const primary = selectDiscoveryTarget(normalizedEndpoints, remote.address);
    for (const { target: selectedTarget, socket: reply } of replySockets) {
      const response = Buffer.from(JSON.stringify({
        marker: PAIRED_HUB_DISCOVERY_MARKER,
        nonce: request.nonce,
        endpoint: selectedTarget.endpoint,
        networkKind: selectedTarget.networkKind,
        endpointLabel: selectedTarget.label,
        realmId: normalizedRealmId,
        spkiSha256: normalizedSpki,
        syntheticDataOnly: true,
        realCustomerDataAllowed: false,
      }), "utf8");
      if (response.length <= MAX_DISCOVERY_PACKET_BYTES) {
        // Reply to the first request from the discovery port itself. A second
        // datagram still gets the explicitly bound interface for multi-NIC PCs.
        // The Android client checks the packet source against the advertised host.
        const channel = !repeated && primary?.endpoint === selectedTarget.endpoint ? socket : reply;
        channel.send(response, remote.port, remote.address, noteReply);
      }
    }
  });

  await new Promise((resolve, reject) => {
    const onError = (error) => {
      socket.close();
      for (const reply of replySockets) reply.socket.close();
      reject(error);
    };
    socket.once("error", onError);
    socket.bind(port, "0.0.0.0", () => {
      socket.off("error", onError);
      resolve();
    });
  });
  const address = socket.address();
  return {
    socket,
    host: "0.0.0.0",
    port: address.port,
    // Only aggregate socket counts and the PC's own endpoints. No device identifiers.
    summary: () => ({ received, sent, hosts: normalizedEndpoints
      .filter(target => target.networkKind === "regular-lan")
      .map(target => new URL(target.endpoint).hostname)
      .filter(host => !host.startsWith("127.")) }),
    marker: PAIRED_HUB_DISCOVERY_MARKER,
    endpoints: normalizedEndpoints.map((target) => target.endpoint),
    endpointTargets: normalizedEndpoints.map((target) => ({ ...target })),
    close: () => Promise.all([socket, ...replySockets.map((reply) => reply.socket)]
      .map((value) => new Promise((resolve) => value.close(resolve)))).then(() => undefined),
  };
}

export { isPrivateIpv4 as isPrivateDiscoveryIpv4, parseDiscoveryRequest };
