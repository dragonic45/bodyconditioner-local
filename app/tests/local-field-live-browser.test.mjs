import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const output = process.env.LOCAL_FIELD_LIVE_PROOF;
const fixture = `
import {createRoot} from 'react-dom/client';
import StaffFieldWorkspace from './src/StaffFieldWorkspace.jsx';
import {staffFieldLab} from './tests/helpers/staff-field-lab.mjs';
import '@fontsource/noto-sans-kr/400.css';
import '@fontsource/noto-sans-kr/600.css';
import '@fontsource/noto-sans-kr/700.css';
import './src/styles.css';
import './src/foldable.css';
import './src/staffFieldEntry.css';
const root = createRoot(document.getElementById('root'));
const lab = window.lab = staffFieldLab();
lab.sent = [];
lab.exits = 0;
const invoke = lab.invoke;
lab.invoke = async (cmd, payload) => {
  if (payload.input.action==='roster') {
    lab.actions.push('roster');
    return {staffMembers:window.fixtureRoster || []};
  }
  const result = await invoke(cmd, payload);
  const {action,request}=payload.input;
  if(action==='exchange' && request.scope==='assigned-preview-v1') {
    lab.sent.push({customer:request.customerId, records:request.records.map(r=>r.blocks.map(b=>b.text).join(''))});
  }
  return result;
};
function exit() {
  lab.exits++;
  root.render(<main>가상 고객 대기 화면</main>);
}
root.render(<StaffFieldWorkspace terminal prepare volatileOnly localStoreId="store" invoke={lab.invoke} onExit={exit}/>);
`;

let browser, files;
before(async () => {
  const bundle = await build({
    stdin:{contents:fixture,resolveDir:process.cwd(),loader:'jsx'},
    jsx:'automatic',bundle:true,write:false,minify:true,outdir:'memory',
    define:{'import.meta.env':JSON.stringify({MODE:'store-local',VITE_BC_EDITION:'store'})},
    loader:Object.fromEntries(['.png','.svg','.webp','.jpg','.woff','.woff2','.ttf','.jpeg'].map(ext=>[ext,'dataurl'])),
  });
  files = bundle.outputFiles;
  browser = await chromium.launch({channel:process.env.BC_TEST_BROWSER || 'msedge',headless:true,args:['--disable-background-networking']});
});
after(async () => browser?.close());

const button = (p,name) => p.getByRole('button',{name,exact:true});
const customer = p => p.getByRole('button',{name:/가상 담당 고객/});
const staff = p => p.getByLabel('직원 ID 또는 이름',{exact:true});
const pin = p => p.getByLabel('직원 PIN',{exact:true});
const enter = p => button(p,'담당 차트 열기');
const editor = p => p.getByRole('textbox',{name:'글 차트 본문 입력'});
const count = p => p.evaluate(()=>lab.previews);

async function mount(t, width = 360, roster = []) {
  const p = await browser.newPage({offline:true,hasTouch:true,viewport:{width,height:800},locale:'ko-KR'});
  const errors = [];
  p.setDefaultTimeout(5000);
  p.on('pageerror',e=>errors.push(e.name));
  t.after(async()=>{ await p.close(); assert.deepEqual(errors,[]); });
  await p.route('**/*',route=>{
    if(route.request().url()==='https://sim.invalid/') return route.fulfill({contentType:'text/html;charset=utf-8',
      body:'<!doctype html><html lang="ko"><meta name="viewport" content="width=device-width,initial-scale=1"><body><div id="root"></div></body></html>'});
    errors.push('unexpected network');
    return route.abort();
  });
  await p.goto('https://sim.invalid/');
  await p.clock.install();
  await p.evaluate(rows=>{window.fixtureRoster=rows;},roster);
  await p.addStyleTag({content:files.find(f=>f.path.endsWith('.css')).text});
  await p.addScriptTag({content:files.find(f=>f.path.endsWith('.js')).text});
  await enter(p).waitFor();
  return p;
}

async function snapshot(p,label) {
  await p.evaluate(()=>document.fonts.ready);
  const overflow = await p.evaluate(()=>Math.max(document.documentElement.scrollWidth-innerWidth,
    ...Array.from(document.querySelectorAll('.sf-card, .assigned-charts, .oc-tools'),el=>el.scrollWidth-el.clientWidth)));
  if(output) await p.screenshot({path:join(output,label+'.png'),animations:'disabled',fullPage:true});
  assert.ok(overflow<=1,label+' horizontal overflow '+overflow);
}

async function signIn(p,name='가상 직원') {
  await staff(p).fill(name);
  await pin(p).fill('203040');
  await enter(p).tap();
}
async function newChart(p) {
  await signIn(p);
  await customer(p).tap();
  await button(p,'새 차트').tap();
  await editor(p).waitFor();
}
async function typeNote(p,text) {
  await editor(p).tap();
  await p.keyboard.press('End');
  await p.keyboard.insertText(text);
  await p.waitForFunction(s=>document.querySelector('.tl-editor')?.textContent.includes(s),text);
}

test('태블릿에서 등록 직원을 고르면 본인 PIN으로만 담당 차트를 연다',async t=>{
  const defaults = {role:'therapist', storeId:'store',employmentState:'active'};
  const p = await mount(t,360,[
    {...defaults,id:'qa-s1',name:'가상 직원'},
    {...defaults,id:'qa-s2',name:'다른 직원'},
    {...defaults,id:'qa-retired',name:'미사용',employmentState:'inactive'},
    {...defaults,id:'qa-other',name:'다른 매장',storeId:'another'}
  ]);
  const trigger=p.getByRole('button',{name:/직원 선택/});
  await trigger.waitFor();
  assert.equal(await staff(p).count(),0);
  assert.ok(await pin(p).isDisabled());
  await trigger.tap();
  const choices=p.getByRole('group',{name:'직원 명단'}).getByRole('button');
  assert.equal(await choices.count(),2);
  await choices.filter({hasText:'다른 직원'}).tap();
  await pin(p).fill('203040');
  await trigger.tap();
  await choices.filter({hasText:'가상 직원'}).tap();
  assert.equal(await pin(p).inputValue(),'');
  assert.ok(await enter(p).isDisabled());
  await pin(p).fill('203040');
  await enter(p).tap();
  await customer(p).waitFor();
  assert.equal(await p.evaluate(()=>lab.actions.filter(a=>a==='open').length),1);
  await button(p,'설문·장부로').tap();
  await p.getByText('가상 고객 대기 화면').waitFor();
  assert.equal(await p.getByText(/가상 직원|다른 직원/).count(),0);
});

test('단말 직원 PIN은 6자리만 허용하고 오입력은 차트 진입 없이 다시 확인한다',async t=>{
  const p = await mount(t,320);
  await snapshot(p,'login-320');
  assert.match(await p.locator('.sf-caption').innerText(),/PC 저장/);
  await staff(p).fill('qa-s1');
  await pin(p).fill('1x2!3');
  assert.equal(await pin(p).inputValue(),'123');
  assert.ok(await enter(p).isDisabled());
  assert.deepEqual(await p.evaluate(()=>lab.actions),['roster']);
  await pin(p).fill('111111');
  await enter(p).tap();
  await p.getByRole('alert').waitFor();
  assert.match(await p.getByRole('alert').innerText(),/6자리 PIN/);
  assert.equal(await pin(p).inputValue(),'');
  assert.equal(await customer(p).count(),0);
  assert.equal(await p.evaluate(()=>lab.calls),0);
  await signIn(p,'qa-s1');
  await customer(p).waitFor();
  assert.equal(await p.evaluate(()=>lab.actions.filter(a=>a==='open').length),2);
  await snapshot(p,'list-320');
});

test('담당 조회 권한이 거절되면 이름·초안 없이 로그인으로 복귀한다',async t=>{
  const p = await mount(t);
  await p.evaluate(()=>{lab.deny=true});
  await signIn(p);
  await p.getByRole('alert').waitFor();
  assert.match(await p.getByRole('alert').innerText(),/직원 권한/);
  await p.waitForFunction(()=>lab.owner===null && lab.actions.includes('close'));
  assert.equal(await pin(p).inputValue(),'');
  assert.doesNotMatch(await p.locator('body').innerText(),/가상 담당 고객|ASSIGNED_CHART_DENIED/);
  assert.equal(await count(p),0);
  await snapshot(p,'denied-360');
});

test('태블릿 글은 현재 편집본만 자동 미리보기, 끄면 갱신 정지, 미저장 이탈은 직접 확인',async t=>{
  const p = await mount(t);
  await newChart(p);
  assert.equal(await count(p),0);
  assert.equal(await button(p,'초안 보관').count(),0);
  assert.match(await p.locator('.ac-hint').innerText(),/PC에 저장/);
  await typeNote(p,'첫줄');
  const off = button(p,'PC 동시 보기 끄기');
  await off.waitFor();
  assert.equal(await off.getAttribute('aria-pressed'),'true');
  await p.clock.runFor(5500);
  await p.waitForFunction(()=>lab.previews>=1);
  assert.deepEqual(await p.evaluate(()=>lab.sent.at(-1)),{customer:'a',records:['첫줄']});
  await typeNote(p,'수정');
  await p.clock.runFor(5500);
  await p.waitForFunction(()=>lab.sent.at(-1)?.records[0]==='첫줄수정');
  await button(p,'PC에 저장').waitFor();
  assert.ok(await button(p,'PC에 저장').isEnabled());
  await p.getByText(/아직 PC에 저장하지 않았습니다/).waitFor();
  await snapshot(p,'preview-360');
  await off.tap();
  const on = button(p,'PC 동시 보기 켜기');
  await on.waitFor();
  assert.equal(await on.getAttribute('aria-pressed'),'false');
  const sent = await count(p);
  assert.ok(sent>=2);
  await typeNote(p,'개인편집');
  await p.clock.runFor(11000);
  assert.equal(await count(p),sent);
  assert.ok(await on.isVisible());
  assert.equal(await p.evaluate(()=>lab.actions.includes('transfer')),false);
  console.log('preview before/after stop:',sent,await count(p));
  const exit=button(p,'설문·장부로');
  const dialog=p.getByRole('alertdialog',{name:'PC에 저장하지 않은 초안이 있습니다'});
  await exit.tap();
  await dialog.waitFor();
  assert.equal(await p.evaluate(()=>lab.exits),0);
  assert.equal(await button(p,'계속 작성').evaluate(el=>el===document.activeElement),true);
  await snapshot(p,'unsaved-360');
  await button(p,'계속 작성').tap();
  await dialog.waitFor({state:'hidden'});
  assert.equal(await editor(p).textContent(),'첫줄수정개인편집');
  await exit.tap();
  await button(p,'저장하지 않고 나가기').tap();
  await p.getByText('가상 고객 대기 화면').waitFor();
  await p.waitForFunction(()=>lab.owner===null);
  assert.equal(await editor(p).count(),0);
  assert.equal(await p.evaluate(()=>lab.exits),1);
  assert.equal(await p.evaluate(()=>lab.actions.includes('transfer')),false);
  assert.equal(await count(p),sent);
});

test('PC가 미리보기 도중 담당 권한을 거절하면 편집 화면과 전송이 닫힌다',async t=>{
  const p = await mount(t,800);
  await newChart(p);
  await p.evaluate(()=>{lab.deny=true});
  await typeNote(p,'가상검사');
  await p.clock.runFor(5500);
  await p.getByRole('alert').waitFor();
  assert.match(await p.getByRole('alert').innerText(),/직원 권한/);
  assert.doesNotMatch(await p.locator('body').innerText(),/가상검사|가상 담당 고객/);
  assert.equal(await editor(p).count(),0);
  const attempts=await p.evaluate(()=>lab.calls);
  assert.ok(attempts>=2);
  await p.clock.runFor(11000);
  assert.equal(await p.evaluate(()=>lab.calls),attempts);
  assert.equal(await count(p),0);
});
