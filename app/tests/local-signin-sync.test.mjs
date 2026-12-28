import test from 'node:test';
import assert from 'node:assert/strict';
import {entryMode, syncBeforeEntry, initialWorkspaceMode, openCustomerListOnLogin} from '../src/localStoreEntry.js';

const mobile = {platform:'android', paired:true, nativeAvailable:true};
const staff={localCredentialAvailable:true, employmentState:'active'};
test('매장 로그인은 기기 PIN이 저장되어 있어도 PC에서 확인한다',()=>{
  assert.equal(entryMode(mobile,staff),'online');
  assert.equal(entryMode({...mobile,networkConnected:false},staff),'online');
});
test('좁은 폰도 매장 업무에서 시작한다. 고객 대기·작성 중인 화면과 다른 판본은 유지한다',()=>{
  for (const width of [320,382,800,1280]) {
    const opts={edition:'store',local:true,search:'',width};
    assert.equal(initialWorkspaceMode(opts),'staff');
    assert.equal(initialWorkspaceMode({...opts,search:'?mode=intake'}),'intake');
    assert.equal(initialWorkspaceMode({...opts,local:false}),width<900?'intake':'staff');
  }
  const normal={local:true,device:mobile};
  assert.ok(openCustomerListOnLogin(normal));
  for (const patch of [{local:false},{dirty:true},{recording:true},{device:{...mobile,localCustomerTablet:true}},
       {device:{...mobile,customerHandoffActive:true}},{device:{...mobile,platform:'windows'}}])
    assert.equal(openCustomerListOnLogin({...normal,...patch}),false);
});
test('첫 화면은 PC 응답과 자료 반영을 기다린다. 실제 빈 매장도 허용한다', async()=>{
  let done=false,finish;
  const first=syncBeforeEntry(()=>new Promise(resolve=>{finish=resolve}),()=>true).then(()=>{done=true});
  await Promise.resolve();
  assert.equal(done,false);
  finish({configured:true,hubReachable:true,stageResults:{pull:{status:'success'}},lastPulledServerSeq:0});
  await first;
  assert.equal(done,true);
});
test('일부 결과·연결 실패·시간 초과·권한 변경으로 빈 목록을 열지 않는다',async()=>{
  for(const result of [null,{configured:false},{configured:true,hubReachable:true,cycleStatus:'blocked',stageResults:{pull:{status:'success'}},lastPulledServerSeq:41},{configured:true,hubReachable:true,stageResults:{pull:{status:'failed'}}},
    {configured:true,hubReachable:false,stageResults:{pull:{status:'success'}}}])
    await assert.rejects(syncBeforeEntry(async()=>result,()=>true),{code:'STORE_PULL_REQUIRED'});
  await assert.rejects(syncBeforeEntry(async()=>{throw Error('unavailable')},()=>true),{code:'STORE_PULL_REQUIRED'});
  await assert.rejects(syncBeforeEntry(()=>new Promise(()=>{}),()=>true,10),{code:'STORE_PULL_REQUIRED'});
  await assert.rejects(syncBeforeEntry(async()=>({configured:true,hubReachable:true,stageResults:{pull:{status:'success'}}}),()=>false),{code:'AUTH_SUPERSEDED'});
});
