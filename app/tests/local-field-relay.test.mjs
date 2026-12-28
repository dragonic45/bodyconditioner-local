import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, KeyObject, webcrypto } from 'node:crypto';
import { mkdtemp, writeFile, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Duplex } from 'node:stream';
import { connect } from 'node:tls';
import 'reflect-metadata';
import { X509CertificateGenerator, SubjectAlternativeNameExtension } from '@peculiar/x509';
import { startLocalFieldRelay } from '../server/local-hub/localFieldRelay.js';

const field = '/staff/v2/field';
const url = 'wss://mock.invalid/charting-relay/v1';
const random = n => randomBytes(n).toString('hex');
const settings = () => ({ v: 1, url, hostKey: random(32), phoneKey: random(32), route: random(16) });
const envelope = (action = 'open') => ({
  request: { method: 'POST', path: field, requestRealmId: 'fixture', deviceId: 'handset',
    timestamp: new Date().toISOString(), nonce: 'fixture', signature: 'mocked', bodySha256: 'mocked' },
  body: { action, deviceId: 'handset', realmId: 'fixture', storeId: 'shop', sessionId: 'fixture',
    contractVersion: 2, syntheticDataOnly: false, realCustomerDataAllowed: true,
    ...(action === 'open' ? { staffId: 'simulated', pin: '000000' }
      : { ticket: 'mocked', request: { scope: 'assigned-charts-v1' } }) },
});

async function certificate() {
  const keys = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const cert = await X509CertificateGenerator.createSelfSigned({
    serialNumber: '01', name: 'CN=unit.invalid', keys,
    notBefore: new Date(Date.now() - 60_000), notAfter: new Date(Date.now() + 60_000),
    signingAlgorithm: { name: 'ECDSA', hash: 'SHA-256' },
    extensions: [new SubjectAlternativeNameExtension([{ type: 'dns', value: 'unit.invalid' }])],
  }, webcrypto);
  return { cert: cert.toString('pem'), key: KeyObject.from(keys.privateKey).export({ format: 'pem', type: 'pkcs8' }) };
}

// Simulate only the WSS framing. The bytes carried here are real TLS records
// between an in-memory phone and the module's actual loopback HTTPS listener.
class Wire extends EventTarget {
  static OPEN = 1;
  static CLOSING = 2;
  static sockets = [];
  bufferedAmount = 0;
  readyState = 0;
  constructor(address) {
    super();
    this.address = address;
    Wire.sockets.push(this);
    queueMicrotask(() => {
      if (this.readyState) return;
      this.readyState = Wire.OPEN;
      this.dispatchEvent(new Event('open'));
    });
  }
  send(data) {
    if (typeof data === 'string') this.hello = JSON.parse(data);
    else this.stream.push(Buffer.from(data));
  }
  receive(data) { this.dispatchEvent(new MessageEvent('message', { data })); }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.stream?.push(null);
    this.dispatchEvent(new Event('close'));
  }
  async post(cert, { path = field, method = 'POST', headers = [], body = envelope(), mime = 'application/json; charset=utf-8',
    marker = 'v1', declaredLength } = {}) {
    const payload = typeof body === 'string' ? body : JSON.stringify(body);
    const stream = this.stream = new Duplex({
      read() {},
      write: (chunk, _, done) => {
        for (let n = 0; n < chunk.length; n += 65536) this.receive(Uint8Array.from(chunk.subarray(n, n + 65536)).buffer);
        done();
      },
    });
    this.receive('ready');
    const response = await new Promise((resolve, reject) => {
      const socket = connect({ socket: stream, ca: cert, servername: 'unit.invalid', rejectUnauthorized: true });
      const chunks = [];
      const timeout = setTimeout(() => socket.destroy(new Error('loopback timeout')), 4500);
      socket.once('secureConnect', () => {
        const lines = [method + ' ' + path + ' HTTP/1.1', 'Host: unit.invalid', 'Connection: close',
          'Content-Type: ' + mime, 'Content-Length: ' + (declaredLength ?? Buffer.byteLength(payload)), ...headers];
        if (marker) lines.push('X-Body-Conditioner-Signed: ' + marker);
        socket.write(lines.join('\r\n') + '\r\n\r\n' + payload);
      });
      socket.on('data', chunk => chunks.push(chunk));
      socket.once('error', reject);
      socket.once('end', () => {
        clearTimeout(timeout);
        socket.destroy();
        resolve(Buffer.concat(chunks).toString('utf8'));
      });
      socket.once('close', () => clearTimeout(timeout));
    });
    const [head, content] = response.split('\r\n\r\n');
    assert.match(head, /Cache-Control: no-store/i);
    assert.match(head, /Connection: close/i);
    return { status: Number(head.split(' ')[1]), body: JSON.parse(content) };
  }
}

async function lab(t) {
  const original = globalThis.WebSocket;
  const dir = await mkdtemp(join(tmpdir(), 'test-field-relay-'));
  const configPath = join(dir, 'config.json');
  const config = settings();
  const tls = await certificate();
  const running = [];
  Wire.sockets = [];
  globalThis.WebSocket = Wire;
  t.after(async () => {
    try { for (const relay of running) await relay.close(); }
    finally {
      globalThis.WebSocket = original;
      await unlink(configPath).catch(error => { if (error.code !== 'ENOENT') throw error; });
      await rmdir(dir);
    }
  });
  const write = async row => writeFile(configPath, typeof row === 'string' ? row : JSON.stringify(row), { mode: 0o600 });
  const start = async (handle, overrides = {}) => {
    const relay = await startLocalFieldRelay({ configPath, tls, handle, ...overrides });
    if (relay) running.push(relay);
    return relay;
  };
  const post = async (handle, input) => {
    const before = Wire.sockets.length;
    const relay = await start(handle);
    try { return await Wire.sockets[before].post(tls.cert, input); }
    finally { await relay.close(); }
  };
  return { configPath, config, tls, start, write, post };
}

test('missing configuration never binds or dials and malformed configuration never becomes a network destination', async t => {
  const { config, start, write } = await lab(t);
  assert.equal(await startLocalFieldRelay({}), null);
  assert.equal(await start(), null);
  for (const invalid of ['{', ' '.repeat(8193), [], { ...config, v: 2 }, { ...config, extra: true },
    { ...config, localConnectorUrl: 'ws://127.0.0.1:1234/charting-relay/v1' },
    { ...config, route: 34 }, { ...config, hostKey: config.phoneKey }, { ...config, phoneKey: 'bad' },
    ...['ws://mock.invalid/charting-relay/v1', 'wss://mock.invalid:1234/charting-relay/v1',
      'wss://user@mock.invalid/charting-relay/v1', 'wss://127.0.0.1/charting-relay/v1',
      'wss://mock.invalid/elsewhere', url + '?x', url + '#fragment'].map(value => ({ ...config, url: value }))]) {
    await write(invalid);
    await assert.rejects(start(() => {}), { code: 'STAFF_RELAY_CONFIGURATION_INVALID', message: 'STAFF_RELAY_CONFIGURATION_INVALID' });
  }
  await write(config);
  await assert.rejects(start(() => {}, { tls: {} }), { code: 'FIELD_STORE_UNAVAILABLE' });
  assert.equal(Wire.sockets.length, 0);
});

test('host-only hello, separate phone settings, actual inner TLS, exact signed open and exchange, repeatable shutdown', async t => {
  const { config, start, tls, write } = await lab(t);
  await write(config);
  const seen = [];
  const relay = await start(signed => { seen.push(signed); return { ok: true, fieldVersion: 2 }; });
  assert.equal(Wire.sockets.length, 2);
  assert.deepEqual(Object.keys(relay).sort(), ['close', 'phoneSettings']);
  assert.deepEqual(relay.phoneSettings(), { url, route: config.route, key: config.phoneKey });
  relay.phoneSettings().key = 'modified';
  assert.equal(relay.phoneSettings().key, config.phoneKey);
  for (const [index, action] of ['open', 'exchange', 'exchange', 'exchange'].entries()) {
    const wire = Wire.sockets[index];
    assert.equal(wire.address, url);
    assert.deepEqual(wire.hello, { v: 1, role: 'host', route: config.route, key: config.hostKey });
    const body = envelope(action);
    if (index === 2) body.body.request.scope = 'assigned-preview-v1';
    if (index === 3) body.body.request.scope = 'assigned-import-v1';
    const result = await wire.post(tls.cert, { body });
    assert.deepEqual(seen[index], { ...body.request, body: body.body });
    assert.deepEqual(result, { status: 200, body: { ok: true, fieldVersion: 2 } });
  }
  await Promise.all([relay.close(), relay.close()]);
  assert.equal(relay.phoneSettings(), null);
  assert.ok(Wire.sockets.every(ws => ws.readyState === 3));
});

test('only the field lane and Android JSON envelope reach the verifier', async t => {
  const { config, post, write } = await lab(t);
  await write(config);
  let calls = 0;
  const handle = () => { calls++; return { ok:true }; };
  for (const input of [
    ...['/auth/v1/login','/staff/v1/field','/customer-signatures/v1/exchange','/sync/v1/pull',field + '?x=1'].map(path => ({ path })),
    { method: 'GET' }, { headers: ['Origin: null'] }, { headers: ['Sec-Fetch-Mode: cors'] }, { marker:null },
    { mime: 'text/plain' }, { body: '{' }, { body: { ...envelope(), extra:true } },
    { body: { ...envelope(), request: { ...envelope().request, path:'/other' } } },
    ...[{ deviceId:'other' }, { action:'sync' }, { member:true }, { contractVersion:1 },
      { realCustomerDataAllowed:false }, { request:{ scope:'other' } }].map(extra => {
        const body = envelope('exchange'); Object.assign(body.body, extra); return { body };
      }),
  ]) {
    const result = await post(handle, input);
    assert.ok([400, 403].includes(result.status));
    assert.equal(result.body.ok, false);
  }
  assert.equal((await post(handle, { body:'', declaredLength:384 * 1024 + 1 })).status, 413);
  assert.equal(calls, 0);
});

test('private diagnostics, provisioning fields and oversized results are withheld, typed failures survive', async t => {
  const { config, write, post } = await lab(t);
  await write(config);
  for (const [code, status] of [['FIELD_LOGIN_FAILED',401],['PIN_LOCKED',429],['FIELD_BUSY',409],
      ['ASSIGNED_IMPORT_CONFLICT',409],['ASSIGNED_IMPORT_UNCONFIRMED',503],['DEVICE_REVOKED',403],['UNRECOGNIZED',403]]) {
    const reply = await post(() => { throw Object.assign(new Error(config.hostKey), { code, details: config }); });
    assert.deepEqual(reply, { status, body: { ok: false, errorCode: code === 'UNRECOGNIZED' ? 'FIELD_ACCESS_DENIED' : code } });
  }
  for (const value of [config.phoneKey,config.hostKey,config.route,config.url]) {
    const result = await post(() => ({ ok:true, provisioning:{ value } }));
    assert.deepEqual(result, { status:403, body:{ok:false, errorCode:'FIELD_ACCESS_DENIED'} });
  }
  assert.equal((await post(() => ({ ok:true, relay: { key: 'not-a-recipient' } }))).status,403);
  assert.equal((await post(() => ({ ok:true, detail:'x'.repeat(1024*1024) }))).status,413);
});

test('bad frames close only their own socket and a pending slot closes with the listener', async t => {
  const { config, write, start } = await lab(t);
  await write(config);
  const relay = await start(() => { throw new Error('not expected'); });
  const [first, second] = Wire.sockets;
  first.receive(new ArrayBuffer(1));
  assert.equal(first.readyState, 3);
  assert.equal(second.readyState, Wire.OPEN);
  second.receive('ready');
  second.receive(new ArrayBuffer(65537));
  assert.equal(second.readyState, 3);
  await relay.close();
});
