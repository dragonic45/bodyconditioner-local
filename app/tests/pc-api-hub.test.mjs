import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fileURLToPath,pathToFileURL } from 'node:url';
import { resolve,join } from 'node:path';
import { mkdtemp, mkdir, readFile, copyFile, writeFile, rm } from 'node:fs/promises';
import { setImmediate as turn } from 'node:timers/promises';
import {localHubOverrides} from '../scripts/lib/localHubRuntime.mjs';

const project=fileURLToPath(new URL('../',import.meta.url));
const runtime=process.env.BC_TEST_LOCAL_RUNTIME||project;
const moduleAt=(base,name)=>import(pathToFileURL(join(base,'server/local-hub',name+'.js')));
const {createPcApiController}=await moduleAt(runtime,'pcApiController');
const {createPcApiBudget}=await moduleAt(runtime,'pcApiBudget');
const {createApiStream}=await moduleAt(runtime,'pcApiSpeech');
const staff={storeId:'test-store',actorId:'test-actor',deviceId:'test-pc',generation:3,authorizationId:'mock-only',role:'director',assertCurrent(){}};
const secret='sk-'+randomUUID();
const api={store:staff.storeId,staff:staff.actorId,consent:true,key:secret,advice:true};
const req={action:'open',targetDeviceId:staff.deviceId,customerId:'test-customer',visitId:'test-visit',transcriptionEnabled:false,consentConfirmed:true,api};
const pcm=await readFile(join(runtime,'server/local-hub/pcApiDemo.pcm'));
async function scratch(t, beforeDelete=()=>{}) {
 const base=resolve(project,'../.tmp/local-lan/pc-api');
 await mkdir(base,{recursive:true});
 const dir=await mkdtemp(join(base,'verified-'));
 t.after(async()=>{beforeDelete();await rm(dir,{recursive:true})});
 return dir;
}
async function local(t){
 if(process.env.BC_TEST_LOCAL_RUNTIME)return runtime;
 const dir=await scratch(t);
 await writeFile(join(dir,'package.json'),'{"type":"module"}');
 for(const [file,source] of await localHubOverrides(project)){
   await mkdir(resolve(dir,file,'..'),{recursive:true});await writeFile(join(dir,file),source);
 }
 for(const file of ['audioStore','recordingHistory','liveCaptionService']){
   const rel='server/local-hub/'+file+'.js';
   await copyFile(join(project,rel),join(dir,rel));
 }
 return dir;
}
function mock(){
 let connections=0,bytes=0,calls=0,config,analysis,sock,n=0;
 const socket=(url,options)=>{
   assert.equal(url,'wss://api.openai.com/v1/realtime?intent=transcription');
   assert.ok(options.headers.Authorization==='Bearer '+secret);
   connections++;
   const emit=e=>queueMicrotask(()=>ws.onmessage({data:JSON.stringify(e)}));
   const ws={close(){},bufferedAmount:0,send(json){
    const data=JSON.parse(json),item_id='mock-'+n;
    if(data.type==='session.update'){config=data.session;emit({type:'session.updated',session:config});}
    if(data.type==='input_audio_buffer.append'){
      bytes+=Buffer.from(data.audio,'base64').length;
      emit({item_id,type:'conversation.item.input_audio_transcription.delta',delta:'오른쪽'});
    }
    if(data.type==='input_audio_buffer.commit'){
      n++;
      emit({item_id,type:'input_audio_buffer.committed'});
      emit({item_id,type:'conversation.item.input_audio_transcription.completed',transcript:'오른쪽 턱에서 소리가 나요.'});
    }
   }};
   sock=ws;queueMicrotask(()=>ws.onopen());return ws;
 };
 const fetcher=async(url,opt)=>{
   calls++;
   assert.equal(url,'https://api.openai.com/v1/responses');
   assert.ok(opt.headers.Authorization==='Bearer '+secret);
   analysis=JSON.parse(opt.body);
   return Response.json({status:'completed',usage:{input_tokens:315,output_tokens:75},
    output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({summary:'오른쪽 소리',question:'언제 달라지나요?',direction:'일상 변화 확인',evidence:[1]})}]}]});
 };
 return {socket,fetcher,read:()=>({connections,bytes,calls,config,analysis,n}),drop:()=>sock.onerror()};
}

test('one monthly budget across concurrent windows, revisions, restart, KST rollover and fixed test ceiling',async t=>{
 let now=Date.parse('2026-12-31T14:59:59.999Z');
 const path=join(await scratch(t,()=>{a?.close();b?.close()}),'limits.db');
 const a=createPcApiBudget(path,()=>now), b=createPcApiBudget(path,()=>now);

 assert.equal(a.status().month,'2026-12');
 assert.throws(()=>a.reserve(1,true),/budget/);
 a.setLimit(200,0);
 assert.throws(()=>b.setLimit(10,0),/budget/);
 const settle=a.reserve(2000000,true);
 assert.throws(()=>b.reserve(1,false),/budget/);
 now++;
 assert.equal(b.status().month,'2027-01');
 assert.equal(b.status().used,0);
 assert.throws(()=>b.reserve(1,true),/budget/);
 settle(1999000);
 assert.throws(()=>settle(0),/budget/);
 assert.equal(b.status().used,0);
 b.reserve(1000,true);
 a.close();
 assert.equal(a.status().demo,2000000);
 assert.throws(()=>a.reserve(1,true),/budget/);
 b.setLimit(0,1);assert.throws(()=>a.reserve(1,false),/budget/);
});
test('PCM capture with actual local storage, authorization, repeated frames, live deltas, advice and release',async t=>{
 const dir=await local(t);
 const {createLiveCaptionService}=await moduleAt(dir,'liveCaptionService');
 const {createAudioStore}=await moduleAt(dir,'audioStore');
 const realmId='demo-local-only';
 const audio=createAudioStore({databasePath:':memory:',realmId,securityPepper:Buffer.alloc(32,26)});
 const provider=mock(),openAi=createPcApiController(':memory:',provider);
 const service=createLiveCaptionService({realmId,audioStore:audio,openAi});
 t.after(()=>{service.close();audio.close()});
 const desk=(input,c=staff)=>service.desk(input,c), cap=x=>service.capture(x,staff);
 await assert.rejects(desk({action:'api-budget',cents:200,revision:0},{...staff,role:'therapist'}));
 await assert.rejects(desk(req));
 await desk({action:'api-budget',cents:200,revision:0});
 for (const delta of [{consent:false},{staff:'other'},{store:'other'}])
   await assert.rejects(desk({...req,api:{...api,...delta}}));
 assert.equal(provider.read().connections,0);
 const {id}=await desk(req);
 await cap({action:'claim',id});
 const frame={id,action:'frame',sequence:1,pcm:pcm.subarray(0,8000).toString('base64')};
 await cap(frame);await cap(frame);await turn();
 const read={action:'api-read',id,since:0};
 assert.equal((await desk(read)).partial,'오른쪽');
 await assert.rejects(desk(read,{...staff,generation:4}));
 assert.equal(provider.read().bytes,12000);
 await desk({action:'end',id});
 assert.equal((await cap({action:'release',id})).audioState,'saved');
 await turn();await turn();
 const done=await desk(read),meta=provider.read();
 assert.equal(done.closed,true);assert.equal(done.issue,'');
 assert.equal(done.tip?.question,'언제 달라지나요?');
 assert.equal(done.archived,true);
 const source={customerId:req.customerId,visitId:req.visitId};
 const archived=await desk({action:'history-list',...source});
 assert.equal(archived.items.length,1);assert.equal(archived.items[0].versions[0].id,id);
 const again=await desk({action:'history-read',...source,recordingId:'voice_recording_'+id,id,since:0,afterCheckpoint:0});
 assert.deepEqual(again.rows,done.rows);assert.deepEqual(again.tip,done.tip);
 await assert.rejects(desk({action:'history-list',...source},{...staff,role:'therapist'}));
 assert.equal(meta.config.audio.input.format.rate,24000);
 assert.equal(meta.analysis.store,false);
 assert.equal(meta.calls,1);
 assert.ok(!JSON.stringify(done).includes(secret) && !JSON.stringify(meta.analysis).includes('test-customer'));
 assert.equal(audio.readChunk({segmentId:'voice_segment_'+id+'_0',index:0}).dataBase64,frame.pcm);
 const session=await desk(req);
 await cap({action:'claim',id:session.id});
 await cap({...frame,id:session.id});await turn();provider.drop();
 await cap({...frame,sequence:2,id:session.id});await desk({action:'end',id:session.id});
 assert.equal((await cap({action:'release',id:session.id})).audioState,'saved');
 assert.equal((await desk({...read,id:session.id})).issue,'connection');
 assert.equal(audio.readChunk({segmentId:'voice_segment_'+session.id+'_0',index:0}).dataBase64,Buffer.concat([pcm.subarray(0,8000),pcm.subarray(0,8000)]).toString('base64'));
 assert.equal(provider.read().connections,2);
});
test('monthly exhaustion stops audio egress, revoked session cannot resume',async t=>{
 const budget=createPcApiBudget(':memory:');budget.setLimit(1,0);
 t.after(()=>budget.close());
 let revoked=false;
 const provider=mock(), options={...provider,key:secret,advice:false,budget,assertCurrent(){if(revoked)throw Error();}};
 const stream=createApiStream(options);
 for(let i=0;i<36;i++){stream.push(pcm.subarray(0,32000));await turn();}
 assert.equal(stream.view().issue,'budget');
 assert.equal(provider.read().bytes,35*48000);
 assert.equal(budget.status().used,35*284);
 const next=createApiStream(options);revoked=true;
 next.push(pcm.subarray(0,8000));assert.equal(next.view().issue,'denied');
 assert.equal(provider.read().connections,1);
});
test('synthetic 10.714 s at wall-clock pace, only fixed PCM, no user capture or auto retry',async t=>{
 const provider=mock(),controller=createPcApiController(':memory:',provider);
 t.after(()=>controller.close());
 const desk=x=>controller.desk(x,staff);
 desk({action:'api-budget',cents:100,revision:0});
 const {id}=desk({action:'api-demo',api});
 assert.throws(()=>desk({action:'api-demo',api}));
 const until=Date.now()+18000;
 let result;
 do {
   await new Promise(r=>setTimeout(r,140));
   result=desk({action:'api-demo-read',id});
 }while(!result.closed && Date.now()<until);
 assert.equal(result.closed,true);assert.equal(result.issue,'');assert.equal(result.adviceIssue,'');
 assert.ok(result.deltaCount>1 && result.firstLiveMs<1000);
 assert.equal(result.sentMs,10714);
 assert.equal(provider.read().bytes,Math.ceil(pcm.length/2*1.5)*2);
 assert.ok(result.rows.length && result.tip.summary && result.tip.question && result.tip.direction);
 assert.ok(result.usage.demo>0 && result.usage.demo<10000);
 assert.equal(result.usage.demo,result.usage.used);
 t.diagnostic(JSON.stringify({sentMs:result.sentMs,firstLiveMs:result.firstLiveMs,delta:result.deltaCount,simulatedUsage:result.usage.used}));
});

test('Windows flow: vault → demo → live recording → confirmed edited draft via real packaged desk (provider simulated)',async t=>{
 const {chromium}=await import('playwright');
 const {build}=await import('esbuild');
 const dir=await local(t);
 const {createLiveCaptionService}=await moduleAt(dir,'liveCaptionService');
 const {createAudioStore}=await moduleAt(dir,'audioStore');
 const realmId='demo-local-only';
 const audio=createAudioStore({databasePath:':memory:',realmId,securityPepper:Buffer.alloc(32,28)});
 const provider=mock(),openAi=createPcApiController(':memory:',provider);
 const service=createLiveCaptionService({realmId,audioStore:audio,openAi});
 t.after(()=>{service.close();audio.close()});
 const browser=await chromium.launch({channel:'msedge',headless:true,args:['--mute-audio']});
 t.after(()=>browser.close());
 const p=await browser.newPage({offline:true,viewport:{width:1570,height:956}});
 const errors=[];
 p.on('pageerror',e=>errors.push(e.message));
 p.setDefaultTimeout(8000);
 await p.route('https://sim.invalid/',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><html lang="ko"><meta charset="UTF-8"><body><div id="root"></div></body></html>'}));
 await p.goto('https://sim.invalid/');
 await p.exposeFunction('desk',input=>input.action==='devices'?{devices:[{kind:'pc',id:staff.deviceId,label:'이 PC'}]}:service.desk(input,staff));
 await p.exposeFunction('capture',input=>service.capture(input,staff));
 const fixture=await readFile('tests/local-lan-recording-fixture.jsx','utf8');
 const contents=fixture.slice(0,fixture.indexOf('let phase =')).replace('synthetic-staff',staff.actorId).replace('synthetic-store',staff.storeId)
  .replace('new Int16Array([1, 2])','new Int16Array(4000).fill(1000)')+`
 import {managePcKey} from '../src/pcApiVault.js';
 import {PcApiControls} from '../src/PcApiControls.jsx';
 import '../src/pcApiKeySettings.css';
 const captionClient={desk:window.desk,capture:window.capture};
 const root=createRoot(document.getElementById('root'));
 window.init=async(token,newPassword)=>{
   const revision=await managePcKey(actor,{action:'save',expected:null,token,newPassword});
   root.render(<PcApiControls actor={actor} revision={revision} client={captionClient}/>);
 };
 window.chart=()=>{`+fixture.slice(fixture.indexOf('const liveChartClient')).replace("createRoot(document.getElementById('root')).render(","root.render(")+'}';
 const {outputFiles}=await build({stdin:{contents,resolveDir:resolve('tests'),loader:'jsx'},bundle:true,write:false,
   plugins:[{name:'worklet-url',setup(b){
    b.onLoad({filter:/liveCaptionWorklet[.]js$/},async({path})=>({loader:'dataurl',contents:await readFile(path)}));
   }}],outdir:'memory',jsx:'automatic',define:{'import.meta.env':JSON.stringify({MODE:'store-local',VITE_BC_EDITION:'store'})},
   loader:Object.fromEntries(['.png','.woff','.woff2','.svg','.jpg','.ttf','.webp'].map(x=>[x,'dataurl']))});
 await p.addStyleTag({content:outputFiles.find(f=>f.path.endsWith('.css')).text});
 await p.addScriptTag({content:outputFiles.find(f=>f.path.endsWith('.js')).text});
 const pass=randomUUID();
 await p.evaluate(([k,pw])=>window.init(k,pw),[secret,pass]);
 const button=name=>p.getByRole('button',{name,exact:true});
 const check=name=>p.getByRole('checkbox',{name});
 try{
 await p.getByRole('spinbutton').fill('2');
 await button('월 한도 저장').click();
 await p.getByText(/한도를 저장했습니다/).waitFor();
 await check(/가상 음성/).check();
 await p.getByLabel('검수용 보관 비밀번호').fill(randomUUID());
 await button('가상 상담 검수 시작').click();
 await p.getByText('보관 비밀번호를 확인하세요.').waitFor();
 assert.equal(provider.read().connections,0);
 await p.getByLabel('검수용 보관 비밀번호').fill(pass);
 await button('가상 상담 검수 시작').click();
 await p.getByText('임시',{exact:true}).waitFor();
 await p.getByText('처리 완료',{exact:true}).waitFor({timeout:17000});
 await p.getByText('언제 달라지나요?').waitFor();
 assert.equal(provider.read().connections,1);
 if(process.env.BC_API_TEST_EVIDENCE)await p.screenshot({path:join(process.env.BC_API_TEST_EVIDENCE,'simulated-demo.png')});
 await p.evaluate(()=>window.chart());
 await button('상담 녹음').click();
 await check(/OpenAI 실시간 자막/).check();
 await check(/녹음 동의/).check();
 assert.ok(await button('녹음 시작').isDisabled());
 await check(/외부 전송 동의/).check();
 await p.getByLabel('보관 비밀번호').fill(pass);
 await button('녹음 시작').click();
 await button('일시정지').waitFor();
 await button('종료').click();
 await button('제안을 수정란에 가져오기').click();
 const draft=p.getByLabel('차팅 초안 수정');
 assert.match(await draft.inputValue(),/오른쪽 소리/);
 assert.doesNotMatch(await draft.inputValue(),/언제 달라지나요/);
 const insert=button('현재 방문의 미저장 초안으로 열기');
 assert.ok(await insert.isDisabled());
 await check(/직접 검토했습니다/).check();
 await draft.fill('검수 수정 한 건');
 assert.ok(await insert.isDisabled());
 await check(/직접 검토했습니다/).check();
 if(process.env.BC_API_TEST_EVIDENCE)await p.screenshot({path:join(process.env.BC_API_TEST_EVIDENCE,'simulated-chart.png')});
 await insert.click();
 await p.getByText(/기존 초안을 열었습니다/).waitFor();
 assert.equal(provider.read().connections,2);
 assert.ok(await p.evaluate(()=>recordingCheck.writes.length>0));
 assert.ok(!await p.evaluate(([a,b])=>[document.body.innerText,JSON.stringify(localStorage)].some(x=>x.includes(a)||x.includes(b)),[pass,secret]));
 assert.deepEqual(errors,[]);
 }catch(e){
   t.diagnostic(JSON.stringify({errors,tail:(await p.locator('body').innerText()).slice(-540)}));
   throw e;
 }
});
test('accelerated PCM time at 30, 60, 120 minutes includes session rotation and every committed interval once',async t=>{
 let time=Date.parse('2026-12-29T02:00:00Z');
 const now=()=>time;
 const budget=createPcApiBudget(':memory:',now);budget.setLimit(500,0);
 const provider=mock();
 const stream=createApiStream({...provider,key:secret,now,advice:false,budget,assertCurrent(){}});
 t.after(()=>{stream.cancel();budget.close()});
 const one=pcm.subarray(0,32000);
 for(let second=1;second<=7200;second++){
   time+=1000;
   stream.push(one);await turn();
   if([1800,3600,7200].includes(second)){
     const state=stream.view();
     assert.equal(state.sentMs,second*1000);
     assert.ok(!state.closed && !state.issue);
     assert.equal(provider.read().bytes,48000*second);
     t.diagnostic(JSON.stringify({simulatedMinutes:second/60,samples:provider.read().bytes/2,connections:provider.read().connections}));
   }
 }
 stream.end();await turn();
 const final=stream.view();
 assert.equal(final.issue,'');assert.equal(final.closed,true);
 assert.equal(provider.read().connections,3);
 assert.equal(final.last,provider.read().n);
 let cursor=0,end=0;
 while(cursor<final.last){
  const {rows}=stream.view(cursor);
  assert.ok(rows.length>0);
  for(const row of rows){
   assert.equal(row.startMs,end);assert.equal(row.id,++cursor);
   end=row.endMs;
  }
 }
 assert.equal(end,7200000);
 assert.equal(budget.status().used,7200*284);
});

test('out-of-order finals and placeholder instead of speech cannot become an approved statement',async t=>{
 const budget=createPcApiBudget(':memory:');budget.setLimit(100,0);
 let channel,commits=0,calls=0;
 const stream=createApiStream({key:secret,advice:true,budget,assertCurrent(){},
  socket(){return channel={bufferedAmount:0,close(){},send(text){if(JSON.parse(text).type==='input_audio_buffer.commit')commits++}}},
  fetcher:async()=>{calls++;return Response.json({status:'completed',output:[{type:'message',content:[{
     type:'output_text',text:JSON.stringify({summary:'데이터 없음',question:'질문',direction:'방향',evidence:[2]})
   }]}]})}});
 t.after(()=>{stream.cancel();budget.close()});
 const audio=Buffer.alloc(32000,9);
 const send=data=>channel.onmessage({data:JSON.stringify(data)});
 stream.push(audio);channel.onopen();
 send({type:'session.updated',session:{audio:{input:{transcription:{model:'gpt-live-transcribe'}}}}});
 for(let i=0;i<23;i++)stream.push(audio);
 stream.end();
 assert.equal(commits,2);
 const first='first',second='second';
 for(const item_id of [first,second])send({type:'input_audio_buffer.committed',item_id});
 send({type:'conversation.item.input_audio_transcription.completed',item_id:second,transcript:'한국어 상담.'});
 assert.equal(stream.view().rows.length,0);
 send({type:'conversation.item.input_audio_transcription.completed',item_id:first,transcript:'오른쪽 턱에서 소리가 나요.'});
 await turn();await turn();
 const result=stream.view();
 assert.deepEqual(result.rows.map(x=>[x.id,x.held]),[[1,false],[2,true]]);
 assert.ok(!JSON.stringify(result).includes('한국어 상담'));
 assert.equal(result.tip,null);assert.equal(result.adviceIssue,'advice');assert.equal(calls,1);
 assert.ok(result.closed);
});
test('one-time explicit consent, reassigned owner and other device cannot open a desktop demo',async t=>{
 const controller=createPcApiController(':memory:',mock());
 t.after(()=>controller.close());
 const desk=(input,ctx=staff)=>controller.desk(input,ctx);
 desk({action:'api-budget',cents:2,revision:0});
 assert.throws(()=>desk({action:'api-demo',api:{...api,consent:false}}));
 const {id}=desk({action:'api-demo',api});
 for(const diff of [{storeId:'other'},{actorId:'other'},{authorizationId:'other'},{deviceId:'other'},{role:'therapist'}]){
   assert.throws(()=>desk({action:'api-demo-read',id},{...staff,...diff}));
 }
 const result=desk({action:'api-demo-stop',id});
 assert.equal(result.issue,'cancelled');assert.equal(result.usage.demo,0);
});
