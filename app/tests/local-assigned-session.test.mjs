import test from 'node:test';
import assert from 'node:assert/strict';
import { staffFieldLab } from './helpers/staff-field-lab.mjs';
import { createStaffFieldSession, fieldNotice } from '../src/staffFieldSession.js';

function fixture() {
  const lab = staffFieldLab();
  lab.protocol = lab.outcome = 2;
  lab.start = () => createStaffFieldSession({
    invoke: async (cmd, payload) => {
      const reply = await lab.invoke(cmd, payload);
      if (['open','inspect'].includes(payload.input.action)) return {...reply,fieldVersion:lab.protocol};
      if (payload.input.action === 'exchange') return {...reply,syntheticDataOnly:lab.outcome === 1,
        realCustomerDataAllowed:lab.outcome === 2};
      return reply;
    },
  });
  lab.credentials = {staffId:lab.actor.id,pin:'203040',local:false};
  return lab;
}

test('store staff projection opens through PIN, reopens offline, and expires', async () => {
  const f = fixture();
  const active = f.start();
  const {api} = await active.enter(f.credentials);
  assert.equal((await api.open('a')).name,f.customers[0].name);
  assert.equal(f.calls,1);
  active.close();
  await assert.rejects(api.open('a'));
  const offline = f.start();
  const local = await offline.enter({...f.credentials,local:true});
  assert.equal((await local.api.open('a')).assigned,true);
  assert.equal(f.calls,1);
  f.expires = Date.now()-100;
  await assert.rejects(offline.inspect());
  await assert.rejects(local.api.open('a'));
  offline.close();
});

for (const [protocol, outcome] of [[1,2],[2,1],[3,2],[2,0]]) {
  test('reject protocol mismatch '+protocol+'/'+outcome+' before writing a customer', async () => {
    const f=fixture();
    Object.assign(f,{protocol,outcome});
    await assert.rejects(f.start().enter(f.credentials));
    assert.equal(f.written,0);
  });
}

test('session cannot change policy or read another employee’s stored copy',async()=>{
  const f=fixture();
  const active=f.start();
  const {api}=await active.enter(f.credentials);
  f.protocol=1;
  await assert.rejects(active.inspect());
  await assert.rejects(api.open('a'));
  f.protocol=2;
  await assert.rejects(f.start().enter({...f.credentials,local:true,staffId:'not-this-employee'}));
  assert.equal(f.calls,1);
});

test('device lock needs its own actionable notice',()=>{
  assert.match(fieldNotice({code:'FIELD_LOCK_REQUIRED'}),/화면 잠금/);
});
