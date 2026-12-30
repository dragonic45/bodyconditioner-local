import { createHash,randomUUID } from 'node:crypto';
import { readFileSync,writeFileSync } from 'node:fs';
import { createPcApiBudget } from './pcApiBudget.js';
import { createApiStream, createFileReview } from './pcApiSpeech.js';

const deny=()=>{throw Object.assign(new Error('LIVE_CAPTION_FORBIDDEN'),{code:'LIVE_CAPTION_FORBIDDEN',statusCode:403});};
function director(context) {
  context.assertCurrent();
  if (context.role!=='director' || !context.actorId || !context.storeId) deny();
}
function owner(context) {
  return JSON.stringify([context.actorId,context.storeId,context.deviceId,context.generation,context.authorizationId]);
}
function valid(input,context) {
  director(context);
  if(input?.consent!==true || input?.store!==context.storeId || input?.staff!==context.actorId ||
     typeof input?.key!=='string' || !/^sk-[!-~]{16,509}$/.test(input.key) || typeof input.advice!=='boolean')deny();
}

// Only the authenticated desktop desk can start this. Mobile capture never
// receives credentials, budgets, transcripts, or the analysis response.
export function createPcApiController(path, dependencies={}) {
  const budget=createPcApiBudget(path,dependencies.now);
  let demo=null, timer=null;
  function start(api,context,isDemo=false) {
    valid(api,context);
    const state=budget.status();
    if(state.used>=state.ceiling || (isDemo && state.demo>=state.demoLimit))deny();
    return createApiStream({...dependencies,key:api.key,advice:api.advice,assertCurrent:context.assertCurrent,budget,demo:isDemo});
  }
  function desk(input,context) {
    director(context);
    if(input.action==='api-status')return budget.status();
    if(input.action==='api-budget')return budget.setLimit(input.cents,input.revision);
    if(input.action==='api-demo'){
      valid(input.api,context);
      if(!input.api.advice || demo && !demo.stream.closed)deny();
      const pcm=readFileSync(new URL('./pcApiDemo.pcm',import.meta.url));
      if(createHash('sha256').update(pcm).digest('hex')!=='924a31fe6584319d077cb0da373887bc78cc1bb11e838298499dd19d9e7560d4')deny();
      clearInterval(timer);
      const stream=start(input.api,context,true);
      const id=randomUUID();
      demo={stream,id,owner:owner(context)};
      let offset=0;
      const before=budget.status().demo;
      timer=setInterval(()=>{
        if(stream.closed){
          clearInterval(timer);
          // Fixed in-app test only. Never persist a real visit transcript.
          if(path!==':memory:')try{
            const {rows,tip,issue,adviceIssue,sentMs,deltaCount,firstLiveMs}=stream.view();
            writeFileSync(path+'.synthetic.json',JSON.stringify({synthetic:true,id,rows,tip,issue,adviceIssue,sentMs,deltaCount,firstLiveMs,
              deltaMicros:budget.status().demo-before,finished:new Date().toISOString()}));
          }catch{}
          return;
        }
        if(offset<pcm.length){
          stream.push(pcm.subarray(offset,offset+8000));
          offset+=8000;
          if(offset>=pcm.length)stream.end();
        }
      },250);
      timer.unref?.();
      return {id};
    }
    if(!demo || demo.id!==input.id || demo.owner!==owner(context))deny();
    if(input.action==='api-demo-stop')demo.stream.cancel();
    else if(input.action!=='api-demo-read')deny();
    return {...demo.stream.view(), usage:budget.status()};
  }
  function files(api,context,signal){
    valid(api,context);
    const state=budget.status();
    if(state.used>=state.ceiling || !api.advice)deny();
    return createFileReview({key:api.key,budget,assertCurrent:context.assertCurrent,signal,fetcher:dependencies.fetcher});
  }
  return {start,desk,files,close(){clearInterval(timer);demo?.stream.cancel();budget.close();}};
}
