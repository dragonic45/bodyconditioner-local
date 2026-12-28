import { open } from 'node:fs/promises';
import { createServer } from 'node:https';
import { connect } from 'node:net';

const HOST = '127.0.0.1';
const FIELD = '/staff/v2/field';
const FRAME = 64 * 1024;
const BUFFER = 1024 * 1024;
const MAX_REQUEST = 384 * 1024;
const MAX_CONFIG = 8192;
const fail = code => Object.assign(new Error(code), { code });
const record = value => !!value && typeof value === 'object' && !Array.isArray(value);
const exact = (value, keys) => record(value) && Object.keys(value).length === keys.length
  && keys.every(key => Object.hasOwn(value, key));
const bytes = (value, length) => typeof value === 'string' && value.length === length && /^[a-f0-9]+$/.test(value);
const json = buffer => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer));

// A PC-owned configuration file is the only source of routing information.
// No localConnectorUrl, arbitrary destination port, URL credentials or query.
async function readConfig(path) {
  if (path == null || path === '') return null;
  const invalid = 'STAFF_RELAY_CONFIGURATION_INVALID';
  if (typeof path !== 'string' || !path.trim() || /^[\\/]{2}/.test(path)) throw fail(invalid);
  let file;
  try {
    file = await open(path, 'r');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw fail(invalid);
  }
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > MAX_CONFIG) throw fail(invalid);
    const buffer = Buffer.alloc(MAX_CONFIG + 1);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    if (bytesRead !== info.size) throw fail(invalid);
    const config = json(buffer.subarray(0, bytesRead));
    if (!exact(config, ['v', 'url', 'route', 'hostKey', 'phoneKey']) || config.v !== 1 ||
        !bytes(config.route, 32) || !bytes(config.hostKey, 64) || !bytes(config.phoneKey, 64) ||
        config.hostKey === config.phoneKey || typeof config.url !== 'string' || config.url.length > 250) throw fail(invalid);
    const url = new URL(config.url);
    if (!/^wss:\/\/[a-z0-9.-]+(?::443)?\/charting-relay\/v1$/i.test(config.url) ||
        url.href !== 'wss://' + url.hostname + '/charting-relay/v1' ||
        !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/.test(url.hostname)) throw fail(invalid);
    return { ...config, url: url.href };
  } catch {
    throw fail(invalid);
  } finally {
    await file.close().catch(() => {});
  }
}

const errors = new Map([
  ['INVALID_ASSIGNED_REQUEST', 400], ['INVALID_ASSIGNED_DRAWING', 400],
  ['FIELD_LOGIN_FAILED', 401], ['FIELD_ACCESS_DENIED', 403], ['DEVICE_REVOKED', 403],
  ['ASSIGNED_CHART_DENIED', 403], ['FIELD_BUSY', 409], ['ASSIGNED_IMPORT_CONFLICT', 409],
  ['REQUEST_TOO_LARGE', 413], ['RESPONSE_TOO_LARGE', 413], ['ASSIGNED_IMPORT_TOO_LARGE', 413],
  ['PIN_LOCKED', 429], ['ASSIGNED_IMPORT_UNCONFIRMED', 503], ['FIELD_STORE_UNAVAILABLE', 503],
]);

function respond(response, status, payload) {
  if (response.destroyed || response.writableEnded) return;
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(payload), Connection: 'close' });
  response.end(payload);
}

async function readSigned(request) {
  const h = request.headers;
  if (request.method !== 'POST' || request.url !== FIELD || 'origin' in h || 'referer' in h ||
      Object.keys(h).some(name => name.startsWith('sec-fetch-')) || 'content-encoding' in h ||
      h['x-body-conditioner-signed'] !== 'v1' ||
      !/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(h['content-type'] || '')) {
    throw fail('FIELD_ACCESS_DENIED');
  }
  if (Number(h['content-length']) > MAX_REQUEST) throw fail('REQUEST_TOO_LARGE');
  let size = 0;
  const chunks = [];
  for await (const part of request.iterator({ destroyOnReturn: false })) {
    size += part.length;
    if (size > MAX_REQUEST) throw fail('REQUEST_TOO_LARGE');
    chunks.push(part);
  }
  let wrapper;
  try { wrapper = json(Buffer.concat(chunks)); }
  catch { throw fail('INVALID_ASSIGNED_REQUEST'); }
  if (!exact(wrapper, ['request', 'body'])) throw fail('INVALID_ASSIGNED_REQUEST');
  const { request: signed, body } = wrapper;
  if (!exact(signed, ['deviceId', 'requestRealmId', 'nonce', 'timestamp', 'method', 'path', 'bodySha256', 'signature']) ||
      signed.method !== 'POST' || signed.path !== FIELD || !record(body) || signed.deviceId !== body.deviceId ||
      signed.requestRealmId !== body.realmId || body.contractVersion !== 2 || body.syntheticDataOnly !== false ||
      body.realCustomerDataAllowed !== true || !['open', 'exchange'].includes(body.action)) throw fail('FIELD_ACCESS_DENIED');
  // The hub owns signature, registration, role and ticket checks. Never route
  // by any member of the message or pass authority switches from the client.
  const fields = ['action', 'realmId', 'storeId', 'deviceId', 'contractVersion', 'syntheticDataOnly', 'realCustomerDataAllowed', 'sessionId'];
  if (body.action === 'open') fields.push('staffId', 'pin');
  else {
    fields.push('ticket', 'request');
    if (!['assigned-charts-v1', 'assigned-preview-v1', 'assigned-import-v1'].includes(body.request?.scope)) {
      throw fail('INVALID_ASSIGNED_REQUEST');
    }
  }
  if (!exact(body, fields)) throw fail('INVALID_ASSIGNED_REQUEST');
  return { ...signed, method: 'POST', path: FIELD, body };
}

async function serve(request, response, config, handle) {
  try {
    const signed = await readSigned(request);
    if (response.destroyed) return;
    const result = await handle(signed);
    if (!record(result) || result.ok !== true || Object.hasOwn(result, 'relay')) throw fail('FIELD_ACCESS_DENIED');
    const payload = JSON.stringify(result);
    if (Buffer.byteLength(payload) > BUFFER) throw fail('RESPONSE_TOO_LARGE');
    // Only a successful LAN open may provision the phone.
    if ([config.hostKey, config.phoneKey, config.route, config.url].some(text => payload.includes(text))) {
      throw fail('FIELD_ACCESS_DENIED');
    }
    respond(response, 200, payload);
  } catch (error) {
    request.resume();
    const errorCode = errors.has(error?.code) ? error.code : 'FIELD_ACCESS_DENIED';
    respond(response, errors.get(errorCode), JSON.stringify({ ok: false, errorCode }));
  }
}

// A single ready pair carries one opaque TLS stream to our own listener.
// No remote host or target port is accepted from the WebSocket.
function connector(config, port) {
  const slots = new Set();
  let stopped = false;
  function dial() {
    const ws = new WebSocket(config.url);
    ws.binaryType = 'arraybuffer';
    let socket;
    const slot = { close, get waiting() { return !socket; } };
    slots.add(slot);
    const timer = setTimeout(close, 9000);
    function close() {
      if (!slots.delete(slot)) return;
      clearTimeout(timer);
      socket?.destroy();
      if (ws.readyState < WebSocket.CLOSING) ws.close();
    }
    ws.addEventListener('error', close);
    ws.addEventListener('close', close);
    ws.addEventListener('open', () => {
      if (!slots.has(slot)) return;
      clearTimeout(timer);
      ws.send(JSON.stringify({ v: 1, role: 'host', route: config.route, key: config.hostKey }));
    });
    ws.addEventListener('message', ({ data }) => {
      if (!slots.has(slot)) return;
      if (data === 'ready' && !socket) {
        socket = connect({ host: HOST, port });
        socket.setTimeout(35_000, close);
        socket.once('error', close);
        socket.once('close', close);
        socket.on('data', chunk => {
          if (ws.readyState !== WebSocket.OPEN || ws.bufferedAmount + chunk.length > BUFFER) return close();
          for (let offset = 0; offset < chunk.length; offset += FRAME) ws.send(chunk.subarray(offset, offset + FRAME));
        });
        // Each Android POST consumes a slot. Replenish before the next request.
        fill();
        return;
      }
      if (!socket || !(data instanceof ArrayBuffer) || data.byteLength > FRAME ||
          socket.writableLength + data.byteLength > BUFFER) return close();
      socket.write(Buffer.from(data));
    });
  }
  function fill() {
    let waiting = [...slots].filter(slot => slot.waiting).length;
    while (!stopped && waiting < 2 && slots.size < 8) {
      try { dial(); } catch { return; }
      waiting++;
    }
  }
  fill();
  const maintenance = setInterval(fill, 1500);
  maintenance.unref();
  return () => {
    stopped = true;
    clearInterval(maintenance);
    for (const slot of slots) slot.close();
  };
}

export async function startLocalFieldRelay({ configPath, tls, handle } = {}) {
  const config = await readConfig(configPath);
  if (!config) return null;
  let server;
  const connections = new Set();
  try {
    if (!tls?.key || !tls.cert || typeof handle !== 'function' || typeof WebSocket !== 'function') throw fail('FIELD_STORE_UNAVAILABLE');
    server = createServer({ key: tls.key, cert: tls.cert, minVersion: 'TLSv1.2', handshakeTimeout: 5000,
      requestTimeout: 15_000, headersTimeout: 5000, keepAliveTimeout: 1000, maxHeaderSize: 8192,
      connectionsCheckingInterval: 1000 }, (req, res) => {
      void serve(req, res, config, handle).catch(() => res.destroy());
    });
    server.maxConnections = 8;
    server.maxRequestsPerSocket = 1;
    server.setTimeout(20_000, socket => socket.destroy());
    server.on('connection', socket => {
      connections.add(socket);
      socket.once('close', () => connections.delete(socket));
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen({ host: HOST, port: 0, exclusive: true }, resolve);
    });
    const stop = connector(config, server.address().port);
    let closing;
    return Object.freeze({
      phoneSettings: () => closing ? null : { url: config.url, route: config.route, key: config.phoneKey },
      close() {
        if (!closing) {
          stop();
          closing = new Promise(resolve => server.close(() => resolve()));
          for (const socket of connections) socket.destroy();
        }
        return closing;
      },
    });
  } catch {
    if (server?.listening) server.close();
    throw fail('FIELD_STORE_UNAVAILABLE');
  }
}
