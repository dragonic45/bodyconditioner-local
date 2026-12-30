import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {chromium} from 'playwright';
import {join} from 'node:path';

test('PC end-of-consultation review drops later prompts and edits, keeps earlier words and never resends',async t=>{
  const files=await build({bundle:true,write:false,jsx:'automatic',format:'iife',outdir:'out',stdin:{
    loader:'jsx',resolveDir:process.cwd(),contents:[
      "import {createRoot} from 'react-dom/client';",
      "import {PcApiReview} from './src/charting/PcApiReview.jsx';",
      "const root=createRoot(document.querySelector('main'));",
      "root.render(<PcApiReview client={{desk:window.read}} id='qa' stopped={true} onUse={window.use} />);"
    ].join('\n')}});
  const browser=await chromium.launch({channel:'msedge',headless:true,args:['--mute-audio']});
  t.after(()=>browser.close());
  const page=await browser.newPage({offline:true,viewport:{width:360,height:940}});
  const errors=[], requests=[], writes=[];
  page.setDefaultTimeout(5500);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>errors.push(r.resourceType()));
  const words=['첫 상담 발언','오늘 상담 요점','상담 중 마지막 정정','무관한 가상 사담','작은 소리에서 나온 오인식'];
  const rows=words.map((text,i)=>({id:i+1,startMs:i*8000,text,held:i===4}));
  const tip=s=>({question:'질문 '+s,summary:'제안 '+s,direction:'방향 '+s,evidence:[1]});
  const early={from:1,through:2,tip:tip('상담')},late={from:1,through:4,tip:tip('사담')};
  await page.exposeFunction('read',async req=>{
    requests.push(req);
    return {closed:true,rows:req.since?[]:rows,last:5,advice:true,tip:late.tip,
      checkpoints:req.afterCheckpoint?[late]:[early],lastCheckpoint:4};
  });
  await page.exposeFunction('use',async (s,id)=>{writes.push([s,id]);return true;});
  await page.setContent('<html lang="ko"><body><main></main></body></html>');
  for(const file of files.outputFiles){
    if(file.path.endsWith('.css'))await page.addStyleTag({content:file.text});
    else await page.addScriptTag({content:file.text});
  }
  const btn=name=>page.getByRole('button',{name,exact:true});
  const draft=page.getByLabel('차팅 초안 수정');
  const approve=page.getByRole('checkbox');
  const put=btn('현재 방문의 미저장 초안으로 열기');
  const body=()=>page.locator('body').innerText();
  await btn('제안을 수정란에 가져오기').click();
  assert.equal(await btn('#5 발언까지 요약').count(),0);
  assert.match(await draft.inputValue(),/제안 사담/);
  await draft.fill('제외할 초안');
  await approve.check();
  assert.ok(await put.isEnabled());
  await btn('#3 발언까지 요약').click();
  assert.doesNotMatch(await body(),/사담|오인식|제외할 초안/);
  assert.match(await body(),/제안 상담/);
  assert.equal(await draft.inputValue(),'');
  assert.ok(await put.isDisabled());
  await btn('선택한 범위를 수정란에 가져오기').click();
  const kept=await draft.inputValue();
  assert.match(kept,/제안 상담/);assert.match(kept,/마지막 정정/);
  assert.doesNotMatch(kept,/사담|오인식|질문/);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  if(process.env.BC_SCOPE_EVIDENCE)await page.screenshot({path:join(process.env.BC_SCOPE_EVIDENCE,'review-end.png'),fullPage:true});
  await btn('#1 발언까지 요약').click();
  assert.equal(await page.locator('.pc-api-suggestion').count(),0);
  assert.doesNotMatch(await body(),/마지막 정정|사담|제안 상담/);
  await btn('전체 복원').click();
  assert.equal(await draft.inputValue(),'제외할 초안');
  assert.ok(await put.isDisabled());
  await page.setViewportSize({width:480,height:840});
  await btn('#3 발언까지 요약').click();
  assert.equal(await draft.inputValue(),kept);assert.ok(await put.isDisabled());
  await approve.check();await put.click();
  await page.getByText(/기존 초안을 열었습니다/).waitFor();
  assert.deepEqual(writes,[[kept,'qa']]);
  assert.deepEqual(requests.map(r=>[r.action,r.since,r.afterCheckpoint]),[['api-read',0,0],['api-read',5,2]]);
  assert.deepEqual(errors,[]);
});
