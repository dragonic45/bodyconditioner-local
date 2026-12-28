import { randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";
import { isIPv4 } from "node:net";
import { isPrivateDiscoveryIpv4, PAIRED_HUB_DISCOVERY_PORT } from "./nearbyDiscoveryServer.js";

// Only the invitation window is advertised. A DNS-SD result never authenticates a PC.
// A phone still has to verify a fresh discovery response, TLS and the comparison number.
const GROUP = "224.0.0.251";
const PORT = 5353;
const TYPE = "_bc-pair._udp.local";
const TTL = 8;
const u16 = n => Buffer.from([n >> 8, n & 255]);
function name(text) {
  return Buffer.concat([...text.split(".").map(label => Buffer.from(String.fromCharCode(label.length) + label, "ascii")), Buffer.from([0])]);
}

function record(owner, type, payload, ttl) {
  return Buffer.concat([name(owner), u16(type), u16(type === 12 ? 1 : 0x8001),
    Buffer.from([0, 0, 0, ttl]), u16(payload.length), payload]);
}

function announcement(host, instance, ttl) {
  const target = instance + ".local", service = instance + "." + TYPE;
  return Buffer.concat([
    Buffer.from([0,0,0x84,0,0,0,0,4,0,0,0,0]),
    record(TYPE, 12, name(service), ttl),
    record(service, 33, Buffer.concat([u16(0), u16(0), u16(PAIRED_HUB_DISCOVERY_PORT), name(target)]), ttl),
    record(service, 16, Buffer.from([0]), ttl),
    record(target, 1, Buffer.from(host.split(".").map(Number)), ttl),
  ]);
}

// Read only bounded DNS questions. Some phones combine queries and compress suffixes.
function asksAboutUs(packet, questions) {
  if (packet.length < 17 || packet.length > 9000 || packet[2] & 0xf8) return false;
  const count = packet.readUInt16BE(4);
  if (!count || count > 64) return false;
  let offset = 12, matches = false;
  for (let i = 0; i < count; i++) {
    let pos = offset, back = 0, next = 0, length = 1;
    const parts = [];
    for (;;) {
      if (pos >= packet.length) return false;
      const size = packet[pos++];
      if (!size) break;
      if ((size & 0xc0) === 0xc0) {
        if (pos >= packet.length || ++back > 16) return false;
        const pointer = ((size & 63) << 8) | packet[pos];
        if (pointer < 12 || pointer >= pos - 1) return false;
        if (!next) next = pos + 1;
        pos = pointer;
        continue;
      }
      length += size + 1;
      if (size > 63 || length > 255 || pos + size > packet.length) return false;
      parts.push(packet.toString("latin1", pos - 1, pos + size));
      pos += size;
    }
    offset = next || pos;
    if (offset + 4 > packet.length) return false;
    const owner = parts.join("").toLowerCase() + "\0";
    const type = packet.readUInt16BE(offset);
    if ((packet.readUInt16BE(offset + 2) & 0x7fff) === 1 &&
        questions.some(([wire, types]) => types.includes(type) && owner === wire.toString("latin1"))) matches = true;
    offset += 4;
  }
  return matches;
}

function advertise(host, isWaiting, socketFactory) {
  const instance = "bc-" + randomBytes(8).toString("hex");
  const questions = [[name(TYPE), [12, 255]], [name(instance + "." + TYPE), [16,33,255]], [name(instance + ".local"), [1,255]]];
  const message = announcement(host, instance, TTL);
  const socket = socketFactory({ type: "udp4", reuseAddr: true });
  let stopped = false, published = false, last = 0, pending;
  const timers = [];
  function close() {
    if (stopped) return;
    stopped = true;
    for (const timer of timers) clearTimeout(timer);
    clearTimeout(pending);
    let released = false, timeout;
    const release = () => {
      if (released) return;
      released = true;
      clearTimeout(timeout);
      try { socket.close(); } catch { /* closed or never bound */ }
    };
    if (published) {
      timeout = setTimeout(release, 500).unref();
      try { socket.send(announcement(host, instance, 0), PORT, GROUP, release); return; } catch { /* interface lost */ }
    }
    release();
  }
  function desired() {
    if (stopped) return false;
    try { if (isWaiting()) return true; } catch { /* fail closed */ }
    close();
    return false;
  }
  function send() {
    if (!desired() || (last && Date.now() - last < 950)) return;
    last = Date.now();
    try {
      socket.send(message, PORT, GROUP, err => { if (err) close(); });
      published = true;
    } catch { close(); }
  }
  try {
    socket.on("error", close);
    socket.bind(PORT, "0.0.0.0", () => {
      if (!desired()) return;
      try {
        socket.setMulticastInterface(host);
        socket.setMulticastTTL(255);
        socket.setMulticastLoopback(false);
        socket.addMembership(GROUP, host);
        socket.on("message", (packet, peer) => {
          if (stopped || pending || peer.port !== PORT || !isPrivateDiscoveryIpv4(peer.address) || !asksAboutUs(packet,questions)) return;
          const delay = Math.max(40, last + 1000 - Date.now());
          pending = setTimeout(() => { pending = undefined; send(); }, delay).unref();
        });
        // A short announcement burst covers phones already listening at the time of approval.
        for (const delay of [0, 1000, 3000, 7000]) timers.push(setTimeout(send, delay).unref());
        // Some access points drop queries originating on Wi-Fi. Keep the hint fresh
        // until this exact approval window closes, including for late arrivals.
        timers.push(setInterval(() => {
          if (desired() && Date.now() - last >= 3800) send();
        }, 1000).unref());
      } catch { close(); }
    });
  } catch { close(); }
  return close;
}

export function advertiseWaitingPC({ hosts, isWaiting, socketFactory = createSocket }) {
  const close = [];
  for (const host of new Set(hosts)) {
    if (close.length >= 2) break;
    if (!isIPv4(host) || !isPrivateDiscoveryIpv4(host) || host.startsWith("127.")) continue;
    try { close.push(advertise(host, isWaiting, socketFactory)); }
    catch { /* Optional on platforms without shared mDNS sockets. Keep normal discovery. */ }
  }
  return () => { for (const release of close) release(); };
}
