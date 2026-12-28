import { before, after, test } from 'node:test';
import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
const fixture = `
import { createRoot } from 'react-dom/client';
import { StrictMode, useState } from 'react';
import { StaffLoginScreen } from './src/StaffLoginScreen.jsx';
import StaffFieldWorkspace from './src/StaffFieldWorkspace.jsx';
import { WaitingTabletHome } from './src/customer-terminal/CustomerTerminalWorkspace.jsx';
import { LocalReleaseProvider } from './src/LocalRelease.jsx';
import '@fontsource/noto-sans-kr/400.css';
import '@fontsource/noto-sans-kr/600.css';
import './src/styles.css';
import './src/foldable.css';
import './src/staffFieldEntry.css';
import './src/shopPrivacy.css';
const user={id:'director-1',name:'검수 원장',role:'director',storeId:'s',employmentState:'active',localCredentialAvailable:true};
const calls=window.calls=[];
window.__TAURI_INTERNALS__={invoke:async command=>{
  if (command==='desktop_first_run') return {ok:true,requiredRole:'director',installationKind:'store',configured:true,available:false,storeName:'검수 매장'};
  throw Error('unexpected call');
}};
const invoke=async(name,{action,version})=>{
  if (name!=='local_release_update') throw Error('unexpected call');
  calls.push({action,version});
  if(window.failCheck) throw {code:'UPDATE_OFFLINE'};
  const pc=window.mode==='pc';
  if (window.current) return {platform:'android',current:'0.3.108',version:'0.3.108',bytes:49563100,state:'current'};
  return {platform:pc?'windows':'android',current:pc?'0.3.171':'0.3.108', version:pc?'0.3.172':'0.3.109',
    bytes:pc?499000000:49500000,state:action==='check'?'available':action==='download'?'ready':
      pc||window.allowed?'installing':'permission'};
};
function View(){
  const [enter,open]=useState(false);
  if(window.mode==='tab') return enter ?
    <StaffFieldWorkspace localStoreId="s" prepare terminal volatileOnly invoke={async()=>({staffMembers:[user]})} onExit={()=>open(false)}/> :
    <WaitingTabletHome onStaffField={()=>open(true)}/>;
  const phone=window.mode==='phone';
  return <StaffLoginScreen pairedMode staffMembers={[user]} storageReady staffDirectoryStatus="ready"
    currentDeviceId="d" onStaffField={phone?()=>{}:undefined} previousStaffId="director-1"
    pairedHubStatus={{platform:phone?'android':'windows',storeId:'s',deviceId:'d',realmId:'r',nativeAvailable:true,paired:true,staffDeviceSecure:true}}
    authenticateStaff={async()=>null} onAuthenticated={()=>true} />;
}
createRoot(document.querySelector('#root')).render(<StrictMode><LocalReleaseProvider invoke={invoke}><View/></LocalReleaseProvider></StrictMode>);
`;
let browser, assets;
before(async()=>{
  const result=await build({stdin:{contents:fixture,resolveDir:process.cwd(),loader:'jsx'},bundle:true,write:false,
    outdir:'memory',jsx:'automatic',minify:true,define:{'import.meta.env':JSON.stringify({MODE:'store-local',VITE_BC_EDITION:'store'})},
    loader:Object.fromEntries(['.png','.woff','.woff2','.svg','.jpg','.ttf','.webp'].map(x=>[x,'dataurl']))});
  assets=ext=>result.outputFiles.find(file=>file.path.endsWith(ext)).text;
  browser=await chromium.launch({headless:true,channel:process.env.BC_TEST_BROWSER||'msedge',args:['--disable-background-networking']});
});
after(async()=>browser?.close());
const snap=async(p,label)=>{
  if(process.env.LOCAL_UPDATE_PROOF) await p.screenshot({path:join(process.env.LOCAL_UPDATE_PROOF,label+'.png')});
};
async function start(t,mode,width,height,offline=false) {
  const p=await browser.newPage({viewport:{width,height},offline:true,locale:'ko-KR',hasTouch:mode!=='pc'});
  t.after(()=>p.close());
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.setDefaultTimeout(5000);
  await p.route('**/*',async route=>{
    const path=new URL(route.request().url()).pathname;
    if(['/assets/site-renewal-20261121/bodyconditioner-blue.png','/assets/brand/bodyconditioner-silver.jpg'].includes(path)){
      return route.fulfill({body:await readFile('public'+path),contentType:path.endsWith('.jpg')?'image/jpeg':'image/png'});
    }
    return route.abort();
  });
  await p.route('https://synthetic.invalid/',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><div id="root"></div>'}));
  await p.goto('https://synthetic.invalid/');
  await p.evaluate(({mode,offline})=>{window.mode=mode;window.failCheck=offline;
    if(mode!=='pc') document.documentElement.dataset.shopProtected='true';},{mode,offline});
  await p.addStyleTag({content:assets('.css')});
  await p.addScriptTag({content:assets('.js')});
  await p.waitForFunction(()=>window.calls?.length===1);
  t.after(()=>assert.deepEqual(errors,[]));
  return p;
}
const btn=(p,name)=>p.getByRole('button',{name,exact:true});
for(const [mode,w,h] of [['pc',1120,700],['phone',348,740],['tab',960,600]]) {
  test(mode+' login, notification, later, verified download and explicit handoff',async t=>{
    const p=await start(t,mode,w,h);
    if(mode==='tab'){
      await p.locator('.terminal-settings-trigger .release-dot').waitFor();
      assert.equal(await p.locator('.release-button').count(),0);
      await snap(p,'customer');
      await btn(p,'설정').click();
      await btn(p,'직원 로그인').click();
      await p.locator('.lan-staff-picker > button:enabled').waitFor();
    }
    const release=p.locator('button.has-release');
    await release.waitFor();
    await p.evaluate(()=>document.fonts.ready);
    await snap(p,mode+'-offer');
    await release.click();
    await btn(p,'나중에').click();
    assert.deepEqual(await p.evaluate(()=>calls),[{action:'check',version:''}]);
    await release.click();
    await btn(p,'업데이트 다운로드').click();
    await p.getByText('설치 파일 확인 완료').waitFor();
    assert.equal(await p.evaluate(()=>calls.length),2);
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1&&
      document.querySelector('dialog').scrollWidth<=document.querySelector('dialog').clientWidth+1),true);
    await snap(p,mode+'-ready');
    if(mode==='pc') await btn(p,'종료 확인 후 설치').click();
    else {
      await btn(p,'설치 계속').click();
      await p.getByText(/Android의 이 앱 설치/).waitFor();
      await p.evaluate(()=>window.allowed=true);
      await btn(p,'설치 계속').click();
    }
    await p.getByText(/취소했다면/).waitFor();
    assert.deepEqual(await p.evaluate(()=>calls.map(x=>x.action)),mode==='pc'?['check','download','install']:['check','download','install','install']);
  });
}
test('offline launch keeps PIN entry available, retry is manual',async t=>{
  const p=await start(t,'pc',1100,720,true);
  await btn(p,'업데이트 확인').waitFor();
  assert.equal(await p.locator('dialog').count(),0);
  await p.getByRole('combobox').selectOption('director-1');
  await p.getByLabel('내 PIN 6자리').fill('1');
  await btn(p,'업데이트 확인').click();
  await p.getByText(/인터넷 연결 후/).waitFor();
  await p.evaluate(()=>window.failCheck=false);
  await btn(p,'다시 확인').click();
  await btn(p,'업데이트 다운로드').click();
  assert.equal(await btn(p,'종료 확인 후 설치').isDisabled(),true);
  await p.keyboard.press('Escape');
  assert.equal(await p.getByLabel('내 PIN 6자리').inputValue(),'1');
});
for (const mode of ['tab', 'phone']) {
  test(mode+' protected login shows current and offline, preserves shield, and returns touch input',async t=>{
    const p=await start(t,mode,mode==='tab'?600:360,mode==='tab'?888:740,true);
    await p.evaluate(()=>{
      const privateElement=document.createElement('div');
      privateElement.id='private-dialog-probe';
      privateElement.textContent='hidden fixture';
      document.body.append(privateElement);
    });
    if(mode==='tab'){
      await btn(p,'설정').tap();
      await btn(p,'직원 로그인').tap();
      await p.locator('.lan-staff-picker > button:enabled').waitFor();
    }
    const check=btn(p,'업데이트 확인');
    await check.tap();
    const d=p.locator('dialog[open]');
    assert.equal(await d.count(),1);
    assert.deepEqual(await d.evaluate(n=>[getComputedStyle(n).visibility,getComputedStyle(n).pointerEvents]),['visible','auto']);
    await p.getByText(/인터넷 연결 후/).waitFor();
    await btn(p,'닫기').tap();
    assert.equal(await p.locator('dialog[open]').count(),0);
    await p.evaluate(()=>{window.current=true;window.failCheck=false;});
    await check.tap();
    await p.getByText('설치된 0.3.108 버전은 최신 상태입니다.').waitFor();
    await btn(p,'다시 확인').tap();
    assert.equal(await p.locator('#private-dialog-probe').isVisible(),false);
    assert.equal(await p.evaluate(()=>document.documentElement.dataset.shopProtected),'true');
    await snap(p,mode+'-current');
    await btn(p,'닫기').tap();
    assert.equal(await p.locator('dialog[open]').count(),0);
    if(mode==='tab'){
      await btn(p,'설문·장부로').tap();
      await btn(p,'새 설문 시작').waitFor();
    }else await check.tap();
  });
}
