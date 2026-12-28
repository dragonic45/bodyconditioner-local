import { resolve } from 'node:path';
import { localBundleBoundary } from '../scripts/lib/localBundleBoundary.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { connectedBusinessProps, localBusinessProps } from '../src/connectedBusinessProps.js';

function fixture(overrides = {}) {
  const seen = [];
  const clinic = new Proxy({}, { get: (_, key) => (...args) => seen.push([key, ...args]) });
  const activeStaffActor = { role: 'director', id: 'example' };
  const props = connectedBusinessProps({
    edition: 'store', clinic, activeStaffActor, managedDesktopHub: true,
    workWindow: { secondary: false }, pairedHub: { platform: 'windows' }, ...overrides,
  });
  return { seen, activeStaffActor, props };
}

test('local workspaces expose no central, trial, payment or document handler', () => {
  const { props, seen } = fixture();
  assert.deepEqual(Object.keys(localBusinessProps).sort(), Object.keys(props).sort());
  assert.ok(Object.values(localBusinessProps).every(value => value === null));
  assert.ok(Object.isFrozen(localBusinessProps));
  assert.deepEqual(seen, []);
});

test('connected callbacks bind the current actor and preserve the argument order', () => {
  const { props, seen, activeStaffActor: actor } = fixture();
  const input = { id: 'test' };
  props.businessApi.employeeData.retention.publish(input);
  props.businessApi.load('2026-12', input);
  props.storeSubscriptionApi(input);
  props.businessApi.releaseTransfers.native.status(input);
  assert.deepEqual(seen, [
    ['publishEmployeeRetention', input, actor],
    ['loadBusinessWorkspace', '2026-12', actor, input],
    ['exchangeStoreSubscription', input, actor],
    ['runHeadquartersReleaseTransfer', 'status', input, actor],
  ]);
  assert.equal(props.businessApi.releaseRegistration, null);
  assert.equal(props.businessApi.communications, null);
});

test('edition, desktop session and secondary-window restrictions remain separate', () => {
  const hq = fixture({ edition: 'headquarters', workspaceBlocked: true }).props.businessApi;
  assert.equal(hq.staffSettlement, null);
  assert.equal(hq.directory.tossConnection, null);
  assert.equal(hq.directory.manageAdministratorIdentity, null);
  assert.equal(typeof hq.releaseRegistration.load, 'function');
  assert.equal(typeof hq.communications.load, 'function');
  const phone = fixture({ managedDesktopHub: false, pairedHub: { platform: 'android' } }).props.businessApi;
  assert.equal(phone.directory.openAiCredits, null);
  assert.equal(phone.employeeData, null);
  assert.equal(phone.releaseTransfers, null);
  assert.equal(phone.staffSettlement, null);
  assert.equal(fixture({workWindow: {secondary: true}}).props.businessApi.directory.manageAdministratorIdentity, null);
});

test('the local build rejects remote services in entry and lazy chunks while keeping local roles and ledgers', () => {
  const plugin = localBundleBoundary();
  assert.equal(plugin.apply({}, { command: 'build', mode: 'store-local' }), true);
  assert.equal(plugin.apply({}, { command: 'build', mode: 'store-development' }), false);
  plugin.configResolved({ root: process.cwd() });
  const chunk = (file, renderedLength = 1) => ({
    type: 'chunk', modules: { [resolve(process.cwd(), file)]: { renderedLength } },
  });
  const check = bundle => plugin.generateBundle.call({ error: message => { throw Error(message); } }, {}, bundle);
  check({ entry: chunk('src/native/storeWorkEntitlementNativeClient.js'), ledger: chunk('src/CashLedgerPage.jsx'),
    dropped: chunk('src/connected/useConnectedServices.js', 0), style: { type: 'asset' } });
  for (const file of ['src/connected/useHeadquartersWorkspace.js', 'src/ai-credit/AiCreditWorkspace.jsx',
    'src/native/storeSubscriptionSiteNativeClient.js', 'src/SocialLoginOptions.jsx?client']) {
    assert.throws(() => check({ entry: chunk('src/LocalLanLogin.jsx'), lazy: chunk(file) }), /LOCAL_BUNDLE_REMOTE_SERVICE/);
  }
});

