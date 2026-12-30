import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setImmediate as tick} from 'node:timers/promises';
const base=process.env.BC_TEST_LOCAL_RUNTIME||resolve('.');
const load=k=>import(pathToFileURL(join(base,'server/local-hub/'+k+'.js')));
const {createAudioStore}=await load('audioStore');
const {createPcApiController}=await load('pcApiController');
const actor={storeId:'shop',actorId:'director1',deviceId:'pc',authorizationId:'A',generation:7,role:'director',assertCurrent(){}};
const scope={kind:'visit',customerId:'person',visitId:'visit'};
const rid='voice_recording_'+randomUUID();
const digest=b=>'sha256:'+createHash('sha256').update(b).digest('base64url');
const api={key:'sk-'+randomUUID(),consent:true,advice:true,store:'shop',staff:'director1'};
function add(store,sequence,sample,pcm,final=true){
 const ms=Date.UTC(2020,0,1);
 const stamp=n=>new Date(ms+n/16).toISOString();
 const end=sample+pcm.length/2;
 const recording={recordingId:rid,realmId:'demo-local',storeId:actor.storeId,deviceId:'pc',actorId:actor.actorId,
   offlineAuthorizationId:'A',scope,startedAt:stamp(0),stoppedAt:final?stamp(end):null,state:final?'stopped':'recording',retentionPolicy:store.policy('shop')};
 const segment={recordingId:rid,segmentId:'s'+sequence,sequence,startSample:sample,endSample:end,sampleRate:16000,channels:1,codec:'pcm_s16le',
   startedAt:stamp(sample),endedAt:stamp(end),byteLength:pcm.length,contentHash:digest(pcm)};
 const {uploadId,chunkSize}=store.begin({recording,segment,chunkSize:262144});
 const {segmentId,byteLength,contentHash,endSample}=segment;
 for(let offset=0,index=0;offset<pcm.length;offset+=chunkSize,index++){
   const b=pcm.subarray(offset,offset+chunkSize);
   store.putChunk({uploadId,segmentId,offset,chunkIndex:index,byteLength:b.length,chunkHash:digest(b),dataBase64:b.toString('base64')});
 }
 store.commit({uploadId,segmentId,byteLength,contentHash,endSample});
}
export async function fixture(t,fetcher,custom){
 const dir=await mkdtemp(join(tmpdir(),'pc-review-'));
 const init={realmId:'demo-local',securityPepper:Buffer.alloc(32,43),databasePath:join(dir,'main.db')};
 let store=createAudioStore(init);
 const openAi=createPcApiController(':memory:',{fetcher});
 openAi.desk({action:'api-budget',cents:200,revision:0},actor);
 t.after(async()=>{store.close();openAi.close();await rm(dir,{recursive:true});});
 if(custom)await custom(store);else{
   const first=Buffer.alloc(32_000*9,5);first.fill(0,32_000*4);
   const tail=Buffer.alloc(32_000*19,0);tail.fill(6,32_000*13,32_000*17);tail.fill(9,32_000*17);
   add(store,0,0,first,false); add(store,1,9*16000,tail);
 }
 const call=(action,data={},ctx=actor)=>store.history.handle({action:'history-'+action,customerId:'person',visitId:'visit',...(action==='list'?{}:{recordingId:rid}),...data},ctx,openAi);
 async function wait(id){
   for(let i=0;i<15000;i++){const r=await call('status',{id});if(r.state!=='running')return r;await tick();}
   throw Error('task timed out');
 }
 return {call,wait,dir,get store(){return store;},openAi,restart(){store.close();store=createAudioStore(init);}};
}
test('existing recording across segments · trim only on PC · keep the owner, visit and selected seconds bound',async t=>{
 const {call,wait}=await fixture(t,()=>assert.fail('network not requested'));
 const list=await call('list');
 assert.equal(list.items.length,1);
 assert.equal(list.items[0].durationMs,28000);
 assert.equal(list.items[0].versions.length,0);
 const scan=await wait((await call('scan',{from:0,to:26000,trim:true})).id);
 assert.equal(scan.state,'ready');
 assert.deepEqual(scan.ranges,[[0,4500],[21500,26000]]);
 assert.equal((await call('list',{customerId:'wrong'})).items.length,0);
 for(const args of [[{visitId:'none'}],[{}, {...actor,storeId:'other'}],[{}, {...actor,role:'therapist'}],[{from:-1}],[{to:28001}]]){
   await assert.rejects(call('scan',{from:0,to:28000,trim:true,...args[0]},args[1]));
 }
 await assert.rejects(call('status',{id:scan.id},{...actor,generation:8}));
 await assert.rejects(call('start',{id:scan.id,selected:[1,1],api}));
 await assert.rejects(call('start',{id:scan.id,selected:[0],api:{...api,consent:false}}));
});

function answer(body){
 const inputs=JSON.parse(JSON.parse(body).input);
 return {ok:true,json:async()=>({status:'completed',usage:{input_tokens:100,output_tokens:12},
   output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({
     summary:'가상 상담 정리',question:'확인할 내용',direction:'다음에 확인',evidence:[inputs[0][0]]})}]}]})};
}
test('only approved subrange leaves as WAV · no duplicate send · encrypted result and edits survive restart',async t=>{
 const calls=[];
 const f=await fixture(t,async(url,options)=>{
   calls.push([url,options.redirect]);
   if(url.endsWith('transcriptions')){
     const wav=Buffer.from(await options.body.get('file').arrayBuffer());
     const raw=wav.subarray(44);
     assert.equal(raw.length,4500*32);assert.equal(wav.readUInt32LE(24),16000);
     assert.ok(raw.subarray(0,16000).equals(Buffer.alloc(16000)));
     assert.ok(raw.subarray(16000).equals(Buffer.alloc(128000,6)));
     assert.equal(options.body.get('model'),'gpt-transcribe');
     return {ok:true,json:async()=>({text:'가상 음성은 마지막 구간',languages:[{code:'ko'}]})};
   }
   assert.ok(!options.body.includes('person'));return answer(options.body);
 });
 const {call,wait}=f;
 const id=(await call('scan',{from:0,to:26000,trim:true})).id;
 await wait(id);
 const data={id,api,selected:[1]};
 await Promise.all([call('start',data),call('start',data)]);
 assert.equal((await wait(id)).state,'done');await call('start',data);
 assert.deepEqual(calls,[['https://api.openai.com/v1/audio/transcriptions','error'],['https://api.openai.com/v1/responses','error']]);
 assert.equal(f.openAi.desk({action:'api-status'},actor).used,435);
 const read={id,since:0,afterCheckpoint:0};
 const result=await call('read',read);assert.equal(result.tip.summary,'가상 상담 정리');
 assert.equal(result.rows[0].startMs,21500);assert.equal(result.rows[0].endMs,26000);
 const note={id:randomUUID(),source:id,cutoff:1,text:'직접 수정한 메모'};
 await call('save',note);await call('save',note);
 await assert.rejects(call('save',{...note,text:'다른 글'}));
 f.restart();
 assert.equal((await call('list')).items[0].versions.length,2);
 assert.equal((await call('read',{...read,id:note.id})).draft,note.text);
 assert.equal((await call('read',read)).rows[0].text,'가상 음성은 마지막 구간');
 await assert.rejects(call('start',data));
 const bytes=await readFile(join(f.dir,'main.db'));
 for(const secret of ['가상 음성은 마지막 구간',note.text,'가상 상담 정리',api.key])assert.equal(bytes.includes(Buffer.from(secret)),false);
 const seg=f.store.findSegment('s0');
 const preview=f.store.deletePreview({actorId:actor.actorId,storeId:'shop',reason:'fixture',targets:[{segmentId:'s0',expectedRevision:seg.revision}]});
 f.store.deleteApply({previewId:preview.previewId,actorId:actor.actorId,storeId:'shop',confirmed:true});
 assert.equal((await call('list')).items[0].versions.length,0);
 await assert.rejects(call('read',read));
});
test('failed response preserves successful transcriptions · no hidden retries or charge for a blocked request',async t=>{
 let n=0;
 const f=await fixture(t,async()=>{if(++n===1)return {ok:true,json:async()=>({text:'첫 대화'})};throw Error('lost');});
 const {call,wait}=f;
 const id=(await call('scan',{from:0,to:27000,trim:true})).id;
 await wait(id);await call('start',{id,selected:[0,1],api});
 assert.equal((await wait(id)).state,'interrupted');assert.equal(n,2);
 assert.equal((await call('read',{id,since:0,afterCheckpoint:0})).rows[0].text,'첫 대화');
 const status=f.openAi.desk({action:'api-status'},actor);
 f.openAi.desk({action:'api-budget',cents:0,revision:status.rev},actor);
 const retry=(await call('scan',{from:21000,to:27000,trim:false})).id;
 await wait(retry);await assert.rejects(call('start',{id:retry,selected:[0],api}));assert.equal(n,2);
});
test('live transcript retention after review closes · prompt data only · immutable original',async t=>{
 const f=await fixture(t,()=>assert.fail('unexpected call'));
 const snapshot={rows:[{id:1,text:'처음 대화'}],checkpoints:[],sentMs:1100};
 const save=()=>f.store.history.saveLive({api:{closed:true,snapshot:()=>snapshot},audioState:'saved',id:rid.slice(16),recording:{recordingId:rid}});
 save();save();f.restart();
 const list=(await f.call('list')).items[0];
 assert.equal(list.versions.length,1);
 assert.equal((await f.call('read',{id:list.versions[0].id,since:0,afterCheckpoint:0})).rows[0].text,'처음 대화');
});

test('20 minutes then 180 minutes quiet · actual sized segmented PCM is analyzed without loading the entire source', {skip:!process.env.BC_CHECK_LONG_RECORDING,timeout:180000},async t=>{
 let sent=0,files=0,summaries=0;
 const f=await fixture(t,async(url,opts)=>{
   if(url.endsWith('transcriptions')){
     files++;const b=Buffer.from(await opts.body.get('file').arrayBuffer()).subarray(44);
     if(sent<1200*32000)assert.equal(b[0],3);
     else assert.ok(b.equals(Buffer.alloc(b.length)));
     sent+=b.length;
     return {ok:true,json:async()=>({text:files===1?'첫 상담입니다':'상담을 이어갑니다.'})};
   }
   summaries++;return answer(opts.body);
 },async store=>{
    const samples=300*16000;
    const part=Buffer.alloc(samples*2);
    for(let i=0;i<40;i++){
      part.fill(i<4?3:0);
      add(store,i,samples*i,part,i===39);
    }
 });
 f.restart();
 const {call,wait}=f;
 const item=(await call('list')).items[0];assert.equal(item.durationMs,12000000);
 const before=Date.now();
 const {id}=await call('scan',{from:0,to:item.durationMs,trim:true});
 const done=await wait(id);
 assert.deepEqual(done.ranges,[[0,1200500]]);assert.equal(sent,0);
 t.diagnostic(JSON.stringify({ms:Date.now()-before,original:item.durationMs,intervals:done.ranges,network:false}));
 await call('start',{id,selected:[0],api});assert.equal((await wait(id)).state,'done');
 assert.equal(sent,1200500*32);assert.ok(files===21 && summaries===4);
 f.restart();
 const first=await call('read',{id,since:0,afterCheckpoint:0});
 assert.equal(first.rows.length,14);assert.equal(first.last,21);assert.equal(first.checkpoints.length,4);
 const second=await call('read',{id,since:14,afterCheckpoint:first.lastCheckpoint});
 assert.equal(second.rows.at(-1).endMs,1200500);assert.equal(second.checkpoints.length,0);
 assert.equal((await call('list')).items[0].durationMs,12000000);
});

test('PC chart dock · open older recording, check only selected times, re-open encrypted edits, one visit draft',async t=>{
 const {build}=await import('esbuild'),{chromium}=await import('playwright');
 const calls=[];
 const f=await fixture(t,async(url,opt)=>{
   calls.push(url);
   if(url.endsWith('transcriptions'))return {ok:true,json:async()=>({text:'가상 상담 메모를 확인합니다',languages:[{code:'ko'}]})};
   return answer(opt.body);
 });
 const browser=await chromium.launch({channel:'msedge',headless:true,args:['--mute-audio']});
 t.after(()=>browser.close());
 const p=await browser.newPage({offline:true,viewport:{width:1620,height:1750}});
 p.setDefaultTimeout(6000);
 const errors=[];
 p.on('pageerror',e=>errors.push(e.message));
 await p.route('https://fixture.invalid/',r=>r.fulfill({contentType:'text/html',body:'<html lang="ko"><meta charset="utf-8"/><body><div id="root"></div></body></html>'}));
 await p.goto('https://fixture.invalid/');
 const fixtureFile=await readFile('tests/local-lan-recording-fixture.jsx','utf8');
 const start=fixtureFile.slice(0,fixtureFile.indexOf('let phase =')).replaceAll('synthetic-staff','director1').replaceAll('synthetic-store','shop').replaceAll('synthetic-customer','person').replaceAll('synthetic-visit','visit');
 const contents=start+'const captionClient={desk:window.desk};\n'+
 'import {managePcKey} from "../src/pcApiVault.js";await managePcKey(actor,{action:"save",expected:null,token:"sk-"+crypto.randomUUID(),newPassword:"synthetic-desk-123"});\n'+
 fixtureFile.slice(fixtureFile.indexOf('const liveChartClient')).replace('height: 700','height: 1650').replace('visits={[visit]}','visits={[visit,{...visit,id:"second",visitedAt:"2026-12-02T12:00:00Z"}]}');
 const built=await build({stdin:{contents,resolveDir:resolve('tests'),loader:'jsx'},bundle:true,write:false,
   plugins:[{name:'test-worklet',setup(b){b.onLoad({filter:/liveCaptionWorklet[.]js$/},async({path})=>({loader:'dataurl',contents:await readFile(path)}));}}],
   format:'esm',outdir:'memory',jsx:'automatic',define:{'import.meta.env':JSON.stringify({MODE:'store-local',VITE_BC_EDITION:'store'})},
   loader:Object.fromEntries(['.png','.woff','.woff2','.svg','.jpg','.ttf','.webp'].map(x=>[x,'dataurl']))});
 const images=process.env.BC_HISTORY_SCREENSHOTS;
 await p.exposeFunction('desk',req=>{
    if(req.action==='devices')return {devices:[{id:'pc',kind:'pc',label:'이 PC'}]};
    if(req.action==='ready')return {available:true,transcriptionEnabled:false};
    if(!req.action.startsWith('history-')){errors.push(req.action);throw Error('unexpected');}
    return f.store.history.handle(req,actor,f.openAi);
 });
 await p.addStyleTag({content:built.outputFiles.find(f=>f.path.endsWith('.css')).text});
 await p.addScriptTag({type:'module',content:built.outputFiles.find(f=>f.path.endsWith('.js')).text});
 const btn=name=>p.getByRole('button',{name,exact:true});
 const history=p.locator('.rh');
 const notes=p.getByLabel('차팅 초안 수정');
 const screen=async label=>{
   assert.ok(await history.evaluate(e=>e.scrollWidth<=e.clientWidth+1));
   if(images)await history.screenshot({path:join(images,label+'.png'),animations:'disabled'});
 };
 try{
   await btn('상담 녹음').click();await btn('이전 녹음 다시 보기').click();
   await p.getByLabel('방문 선택',{exact:true}).selectOption('second');
   await p.getByText('이 방문에 보관한 녹음이 없습니다.',{exact:false}).waitFor();
   await p.getByLabel('방문 선택',{exact:true}).selectOption('visit');
   await p.locator('.rh-item').first().click();
   await p.getByLabel('끝',{exact:true}).fill('00:00:26');await btn('PC에서 구간 확인').click();
   const picks=p.locator('.rh-list input');
   await picks.nth(1).check();assert.ok(!await picks.first().isChecked());
   assert.equal(calls.length,0);
   const send=btn('선택 구간으로 자막·요약 만들기');
   assert.ok(await send.isDisabled());
   const consent=p.getByRole('checkbox',{name:/선택 구간의 외부/});
   await consent.check();await picks.first().check();assert.ok(!await consent.isChecked());await picks.first().uncheck();
   await screen('selection');await consent.check();
   await p.getByLabel('보관 비밀번호',{exact:true}).fill('synthetic-desk-123');
   await send.click();
   const saved=history.getByRole('button',{name:/다시 만든 자막/});
   await saved.click();await history.getByText('가상 상담 정리',{exact:true}).waitFor();
   assert.equal(calls.length,2);
   await btn('제안을 수정란에 가져오기').click();await notes.fill('가상 상담의 별도 검토 메모');
   await btn('수정본 따로 저장').click();await p.getByText(/이 방문에 따로 저장/).waitFor();
   await screen('saved');await btn('보관함으로').click();await btn('목록').click();await btn('상담 녹음으로').click();
   f.restart();
   await btn('이전 녹음 다시 보기').click();await p.locator('.rh-item').click();
   await history.getByRole('button',{name:/^수정본 ·/}).click();
   await p.waitForFunction(()=>document.querySelector('.rh textarea')?.value==='가상 상담의 별도 검토 메모');
   await p.getByRole('checkbox',{name:/발언과 제안을 직접/}).check();
   await btn('현재 방문의 미저장 초안으로 열기').click();
   await p.getByText(/기존 초안을 열었습니다/).waitFor();
   assert.equal(calls.length,2);assert.deepEqual(errors,[]);
 }catch(e){
   t.diagnostic(JSON.stringify({errors,body:(await p.locator('body').innerText()).slice(-550)}));throw e;
 }
});
