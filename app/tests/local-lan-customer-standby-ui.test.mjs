import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {chromium} from 'playwright';
import {join} from 'node:path';

const fixture = `
import { createRoot } from 'react-dom/client';
import { StaffApp } from './src/StaffApp.jsx';
import '@fontsource/noto-sans-kr/400.css';
import '@fontsource/noto-sans-kr/600.css';
import './src/styles.css';
import './src/foldable.css';
const root=createRoot(document.getElementById('root'));
const actor={id:'synthetic',storeId:'shop',role:'director',displayName:'검수 원장',authenticated:true,
  authorizationSource:'paired-native-pin',authGrantId:'mock-grant'};
const status={paired:true,nativeAvailable:true,platform:'android',realmId:'lab',storeId:'shop',deviceId:'tablet',
  authenticated:true,actorId:actor.id,actorRole:'director',attributionAuthGrantId:actor.authGrantId,networkConnected:true};
const f=window.fixture={calls:0,other:0,actor,status};
const props={actor,pairedHubStatus:status,deviceKind:'android_tablet',currentDeviceId:'tablet',storageReady:true,
  programs:[],customers:[],staffMembers:[actor],displaySettings:{storeName:'가상 매장'},voice:{recording:false},
  customerPortalApi:{run:async()=>{f.other++}},initialNav:'customers',
  chartSessionByVisitId:new Map(),unscopedChartByCustomerId:new Map(),careRecordByVisitId:new Map(),
  onCustomerStandby:async()=>{ f.calls++; await new Promise((ok,fail)=>{f.finish=ok; f.reject=()=>fail(Error('not for display'))}); }};
f.render=(patch={})=>{Object.assign(props,patch);root.render(<StaffApp {...props}/>)};
`;
let browser;
const cache = new Map();
before(async()=>{browser=await chromium.launch({channel:process.env.BC_TEST_BROWSER||'msedge',headless:true,args:['--disable-background-networking']})});
after(async()=>browser?.close());

async function mount(t,width,mode='store-local',chart=false) {
  if(!cache.has(mode)) {
    const result=await build({stdin:{contents:fixture,resolveDir:process.cwd(),loader:'jsx'},
      jsx:'automatic',bundle:true,minify:true,write:false,outdir:'memory',
      define:{'import.meta.env':JSON.stringify({MODE:mode,VITE_BC_EDITION:'store'})},
      loader:Object.fromEntries(['.png','.svg','.webp','.jpg','.woff','.woff2','.ttf','.jpeg'].map(ext=>[ext,'dataurl'])),
      // Only the dirty callback is under test here. No real chart or storage.
      plugins:[{name:'synthetic-dirty',setup(b){b.onLoad({filter:/[\\/]ChartDocumentWorkspace\.jsx$/},()=>({
        loader:'jsx',contents:"export function ChartDocumentWorkspace({onDirtyChange}){return <input aria-label='합성 편집' onChange={e=>onDirtyChange(!!e.target.value)}/>}"
      }))}}]});
    cache.set(mode,result.outputFiles);
  }
  const files=cache.get(mode);
  const p=await browser.newPage({offline:true,hasTouch:true,viewport:{width,height:width>600?720:800},locale:'ko-KR'});
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',r=>{errors.push('network');return r.abort()});
  t.after(async()=>{await p.close();assert.deepEqual(errors,[])});
  p.setDefaultTimeout(4000);
  await p.route('https://sim.invalid/',r=>r.fulfill({contentType:'text/html; charset=utf-8',body:'<!DOCTYPE html><html lang="ko"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div></body></html>'}));
  await p.goto('https://sim.invalid/');
  await p.addStyleTag({content:files.find(a=>a.path.endsWith('.css')).text});
  await p.addScriptTag({content:files.find(a=>a.path.endsWith('.js')).text});
  await p.evaluate(chart=>window.fixture.render(chart?{initialNav:'chart',customers:[{id:'sample',storeId:'shop',name:'가상 예시'}]}:{}),chart);
  await p.locator('.staff-main').waitFor().catch(async e=>{throw Error(JSON.stringify([errors,(await p.locator('body').innerText()).slice(0,180),await p.locator('.staff-main').count()]))});
  return p;
}
const entry=p=>p.getByRole('button',{name:'고객용 설문·장부',exact:true});
async function patch(p,data) {
  await p.evaluate(async data=>{window.fixture.render(data);await new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok)))},data);
}
function tally(label,view) { console.log(label,JSON.stringify(view)); }
async function layout(p,label) {
  await p.evaluate(()=>document.fonts.ready);
  const view=await p.evaluate(()=>{
    const rect=q=>document.querySelector(q).getBoundingClientRect();
    const btn=rect('.customer-standby-entry button'), main=rect('.staff-main'), nav=rect('.staff-quick-nav'), bar=rect('.customer-standby-entry');
    return {height:btn.height,width:btn.width,top:btn.top,overlap:bar.bottom>main.top+1,
      overflow:bar.right>innerWidth+1||bar.left<0||document.documentElement.scrollWidth>innerWidth,
      coversNav:nav.right>bar.left+1 && nav.top<bar.bottom-1,mainHeight:main.height};
  });
  tally(label,view);
  assert.ok(view.height>=48&&view.width>=48&&view.top>=0&&view.top<100&&view.mainHeight>250,JSON.stringify(view));
  assert.ok(!view.overlap&&!view.overflow&&!view.coversNav,JSON.stringify(view));
  if(process.env.LOCAL_STANDBY_PROOF)await p.screenshot({path:join(process.env.LOCAL_STANDBY_PROOF,label+'.png'),animations:'disabled'});
}
for(const width of [1280,360]) test('고객 대기와 개별 설문 구분 · '+width+'px, 중복 방지와 오류 안내',async t=>{
  const p=await mount(t,width);
  const b=entry(p);
  await b.waitFor();
  await p.getByRole('button',{name:'개별 설문 준비',exact:true}).waitFor();
  await layout(p,'entry-'+width);
  await b.focus();
  await b.press('Enter');
  await b.evaluate(el=>el.click());
  assert.ok(await b.isDisabled());
  assert.deepEqual(await p.evaluate(()=>[fixture.calls,fixture.other]),[1,0]);
  await p.evaluate(()=>fixture.reject());
  await p.getByText(/기기를 건네지 마세요/).waitFor();
  assert.doesNotMatch(await p.locator('body').innerText(),/not for display/);
  await patch(p,{customerStandbyError:'매장 PC 연결 상태를 확인하고 다시 시도해 주세요.'});
  await layout(p,'error-'+width);
  await b.tap();
  await p.waitForFunction(()=>fixture.calls===2);
  await patch(p,{customerStandbyBusy:true,customerStandbyError:''});
  await p.evaluate(()=>fixture.finish());
  assert.ok(await b.isDisabled());
  assert.deepEqual(await p.evaluate(()=>[fixture.calls,fixture.other]),[2,0]);
});
test('원장 확인 · 다른 직원, 기기, 매장, 로그아웃, 미승인과 콜백 없음은 숨김',async t=>{
  const p=await mount(t,768);
  const {actor,status}=await p.evaluate(()=>({actor:fixture.actor,status:fixture.status}));
  await entry(p).waitFor();
  for(const change of [{actorId:'other'},{storeId:'other'},{logoutPending:true},{directoryVerificationPending:true},
    {customerHandoffActive:true},{networkCleanupPending:true},{revoked:true},{pcCurrentSessionRevision:2},
    {platform:'windows'},{authenticated:false},{paired:false},{attributionAuthGrantId:'old'}]) {
    await patch(p,{pairedHubStatus:{...status,...change}});
    assert.equal(await entry(p).count(),0,JSON.stringify(change));
  }
  await patch(p,{actor:{...actor,role:'therapist'},pairedHubStatus:{...status,actorRole:'therapist'}});
  assert.equal(await entry(p).count(),0);
  await patch(p,{actor,pairedHubStatus:status,storageReady:false});
  assert.ok(await entry(p).isDisabled());
  await patch(p,{storageReady:true,customerStandbyBusy:true});
  assert.ok(await entry(p).isDisabled());
  await patch(p,{customerStandbyBusy:true,onCustomerStandby:null});
  assert.equal(await entry(p).count(),0);
  assert.ok(await p.getByRole('button',{name:'고객 직접 작성 시작',exact:true}).isEnabled());
  assert.equal(await p.evaluate(()=>fixture.calls),0);
});
test('작성 중에는 고객 전환 차단, 편집 유지 및 해제 후 재진입',async t=>{
  const p=await mount(t,360,'store-local',true);
  const input=p.getByLabel('합성 편집');
  await input.fill('보존');
  await p.getByText('작성 중인 내용을 먼저 저장해 주세요.').waitFor();
  assert.ok(await entry(p).isDisabled());
  await entry(p).evaluate(b=>b.click());
  assert.equal(await p.evaluate(()=>fixture.calls),0);
  assert.equal(await input.inputValue(),'보존');
  await input.fill('');
  await p.waitForFunction(()=>!document.querySelector('.customer-standby-entry button').disabled);
});
test('일반 개발판에는 고객 대기 동작 없음',async t=>{
  const p=await mount(t,768,'store-development');
  assert.equal(await entry(p).count(),0);
  assert.ok(await p.getByRole('button',{name:'고객 직접 작성 시작',exact:true}).isVisible());
});
