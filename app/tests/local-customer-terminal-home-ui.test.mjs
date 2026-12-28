import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const fixture = `
import {createRoot} from 'react-dom/client';
import {DeviceAccountHost} from './src/DeviceAccountEntry.jsx';
import {CustomerTerminalWorkspace} from './src/customer-terminal/CustomerTerminalWorkspace.jsx';
import {MobileDeviceSettings} from './src/MobileChartDemo.jsx';
import '@fontsource/noto-sans-kr/400.css';
import '@fontsource/noto-sans-kr/600.css';
import '@fontsource/noto-sans-kr/700.css';
import './src/styles.css';
import './src/foldable.css';
import './src/staffFieldEntry.css';
const root=createRoot(document.getElementById('app'));
const lab=window.lab={calls:[],requestIds:[]};
function documentFor(kind) {
  return {state:'prepared',id:'example',document:{id:'example',kind,storeName:'가상 매장',title:'가상 이용 확인',
    acceptedFormVersions:[3],customer:{name:'합성',id:'demo'},sections:[],choices:[],
    ledger:{chargeId:'example',date:'2026-12-28',label:'가상 관리',managementAmount:0,remainingBalance:0}}};
}
const api={
  startSurvey:async ({requestId})=>{
    lab.calls.push('survey');lab.requestIds.push(requestId);
    if(lab.fail)throw Error('unconfirmed');
    if(lab.hold)await new Promise(ok=>lab.finish=ok);
    return documentFor('self_intake');
  },
  readLedger:async()=>{lab.calls.push('ledger');return null},
  endCustomer:async()=>{lab.calls.push('end')},
  cancelDraft:async()=>{lab.calls.push('cancel')},
};
const props={api,storeName:'가상 매장',scopeKey:'sample-home',
  staffLedgerClient:{terminalLedgerWork:async()=>{lab.calls.push('staff-ledger');throw Error('unapproved')}},
  deviceSettings:enter=><MobileDeviceSettings onStaffField={enter}/>,
  onStaffField:()=>{lab.calls.push('login')}};
lab.render=delta=>{Object.assign(props,delta);root.render(<DeviceAccountHost><CustomerTerminalWorkspace {...props}/></DeviceAccountHost>)};
lab.restore=kind=>lab.render({restoredHandoff:documentFor(kind)});
lab.render();
`;
const output=process.env.TERMINAL_UI_PROOF;
let browser;
const builds=new Map();
before(async()=>{browser=await chromium.launch({channel:process.env.BC_TEST_BROWSER||'msedge',headless:true,args:['--disable-background-networking']})});
after(async()=>browser?.close());
const button=(p,name)=>p.getByRole('button',{name,exact:true});
const gear=p=>button(p,'설정');
const calls=p=>p.evaluate(()=>lab.calls);

async function mount(t,width=800,height=1100,mode='store-local'){
  if(!builds.has(mode)) {
    const result=await build({stdin:{contents:fixture,resolveDir:process.cwd(),loader:'jsx'},
      jsx:'automatic',bundle:true,write:false,minify:true,outdir:'memory',
      define:{'import.meta.env':JSON.stringify({MODE:mode,VITE_BC_EDITION:'store'})},
      loader:Object.fromEntries(['.png','.svg','.webp','.jpg','.woff','.woff2','.ttf','.jpeg'].map(ext=>[ext,'dataurl']))});
    builds.set(mode,result.outputFiles);
  }
  const files=builds.get(mode);
  const p=await browser.newPage({offline:true,hasTouch:true,viewport:{width,height},locale:'ko-KR'});
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.setDefaultTimeout(5000);
  t.after(async()=>{await p.close();assert.deepEqual(errors,[])});
  const logo=await readFile('public/assets/brand/bodyconditioner-silver.jpg');
  await p.route('**/*',route=>{
    const url=route.request().url();
    if(url==='https://sim.invalid/')return route.fulfill({contentType:'text/html;charset=utf-8',
      body:'<!doctype html><html lang="ko"><meta name="viewport" content="width=device-width,initial-scale=1"><body><div id="app"></div></body></html>'});
    if(url==='https://sim.invalid/assets/brand/bodyconditioner-silver.jpg')return route.fulfill({body:logo,contentType:'image/jpeg'});
    errors.push('unexpected network');return route.abort();
  });
  await p.goto('https://sim.invalid/');
  await p.addStyleTag({content:files.find(a=>a.path.endsWith('.css')).text});
  await p.addScriptTag({content:files.find(a=>a.path.endsWith('.js')).text});
  await button(p,'새 설문 시작').waitFor();
  await p.evaluate(async()=>{await document.fonts.ready;await document.querySelector('.terminal-brand img').decode()});
  return p;
}
async function capture(p,label) {
  if(output)await p.screenshot({path:join(output,label+'.png'),animations:'disabled'});
}
test('고객 첫 화면은 설문과 장부 두 가지, 설정 한 곳에서만 직원 로그인',async t=>{
  const p=await mount(t,1280,720);
  for(const [width,height] of [[1280,720],[800,1100],[360,800],[320,568],[720,360]]){
    await p.setViewportSize({width,height});
    assert.equal(await p.getByRole('button').count(),3);
    assert.equal(await gear(p).count(),1);
    assert.equal(await p.getByText(/직원 로그인|직원 차팅|직원 장부 작성|가상 차팅 체험/).count(),0);
    const geometry=await p.evaluate(()=>{
      const inspect=q=>{
        const e=document.querySelector(q),r=e.getBoundingClientRect();
        return {width:r.width,height:r.height,fits:r.left>=0&&r.right<=innerWidth+1&&r.top>=0&&r.bottom<=innerHeight+1&&e.scrollWidth<=e.clientWidth+1};
      };
      return {gear:inspect('.terminal-settings-trigger'),first:inspect('.terminal-home-choices button:first-child'),
        last:inspect('.terminal-home-choices button:last-child'),overflow:document.documentElement.scrollWidth>innerWidth};
    });
    console.log(width,JSON.stringify(geometry));
    assert.ok(!geometry.overflow&&geometry.gear.fits&&geometry.gear.height>=48&&geometry.gear.width>=48);
    for(const b of [geometry.first,geometry.last])assert.ok(b.fits&&b.height>=88&&b.width>=160);
    await capture(p,'home-'+width);
  }
  await p.setViewportSize({width:360,height:800});
  await gear(p).focus();await p.keyboard.press('Enter');
  await button(p,'직원 로그인').waitFor();
  await capture(p,'settings-360');
  await button(p,'기기 전용 로그인 · 회원가입').tap();
  await p.getByLabel('새 ID').fill('로컬테스트');
  await button(p,'돌아가기').click();
  await button(p,'직원 로그인').waitFor();
  assert.deepEqual(await calls(p),[]);
  await p.keyboard.press('Escape');
  await p.waitForFunction(()=>document.activeElement?.classList.contains('terminal-settings-trigger'));
  await gear(p).tap();await button(p,'직원 로그인').tap();
  await p.waitForFunction(()=>lab.calls.length);
  assert.deepEqual(await calls(p),['login']);
});
test('PC의 새 서명 요청이 기기 전용 입력을 덮지 않고 돌아간 뒤 표시된다',async t=>{
  const p=await mount(t);
  await gear(p).tap();await button(p,'기기 전용 로그인 · 회원가입').tap();
  await p.getByLabel('새 ID').fill('기기전용');
  await p.evaluate(()=>lab.restore('ledger_ack'));
  await p.locator('.terminal-settings-trigger').waitFor({state:'detached'});
  assert.equal(await p.getByLabel('새 ID').inputValue(),'기기전용');
  await button(p,'돌아가기').tap();
  await button(p,'장부 목록으로').waitFor();
  assert.deepEqual(await calls(p),[]);
});
test('직원 장부는 PC 승인 전 열리지 않으며 직원 차팅 진입과 분리',async t=>{
  const p=await mount(t);
  await gear(p).tap();await button(p,'직원 장부 작성').tap();
  await p.locator('.terminal-ledger-approval-form input[type="password"]').waitFor();
  assert.ok(await button(p,'장부 작성 열기').isDisabled());
  assert.equal(await gear(p).count(),0);
  assert.equal(await p.locator('.terminal-staff-ledger').count(),0);
  assert.deepEqual(await calls(p),[]);
  await p.keyboard.press('Escape');await gear(p).waitFor();
  await p.evaluate(()=>lab.render({onStaffField:null,deviceSettings:null,staffLedgerClient:null}));
  await gear(p).waitFor({state:'hidden'});
  assert.equal(await p.getByRole('button').count(),2);
});
test('고객 장부 진입과 처음으로 복귀, 새 서명 도착 시 직원 설정 닫힘',async t=>{
  const p=await mount(t);
  await button(p,'내 장부·서명 열기').tap();
  await p.getByRole('heading',{name:'확인할 고객을 찾아 주세요'}).waitFor();
  assert.equal(await gear(p).count(),0);
  await button(p,'처음으로').tap();await gear(p).tap();
  await button(p,'직원 로그인').waitFor();
  await p.evaluate(()=>lab.restore('ledger_ack'));
  await button(p,'장부 목록으로').waitFor();
  assert.equal(await gear(p).count(),0);
  assert.equal(await button(p,'직원 로그인').count(),0);
  assert.deepEqual(await calls(p),['ledger','end']);
});
test('미확인 요청은 직원 진입 차단, 같은 번호로 재시도, 작성 중 값과 취소 확인 보호',async t=>{
  const p=await mount(t);
  await p.evaluate(()=>{lab.fail=true});
  await button(p,'새 설문 시작').tap();
  await p.getByRole('alert').waitFor();
  await gear(p).tap();await button(p,'직원 로그인').tap();
  await p.getByText(/설문·서명 요청을 확인/).waitFor();
  assert.deepEqual(await calls(p),['survey']);
  await p.evaluate(()=>{lab.fail=false;lab.hold=true});
  await button(p,'새 설문 시작').tap();
  await p.waitForFunction(()=>!!lab.finish);
  assert.equal(await gear(p).count(),0);
  assert.ok(await button(p,'내 장부·서명 열기').isDisabled());
  assert.ok(await p.evaluate(()=>lab.requestIds.length===2&&new Set(lab.requestIds).size===1));
  await p.evaluate(()=>lab.finish());
  await button(p,'설문 닫기').waitFor();
  assert.equal(await gear(p).count(),0);
  const input=p.locator('.customer-self-intake input[type=text]').first();
  await input.fill('합성 예시');
  await p.evaluate(()=>lab.restore('self_intake'));
  await button(p,'설문 닫기').click();
  await button(p,'계속 작성').click();
  assert.equal(await input.inputValue(),'합성 예시');
  assert.deepEqual(await calls(p),['survey','survey']);
});
test('비로컬판은 기존 직원 버튼과 설정 경로 유지',async t=>{
  const p=await mount(t,800,1100,'store-development');
  assert.ok(await button(p,'직원 차팅').isVisible());
  assert.ok(await button(p,'직원 장부 작성').isVisible());
  await gear(p).tap();
  await button(p,'직원 차팅 열기').waitFor();
  assert.deepEqual(await calls(p),[]);
});

test('PC 연결 전에는 허용된 직원 로그인만 보이고 진입 권한이 사라지면 설정이 닫힌다',async t=>{
  const p=await mount(t,360,800);
  await p.evaluate(()=>lab.render({staffLedgerClient:null}));
  await gear(p).tap();
  await button(p,'직원 로그인').waitFor();
  assert.equal(await button(p,'직원 장부 작성').count(),0);
  assert.deepEqual(await calls(p),[]);
  await p.evaluate(()=>lab.render({onStaffField:undefined,deviceSettings:null}));
  await p.getByRole('dialog').waitFor({state:'hidden'});
  assert.equal(await gear(p).count(),0);
  assert.deepEqual(await calls(p),[]);
  await p.evaluate(()=>lab.render({onStaffField:()=>lab.calls.push('login')}));
  await gear(p).tap();
  await button(p,'직원 로그인').tap();
  await p.waitForFunction(()=>lab.calls.length);
  assert.deepEqual(await calls(p),['login']);
});
