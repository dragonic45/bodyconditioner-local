import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { createCustomerSignatureClient } from '../src/native/customerSignatureClient.js';
import { fieldNotice } from '../src/staffFieldSession.js';

const device = { realmId:'demo-local', storeId:'synthetic-shop', deviceId:'tablet' };
const owner = { ...device, nativeAvailable:true, platform:'android', paired:true, actorId:'owner',
  authenticated:true, actorRole:'director', benefitSessionGeneration:2, attributionAuthGrantId:'fake-grant' };
const home = { state:'standby', handoff:null, customerOnly:true, customerHome:true, customerHandoffActive:true };

test('standby needs a matching request, bound device and complete native customer protection', async () => {
  const reply = {ok:true,contractVersion:1,...device,data:{...home,requestId:'one'}};
  let response = reply, captured;
  const client = createCustomerSignatureClient({ getStatus:()=>owner, invoke:async input=>{captured=input;return response;} });
  assert.deepEqual(await client.standby('one'),reply.data);
  assert.deepEqual(captured,{request:{action:'customer-standby',requestId:'one'}});
  for (const delta of [{customerOnly:false},{state:'queued'},{requestId:'another'},{handoff:{}},
    {customerHome:false},{customerHandoffActive:false}]) {
    response={...reply,data:{...reply.data,...delta}};
    await assert.rejects(client.standby('one'),{code:'INVALID_CUSTOMER_SIGNATURE_RESPONSE'});
  }
  response={...reply,deviceId:'other'};
  await assert.rejects(client.standby('one'));
  assert.match(fieldNotice('FIELD_LOCK_REQUIRED'), /안드로이드 화면 잠금/);
  assert.doesNotMatch(fieldNotice('FIELD_LOCK_REQUIRED'),/저장 공간/);
  assert.match(fieldNotice('ASSIGNED_VAULT_UNAVAILABLE'),/저장 공간/);
});

test('first handoff, interrupted delivery, dirty work, duplicate taps and an unsubmitted customer request', async t => {
  const fixture = `
    import {createRoot} from 'react-dom/client';
    import {useCustomerSignatureHandoff, CustomerSignatureHandoffScreen} from './src/CustomerSignatureHandoff.jsx';
    const status=${JSON.stringify(owner)};
    const home=${JSON.stringify(home)};
    const mode=location.hash.slice(1);
    let protectedHome=false;
    const bridge={getStatus:async()=>({...status,customerHandoffActive:protectedHome}),
      customerSignatureUiReady:async()=>{}};
    window.calls=[];
    async function invoke({request}) {
      const ok=data=>({ok:true,contractVersion:1,...${JSON.stringify(device)},data});
      if(request.action==='status'){
        window.ready=true;
        return ok(protectedHome ? home :
          {customerHandoffActive:false,handoff:null,pendingHandoff:mode==='pending'?{id:'paper'}:null});
      }
      if(request.action!=='customer-standby')throw Error('unexpected operation');
      window.calls.push(request.requestId);
      if(mode==='lock')throw {code:'FIELD_LOCK_REQUIRED'};
      if(mode==='retry' && window.calls.length===1)throw Error('unconfirmed');
      protectedHome=true;
      if(mode==='lost')throw Error('dropped reply');
      return ok({...home,requestId:request.requestId});
    }
    function Test() {
      const c=useCustomerSignatureHandoff({status,staffReady:true,dirty:mode==='dirty',
        recording:mode==='recording',bridge,invoke});
      if(c.active)return <CustomerSignatureHandoffScreen controller={c} bridge={bridge}/>;
      return <><button onClick={()=>{c.standby();c.standby()}}>직원 화면</button>
        <span role="alert">{c.standbyError}</span>{c.pending&&<em>pending</em>}</>;
    }
    createRoot(document.querySelector('#app')).render(<Test/>);
  `;
  const {outputFiles}=await build({stdin:{contents:fixture,resolveDir:process.cwd(),loader:'jsx'},
    bundle:true,write:false,outdir:'memory',jsx:'automatic',define:{'import.meta.env':JSON.stringify({MODE:'store-local',VITE_BC_EDITION:'store'})},
    loader:Object.fromEntries(['png','jpg','svg','ttf','woff','woff2','webp'].map(ext=>['.'+ext,'dataurl']))});
  const browser=await chromium.launch({channel:process.env.BC_TEST_BROWSER || 'msedge',headless:true});
  t.after(()=>browser.close());
  for(const mode of ['normal','lost','dirty','recording','pending','retry','lock']) {
    await t.test(mode,async()=>{
      const page=await browser.newPage({viewport:{width:800,height:1100},hasTouch:true});
      page.setDefaultTimeout(6000);
      const errors=[];
      page.on('pageerror',e=>errors.push(e.message));
      await page.route('**/*',r=> r.request().isNavigationRequest()
        ? r.fulfill({body:'<div id="app"></div>',contentType:'text/html'}) : r.abort());
      try {
        await page.goto('https://local.invalid/#'+mode);
        await page.addScriptTag({content:outputFiles.find(f=>f.path.endsWith('.js')).text});
        await page.waitForFunction(()=>window.ready===true);
        if(mode==='pending')await page.getByText('pending').waitFor();
        const staff=page.getByRole('button',{name:'직원 화면',exact:true});
        await staff.tap();
        if(['dirty','recording','pending','lock','retry'].includes(mode)){
          await page.waitForFunction(()=>document.querySelector('[role=alert]')?.textContent.length>0);
          const warning=await page.getByRole('alert').textContent();
          if(mode==='lock')assert.match(warning,/화면 잠금/);
          if(mode==='retry')await staff.tap();
          else{
            assert.equal(await page.evaluate(()=>window.calls.length),mode==='lock'?1:0);
            assert.equal(await staff.count(),1);
            return;
          }
        }
        await page.getByRole('button',{name:'새 설문 시작'}).waitFor();
        await page.getByRole('button',{name:'내 장부·서명 열기'}).waitFor();
        assert.equal(await staff.count(),0);
        const ids=await page.evaluate(()=>window.calls);
        assert.equal(ids.length,mode==='retry'?2:1);
        assert.equal(new Set(ids).size,1);
      } finally {
        await page.close();
        assert.deepEqual(errors,[]);
      }
    });
  }
});
