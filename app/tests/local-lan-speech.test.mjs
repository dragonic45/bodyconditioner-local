import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, link, mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assertLocalHubStage, localHubOverrides, speechModules } from '../scripts/lib/localHubRuntime.mjs';
import { LOCAL_RUNTIME } from '../src/domain/localRuntime.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const base = resolve(root, '../.tmp/local-lan/speech');
const pc = { storeId: 'test-store', deviceId: 'pc', actorId: 'staff', role: 'therapist', generation: 1, authorizationId: 'test' };
const tablet = { storeId: pc.storeId, deviceId: 'tablet' };
const open = { action: 'open', targetDeviceId: pc.deviceId, customerId: 'test-customer', visitId: 'test-visit', consentConfirmed: true };
const wait = { action: 'tablet-wait', receiptId: 'signed-survey', activationId: 'active', microphoneReady: true };
const frame = (id, byte, sequence = 1) => ({ action: 'frame', id, sequence, pcm: Buffer.alloc(3200, byte).toString('base64') });

async function scratch(t) {
  await mkdir(base, { recursive: true });
  const dir = await mkdtemp(join(base, 'unit-'));
  t.after(async () => {
    assert.equal(dirname(resolve(dir)), base);
    await rm(dir, { recursive: true, force: false });
  });
  return dir;
}

async function recordingRoot(t) {
  // A release check must exercise the extracted recording implementation and
  // audio store as shipped. Never silently fall back to the source in that mode.
  if (process.env.BC_TEST_LOCAL_RUNTIME) {
    const packaged = resolve(process.env.BC_TEST_LOCAL_RUNTIME);
    const marker = await import(pathToFileURL(join(packaged, 'src/domain/localRuntime.js')));
    assert.equal(marker.LOCAL_RUNTIME, true);
    return packaged;
  }
  const dir = await scratch(t);
  const overrides = await localHubOverrides(root);
  await writeFile(join(dir, 'package.json'), '{"type":"module"}');
  for (const [name, source] of overrides) {
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), source);
  }
  for (const name of ['audioStore.js', 'recordingHistory.js', 'liveCaptionService.js']) {
    const rel = 'server/local-hub/' + name;
    await copyFile(join(root, rel), join(dir, rel));
  }
  return dir;
}

async function recording(t) {
  const dir = await recordingRoot(t);
  const { createAudioStore } = await import(pathToFileURL(join(dir, 'server/local-hub/audioStore.js')));
  const api = await import(pathToFileURL(join(dir, 'server/local-hub/liveCaptionService.js')));
  assert.equal(api.createLiveCaptionEngine('unused'), null);
  const realmId = 'demo-local-only';
  const audio = createAudioStore({ databasePath: ':memory:', securityPepper: Buffer.alloc(32, 25), realmId });
  let blocked = false;
  const service = api.createLiveCaptionService({
    realmId, engine: new Proxy({}, { get() { assert.fail('LAN must not inspect or run a supplied engine'); } }),
    audioStore: { ...audio, begin(request) { if (blocked) throw Error('synthetic write failure'); return audio.begin(request); } },
    readTabletReceipt: input => input.deviceId === tablet.deviceId && input.receiptId === wait.receiptId
      ? { customerId: open.customerId, actorId: pc.actorId } : null,
  });
  t.after(() => { service.close(); audio.close(); });
  const desk = (request, ctx = pc) => service.desk(request, ctx);
  const capture = (request, ctx = pc) => service.capture(request, ctx);
  const read = id => desk({ action: 'read', id, since: 0 });
  const chunk = (id, n) => audio.readChunk({ segmentId: 'voice_segment_' + id + '_' + n, index: 0 }).dataBase64;
  return { desk, capture, read, chunk, block(value) { blocked = value; } };
}

function checkAudioOnly(state) {
  assert.equal(state.transcriptionEnabled, false);
  assert.equal(state.referenceStatus, 'disabled');
  assert.equal(state.engineError, false);
  assert.equal(state.lastRowId, 0);
  assert.equal(state.partial, null);
  assert.deepEqual(state.rows, []);
  assert.deepEqual(state.correcting ?? [], []);
}

test('local-only recordings ignore saved STT choices and cannot inspect an injected engine', async t => {
  const { desk } = await recording(t);
  for (const input of [{}, { transcriptionEnabled: true }, { transcriptionEnabled: false }]) {
    assert.deepEqual(await desk({ action: 'ready', ...input }), { available: true, transcriptionEnabled: false });
    const session = await desk({ ...open, ...input });
    checkAudioOnly(session);
    await desk({ action: 'end', id: session.id });
  }
  await assert.rejects(desk({ ...open, transcriptionEnabled: 'true' }), { code: 'LIVE_CAPTION_INVALID' });
  await assert.rejects(desk({ action: 'ready', unchecked: true }), { code: 'LIVE_CAPTION_INVALID' });
});

test('local recording requires explicit consent at every new start, including a PC mic', async t => {
  const { desk, capture } = await recording(t);
  const { consentConfirmed, ...withoutConsent } = open;
  assert.equal(consentConfirmed, true);
  for (const request of [withoutConsent, ...[false, 1, 'true', null].map(value => ({ ...open, consentConfirmed: value }))]) {
    await assert.rejects(desk(request), { code: 'LIVE_CAPTION_INVALID' });
    assert.equal((await capture({ action: 'offer' })).offer, null);
  }
  const { id } = await desk(open);
  await desk({ action: 'end', id });
  await assert.rejects(desk(withoutConsent), { code: 'LIVE_CAPTION_INVALID' });
  await assert.rejects(desk({ ...withoutConsent, targetDeviceId: 'phone' }), { code: 'LIVE_CAPTION_INVALID' });
});

test('local PC pauses, reclaims its own mic and saves under one recording after a failed write', async t => {
  const { desk, capture, read, chunk, block } = await recording(t);
  const { id } = await desk(open);
  await assert.rejects(capture({ action: 'claim', id }, tablet), { code: 'LIVE_CAPTION_FORBIDDEN' });
  await capture({ action: 'claim', id });
  await capture(frame(id, 1));
  await capture(frame(id, 1));
  block(true);
  await desk({ action: 'pause', id });
  assert.equal((await capture({ action: 'release', id })).audioState, 'retry');
  assert.equal((await read(id)).phase, 'paused');
  await assert.rejects(desk({ action: 'resume', id }), { code: 'LIVE_CAPTION_AUDIO_PENDING' });
  block(false);
  assert.equal((await desk({ action: 'retry-audio', id })).audioState, 'saved');
  await assert.rejects(desk({ action: 'resume', id }, { ...pc, generation: 2 }), { code: 'LIVE_CAPTION_FORBIDDEN' });
  const resumed = await desk({ action: 'resume', id });
  checkAudioOnly(resumed);
  assert.equal(resumed.id, id);
  assert.ok(resumed.captureId && resumed.captureId !== id);
  const fresh = resumed.captureId;
  assert.equal((await capture({ action: 'offer' })).offer.id, fresh);
  await capture({ action: 'claim', id: fresh });
  assert.equal((await capture(frame(id, 9, 2))).phase, 'stopped');
  await capture(frame(fresh, 2));
  await desk({ action: 'end', id });
  assert.equal((await capture({ action: 'release', id: fresh })).audioState, 'saved');
  const final = await read(id);
  checkAudioOnly(final);
  assert.equal(final.phase, 'stopped');
  assert.equal(chunk(id, 0), frame(id, 1).pcm);
  assert.equal(chunk(id, 1), frame(fresh, 2).pcm);
});

test('local tablet preserves consent, device, visit, survey receipt and owner checks across pause and resume', async t => {
  const { desk, capture, read, chunk } = await recording(t);
  const send = input => capture(input, tablet);
  const request = { ...open, action: 'open-tablet', targetDeviceId: tablet.deviceId, consentConfirmed: true,
    receiptId: wait.receiptId, transcriptionEnabled: true };
  await assert.rejects(desk(request), { code: 'LIVE_CAPTION_TABLET_NOT_READY' });
  await send({ ...wait, microphoneReady: false });
  await assert.rejects(desk(request), { code: 'LIVE_CAPTION_TABLET_NOT_READY' });
  await send(wait);
  await assert.rejects(desk({ ...request, consentConfirmed: false }), { code: 'LIVE_CAPTION_INVALID' });
  for (const change of [{ receiptId: 'wrong' }, { targetDeviceId: 'other' }, { customerId: 'other' }]) {
    await assert.rejects(desk({ ...request, ...change }), { code: 'LIVE_CAPTION_TABLET_NOT_READY' });
  }
  await assert.rejects(desk(request, { ...pc, actorId: 'other' }), { code: 'LIVE_CAPTION_TABLET_NOT_READY' });
  const start = await desk(request);
  checkAudioOnly(start);
  const { id } = start;
  const claim = id => ({ action: 'tablet-claim', id, activationId: wait.activationId });
  await assert.rejects(capture(claim(id)), { code: 'LIVE_CAPTION_FORBIDDEN' });
  await send(claim(id));
  await send(frame(id, 5));
  await desk({ action: 'pause', id });
  await send({ action: 'release', id });
  assert.equal((await read(id)).phase, 'paused');
  await send(wait);
  await desk({ action: 'resume', id });
  const next = (await send(wait)).offer.id;
  assert.notEqual(next, id);
  await send(claim(next));
  await send(frame(next, 6));
  await desk({ action: 'end', id });
  await send({ action: 'release', id: next });
  checkAudioOnly(await read(id));
  assert.equal(chunk(id, 0), frame(id, 5).pcm);
  assert.equal(chunk(id, 1), frame(next, 6).pcm);
  await assert.rejects(desk({ ...request, visitId: 'other' }), { code: 'LIVE_CAPTION_TABLET_NOT_READY' });
});

for (const usingTablet of [true, false]) test('quiet auto pause keeps one recording after a fresh ' + (usingTablet ? 'tablet' : 'PC') + ' claim', async t => {
  const { desk, capture, read, chunk } = await recording(t);
  const send = req => capture(req, usingTablet ? tablet : pc);
  const claim = id => send(usingTablet ? {action:'tablet-claim', id, activationId:wait.activationId} : {action:'claim', id});
  if (usingTablet) await send(wait);
  const { id } = await desk(usingTablet ? {...open, action:'open-tablet', targetDeviceId:tablet.deviceId, receiptId:wait.receiptId} : open);
  await claim(id);
  const quiet = Buffer.alloc(32000).toString('base64');
  let sequence = 0;
  const second = () => ({action:'frame', id, sequence:++sequence, pcm:quiet});
  for (let n=0; n<119; n++) assert.equal((await send(second())).phase, 'recording');
  const speech = frame(id, 4, ++sequence);
  assert.equal((await send(speech)).phase,'recording');
  for (let n=0; n<119; n++) {
    const req = second();
    assert.equal((await send(req)).phase,'recording');
    if (n===118) assert.equal((await send(req)).phase,'recording');
  }
  assert.equal((await send(second())).phase,'stopping');
  await send({action:'release',id});
  const paused = await read(id);
  assert.equal(paused.phase,'paused');
  assert.equal(paused.silencePaused,true);
  assert.equal(paused.audioState,'saved');
  if (usingTablet) await send(wait);
  const offered = await desk({action:'resume',id});
  const next = usingTablet ? (await send(wait)).offer.id : offered.captureId;
  assert.notEqual(next,id);
  await claim(next);
  assert.equal((await send(frame(next, 7))).phase,'recording');
  assert.equal((await read(id)).silencePaused,false);
  await desk({action:'end',id});
  await send({action:'release',id:next});
  assert.equal((await read(id)).phase, 'stopped');
  assert.equal(chunk(id,1),frame(next,7).pcm);
});

test('stage checks local dependency graph without using model, private relay or HQ configuration', () => {
  const run = (...args) => spawnSync(process.execPath,
    ['--permission', '--allow-fs-read=*', 'scripts/stage-paired-hub-runtime.mjs', ...args],
    { cwd: root, windowsHide: true, encoding: 'utf8', timeout: 25000, env: { SystemRoot: process.env.SystemRoot,
      BC_LIVE_CAPTION_ASSETS: 'invalid', BC_DEVELOPMENT_QWEN_ROOT: 'invalid', BC_DESKTOP_ENTRY_CONFIG_CHANNEL: 'invalid' } });
  const checked = run('--check', '--local-only');
  assert.equal(checked.status, 0, checked.stderr);
  assert.match(checked.stdout, /Local-only runtime: original audio enabled/);
  assert.match(checked.stdout, /No resources changed; no service started/);
  for (const args of [['--local-only', '--store-development-speech'], ['--local-only', '--local-only']]) {
    assert.match(run(...args).stderr, /Usage: stage-paired-hub-runtime/);
  }
});

test('local-only output refuses a stale speech or relay stage without deleting it', async t => {
  const dir = await scratch(t);
  for (const name of ['chart-speech', 'private-tunnel', 'server/local-hub/entry-config',
    ...Array.from(speechModules, name => 'server/local-hub/' + name)]) {
    const file = join(dir, name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, 'keep');
    await assert.rejects(assertLocalHubStage(dir), /LOCAL_RUNTIME_CLEAN_STAGE_REQUIRED/);
    assert.equal(await readFile(file, 'utf8'), 'keep');
    await rm(file);
  }
});

test('local-only staging refuses another edition or a file shared with it', async t => {
  const dir = await scratch(t);
  const local = join(dir, 'local');
  await mkdir(local);
  const manifest = join(local, 'runtime-manifest.json');
  await writeFile(manifest, '{}');
  await assert.rejects(assertLocalHubStage(local), /LOCAL_RUNTIME_CLEAN_STAGE_REQUIRED/);
  await writeFile(manifest, '{"localOnly":true}');
  await assertLocalHubStage(local);
  await link(manifest, join(dir, 'other-edition.json'));
  await assert.rejects(assertLocalHubStage(local), /LOCAL_RUNTIME_CLEAN_STAGE_REQUIRED/);
  assert.equal(await readFile(join(dir, 'other-edition.json'), 'utf8'), '{"localOnly":true}');
});

test('LAN staff transfers retain store boundaries and never enable the relay or trial routes', async () => {
  const code = await readFile(join(root, 'scripts/start-paired-synthetic-hub.mjs'), 'utf8');
  assert.match(code, /staffFieldEnabled: \(LOCAL_RUNTIME \|\| process\.env\.BC_STORE_DIRECT_OFFICE === "1"\) && !DESKTOP_CHANNEL\.publicRelease\s+&& !DESKTOP_CHANNEL\.validation && options\.realmId === DESKTOP_CHANNEL\.storeRealm/);
  assert.match(code, /const staffPrivateEligible = !LOCAL_RUNTIME &&/);
  assert.match(code, /if \(!staffPrivateEligible\) return;/);
  assert.match(code, /storeWorkEntitlementExchange: \(request, requesterDeviceId, assertCurrent\) =>/);
  for (const name of ['storeTrialExchange', 'mobileCentralLoginExchange', 'storePlanExchange', 'androidTrialPackageService']) {
    assert.ok(code.includes(name + ': LOCAL_RUNTIME ? null :'), name);
  }
});

test('native local-only launch request rejects an ordinary runtime before opening any database or listener', () => {
  assert.equal(LOCAL_RUNTIME, false);
  const r = spawnSync(process.execPath, ['--permission', '--allow-fs-read=*', 'scripts/start-paired-synthetic-hub.mjs', '--help'],
    { cwd: root, env: { SystemRoot: process.env.SystemRoot, BC_LOCAL_ONLY_HUB: '1' }, encoding: 'utf8', windowsHide: true, timeout: 25000 });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /LOCAL_ONLY_HUB_REQUIRED/);
  assert.doesNotMatch(r.stdout, /READY /);
});
