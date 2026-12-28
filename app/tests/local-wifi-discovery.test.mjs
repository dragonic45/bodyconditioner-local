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


import { EventEmitter } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { advertiseWaitingPC } from '../server/local-hub/lanServiceAdvertisement.js';

class LocalSocket extends EventEmitter {
  sent=[]; closed=false;
  bind(port,host,callback) { this.bound=[host,port]; callback(); }
  setMulticastInterface(host) { this.host=host; }
  setMulticastTTL(n){ this.ttl=n; }
  setMulticastLoopback(on){ this.loop=on; }
  addMembership(group,ip){ this.joined=[group,ip]; }
  send(data,port,group,callback){ this.sent.push({ data,port,group }); callback?.(); }
  close(){ this.closed=true; }
}

test('only the waiting window can advertise, stop on cancellation, timeout or loss of the manager',()=>{
  let time=Date.now(),valid=true;
  const pending=[];
  const session=createLanApprovalSession({
    getServerContext:()=>context,
    validateManagerBinding:()=>valid?manager:null,
    issuePairingBootstrap:()=>{throw Error('unexpected');},
    now:()=>new Date(time),
    onWaiting:window=>pending.push(window)
  });
  assert.equal(pending.length,0);
  const first=session.start({managerBinding:manager});
  assert.equal(pending[0].isWaiting(),true);
  session.pcCancel(manager,first);
  assert.equal(pending[0].isWaiting(),false);
  session.start({managerBinding:manager});
  assert.equal(pending[0].isWaiting(),false);
  assert.equal(pending[1].isWaiting(),true);
  time+=121000;
  assert.equal(pending[1].isWaiting(),false);
  session.start({managerBinding:manager});
  valid=false;
  assert.equal(pending[2].isWaiting(),false);
});

test('temporary service points at discovery only and goodbye contains zero TTL',async()=>{
  const sockets=[];
  const stop=advertiseWaitingPC({hosts:['127.0.0.1','invalid','0.0.0.0','192.168.21.5','192.168.21.5'],
    isWaiting:()=>true,socketFactory:()=>{const s=new LocalSocket();sockets.push(s);return s;}});
  assert.equal(sockets.length,1);
  const [socket]=sockets;
  await sleep(50);
  assert.deepEqual(socket.bound,['0.0.0.0',5353]);
  assert.deepEqual(socket.joined,['224.0.0.251','192.168.21.5']);
  assert.equal(socket.loop,false);
  assert.equal(socket.sent.length,1);
  stop(); stop();
  assert.equal(socket.closed,true);
  assert.equal(socket.sent.length,2);
  for (const [i,{data,port,group}] of socket.sent.entries()) {
    assert.equal(port,5353);
    assert.equal(group,'224.0.0.251');
    assert.equal(data.readUInt16BE(6),4);
    let offset=12;
    function dnsName(){
      const labels=[];
      while(data[offset]){
        const n=data[offset++];
        assert.ok(n<=63 && offset+n<data.length);
        labels.push(data.toString('ascii',offset,offset+n));
        offset+=n;
      }
      offset++;
      return labels.join('.');
    }
    let instance='';
    for(const kind of [12,33,16,1]){
      const owner=dnsName();
      assert.equal(data.readUInt16BE(offset),kind);
      assert.equal(data.readUInt32BE(offset+4),i===0?8:0);
      const end=offset+10+data.readUInt16BE(offset+8);offset+=10;
      if(kind===12){
        assert.equal(owner,'_bc-pair._udp.local');
        instance=dnsName();
        assert.match(instance,/^bc-[0-9a-f]{16}\._bc-pair\._udp\.local$/);
      } else if(kind===33){
        assert.equal(owner,instance);
        assert.equal(data.readUInt16BE(offset+4),43183);
        offset+=6;
        assert.equal(dnsName(),instance.split('.')[0]+'.local');
      } else if(kind===16){
        assert.equal(owner,instance);assert.equal(data[offset++],0);
      } else {
        assert.equal(owner,instance.split('.')[0]+'.local');
        assert.deepEqual([...data.subarray(offset,end)],[192,168,21,5]);
        offset=end;
      }
      assert.equal(offset,end);
    }
    assert.equal(offset,data.length);
  }
});
test('an unavailable mDNS socket never blocks a normal waiting window',()=>{
  let closed=0;
  const stop=advertiseWaitingPC({hosts:['10.23.1.9'],isWaiting:()=>true,socketFactory:()=>{
    const s=new LocalSocket();
    s.bind=()=>s.emit('error',Error('busy'));
    s.close=()=>closed++;
    return s;
  }});
  stop();
  assert.equal(closed,1);
});

test('mixed-case, compressed service in a later question works and closing cannot stall', async()=>{
  const socket=new LocalSocket();
  const stop=advertiseWaitingPC({hosts:['192.168.21.5'], isWaiting:()=>true, socketFactory:()=>socket});
  await sleep(75);
  const query=(pointer, type=12)=>Buffer.concat([
    Buffer.from([0,0,0,0,0,2,0,0,0,0,0,0]),
    Buffer.from('\x06_other\x04_UDP\x05LOCAL\0\x00\x0c\x00\x01','latin1'),
    Buffer.from('\x08_Bc-PaIr','latin1'), Buffer.from([192,pointer,0,type,128,1])
  ]);
  const peer={address:'192.168.21.8',port:5353};
  await sleep(1820);
  for(const packet of [query(38),query(19,1),query(0),query(19).subarray(0,-1)]) socket.emit('message',packet,peer);
  await sleep(315);
  assert.equal(socket.sent.length,2);
  socket.emit('message',query(19),peer);
  await sleep(260);
  assert.equal(socket.sent.length,3);
  socket.send=()=>{};
  stop();
  await sleep(575);
  assert.equal(socket.closed,true);
});

test('a phone can join late without a multicast query until the manager closes the window', t => {
  t.mock.timers.enable({apis: ['Date', 'setInterval', 'setTimeout'], now: 100000});
  const socket = new LocalSocket();
  let waiting = true;
  const close = advertiseWaitingPC({hosts: ['192.168.21.5'], isWaiting: () => waiting, socketFactory: () => socket});
  try {
    let seen = 0, gap = 0;
    for (let second = 0; second < 119; second++) {
      t.mock.timers.tick(1000);
      assert.ok(socket.sent.length - seen <= 2);
      gap = socket.sent.length > seen ? 0 : gap + 1;
      assert.ok(gap <= 4, 'long silence while waiting at ' + second);
      seen = socket.sent.length;
    }
    waiting = false;
    t.mock.timers.tick(1000);
    assert.equal(socket.closed, true);
    assert.equal(socket.sent.length, seen + 1);
    t.mock.timers.tick(30000);
    assert.equal(socket.sent.length, seen + 1);
  } finally { close(); }
});
