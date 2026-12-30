import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as turn} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=process.env.BC_TEST_LOCAL_RUNTIME||fileURLToPath(new URL('../',import.meta.url));
const {createApiStream}=await import(pathToFileURL(join(root,'server/local-hub/pcApiSpeech.js')));

// No device capture, credentials, files, network or billing. One turn every 12 s of PCM.
function harness(t,{defer=false}={}){
  let ws,now=Date.parse('2026-12-29T01:00:00Z'),n=0;
  const started=[],wait=[];
  const stream=createApiStream({advice:true,key:'mock',now:()=>now,assertCurrent(){},
    budget:{reserve(){return ()=>{};}},
    socket(){return ws={bufferedAmount:0,send(){},close(){}};},
    async fetcher(_,opt){
      const entries=JSON.parse(JSON.parse(opt.body).input);
      started.push(entries);
      if(defer)await new Promise(r=>wait.push(r));
      // A model can cite only an early sentence even after seeing the tail.
      const value={question:'어떤 때인가요?',summary:entries.at(-1)[1],direction:'조건을 직접 확인',evidence:[entries[0][0]]};
      return Response.json({status:'completed',output:[{type:'message',content:[
        {type:'output_text',text:JSON.stringify(value)}]}]});
    }});
  const emit=event=>ws.onmessage({data:JSON.stringify(event)});
  async function say(text,quiet=false){
    const audio=Buffer.alloc(32000,quiet?0:15);
    for(let i=0;i<12;i++){
      stream.push(audio);
      if(!n&&!i){
        ws.onopen();
        emit({type:'session.updated',session:{audio:{input:{transcription:{model:'gpt-live-transcribe'}}}}});
      }
    }
    const item_id='sentence-'+(++n);
    emit({type:'input_audio_buffer.committed',item_id});
    emit({type:'conversation.item.input_audio_transcription.completed',item_id,transcript:text});
    now+=26000;
    await turn();
  }
  t.after(()=>stream.cancel());
  return {stream,say,started,wait};
}

test('forgotten stop preserves the earlier summary and the actual input bound independently of citations',async t=>{
  const {stream,say,started}=harness(t);
  await say('상담 중의 정정');await say('종료 후 별도 대화');
  stream.end();await turn();
  const result=stream.view(0,0);
  assert.equal(result.closed,true);
  assert.equal(result.tip.summary,'종료 후 별도 대화');
  assert.deepEqual(result.checkpoints?.map(x=>[x.through,x.tip.summary]),[[1,'상담 중의 정정'],[2,'종료 후 별도 대화']]);
  assert.deepEqual(result.checkpoints[1].tip.evidence,[1]);
  assert.equal(stream.view(2,1).checkpoints.length,1);
  assert.equal(stream.view(2,2).checkpoints.length,0);
  assert.equal(started.length,2);
});

test('late response never adopts a later cutoff while another utterance arrives',async t=>{
  const {stream,say,wait}=harness(t,{defer:true});
  await say('방문 발언');await say('다른 대화');
  wait.shift()();await turn();
  assert.equal(stream.view().checkpoints?.[0].through,1);
  stream.end();await turn();
  wait.shift()();await turn();
  assert.equal(stream.view().checkpoints?.[1].through,2);
  assert.equal(stream.view().closed,true);
});

test('text reported on entirely silent PCM stays out of the summary',async t=>{
  const {stream,say,started}=harness(t);
  await say('진짜 상담');await say('의미 없는 자막',true);
  stream.end();await turn();
  assert.equal(stream.view().rows[1].held,true);
  assert.equal(started.length,1);
  assert.equal(stream.view().tip.summary,'진짜 상담');
  assert.ok(stream.view().closed);
});

test('long review pages recover all summary windows even when transcript cursor is already at the end',async t=>{
  const {stream,say,started}=harness(t);
  for(let i=0;i<24;i++)await say('상담 '+i);
  stream.end();await turn();
  const got=[];
  for(let i=0;i<4;i++){
    const part=stream.view(24,got.at(-1)?.through||0);
    assert.ok(part.checkpoints?.length<=8);
    got.push(...part.checkpoints);
    if(part.lastCheckpoint===got.at(-1)?.through)break;
  }
  assert.equal(got.length,24);assert.equal(got.at(-1).from,15);
  assert.equal(started.at(-1).length,10);assert.equal(started.length,24);
});

