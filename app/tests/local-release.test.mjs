import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createReleaseController } from '../src/localRelease.js';

const offer = { current:'0.3.99', version:'0.3.100', bytes:1048576, platform:'windows', state:'available' };
test('startup once, separate user actions, no request metadata or double installs', async () => {
  const calls = [];
  const client = createReleaseController(async (name, input) => {
    assert.equal(name, 'local_release_update');
    calls.push(input);
    return { ...offer, state: { check:'available', download:'ready', install:'installing' }[input.action] };
  });
  await Promise.all([client.start(), client.start(), client.run('check')]);
  await client.run('install');
  assert.equal(calls.length, 1);
  await Promise.all([client.run('download'), client.run('download'), client.run('install')]);
  assert.equal(client.get().state, 'ready');
  await Promise.all([client.run('install'), client.run('install')]);
  assert.deepEqual(calls, [
    {action:'check', version:''}, {action:'download', version:offer.version}, {action:'install', version:offer.version},
  ]);
});
test('reject mismatched versions, platforms, byte counts and impossible responses', async () => {
  for (const change of [{version:'0.3.98'}, {current:'0.3.100'}, {platform:'android'}, {version:'0.3.101'},
    {bytes:1000}, {state:'installing'}, {state:'permission'}, {version:'file://invalid'}]) {
    let calls=0;
    const client=createReleaseController(async () => ++calls === 1 ? offer : {...offer,state:'ready',...change});
    await client.start();
    await client.run('download');
    await client.run('install');
    assert.equal(calls, 2);
    assert.equal(client.get().state, 'error');
  }
  for (const version of [offer.current,'0.3.8','0.03.100']) {
    const client = createReleaseController(async () => ({...offer,version}));
    await client.start();
    assert.equal(client.get().state, 'error');
  }
});
test('older signed feed never prompts a downgrade, connectivity failure can be retried', async () => {
  let count = 0;
  const client=createReleaseController(async () => {
    if (!count++) throw Object.assign(new Error('secret: offline'), {code:'UPDATE_OFFLINE'});
    return {...offer,state:'current',version:'0.3.8'};
  });
  await client.start();
  assert.doesNotMatch(JSON.stringify(client.get()), /secret/);
  await client.run('check');
  await client.run('download');
  await client.run('install');
  assert.equal(count, 2);
  assert.equal(client.get().state, 'current');
});
test('Android permission is never considered installation and no automatic retry occurs', async () => {
  const states=['available','ready','permission','installing'];
  const client=createReleaseController(async () => ({...offer,platform:'android',state:states.shift()}));
  await client.start();
  await client.run('download');
  await client.run('install');
  await client.start();
  assert.equal(client.get().state, 'permission');
  assert.equal(states.length, 1);
  await client.run('install');
  assert.equal(client.get().state, 'installing');
});
test('expired metadata or cancellation discards authorization to install', async () => {
  for (const code of ['UPDATE_CHANGED','UPDATE_INVALID','UPDATE_SPACE','UPDATE_BUSY','UPDATE_INSTALL_FAILED']) {
    let calls=0;
    const client=createReleaseController(async () => {
      calls++;
      if (calls===3) throw {code};
      return {...offer, state:calls===1?'available':'ready'};
    });
    await client.start();
    await client.run('download');
    await client.run('install');
    await client.run('install');
    assert.equal(client.get().state, 'error');
    assert.equal(calls,3);
  }
});
