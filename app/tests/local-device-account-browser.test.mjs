import {before,after,test} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {chromium} from 'playwright';
import {join} from 'node:path';
import {readFile} from 'node:fs/promises';
import {ledgerLine,totals} from '../src/deviceLedger.js';

let browser,assets;
before(async()=>{
  const contents=`
  import {StrictMode} from 'react';
  import {createRoot} from 'react-dom/client';
  import {DeviceAccountHost} from './src/DeviceAccountEntry.jsx';
  import {LocalLanLogin} from './src/LocalLanLogin.jsx';
  import {PairedHubSetup} from './src/PairedHubSetup.jsx';
  import * as v from './src/deviceVault.js';
  import './src/styles.css';
  import './src/foldable.css';
  window.v=v;
  window.__TAURI_INTERNALS__={invoke:async(cmd,args)=>{
    if(cmd==='desktop_first_run'&&args.action==='status')return {ok:true,installationKind:'store',requiredRole:'director',available:true,configured:false};
    throw Error('Unexpected native call');
  }};
  const standalone=<PairedHubSetup storageReady pairedHub={{paired:false,platform:'android'}}/>;
  const pc=<LocalLanLogin storageReady pairedMode pairedHubStatus={{platform:'windows',paired:true,nativeAvailable:true}}/>;
  createRoot(document.getElementById('root')).render(<StrictMode><DeviceAccountHost>
    {innerWidth>900?pc:standalone}</DeviceAccountHost></StrictMode>);`;
  const {outputFiles}=await build({stdin:{contents,resolveDir:process.cwd(),loader:'jsx'},bundle:true,
    write:false,outdir:'memory',jsx:'automatic',minify:true,
    define:{'import.meta.env':JSON.stringify({MODE:'store-local',VITE_BC_EDITION:'store'})},
    loader:Object.fromEntries(['.png','.woff','.woff2','.svg','.jpg','.ttf','.webp'].map(x=>[x,'dataurl']))});
  assets={js:outputFiles.find(f=>f.path.endsWith('.js')).text,css:outputFiles.find(f=>f.path.endsWith('.css')).text};
  browser=await chromium.launch({headless:true,channel:process.env.BC_TEST_BROWSER||'msedge',args:['--disable-background-networking']});
});
after(async()=>browser?.close());
const button=(p,name)=>p.getByRole('button',{name,exact:typeof name==='string'});
const field=(p,name)=>p.locator('dialog.dv-shell').getByLabel(name,{exact:true});
async function session(t,width){
  const p=await browser.newPage({offline:true,locale:'ko-KR',viewport:{width,height:800},hasTouch:width<900});
  const errors=[];
  p.setDefaultTimeout(4000);
  p.on('pageerror',err=>errors.push(err.message));
  await p.route('**/*',route=>{errors.push('external request '+new URL(route.request().url()).pathname);return route.abort();});
  // Serve only the exact bundled PC logo. Other outbound requests still fail.
  const logo='/assets/site-renewal-20261121/bodyconditioner-blue.png';
  await p.route('https://sim.invalid'+logo,async route=>route.fulfill({
    contentType:'image/png',body:await readFile('public'+logo),
  }));
  await p.route('https://sim.invalid/',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="ko"><head><meta charset="utf-8"></head><body><div id="root"></div></body></html>'}));
  t.after(async()=>{
    if(!t.passed)console.warn((await p.locator('body').innerText()).slice(-330));
    await p.close();
    assert.deepEqual(errors,[]);
  });
  async function open(){
    await p.goto('https://sim.invalid/');
    await p.addStyleTag({content:assets.css});await p.addScriptTag({content:assets.js});
    await button(p,width>900?'매장 없이 이 PC에서만 사용':'PC 없이 이 기기에서 시작 · 회원가입').click();
  }
  await open();return {p,open};
}
async function fit(p,step){
  assert.ok(await p.locator('.dv-shell').evaluate(d=>d.scrollWidth<=d.clientWidth+1),step);
  if(process.env.LOCAL_LOGIN_PROOF)await p.screenshot({path:join(process.env.LOCAL_LOGIN_PROOF,'device-'+p.viewportSize().width+'-'+step+'.png')});
}
async function enroll(p,name){
  await field(p,'새 ID').fill(name);
  await field(p,'PIN 6자리').fill('306285');
  await field(p,'PIN 다시 입력').fill('306285');
  await button(p,'계정 만들기').click();
  await p.getByText(/기기 전용 계정을 만들었습니다/).waitFor();
}
async function login(p,name){
  await p.getByLabel('기기 ID').selectOption(name);
  await field(p,'PIN 6자리').fill('306285');await button(p,'업무 시작').click();
  await button(p,'새 고객 등록').waitFor();
}
for(const width of [360,800,1280])test('기기 전용 가입·고객·차트·장부·서명·설문·다시 열기 / '+width,async t=>{
  const {p,open}=await session(t,width);
  await field(p,'새 ID').waitFor();await fit(p,'signup');
  await enroll(p,'가상01');await login(p,'가상01');
  await button(p,'새 고객 등록').click();
  await p.getByLabel('고객 이름').fill('기기검수');await button(p,'고객 저장').click();
  const customer=button(p,/^기기검수/);
  await button(p,/^차트/).waitFor();await fit(p,'customer');
  await button(p,/^차트/).click();await button(p,'새 차트').click();
  await p.getByPlaceholder('제목 없이 저장할 수 있어요').fill('가상작성');
  await field(p,'글 차트 본문 입력').fill('합성 글 차트');
  await button(p,'저장').click();await p.getByText('이 기기에 보관됨',{exact:true}).waitFor();
  await button(p,'목록').click();await button(p,'고객으로').click();
  await button(p,/^장부/).click();await button(p,'새 내역 입력').click();
  await field(p,'내용').fill('가상 장부');await button(p,'0원 입력').click();await button(p,'장부 저장').click();
  await button(p,'서명 받기').click();
  assert.equal(await button(p,'로그아웃').count(),0);
  const pad=p.locator('canvas').first();await pad.scrollIntoViewIfNeeded();
  const {x,y}=await pad.boundingBox();
  await p.mouse.move(x+20,y+20);await p.mouse.down();await p.mouse.move(x+120,y+64,{steps:15});await p.mouse.up();
  await button(p,'서명 저장').click();
  await p.getByText(/서명을 이 기기에 저장했습니다/).waitFor();
  await login(p,'가상01');await customer.click();
  await button(p,/^설문/).click();await button(p,'새 설문 시작').click();
  assert.equal(await button(p,'고객 목록').count(),0);
  await p.locator('.customer-self-category button').first().click();
  const send=button(p,'이 기기에 설문 저장');
  for(let i=0;i<48&&!await send.count();i++)await p.locator('.customer-self-actions .primary-button').click();
  await send.waitFor();
  await p.locator('.customer-self-page fieldset input[type=checkbox]').first().check();
  await send.click();await p.getByText(/설문을 이 기기에 저장했습니다/).waitFor();
  await open();await login(p,'가상01');await customer.click();
  for(const title of ['차트','설문','장부'])assert.match(await button(p,new RegExp('^'+title)).innerText(),/1건/);
  await fit(p,'reopened');
  await button(p,/^차트/).click();await button(p,/가상작성/).click();
  await field(p,'글 차트 본문 입력').waitFor();assert.match(await field(p,'글 차트 본문 입력').innerText(),/합성 글 차트/);
  await button(p,'목록').click();await button(p,'고객으로').click();
  await button(p,/^장부/).click();await p.getByText(/서명 완료/).click();
  assert.ok(await p.getByAltText('이용 내역 확인 서명').evaluate(el=>el.naturalWidth>0));
  await button(p,'고객으로').click();
  await button(p,/^설문/).click();await p.locator('.dv-person').first().click();
  await p.locator('.dv-paper').waitFor();assert.match(await p.locator('.dv-paper').innerText(),/기기검수/);
  await p.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
  await p.getByLabel('기기 ID').waitFor();
  assert.equal(await p.getByText('기기검수').count(),0);
  await button(p,'기기 전용 회원가입').click();await enroll(p,'다른02');await login(p,'다른02');
  assert.equal(await customer.count(),0);
});
test('기기 계정 격리, 중복·오입력 잠금, 동시 편집과 보관 실패',async t=>{
  const {p}=await session(t,800);
  const checks=await p.evaluate(async()=>{
    const {createDeviceAccount:create,unlockDevice:unlock}=window.v;
    const code=fn=>fn().then(()=>true,e=>e.code||e.name);
    const attempts=await Promise.all([code(()=>create('테스트A','409285')),code(()=>create('테스트a','589211'))]);
    const session=await unlock('테스트a',attempts[0]===true?'409285':'589211');
    const sample=await session.put({id:'one',version:0,name:'가상고객',phone:'TEST',charts:[],ledger:[],surveys:[]});
    const writes=await Promise.all(['a','b'].map(memo=>code(()=>session.put({...sample,memo}))));
    const record=await session.get('one');
    const failed=await code(()=>session.put({...record,memo:1n}));
    const survived=(await session.get('one')).memo===record.memo;
    session.close();
    const locked=await code(()=>session.get('one'));
    const fail=[];
    for(let i=0;i<5;i++)fail.push(await code(()=>unlock('테스트A','036012')));
    fail.push(await code(()=>unlock('테스트A',attempts[0]===true?'409285':'589211')));
    const db=await new Promise((r,j)=>{const req=indexedDB.open('bc-device-workspaces-v1');req.onsuccess=()=>r(req.result);req.onerror=j;});
    const read=table=>new Promise((r,j)=>{const req=db.transaction(table).objectStore(table).getAll();req.onsuccess=()=>r(req.result);req.onerror=j;});
    const [customers,accounts]=await Promise.all([read('customers'),read('accounts')]);db.close();
    const encrypted=customers.length===1&&customers[0].blob instanceof ArrayBuffer&&!('name' in customers[0])&&!('pin' in accounts[0])&&accounts[0].device.extractable===false;
    return [attempts.sort(),writes.sort(),record.version,failed,survived,locked,fail,encrypted];
  });
  assert.deepEqual(checks,[['ID_TAKEN',true],['CONFLICT',true],2,'TypeError',true,'LOCKED',
    ['INVALID_PIN','INVALID_PIN','INVALID_PIN','INVALID_PIN','PIN_LOCKED','PIN_LOCKED'],true]);
});
test('장부의 충전·현금·미수·반환, 중복과 잔액 초과를 구분',()=>{
  const entries=[];
  const row=(type,amount,extra={})=>ledgerLine(entries,{date:'2026-01-01',label:'가상',id:String(entries.length),type,amount,...extra});
  entries.push(row('topup','500'));
  assert.throws(()=>row('care','700'),/미수금/);
  entries.push(row('care','700',{credit:'400',cash:'200',confirmDue:true}));
  assert.deepEqual(totals(entries),{remaining:100,due:100});
  assert.throws(()=>row('collect','101'));assert.throws(()=>row('refund','101'));
  assert.throws(()=>row('care','10',{id:'1'}));assert.throws(()=>row('care','10',{credit:'100'}));
  entries.push(row('collect','100'));entries.push(row('refund','100'));
  assert.deepEqual(totals(entries),{remaining:0,due:0});
});
