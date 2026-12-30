import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {chromium} from 'playwright';

test('PC 원장의 장부·차팅 공통 메뉴와 기기 전용 API 키 설정', async t => {
  const browser = await chromium.launch({channel:process.env.BC_TEST_BROWSER || 'msedge',headless:true});
  t.after(() => browser.close());
  const p = await browser.newPage({offline:true,viewport:{width:1914,height:960}});
  const errors=[];
  p.on('pageerror',e=>{ errors.push(e.message); console.error(e.stack.slice(0,400)); });
  p.setDefaultTimeout(4500);
  await p.route('https://sim.invalid/',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><html lang="ko"><meta charset="UTF-8"><body><div id="root"></div></body></html>'}));
  const logo='https://sim.invalid/assets/brand/bodyconditioner-silver.jpg';
  await p.route(logo,r=>r.fulfill({path:'public/assets/brand/bodyconditioner-silver.jpg',contentType:'image/jpeg'}));
  const assets=new Set([logo]);
  for (const file of ['create','copy']){
    const url='https://sim.invalid/help/pc-api/'+file+'.png';
    assets.add(url);
    await p.route(url,r=>r.fulfill({path:'public/help/pc-api/'+file+'.png',contentType:'image/png'}));
  }
  await p.goto('https://sim.invalid/');
  const contents=`
    import {createRoot} from 'react-dom/client';
    import {managePcKey} from './src/pcApiVault.js';
    import {StaffApp} from './src/StaffApp.jsx';
    import {openClinicDb,saveIntake,loadClinicSnapshot} from './src/storage/clinicDb.js';
    import './src/styles.css';
    import './src/foldable.css';
    const root=createRoot(document.getElementById('root'));
    const actor={id:'test-director',name:'검수원장',role:'director',storeId:'STORE-DEFAULT',
      authenticated:true,authorizationSource:'paired-native-pin',authGrantId:'synthetic'};
    window.concurrent=async(token,pass)=>{
      const input={action:'save',expected:null,token,newPassword:pass};
      const results=await Promise.allSettled([managePcKey(actor,input),managePcKey(actor,{...input,token:token+'2'})]);
      return results.map(x=>x.status).sort();
    };
    const deviceId='test-pc';
    const device={platform:'windows',realmId:'demo-paired-pc',deviceId,storeId:actor.storeId,paired:true,
      nativeAvailable:true,authenticated:true,networkConnected:true,actorId:actor.id,actorRole:actor.role,
      attributionAuthGrantId:actor.authGrantId};
    window.boot=async()=>{
      const pc=await openClinicDb({name:'pc-test'});
      const {customer}=await saveIntake(pc,{name:'통신검수',phone:'00000000001',birth:'',gender:'female',job:'기타',
        referral:'검수',language:'ko',goals:['체형 균형'],concerns:['neck'],preferences:[],dislikes:[],allergies:[],
        sectionNotes:{},specialNote:'가상 문진'},{actor,deviceId});
      const snapshot=await loadClinicSnapshot(pc);
      window.show=(nav,id=actor.id,role='director')=>{
        const staff={...actor,id,role};
        root.render(<StaffApp key={nav+id+role} {...snapshot} actor={staff} role={role} pairedHubStatus={{...device,actorId:id,actorRole:role}}
          chartNotebook={{load:async()=>null,save:async()=>true}} appointmentApi={{}} cashLedgerApi={{ledger:{},list:async()=>({rows:[]})}} deviceKind="desktop_client" currentDeviceId={deviceId} storageReady staffMembers={[staff]}
          displaySettings={{storeName:'검수'}} voice={{jobs:[],supported:true,platform:'windows',recording:false}} initialNav={nav}
          selectedCustomerId={customer.id} chartSessionByVisitId={new Map()} unscopedChartByCustomerId={new Map()} careRecordByVisitId={new Map()}/>);
      };
      show('receipts');
    };
  `;
  const {outputFiles}=await build({stdin:{contents,resolveDir:process.cwd(),loader:'jsx'},bundle:true,write:false,
    plugins:[{name:'worklet-url',setup(b){
      b.onLoad({filter:/liveCaptionWorklet[.]js$/},async ({path})=>({loader:'dataurl',contents:await readFile(path)}));
    }}],
    outdir:'memory',jsx:'automatic',define:{'import.meta.env':JSON.stringify({MODE:'store-local',VITE_BC_EDITION:'store'})},
    loader:Object.fromEntries(['.png','.woff','.woff2','.svg','.jpg','.ttf','.webp'].map(x=>[x,'dataurl']))});
  await p.addStyleTag({content:outputFiles.find(f=>f.path.endsWith('.css')).text});
  await p.addScriptTag({content:outputFiles.find(f=>f.path.endsWith('.js')).text});
  await p.evaluate(()=>boot());
  const bar=p.getByRole('banner',{name:'매장 공통 메뉴'});
  const tabs=p.locator('.pc-customer-workbar');
  const button=(name)=>p.getByRole('button',{name,exact:true});
  const capture=async name=>{
    if(process.env.PC_UI_SHOTS) await p.screenshot({path:process.env.PC_UI_SHOTS+'/'+name+'.png'});
  };
  await bar.waitFor();
  const original=await bar.boundingBox();
  await tabs.getByRole('button',{name:'차팅',exact:true}).click();
  await p.locator('.pc-chart-layout').waitFor();
  for(const width of [1914,1280]){
    await p.setViewportSize({width,height:width===1280?740:960});
    await p.waitForTimeout(260);
    assert.equal(await p.getByText(/보관한 초안을 열지 못했습니다/).count(),0);
    await capture('header-'+width);
    const rect=await p.locator('.pc-global-navigation').boundingBox();
    assert.ok(rect && rect.height===original.height && rect.y===original.y,'차팅에서도 공통 메뉴 유지');
    assert.ok((await tabs.boundingBox()).y>=rect.y+rect.height);
    assert.equal(await bar.count(),1);
    await bar.getByRole('button',{name:'장부 바로가기'}).waitFor();
  }
  await bar.getByRole('button',{name:'장부 바로가기'}).click();
  await p.locator('.pc-chart-layout').waitFor({state:'detached'});
  await p.locator('.staff-sidebar nav').getByRole('button',{name:'설정',exact:true}).click();
  await button('API 키').click();
  const vault=p.getByRole('region',{name:'OpenAI API 키'});
  const field=name=>vault.getByLabel(name,{exact:true});
  const enter=async (token,pass,repeat=pass)=>{
    await field('API 키').or(field('새 API 키')).fill(token);
    await field('보관 비밀번호').fill(pass);
    await field('비밀번호 확인').fill(repeat);
    await button('암호화 저장').click();
  };
  const token='sk-'+'synthetic_only_for_test_000001';
  const pass='synthetic only test password';
  const read=()=>p.evaluate(async()=>{
    const data=await new Promise((resolve,reject)=>{
      const req=indexedDB.open('bc-pc-api-keys-v1');
      req.onsuccess=()=>{
        const db=req.result;
        const q=db.transaction('credentials').objectStore('credentials').getAll();
        q.onsuccess=()=>{db.close();resolve(q.result);};
        q.onerror=reject;
      };
    });
    return {data:data.map(x=>({...x,encrypted:Array.from(new Uint8Array(x.encrypted))})),
      storage:JSON.stringify([localStorage,sessionStorage])};
  });
  await field('API 키').waitFor();
  await p.waitForTimeout(320);
  await capture('settings');
  const guide=p.locator('.pc-api-guide summary');
  await guide.click();
  for (const img of await p.locator('.pc-api-guide img').all()){
    await img.scrollIntoViewIfNeeded();
    await img.evaluate(node=>node.decode());
    assert.ok(await img.evaluate(node=>node.naturalWidth>=400));
  }
  await capture('key-help');
  await guide.click();
  assert.equal(await vault.locator('input[type=password]').count(),3);
  const traffic=[];
  p.on('request',r=>{if(assets.has(r.url()) && r.method()==='GET' && r.resourceType()==='image' && !r.postData())return;
    if(r.url().startsWith('http'))traffic.push(r.method());});
  await enter(token,pass,'does not match');
  await vault.getByText(/두 비밀번호가 다릅니다/).waitFor();
  assert.equal((await read()).data.length,0);
  await enter(token,pass);
  await vault.getByText(/암호화해 이 PC에 저장했습니다/).waitFor();
  const saved=await read();
  assert.equal(saved.data.length,1);
  assert.ok(saved.data[0].encrypted.length>token.length);
  assert.ok(!JSON.stringify(saved).includes(token) && !JSON.stringify(saved).includes(pass));
  assert.equal(await field('현재 보관 비밀번호').inputValue(),'');
  await button('내 화면').click();
  await button('API 키').click();
  await vault.getByText('저장됨').waitFor();
  await field('현재 보관 비밀번호').fill('wrong');
  await button('보관 확인').click();
  await vault.getByText(/비밀번호가 다르거나/).waitFor();
  await button('키 교체').click();
  await field('현재 보관 비밀번호').fill('wrong');
  await enter(token+'2',pass+'2');
  await vault.getByText(/비밀번호가 다르거나/).waitFor();
  assert.deepEqual((await read()).data,saved.data);
  await field('현재 보관 비밀번호').fill(pass);
  await enter(token+'2',pass+'2');
  await vault.getByText(/암호화해 이 PC에 저장했습니다/).waitFor();
  assert.notDeepEqual((await read()).data,saved.data);
  await p.evaluate(()=>show('settings','second'));
  await button('API 키').click();
  await vault.getByText('미등록').waitFor();
  await p.evaluate(()=>show('settings','staff','therapist'));
  await p.getByText('개인 화면·내 기기 확인',{exact:true}).waitFor();
  assert.equal(await button('API 키').count(),0);
  await p.evaluate(()=>show('settings'));
  await button('API 키').click();
  await field('현재 보관 비밀번호').fill(pass+'2');
  await button('보관 확인').click();
  await vault.getByText(/비밀번호로 저장된 키를 열 수 있습니다/).waitFor();
  await button('키 삭제').click();
  await field('현재 보관 비밀번호').fill(pass+'2');
  await button('삭제 확정').click();
  await vault.getByText('미등록').waitFor();
  assert.equal((await read()).data.length,0);
  assert.deepEqual(await p.evaluate(([t,v])=>concurrent(t,v),[token,pass]),['fulfilled','rejected']);
  assert.equal((await read()).data.length,1);
  assert.deepEqual(traffic,[]);
  assert.deepEqual(errors,[]);
});
