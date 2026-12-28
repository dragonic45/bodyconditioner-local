import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';

const out = process.env.LOCAL_LOGIN_PROOF;
let browser, local;
const fixture = `
import {createRoot} from 'react-dom/client';
import {StaffLoginScreen} from './src/StaffLoginScreen.jsx';
import StaffFieldWorkspace from './src/StaffFieldWorkspace.jsx';
import {staffFieldLab} from './tests/helpers/staff-field-lab.mjs';
import '@fontsource/noto-sans-kr/400.css';
import '@fontsource/noto-sans-kr/600.css';
import '@fontsource/noto-sans-kr/700.css';
import './src/styles.css';
import './src/foldable.css';
import './src/staffFieldEntry.css';
const root=createRoot(document.querySelector('#root'));
const owner={id:'director-1',name:'가상 원장',role:'director',storeId:'s',localCredentialAvailable:true};
const staff={id:'sim-b',name:'가상 직원',role:'therapist',storeId:'s',localCredentialAvailable:true};
const roster=[owner,staff,{...staff,id:'sim-c',name:'다른 매장',storeId:'s2'},
 {...staff,name:'태블릿 직원',id:'sim-d',pcPinAvailable:false},{...staff,name:'퇴사자',id:'sim-e',employmentState:'departed'},
 {...staff,id:'sim-h',name:'관리자',role:'hq'}];
const f=window.f={trace:[],entered:[],blocked:[],selected:[],roster,refresh:[]};
const forbidden=async()=>{f.blocked.push('unexpected');throw Error('unexpected')};
window.__TAURI_INTERNALS__={invoke:async(command,{action,input})=>{
 if(import.meta.env.MODE==='store-development' && command==='hub_staff_private' && input?.action==='status'){
   f.privateRead=true;return {connected:false};
 }
 if(command!=='desktop_first_run'||!['status','create'].includes(action)) return forbidden();
 f.trace.push(action);
 if(action==='status'){
   if (f.statusError) throw Error('private');
   return f.state||{ok:true,requiredRole:'director',installationKind:'store',configured:!f.first,available:!!f.first,storeName:f.storeName};
 }
 f.correct=input.storeName==='테스트 매장' && input.displayName===(input.ownerId||'원장') && input.pin==='628391';
 f.ownerId=input.ownerId;
 f.storeName=input.storeName;
 if (f.hold) await new Promise(r=>f.release=r);
 f.first=false;
 if(f.lost) throw Error('private');
 return {created:true,staff:owner};
}};
const props={storageReady:true,previousStaffId:'director-1',staffDirectoryStatus:'ready',currentDeviceId:'test',
  pairedMode:true,storeLabel:'가상 매장',authenticateEmail:forbidden,authenticateAccount:forbidden,
  prepareSocialActor:forbidden,automaticLoginApi:forbidden,socialApi:forbidden,readEmailStatus:forbidden,
  onMember:forbidden,onStaffField:mode=>{
    f.selected.push(mode);
    if(f.lab)root.render(<StaffFieldWorkspace invoke={f.lab.invoke} prepare={mode==='prepare'} terminal={!!f.terminal}
      localStoreId={props.pairedHubStatus.storeId} refreshStaffDirectory={f.terminal?undefined:props.refreshStaffDirectory}
      onExit={()=>f.render({})}/>);
  },
  onRequestHostExit:()=>{f.exited=true},
  refreshStaffDirectory:async opts=>{
    f.refresh.push(opts?.source||'local');
    if(f.directory)return f.directory(opts);
    if(!f.first&&!f.state&&!props.staffMembers.length) f.render({staffMembers:[owner]});
    return props.staffMembers;
  },
  authenticateStaff:async({staffId,pin,mode})=>{
    f.trace.push([staffId,pin==='628391',mode]);
    if(f.hold)await new Promise(r=>f.release=r);
    if(f.pullFailure) {
      const prior=props.pairedHubStatus;
      f.render({pairedHubStatus:{...prior,logoutPending:true}});
      await new Promise(done=>f.completeLogout=done);
      f.render({pairedHubStatus:prior});
      throw {code:'STORE_PULL_REQUIRED'};
    }
    if(f.fail)throw {code:'PIN_INVALID',message:'private',lockedUntil:new Date(Date.now()+5000).toISOString()};
    const actor=roster.find(row=>row.id===staffId);
    return {...actor,id:f.wrong?'unexpected':staffId,authenticated:true,authGrantId:'synthetic'};
  },
  onAuthenticated:actor=>{f.entered.push(actor.id);return true},
};
f.render=patch=>{Object.assign(props,patch);root.render(<StaffLoginScreen {...props}/>)};
f.start=({platform='windows',first=false,state,device,settings={},field=false})=>{
 if(field)f.lab=staffFieldLab();
 f.first=first; f.state=state;
 f.render({staffMembers:first?[]:roster,pairedHubStatus:{paired:true,platform,nativeAvailable:true,deviceId:'test',
  realmId:'scope',storeId:'s',networkConnected:true,lastActorId:'director-1',...device},...settings});
};
`;
async function bundle(mode) {
  const {outputFiles}=await build({stdin:{contents:fixture,resolveDir:process.cwd(),loader:'jsx'},
    bundle:true,write:false,outdir:'memory',jsx:'automatic',minify:true,
    define:{'import.meta.env':JSON.stringify({MODE:mode,VITE_BC_EDITION:'store'})},
    loader:Object.fromEntries(['.png','.woff','.woff2','.svg','.jpg','.ttf','.webp'].map(x=>[x,'dataurl']))});
  return {js:outputFiles.find(f=>f.path.endsWith('.js')).text,css:outputFiles.find(f=>f.path.endsWith('.css')).text};
}
before(async()=>{
  const { chromium } = await import('playwright');
  local=await bundle('store-local');
  browser=await chromium.launch({headless:true,channel: process.env.BC_TEST_BROWSER || 'msedge',args:['--disable-background-networking']});
});
after(async()=>browser?.close());
const btn=(p,name)=>p.getByRole('button',{name,exact:true});
async function start(t,opts={},width=1024,assets=local){
  const p=await browser.newPage({offline:true,hasTouch:opts.platform==='android',viewport:{width,height:width===1024?600:width<600?800:720},locale:'ko-KR'});
  const errors=[];
  p.setDefaultTimeout(3000);
  p.on('pageerror',e=>errors.push(e.name));
  await p.route('**/*',route=>{errors.push('network');return route.abort()});
  await p.route('https://sim.invalid/assets/site-renewal-20261121/bodyconditioner-blue.png',async route=>route.fulfill({
    contentType:'image/png',body:await readFile('public/assets/site-renewal-20261121/bodyconditioner-blue.png')
  }));
  t.after(async()=>{
    const unexpected=await p.evaluate(()=>f.blocked);
    await p.close();
    assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
  });
  await p.route('https://sim.invalid/',route=>route.fulfill({contentType:'text/html',
    body:'<!doctype html><html lang="ko"><meta charset="utf-8"><body><div id="root"></div></body></html>'}));
  await p.goto('https://sim.invalid/');
  await p.addStyleTag({content:assets.css});await p.addScriptTag({content:assets.js});
  await p.evaluate(o=>f.start(o),opts);
  await p.locator('#root > *').first().waitFor();
  return p;
}
async function screen(p,label){
  await p.evaluate(()=>document.fonts.ready);
  const body=await p.locator('body').innerText();
  assert.doesNotMatch(body.replaceAll("기기 전용 로그인 · 회원가입",""),/이메일|사이트|본사|가입|AI|구독|요금제|간편로그인|개인 차트|개발판|private/);
  assert.equal(await p.evaluate(()=>Math.max(document.documentElement.scrollWidth-innerWidth,...Array.from(document.querySelectorAll('.lan-signin, .store-access'),e=>e.scrollWidth-e.clientWidth))),0);
  if(out)await p.screenshot({path:join(out,label+'.png'),animations:'disabled'});
}
async function setup(p) {
  await p.getByLabel('매장 이름').fill('  테스트 매장  ');
  await p.getByLabel('원장 PIN 6자리',{exact:true}).fill('628391');
  await p.getByLabel('PIN 다시 입력').fill('628392');
  assert.ok(await btn(p,'매장 설정 완료').isDisabled());
  await p.getByLabel('PIN 다시 입력').fill('628391');
}
test('빈 PC 원장 등록과 중복 방지, 직접 선택 전 잠금',async t=>{
  const p=await start(t,{first:true});
  await setup(p);
  await p.getByLabel('매장 이름').fill('테스트\u2028매장');
  assert.ok(await btn(p,'매장 설정 완료').isDisabled());
  await p.getByLabel('매장 이름').fill('  테스트 매장  ');
  await p.getByLabel('원장 ID (선택)').fill('!');
  assert.ok(await btn(p,'매장 설정 완료').isDisabled());
  await p.getByLabel('원장 ID (선택)').fill('first_owner');
  await screen(p,'pc-new');
  await p.evaluate(()=>{f.hold=true});
  await btn(p,'매장 설정 완료').evaluate(b=>{b.click();b.click()});
  await p.waitForFunction(()=>!!f.release);
  assert.equal(await p.evaluate(()=>f.ownerId),'first_owner');
  assert.ok(await btn(p,'프로그램 종료').isDisabled());
  await p.evaluate(()=>{f.hold=false;f.release()});
  await p.getByRole('combobox').waitFor();
  await p.getByText(/테스트 매장 · 직원을 선택/).waitFor();
  assert.deepEqual(await p.evaluate(()=>[f.correct,f.trace,f.entered]),[true,['status','create','status'],[]]);
  assert.equal(await p.getByRole('combobox').inputValue(),'');
  assert.ok(await p.getByLabel('내 PIN 6자리').isDisabled());
});
test('등록 결과 유실 후 상태 확인만, 자동 재발급 없음',async t=>{
  const p=await start(t,{first:true}); await setup(p);
  await p.evaluate(()=>{f.lost=true});
  await btn(p,'매장 설정 완료').click();
  await btn(p,'등록 상태 확인').click();
  await p.getByRole('combobox').waitFor();
  await p.getByText(/테스트 매장 · 직원을 선택/).waitFor();
  assert.deepEqual(await p.evaluate(()=>f.trace),['status','create','status']);
  await screen(p,'pc-rechecked');
});
test('기존 PC, 직원 범위와 PIN·직원 변경 및 명시 로그인',async t=>{
  const p=await start(t);
  const select=p.getByRole('combobox'),pin=p.getByLabel('내 PIN 6자리');
  await select.waitFor();await screen(p,'pc-existing');
  assert.equal(await select.locator('option').count(),3);
  assert.equal(await select.inputValue(),'');
  await select.selectOption('director-1');await pin.fill('123456');
  await select.selectOption('sim-b');assert.equal(await pin.inputValue(),'');
  await pin.fill('628391');assert.deepEqual(await p.evaluate(()=>f.entered),[]);
  await pin.press('Enter');await p.waitForFunction(()=>f.entered.length===1);
  assert.deepEqual(await p.evaluate(()=>[f.trace,f.entered]),[['status',['sim-b',true,'online']],['sim-b']]);
});

test('등록 상태 오류, 복구 대기, 기존 직원 충돌로 최초 생성 차단',async t=>{
  const p=await start(t,{state:{ok:true,available:true,configured:false,requiredRole:'director'}});
  await btn(p,'등록 상태 확인').waitFor();
  await p.evaluate(()=>{f.state={requiredRole:'hq',ok:true,available:true,configured:false};f.render({staffMembers:[]})});
  await btn(p,'등록 상태 확인').click();
  await p.waitForFunction(()=>f.trace.length===2);
  await p.evaluate(()=>{f.state={requiredRole:'director',ok:true,recoveryPending:true}});
  await btn(p,'등록 상태 확인').click();
  await p.getByText(/자료 복구를 준비/).waitFor();
  assert.equal(await p.locator('input,select').count(),0);
  assert.deepEqual(await p.evaluate(()=>f.trace),['status','status','status']);
});

const toggleStaff=p=>p.getByRole('button',{name:/^직원 선택/});
const staffList=p=>p.getByRole('group',{name:'직원 명단'});
async function tapStaff(p,name) {
  assert.equal(await p.locator('.lan-signin select, dialog, [role=dialog], [popover]').count(),0);
  await toggleStaff(p).tap();
  await staffList(p).getByRole('button',{name}).tap();
  assert.equal(await toggleStaff(p).getAttribute('aria-expanded'),'false');
  assert.match(await toggleStaff(p).innerText(),name);
}

test('등록된 휴대폰은 명단을 바로 열고 저장된 PIN이 있어도 PC에서 확인한다',async t=>{
  const p=await start(t,{platform:'android',device:{networkConnected:false,actorId:'director-1'}},360);
  await screen(p,'android-360');
  assert.ok(await btn(p,'기기 전용 로그인 · 회원가입').isVisible());
  assert.match(await toggleStaff(p).innerText(),/본인을 선택하세요/);
  await p.locator('summary').filter({hasText:'외부·오프라인 담당 차트'}).click();
  await btn(p,'보관한 담당 차트 열기').click();await btn(p,'PC에서 담당 차트 받기').click();
  await tapStaff(p,/가상 직원/);await p.getByLabel('내 PIN 6자리').fill('628391');
  await screen(p,'android-360-pin');
  assert.ok(await btn(p,'기기 전용 로그인 · 회원가입').isDisabled());
  assert.ok(await btn(p,'보관한 담당 차트 열기').isDisabled());
  await btn(p,'업무 시작').click();
  await p.waitForFunction(()=>f.entered.length===1);
  assert.deepEqual(await p.evaluate(()=>[f.trace,f.selected,f.refresh,f.entered]),[[['sim-b',true,'online']],['local','prepare'],['local'],['sim-b']]);
});

test('첫 동기화 실패로 중간 로그아웃 화면이 열려도 다시 로그인할 이유가 남는다',async t=>{
  const p=await start(t,{platform:'android'},360);
  await p.evaluate(()=>{f.pullFailure=true;});
  await tapStaff(p,/가상 직원/);
  await p.getByLabel('내 PIN 6자리').fill('628391');
  await btn(p,'업무 시작').click();
  await p.getByText(/이전 직원의 로그아웃/).waitFor();
  await p.evaluate(()=>f.completeLogout());
  await p.getByText(/PC 자료 수신을 확인하지 못했습니다/).waitFor();
  assert.equal(await p.getByLabel('내 PIN 6자리').inputValue(),'');
  assert.deepEqual(await p.evaluate(()=>f.entered),[]);
});
test('등록 태블릿, PIN 재확인은 PC로만 요청하고 다른 직원 결과는 거절',async t=>{
  const p=await start(t,{platform:'android'},1280);
  await screen(p,'android-1280');
  await tapStaff(p,/가상 직원/);
  assert.deepEqual(await p.evaluate(()=>f.refresh),['local','hub']);
  await p.evaluate(()=>{f.wrong=true});
  await p.getByLabel('내 PIN 6자리').fill('628391');
  await btn(p,'업무 시작').click();await p.getByRole('alert').waitFor();
  assert.deepEqual(await p.evaluate(()=>[f.trace,f.entered]),[[['sim-b',true,'online']],[]]);
});

test('Android 태블릿의 직원 명단은 같은 화면에서 키보드로 선택하고 닫을 수 있다',async t=>{
  const p=await start(t,{platform:'android',settings:{onStaffField:null}},1280);
  const toggle=toggleStaff(p), list=staffList(p), pin=p.getByLabel('내 PIN 6자리');
  const windows=[];
  p.on('popup',()=>windows.push('popup'));
  assert.equal(await p.locator('select').count(),0);
  assert.ok(await pin.isDisabled());
  const closedY=(await pin.boundingBox()).y;
  await toggle.focus();
  await p.keyboard.press('Enter');
  await list.waitFor();
  assert.equal(await list.locator('[aria-pressed=true]').count(),0);
  assert.equal(await list.getByText(/다른 매장|퇴사자|관리자/).count(),0);
  assert.ok((await pin.boundingBox()).y>closedY);
  assert.equal(await list.evaluate(el=>getComputedStyle(el).position),'static');
  await p.keyboard.press('ArrowDown');
  assert.ok(await list.getByRole('button').first().evaluate(el=>el===document.activeElement));
  await p.keyboard.press('End');
  assert.ok(await list.getByRole('button').last().evaluate(el=>el===document.activeElement));
  await p.keyboard.press('ArrowUp');
  assert.ok(await list.getByRole('button').nth(1).evaluate(el=>el===document.activeElement));
  await screen(p,'tablet-inline-1280');
  await p.keyboard.press('Escape');
  assert.ok(await toggle.evaluate(el=>el===document.activeElement));
  assert.ok(await pin.isDisabled());
  await p.keyboard.press('Space');
  await p.keyboard.press('Home');
  const name=await list.getByRole('button').first().innerText();
  await p.keyboard.press('Enter');
  assert.equal(await toggle.innerText(),name);
  assert.ok(await toggle.evaluate(el=>el===document.activeElement));
  await p.keyboard.press('Tab');
  assert.ok(await pin.evaluate(el=>el===document.activeElement));
  await pin.fill('628391');
  await toggle.tap();
  assert.equal(await list.locator('[aria-pressed=true]').count(),1);
  await list.getByRole('button',{name:/가상 원장/}).tap();
  assert.equal(await pin.inputValue(),'');
  assert.ok(await btn(p,'업무 시작').isDisabled());
  assert.deepEqual(await p.evaluate(()=>[f.trace,f.entered]),[[],[]]);
  assert.deepEqual(windows,[]);
});

test('Android 작은 폭에서 반복 터치·명단 교체 후 PIN과 늦은 결과를 다른 직원에게 넘기지 않음',async t=>{
  const p=await start(t,{platform:'android',settings:{onStaffField:null}},360);
  const toggle=toggleStaff(p), pin=p.getByLabel('내 PIN 6자리');
  await p.evaluate(()=>f.render({staffMembers:[...f.roster,...Array.from({length:18},(_,i)=>({
    ...f.roster[1],id:'extra-'+i,name:'가상긴이름'.repeat(i===0 ? 14 : 6)+i
  }))]}));
  await toggle.tap();
  const list=staffList(p);
  assert.ok(await list.evaluate(el=>el.scrollHeight>el.clientHeight && el.scrollWidth<=el.clientWidth));
  assert.ok(await list.getByRole('button').evaluateAll(rows=>rows.every(row=>
    row.getBoundingClientRect().height>=48 && row.clientHeight>=row.scrollHeight)));
  await screen(p,'phone-inline-360');
  await list.getByRole('button',{name:/가상긴이름/}).first().tap();
  assert.ok(await toggle.evaluate(b=>b.clientHeight>=b.scrollHeight && b.clientWidth>=b.scrollWidth));
  await tapStaff(p,/가상 직원/);
  for (let i=0;i<3;i++) {
    await tapStaff(p,/가상 원장/);
    await tapStaff(p,/가상 직원/);
  }
  await pin.fill('628391');
  await p.evaluate(()=>f.render({staffMembers:[f.roster[0]]}));
  await p.waitForFunction(()=>document.querySelector('input[type=password]').disabled);
  assert.equal(await pin.inputValue(),'');
  assert.match(await toggle.innerText(),/본인을 선택하세요/);
  await tapStaff(p,/가상 원장/);
  await p.evaluate(()=>{f.hold=true});
  await pin.fill('628391');
  await btn(p,'업무 시작').tap();
  await p.waitForFunction(()=>!!f.release);
  assert.ok(await toggle.isDisabled());
  await p.evaluate(()=>f.render({staffMembers:[f.roster[1]]}));
  await p.getByText('본인을 선택하세요').waitFor();
  await p.evaluate(()=>f.release());
  await btn(p,'업무 시작').waitFor();
  assert.deepEqual(await p.evaluate(()=>[f.trace,f.entered]),[[['director-1',true,'online']],[]]);
});

test('미등록·권한 확인·고객 모드·등록 해제·로그아웃 중 모두 차단',async t=>{
  const p=await start(t,{platform:'android',device:{paired:false}},360);
  for(const device of [{paired:false},{identityRecoveryInProgress:true},{unpairConfirmationPending:true},
    {networkCleanupPending:true},{customerOnly:true},{customerHandoffActive:true},{revoked:true},{logoutPending:true}]){
    await p.evaluate(device=>f.start({platform:'android',device}),device);
    await p.getByRole('status').waitFor();
    assert.equal(await p.locator('input,select,button').count(),0);
  }
  assert.deepEqual(await p.evaluate(()=>[f.trace,f.entered,f.selected,f.refresh]),[[],[],[],[]]);
});

test('본인 PIN 오류와 제한시간에는 재전송·진입 차단, 비공개 오류 비표시',async t=>{
  const p=await start(t);
  await p.evaluate(()=>{f.fail=true});
  await p.getByRole('combobox').selectOption('sim-b');
  const field=p.getByLabel('내 PIN 6자리');
  await field.fill('111111');await field.press('Enter');
  await p.getByText(/PIN 입력이 잠겼습니다/).waitFor();
  assert.ok(await field.isDisabled());assert.equal(await field.inputValue(),'');
  assert.ok(await btn(p,'업무 시작').isDisabled());
  await screen(p,'pc-locked');
  assert.deepEqual(await p.evaluate(()=>f.entered),[]);
});

test('처리 중 중복 차단, 매장 변경 뒤 도착한 성공 결과 폐기',async t=>{
  const p=await start(t);
  await p.evaluate(()=>{f.hold=true});
  await p.getByRole('combobox').selectOption('sim-b');
  await p.getByLabel('내 PIN 6자리').fill('628391');
  await btn(p,'업무 시작').evaluate(b=>{b.click();b.click()});
  await p.waitForFunction(()=>!!f.release);
  assert.ok(await p.getByRole('combobox').isDisabled());
  assert.ok(await btn(p,'프로그램 종료').isDisabled());
  await p.evaluate(()=>f.start({device:{storeId:'s2'}}));
  await p.waitForFunction(()=>f.trace.length===3);
  await p.evaluate(async()=>{f.release();await new Promise(r=>requestAnimationFrame(r))});
  assert.deepEqual(await p.evaluate(()=>[f.trace,f.entered]),[['status',['sim-b',true,'online'],'status'],[]]);
  assert.equal(await p.getByRole('combobox').inputValue(),'');
});

test('같은 직원의 권한이 바뀌면 이전 PIN과 늦은 인증 결과를 사용하지 않음',async t=>{
  const p=await start(t);
  await p.getByRole('combobox').selectOption('sim-b');
  const pin=p.getByLabel('내 PIN 6자리');
  await pin.fill('628391');
  await p.evaluate(()=>{f.hold=true;f.render({staffMembers:[{...f.roster[1],authVersion:2}]})});
  await p.waitForFunction(()=>document.querySelector('input[type=password]').value==='');
  await pin.fill('628391');await btn(p,'업무 시작').click();
  await p.waitForFunction(()=>!!f.release);
  await p.evaluate(()=>f.render({staffMembers:[{...f.roster[1],authVersion:3}]}));
  await p.waitForFunction(()=>document.querySelector('input[type=password]').value==='');
  await p.evaluate(()=>f.release());
  await btn(p,'업무 시작').waitFor();
  assert.ok(await btn(p,'업무 시작').isDisabled());
  assert.deepEqual(await p.evaluate(()=>f.entered),[]);
});

test('기존 Android 개발판은 개인 회원 및 기존 PIN 경로 유지',async t=>{
  const p=await start(t,{platform:'android'},360,await bundle('store-development'));
  assert.ok(await p.getByRole('button',{name:/회원 로그인/}).isVisible());
  await btn(p,'PC 연동 로그인').click();
  await btn(p,'간편·이메일 로그인').waitFor();
  await p.waitForFunction(()=>f.privateRead);
  assert.ok(await p.locator('.staff-pin-field input').isDisabled());
  assert.deepEqual(await p.evaluate(()=>f.entered),[]);
});

async function fieldTools(p){
  await p.getByText('외부·오프라인 담당 차트',{exact:true}).click();
}
const fieldDevice={platform:'android',field:true,device:{storeId:'store',realmId:'qa-field',deviceId:'lab'}};
const fieldPin=p=>p.getByLabel('직원 PIN',{exact:true});
async function mockDirectory(p){
  await p.evaluate(()=>{
    const a={id:'qa-s1',displayName:'가상 직원',role:'therapist',storeId:'store',employmentState:'active'};
    f.directory=async opts=>{
      if(!opts?.throwOnError)return f.roster;
      if(opts.source!=='hub')throw Error('wrong directory');
      return [a,{...a,id:'other',displayName:'다른 직원'},...f.roster,
        {...a,id:'left',employmentState:'departed'},{...a,id:'del',deletedAt:'2026-01-01'},
        {...a,id:'hq',role:'hq'}];
    };
    const original=f.lab.invoke;
    f.opens=[];
    f.lab.invoke=(cmd,args)=>{
      if(args.input.action==='open')f.opens.push([args.input.staffId,args.input.local]);
      return original(cmd,args);
    };
  });
}

test('매장에서 준비 · 직원 ID 선택 후 PIN 1회로 담당 차트, 같은 보관함 이름으로 오프라인 열기',async t=>{
  const p=await start(t,fieldDevice,360);
  await mockDirectory(p);
  assert.match(await p.locator('body').innerText(),/고객·설문·장부/);
  await fieldTools(p);await btn(p,'PC에서 담당 차트 받기').tap();
  await toggleStaff(p).tap();
  assert.equal(await staffList(p).getByRole('button').count(),2);
  assert.equal(await p.locator('select,dialog,[role=dialog]').count(),0);
  assert.ok(await fieldPin(p).isDisabled());
  assert.match(await p.locator('.sf-help').innerText(),/담당 차트와 내 초안만 최대 8시간/);
  assert.match(await p.locator('.sf-caption').innerText(),/화면 잠금/);
  assert.ok(await p.locator('.sf-shell').evaluate(el=>el.scrollWidth<=el.clientWidth));
  await screen(p,'field-prepare-360');
  await staffList(p).getByRole('button',{name:/다른 직원/}).tap();
  await fieldPin(p).fill('112233');
  await tapStaff(p,/가상 직원/);
  assert.equal(await fieldPin(p).inputValue(),'');
  await fieldPin(p).fill('203040');
  await p.locator('.sf-submit').tap();
  await p.getByText('가상 담당 고객',{exact:true}).waitFor();
  assert.deepEqual(await p.evaluate(()=>[f.opens,f.lab.written,f.entered,f.trace]),[[['qa-s1',false]],1,[],[]]);
  await btn(p,'로그인 화면으로').click();
  await fieldTools(p);await btn(p,'보관한 담당 차트 열기').tap();
  assert.equal(await toggleStaff(p).count(),0);
  await p.getByLabel('직원 ID 또는 이름').fill('가상 직원');
  await fieldPin(p).fill('203040');
  await fieldPin(p).press('Enter');
  await p.getByText('가상 담당 고객',{exact:true}).waitFor();
  assert.deepEqual(await p.evaluate(()=>[f.opens,f.refresh,f.lab.online]),[[['qa-s1',false],['가상 직원',true]],['local','hub','hub','local','hub'],false]);
});

test('매장에서 준비 · 수동 전환과 늦은 명단, 다시 선택과 복귀, 키보드 입력',async t=>{
  const p=await start(t,fieldDevice,1280);
  await mockDirectory(p);
  await p.evaluate(()=>{
    const original=f.directory;
    f.directory=opts=>new Promise(resolve=>{f.release=()=>{f.directory=original;resolve(original(opts))}});
  });
  await fieldTools(p);await btn(p,'PC에서 담당 차트 받기').click();
  await btn(p,'직원 ID 또는 이름 직접 입력').click();
  await p.getByLabel('직원 ID 또는 이름').fill('qa-s1');
  await fieldPin(p).fill('203040');
  await p.evaluate(()=>f.release());
  assert.equal(await fieldPin(p).inputValue(),'203040');
  await btn(p,'직원 명단 다시 보기').click();
  await toggleStaff(p).press('Enter');
  await toggleStaff(p).press('ArrowDown');
  await screen(p,'field-prepare-1280');
  await p.keyboard.press('Enter');
  assert.equal(await fieldPin(p).inputValue(),'');
  await fieldPin(p).fill('203040');
  await btn(p,'기기에서 열기').click();
  assert.equal(await fieldPin(p).inputValue(),'');
  assert.equal(await p.getByLabel('직원 ID 또는 이름').inputValue(),'');
  await btn(p,'로그인 화면으로').click();
  assert.ok(await btn(p,'업무 시작').isVisible());
  assert.match(await toggleStaff(p).innerText(),/본인을 선택하세요/);
  assert.deepEqual(await p.evaluate(()=>[f.opens,f.trace]),[[],[]]);
});

test('매장에서 준비 · 조회 오류 시 직접 입력 유지, 다른 직원의 명단 응답은 열지 않음',async t=>{
  const p=await start(t,fieldDevice,360);
  await mockDirectory(p);
  await p.evaluate(()=>{const orig=f.directory; f.directory=()=>{f.directory=orig;throw Error('private')}});
  await p.evaluate(()=>{
    const original=f.lab.invoke;
    f.lab.invoke=(cmd,args)=>original(cmd,args.input.action==='open'?{input:{...args.input,staffId:'qa-s1'}}:args);
  });
  await fieldTools(p);await btn(p,'PC에서 담당 차트 받기').click();
  await p.getByText(/명단을 불러오지 못했습니다/).waitFor();
  await p.getByLabel('직원 ID 또는 이름').fill('qa-s1');
  await fieldPin(p).fill('203040');
  await btn(p,'직원 명단 다시 보기').click();
  await tapStaff(p,/다른 직원/);
  await fieldPin(p).fill('203040');
  await p.locator('.sf-submit').click();
  await p.getByRole('alert').filter({hasText:/직원 권한/}).waitFor();
  assert.equal(await p.getByText('가상 담당 고객',{exact:true}).count(),0);
  await p.waitForFunction(()=>f.lab.owner===null);
});

test('등록 기기에서 기존 직원 ID·PIN으로 준비한 뒤 오프라인 재진입, 화면 이탈 잠금',async t=>{
  const p=await start(t,{platform:'android',field:true,device:{storeId:'store',realmId:'qa-field',deviceId:'lab'}},360);
  async function signIn(){
    await p.getByLabel('직원 ID 또는 이름').fill('qa-s1');
    await p.getByLabel('직원 PIN',{exact:true}).fill('203040');
    await p.locator('.sf-submit').click();
    await p.getByText('가상 담당 고객',{exact:true}).waitFor();
  }
  await fieldTools(p);await btn(p,'PC에서 담당 차트 받기').click();await signIn();
  const before=await p.evaluate(()=>f.lab.calls);
  assert.ok(before>0);
  await btn(p,'로그인 화면으로').click();
  await p.evaluate(()=>f.render({pairedHubStatus:{platform:'android',paired:true,nativeAvailable:true,storeId:'store',realmId:'qa-field',deviceId:'lab',networkConnected:false}}));
  await fieldTools(p);await btn(p,'보관한 담당 차트 열기').click();await signIn();
  assert.deepEqual(await p.evaluate(()=>[f.lab.calls,f.lab.online,f.trace]),[before,false,[]]);
  await p.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
  await p.getByLabel('직원 ID 또는 이름').waitFor();
  assert.equal(await p.getByLabel('직원 PIN',{exact:true}).inputValue(),'');
  assert.equal(await p.getByText('가상 담당 고객',{exact:true}).count(),0);
});

