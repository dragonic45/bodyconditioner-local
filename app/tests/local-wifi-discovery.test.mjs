import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSocket } from 'node:dgram';
import { randomBytes } from 'node:crypto';
import { startPairedHubDiscoveryServer,PAIRED_HUB_DISCOVERY_MARKER as marker } from '../server/local-hub/nearbyDiscoveryServer.js';
import { createLanApprovalSession } from '../server/local-hub/lanApprovalSession.js';

const context={endpoint:'https://127.0.0.1:43181',realmId:'demo-test',storeId:'example',authorityInstanceId:'authority-test',hubSpkiSha256:'sha256:'+'a'.repeat(64)};
const manager={staffId:'example-director',storeId:'example',deviceId:'example-device',role:'director',authGrantId:'example-test',sessionGeneration:1,staffAuthVersion:1,deviceGrantEpoch:1};
function approval(discoverySummary) {
  return createLanApprovalSession({getServerContext:()=>context, validateManagerBinding:()=>manager, issuePairingBootstrap:()=>{throw Error('unexpected');},discoverySummary});
}

test('Wi-Fi discovery replies on the discovery port and reports only approval-scoped totals',async t=>{
  const hub=await startPairedHubDiscoveryServer({...context,spkiSha256:context.hubSpkiSha256,port:0});
  const client=createSocket('udp4');
  t.after(async()=>{ client.close(); await hub.close(); });
  const lan=approval(hub.summary), window=lan.start({managerBinding:manager});
  assert.deepEqual(window.discovery,{received:0,sent:0,hosts:[]});
  const nonce=randomBytes(16).toString('hex');
  const [payload,remote]=await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('no reply')),3000);
    client.once('error',reject);
    client.once('message',(body,peer)=>{clearTimeout(timer);resolve([JSON.parse(body),peer]);});
    client.send(Buffer.from(JSON.stringify({marker,nonce})),hub.port,'127.0.0.1');
  });
  assert.equal(remote.port,hub.port);
  assert.equal(payload.nonce,nonce);
  assert.equal(payload.endpoint,context.endpoint);
  assert.equal(payload.marker,marker);
  assert(!('discovery' in payload));
  assert.deepEqual(lan.pcStatus(manager).discovery,{received:1,sent:1,hosts:[]});
  assert(!('discovery' in lan.info(context.endpoint)));
});

test('a new waiting window excludes prior requests, caps totals and enforces manager identity',()=>{
  const stats={received:500,sent:700,hosts:['192.168.13.5']};
  const lan=approval(()=>({...stats}));
  const open=lan.start({managerBinding:manager});
  assert.deepEqual(open.discovery,{received:0,sent:0,hosts:stats.hosts});
  stats.received+=400; stats.sent+=3;
  assert.deepEqual(lan.pcStatus(manager).discovery,{received:255,sent:3,hosts:stats.hosts});
  assert.throws(()=>lan.pcStatus({...manager,staffId:'not-this-manager'}));
});

