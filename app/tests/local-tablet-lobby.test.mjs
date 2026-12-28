import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import {createStaffFieldSession} from '../src/staffFieldSession.js';

test('the phone never supplies a remote address or mixes local and remote credentials',async () => {
  const seen = [];
  const invoke = async (_, {input}) => {
    if (input.action==='open') seen.push(Object.keys(input).sort());
    throw { code:'FIELD_LOGIN_FAILED' };
  };
  for (const extra of [{viaRelay:true},{viaRelay:'host'},{viaRelay:true,workspaceId:'w'},{local:true,viaRelay:true},{}]) {
    await assert.rejects(createStaffFieldSession({invoke}).enter({staffId:'qa',pin:'101010',local:false,...extra}));
  }
  const base = ['action','sessionId','local','staffId','pin'];
  assert.deepEqual(seen, [base.concat('viaRelay').sort(),base.sort()]);
});

const fixture = `
  import {useState,StrictMode} from 'react';
  import {createRoot} from 'react-dom/client';
  import {useCustomerSignatureHandoff, CustomerSignatureHandoffScreen, WaitingTabletHome} from './src/CustomerSignatureHandoff.jsx';
  import {mobileStaffDoor} from './src/staffFieldGate.js';
  import StaffFieldWorkspace from './src/StaffFieldWorkspace.jsx';
  import {staffFieldLab} from './tests/helpers/staff-field-lab.mjs';
  const mode = location.hash.slice(1);
  const device = {realmId:'qa-field',storeId:'store',deviceId:'lab'};
  const state = {...device,nativeAvailable:true, platform:'android', paired:mode!=='setup',
    localCustomerTablet:mode!=='phone',staffDeviceSecure:false, revoked:mode==='revoked',
    authenticated:mode==='authenticated',customerHandoffActive:false};
  const home={customerHandoffActive:true, customerOnly:true,customerHome:true,handoff:null,state:'standby'};
  window.calls=[]; window.lab=staffFieldLab();
  const bridge={getStatus:async()=>({...state}),customerSignatureUiReady:async()=>{}};
  async function invoke({request}) {
    const ok=data=>({ok:true,contractVersion:1,...device,data});
    if(request.action==='status'&&state.customerHandoffActive)return ok(home);
    window.calls.push(request);
    if(mode==='offline'||request.action!=='customer-lobby')throw Error('no connection');
    if(mode==='retry'&&window.calls.length===1) throw Error('request dropped');
    state.customerHandoffActive=true;state.staffFieldHome=true;
    if(mode==='lost')throw Error('reply lost');
    return ok({...home,requestId:request.requestId});
  }
  function Test(){
    const [status,set]=useState({...state}),[field,show]=useState(false);
    const handoff=useCustomerSignatureHandoff({status,autoLobby:true,staffReady:false,suspended:field,
      onStatusChange:()=>set({...state}),dirty:mode==='dirty',recording:mode==='mic',bridge,invoke});
    const door=mobileStaffDoor(status,{locked:true,blocked:false,handoff});
    const launch=door ? ()=>show(true) : undefined;
    if(field)return <StaffFieldWorkspace terminal volatileOnly prepare localStoreId="store" relayReady
      invoke={lab.invoke} onExit={()=>show(false)} />;
    if(handoff.waiting)return <WaitingTabletHome busy={handoff.busy} error={handoff.standbyError} onRetry={handoff.startLobby} onStaffField={launch}/>;
    if(handoff.active)return <CustomerSignatureHandoffScreen controller={handoff} bridge={bridge} onStaffField={launch}/>;
    return <main>Not a customer station</main>;
  }
  createRoot(document.querySelector('#root')).render(<StrictMode><Test/></StrictMode>);
`;
test('paired unlocked tablet opens an empty lobby, field PIN and safe return', async t=>{
  const {outputFiles}=await build({stdin:{contents:fixture,resolveDir:process.cwd(),loader:'jsx'},
    bundle:true,write:false,outdir:'memory',jsx:'automatic',
    define:{'import.meta.env':JSON.stringify({MODE:'store-local',VITE_BC_EDITION:'store'})},
    loader:Object.fromEntries(['png','jpg','svg','ttf','woff','woff2','webp'].map(ext=>['.'+ext,'dataurl']))});
  const browser=await chromium.launch({channel:process.env.BC_TEST_BROWSER || 'msedge', headless:true});
  t.after(()=>browser.close());
  const errors=[];
  const p=await browser.newPage({viewport:{width:800,height:1100},hasTouch:true});
  p.on('pageerror',error=>errors.push(error.message));
  p.setDefaultTimeout(7000);
  await p.route('**/*',r=>r.request().isNavigationRequest() ? r.fulfill({contentType:'text/html',body:'<div id="root"></div>'}) : r.abort());
  const button=name=>p.getByRole('button',{name,exact:true});
  for(const mode of ['normal','retry','lost','offline','setup','phone','revoked','authenticated','mic','dirty']){
    await t.test(mode,async()=>{
      await p.goto('https://local.invalid/'+mode+'#'+mode);
      await p.addScriptTag({content:outputFiles.find(f=>f.path.endsWith('.js')).text});
      if(['setup','phone','revoked','authenticated','mic','dirty'].includes(mode)){
        await p.getByText('Not a customer station').waitFor();
        await p.waitForTimeout(320);
        assert.deepEqual(await p.evaluate(()=>window.calls),[]);
        return;
      }
      if(['retry','offline'].includes(mode)) {
        await p.getByText('매장 PC에 연결할 수 없습니다',{exact:false}).waitFor();
        if(mode==='retry') await p.getByRole('button',{name:/다시 연결/}).tap();
      }
      if(mode!=='offline'){
        await p.waitForFunction(()=>document.querySelector('.terminal-home-choices button:not(:disabled)'));
        await button('새 설문 시작').waitFor();
        await button('내 장부·서명 열기').waitFor();
      }
      await button('설정').tap();
      await button('직원 로그인').tap();
      await p.getByLabel('직원 PIN',{exact:true}).waitFor();
      assert.equal(await button('기기에서 열기').count(),0);
      assert.equal(await p.getByRole('checkbox',{name:/외부 Wi-Fi/}).count(),1);
      const sent=await p.evaluate(()=>window.calls);
      assert.equal(sent.length,mode==='retry'?2:1);
      assert.ok(sent.every(r=>Object.keys(r).sort().join()==='action,requestId'&&r.action==='customer-lobby'&&r.requestId===sent[0].requestId));
      if(mode==='normal') {
        await p.getByPlaceholder('매장에 등록한 직원 정보').fill('qa-s1');
        await p.getByPlaceholder('숫자 6자리').fill('203040');
        await button('담당 차트 열기').tap();
        await p.getByText('내 담당 차트').waitFor();
        await button('설문·장부로').tap();
        await button('새 설문 시작').waitFor();
        assert.equal(await p.getByText('가상 담당 고객').count(),0);
        assert.equal(await p.getByPlaceholder('숫자 6자리').count(),0);
        await p.waitForFunction(()=>window.lab.owner===null);
        assert.equal(await p.evaluate(()=>window.calls.length),1);
      }
    });
  }
  assert.deepEqual(errors,[]);
});

