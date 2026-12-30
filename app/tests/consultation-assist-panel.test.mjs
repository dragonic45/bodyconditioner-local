import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const output = process.env.BC_ASSIST_PANEL_PROOF;
const line = {
  id: 11, startMs: 4200, endMs: 7600, speaker: 'other', final: true,
  needsReview: false, confirmed: true, text: '오른쪽 어깨가 불편해요.',
};
const fixture = `
import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import '@fontsource/noto-sans-kr/400.css';
import '@fontsource/noto-sans-kr/600.css';
import './src/styles.css';
import Panel from './src/charting/ConsultationAssistPanel.jsx';
const root = createRoot(document.getElementById('root'));
window.calls = [];
const props = {recordingId:'sample-A', active:true, onDraft:async payload => {
  window.calls.push(payload);
  if (window.mode === 'wait') return new Promise(resolve=>{window.finish=resolve});
  if (window.mode === 'throw') throw new Error('DO_NOT_ECHO');
  return window.mode !== 'fail';
}};
window.show = changes => flushSync(()=>root.render(<Panel {...Object.assign(props,changes)} />));
`;

let browser, files;
before(async () => {
  const bundle = await build({
    stdin: {contents:fixture, resolveDir:process.cwd(), loader:'jsx'}, jsx:'automatic',
    bundle:true, write:false, outdir:'memory', minify:true,
    loader:{'.woff2':'dataurl','.woff':'dataurl','.png':'dataurl','.svg':'dataurl','.webp':'dataurl'},
  });
  files = bundle.outputFiles;
  browser = await chromium.launch({channel:process.env.BC_TEST_BROWSER || 'msedge', headless:true,
    args:['--disable-background-networking']});
});
after(async () => browser?.close());

const show = (page, props) => page.evaluate(changes => window.show(changes), props);
const calls = page => page.evaluate(() => window.calls);
const section = (page, name) => page.getByRole('button',{name:new RegExp('^'+name)});
const add = page => page.getByRole('button',{name:/차팅 초안에 추가/});
const check = page => page.getByRole('checkbox').first();
const answer = page => page.getByLabel('직접 확인한 답변').first();
async function mount(t, rows = [line], width = 360) {
  const p = await browser.newPage({offline:true, locale:'ko-KR',viewport:{width,height:620}});
  const errors = [];
  p.setDefaultTimeout(3500);
  p.on('pageerror',e=>errors.push(e.name));
  await p.route('**/*',route=>{errors.push('network');return route.abort()});
  t.after(async () => { await p.close(); assert.deepEqual(errors,[]); });
  await p.setContent('<!doctype html><html lang="ko"><body><div style="height:100vh" id="root"></div></body></html>');
  for (const file of files) {
    if (file.path.endsWith('.css')) await p.addStyleTag({content:file.text});
    if (file.path.endsWith('.js')) await p.addScriptTag({content:file.text});
  }
  await show(p,{rows});
  await p.evaluate(()=>document.fonts.ready);
  return p;
}

test('확정·화자·원문 확인을 모두 거친 발언만 시간과 함께 표시하고 검토 대기를 구분한다', async t=>{
  const invalid = [{final:false},{confirmed:false},{speaker:'staff'},{speaker:'unknown'},{needsReview:true}];
  const p = await mount(t, [...invalid.map((patch,i)=>({...line,id:i,text:'제외 대상 '+i,...patch})),
    {...line,text:'  가상 응답입니다.  ',needsReview:true,edited:true}]);
  assert.match(await p.locator('header').innerText(),/확인 대기 3건/);
  await section(p,'고객 발언').click();
  assert.equal(await p.getByRole('checkbox').count(),1);
  assert.doesNotMatch(await p.locator('body').textContent(),/제외 대상/);
  assert.match(await p.locator('body').innerText(),/0:04 – 0:07/);
  assert.equal(await add(p).isDisabled(),true);
  await check(p).check();
  await add(p).click();
  assert.deepEqual(await calls(p),[{recordingId:'sample-A',entries:[{kind:'quote',text:'  가상 응답입니다.  ',sourceIds:[11]}]}]);
  assert.equal(await check(p).isDisabled(),true);
});

test('질문은 제외하고 직접 쓴 답변·관리 방향·원문을 확인한다. 수정 시 재확인하고 연속 클릭과 재추가를 막는다',async t=>{
  const p = await mount(t);
  assert.equal(await check(p).isDisabled(),true);
  await answer(p).fill('가상 직접 답변');
  await check(p).check();
  await p.getByRole('textbox',{name:'질문',exact:true}).first().fill('편집한 질문?');
  assert.equal(await check(p).isChecked(),false);
  await check(p).check();
  await answer(p).fill('고친 가상 답변');
  assert.equal(await add(p).isDisabled(),true);
  await check(p).check();
  await section(p,'관리 방향').click();
  await p.locator('.assist-citations summary').first().click();
  assert.equal(await p.locator('blockquote').first().textContent(),line.text);
  await check(p).check();
  await p.getByLabel('관리 방향 후보').first().fill('함께 대화할 내용 검토');
  assert.equal(await check(p).isChecked(),false);
  await check(p).check();
  await section(p,'고객 발언').click();
  await check(p).check();
  await add(p).evaluate(button=>{ window.mode='wait'; button.click(); button.click(); });
  assert.equal(await add(p).isDisabled(),true);
  assert.deepEqual(await calls(p),[{recordingId:'sample-A',entries:[
    {kind:'answer',text:'고친 가상 답변',sourceIds:[]},
    {kind:'direction',text:'함께 대화할 내용 검토',sourceIds:[11]},
    {kind:'quote',text:line.text,sourceIds:[11]},
  ]}]);
  await p.evaluate(()=>window.finish(true));
  await p.getByText(/초안에 추가했습니다/).waitFor();
  assert.equal(await add(p).isDisabled(),true);
  await section(p,'추가 질문').click();
  assert.equal(await check(p).isDisabled(),true);
  await answer(p).fill('새 답변');
  assert.equal(await check(p).isChecked(),false);
  assert.equal(await check(p).isEnabled(),true);
});

test('같은 녹음의 무관한 갱신은 입력 유지, 출처 수정·확인 철회 시 선택 해제와 사라진 메모 보호',async t=>{
  const p=await mount(t);
  await section(p,'관리 방향').click();
  await p.getByLabel('관리 방향 후보').first().fill('수정 중인 가상 제안');
  await check(p).check();
  await show(p,{rows:[line,{...line,id:14,speaker:'staff'}]});
  assert.equal(await check(p).isChecked(),true);
  await show(p,{rows:[{...line,text:'왼쪽 어깨가 불편해요.'}]});
  assert.equal(await check(p).isChecked(),false);
  assert.equal(await p.getByLabel('관리 방향 후보').first().inputValue(),'수정 중인 가상 제안');
  await check(p).check();
  await show(p,{rows:[{...line,confirmed:false}]});
  assert.equal(await add(p).isDisabled(),true);
  await p.getByText(/이전 제안에 작성/).click();
  assert.equal(await p.getByText('수정 중인 가상 제안').isVisible(),true);
  await show(p,{rows:[{...line,text:'왼쪽 어깨가 불편해요.'}]});
  assert.equal(await check(p).isChecked(),false);
  assert.deepEqual(await calls(p),[]);
});

test('실패와 예외는 자동 재시도하지 않고 늦은 완료를 다른 녹음에 남기지 않는다', async t=>{
  const p=await mount(t);
  await answer(p).fill('가상 응답 A');
  await check(p).check();
  for(const mode of ['fail','throw']){
    await p.evaluate(m=>{window.mode=m},mode);
    await add(p).click();
    await p.getByText(/추가 여부를 차팅에서/).waitFor();
    assert.doesNotMatch(await p.locator('body').textContent(),/DO_NOT_ECHO/);
    assert.equal(await check(p).isChecked(),true);
  }
  assert.equal((await calls(p)).length,2);
  await p.evaluate(()=>{window.mode='wait'});
  await add(p).click();
  await show(p,{recordingId:'sample-B',active:false});
  await p.evaluate(()=>window.finish(true));
  assert.equal(await answer(p).inputValue(),'');
  assert.equal(await add(p).isDisabled(),true);
  assert.doesNotMatch(await p.locator('body').innerText(),/추가했습니다|녹음 중/);
  await show(p,{recordingId:null});
  assert.equal(await p.getByRole('checkbox').count(),0);
  assert.equal((await calls(p)).length,3);
});

test('320 및 540 폭에서 키보드로 모드 이동과 선택, 긴 근거 내부 스크롤, 초안 버튼 노출',async t=>{
  const p=await mount(t,[{...line,text:line.text+' 가상문구'.repeat(36)}],320);
  for (const width of [320,540]) {
    await p.setViewportSize({width,height:620});
    for(const name of ['추가 질문','관리 방향','고객 발언']){
      const button=section(p,name);
      await button.focus();
      await p.keyboard.press('Enter');
      assert.equal(await button.getAttribute('aria-pressed'),'true');
      if(name==='관리 방향') await p.locator('.assist-citations summary').first().click();
      const layout=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll('.consult-assist,.assist-list,.assist-review')].every(el=>el.scrollWidth<=el.clientWidth+1));
      assert.equal(layout,true);
      const box=await add(p).boundingBox();
      assert.ok(box.height>=44 && box.y+box.height<=620);
      if(output) await p.screenshot({path:join(output,name+'-'+width+'.png')});
    }
  }
  await check(p).focus();
  await p.keyboard.press('Space');
  assert.equal(await add(p).isEnabled(),true);
});

test('녹음 중 새 확인 발언이 들어오면 검토 방향을 갱신하고 이전 제안을 보내지 않는다',async t=>{
  const p=await mount(t);
  await section(p,'관리 방향').click();
  await check(p).check();
  const added = {...line,id:12,startMs:61200,endMs:64700,text:'갑자기 숨이 차요.'};
  await show(p,{rows:[line,{...added,final:false}]});
  assert.equal(await check(p).isChecked(),true);
  await show(p,{rows:[line,added]});
  assert.equal(await add(p).isDisabled(),true);
  assert.match(await p.getByLabel('관리 방향 후보').first().inputValue(),/보류/);
  await p.getByText(/근거 발언.*1:01/).click();
  assert.equal(await p.locator('blockquote').first().textContent(),added.text);
  await section(p,'추가 질문').click();
  assert.equal(await check(p).isDisabled(),true);
  await answer(p).fill('직접 확인한 가상 답변');
  await check(p).check();
  await add(p).click();
  assert.deepEqual(await calls(p),[{recordingId:'sample-A',entries:[
    {kind:'answer',text:'직접 확인한 가상 답변',sourceIds:[12]},
  ]}]);
});
