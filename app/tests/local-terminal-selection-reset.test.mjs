import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createCustomerTerminalSessions } from '../server/local-hub/customerTerminalSessions.js';

function fixture(t) {
  const databasePath = `file:terminal-${randomUUID()}?mode=memory&cache=shared`;
  const db = new DatabaseSync(databasePath);
  const context = { realmId: 'realm', storeId: 'store', platform: 'android', deviceId: 'tablet' };
  let owner = { actorId: 'director', pcDeviceId: 'pc', sessionRevision: 'first' };
  db.exec(`
    CREATE TABLE customer_terminal_devices(realm_id,store_id,device_id,pc_device_id);
    CREATE TABLE customer_signature_handoffs(realm_id,store_id,target_device_id,document_id,ended_at);
    INSERT INTO customer_terminal_devices VALUES ('realm','store','tablet','pc');
  `);
  const portal = {
    start(input, scope) {
      scope.assertCurrent();
      return { requestId: input.requestId, state: 'queued' };
    },
  };
  const open = () => createCustomerTerminalSessions({
    databasePath, ...context, portal,
    readCustomer: ({ customerId, storeId }) => ({ id: customerId, storeId }),
    readPcSession: () => owner,
  });
  let service = open();
  t.after(() => { service.close(); db.close(); });
  const select = () => service.handle('terminal-request', {
    requestId: 'choice', operation: 'select', payload: { customerId: 'customer' },
  }, context);
  const overview = () => service.handle('terminal-request', {
    requestId: 'overview', operation: 'overview', payload: {},
  }, context);
  const rows = () => db.prepare('SELECT * FROM customer_terminal_ledger_sessions').all();
  return {
    db, select, overview, rows,
    idle: () => service.staffFieldIdle(context.deviceId),
    restart() { service.close(); service = open(); },
    owner: value => { owner = value; },
  };
}

test('a restarted hub rejects the old selection and releases just that idle tablet', async t => {
  const f = fixture(t);
  await f.select();
  assert.equal(f.idle(), false);
  f.db.exec(`INSERT INTO customer_terminal_ledger_sessions VALUES
    ('other','store','tablet','terminal-select:choice','customer','director','pc',''),
    ('realm','other','tablet','terminal-select:choice','customer','director','pc',''),
    ('realm','store','other','terminal-select:choice','customer','director','pc','')`);
  const unaffected = f.rows().slice(1);
  f.restart();
  await assert.rejects(f.overview(), { code: 'CUSTOMER_TERMINAL_CHANGED' });
  assert.equal(f.idle(), true);
  assert.deepEqual(f.rows(), unaffected);
  assert.equal(f.idle(), true);
  assert.deepEqual((await f.overview()).result, { ledger: null });
});

test('an expired PC session or a new login releases a selection, a live one stays busy', async t => {
  const f = fixture(t);
  await f.select();
  const original = f.rows();
  assert.equal(f.idle(), false);
  assert.deepEqual(f.rows(), original);
  f.owner(null);
  assert.equal(f.idle(), true);
  assert.deepEqual(f.rows(), []);
  f.owner({ actorId: 'director', pcDeviceId: 'pc', sessionRevision: 'second' });
  await f.select();
  f.owner({ actorId: 'director', pcDeviceId: 'pc', sessionRevision: 'third' });
  assert.equal(f.idle(), true);
  assert.deepEqual(f.rows(), []);
});

test('active handoffs, formal assignments and selections linked to documents are preserved', async t => {
  const f = fixture(t);
  await f.select();
  f.restart();
  f.db.exec(`INSERT INTO customer_signature_handoffs VALUES ('realm','store','tablet','draft',NULL)`);
  const original = f.rows();
  assert.throws(f.idle, { code: 'CUSTOMER_TERMINAL_DEVICE_BUSY' });
  assert.deepEqual(f.rows(), original);
  f.db.exec("UPDATE customer_signature_handoffs SET ended_at='closed'");
  f.db.exec("UPDATE customer_terminal_ledger_sessions SET document_id='signed'");
  const linked = f.rows();
  assert.equal(f.idle(), false);
  assert.deepEqual(f.rows(), linked);
  f.db.exec("UPDATE customer_terminal_ledger_sessions SET document_id='',assignment_id='formal'");
  const formal = f.rows();
  assert.equal(f.idle(), false);
  assert.deepEqual(f.rows(), formal);
});
