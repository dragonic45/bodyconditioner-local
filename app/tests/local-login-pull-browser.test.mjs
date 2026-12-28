import {test} from 'node:test';
import {join} from 'node:path';
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {chromium} from 'playwright';
import {createLocalHub} from '../server/local-hub/index.js';

test('첫 매장 로그인 한 번으로 PC 고객·상담 기록 수신, 다음 접속에서 끊김·재시도와 중복 방지',async t=>{
  const realmId='demo-paired-fold';
  const hub=createLocalHub({databasePath:':memory:',realmId});
  t.after(()=>hub.close());
  const browser=await chromium.launch({channel:process.env.BC_TEST_BROWSER||'msedge',headless:true});
  t.after(()=>browser.close());
  const p=await browser.newPage({offline:true,viewport:{width:382,height:790}});
  p.setDefaultTimeout(5000);
  await p.route('https://sim.invalid/',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><html lang="ko"><meta charset="UTF-8"><body><div id="root"></div></body></html>'}));
  await p.goto('https://sim.invalid/');
  await p.exposeFunction('hubPush',req=>hub.push(req));
  await p.exposeFunction('hubPull',req=>hub.pull(req));
  const contents=`
    import {createRoot} from 'react-dom/client';
    import {loadCustomerSettlement} from './src/storage/customerSettlementDb.js';
    import {saveCustomerLedgerEvent} from './src/storage/customerLedgerDb.js';
    import {openClinicDb,saveIntake,upsertLatestChartSession,loadClinicSnapshot} from './src/storage/clinicDb.js';
    import {configurePairedSyntheticHub,retryDeviceSync} from './src/storage/syntheticSyncClient.js';
    import {StaffApp} from './src/StaffApp.jsx';
    import './src/styles.css';
    import './src/foldable.css';
    import {syncBeforeEntry,openCustomerListOnLogin,initialWorkspaceMode} from './src/localStoreEntry.js';
    import {LocalLanLogin} from './src/LocalLanLogin.jsx';
    const root=createRoot(document.getElementById('root'));
    const actor={id:'local-owner',name:'검수원장',role:'director',storeId:'STORE-DEFAULT',localCredentialAvailable:true,
      authenticated:true,authorizationSource:'paired-native-pin',authGrantId:'synthetic'};
    const plain={push:window.hubPush,pull:window.hubPull};
    const lab=window.lab={calls:[],pulls:0,entered:0};
    lab.prepare=async realmId=>{
      const pc=await openClinicDb({name:'shop-test'}), phone=await openClinicDb({name:'phone-test'});
      const deviceId='fold-test';
      await configurePairedSyntheticHub(pc,{realmId,deviceId:'local-pc'});
      await configurePairedSyntheticHub(phone,{realmId,deviceId});
      lab.add=async name=>{
        const intake=await saveIntake(pc,{name,phone:name==='첫검수'?'00000000001':'00000000002',birth:'',gender:'female',job:'기타',referral:'검수',
          language:'ko',goals:['체형 균형'],concerns:['neck'],preferences:[],dislikes:[],allergies:[],sectionNotes:{},
          specialNote:'가상 문진'}, {actor,deviceId:'local-pc'});
        const customerId=intake.customer.id;
        const ctx={actor,deviceId:'local-pc',deviceKind:'desktop_client',assertCurrent(){}};
        await upsertLatestChartSession(pc,customerId,{recordId:'CHART-DOC-'+crypto.randomUUID(),
          visitId:intake.visit.id,expectedRevision:0,document:{date:'2026-09-24',
            blocks:[{id:'body',text:'검수기록',bold:false,size:19,color:'blue'}]}},ctx);
        const state=await loadCustomerSettlement(pc,{customerId},ctx);
        await saveCustomerLedgerEvent(pc,{requestId:crypto.randomUUID(),storeId:actor.storeId,customerId,
          customerRevision:intake.customer.revision??0,expectedRevision:state.revision,confirmed:true,
          operation:'management',date:'2026-09-24',amount:0,label:'검수장부',visitId:null,sources:[],cashAmount:0,method:'cash'},ctx);
        await retryDeviceSync(pc,{}, {actor,deviceId:'local-pc',transport:plain});
        return intake.customer.id;
      };
      const transport={
        pull:async req=>{
          lab.pulls++;
          if(lab.disconnect)throw Error('offline');
          if(lab.hold)await new Promise(resolve=>lab.release=resolve);
          return window.hubPull(req);
        },
        queue:{results:async()=>({results:[]}),retry:async()=>({queueStatus:{pendingCount:0,resultCount:0}})}
      };
      lab.refresh=async (reason='store_login')=>{
        const result=await retryDeviceSync(phone,{reason,scope:'current_device',pairedNetworkConnected:false},
          {actor,deviceId,transport});
        const snapshot=await loadClinicSnapshot(phone);
        lab.customers=snapshot.customers.map(c=>c.id).sort();
        lab.snapshot=snapshot;
        lab.intakes=snapshot.intakes.length;
        lab.charts=snapshot.chartSessions.length;
        lab.pcLedger=[];
        for(const customerId of lab.customers) {
          // The settlement ledger is PC-authoritative. The phone can only request permitted views.
          const state=await loadCustomerSettlement(pc,{customerId},{actor,deviceId:'local-pc',deviceKind:'desktop_client',assertCurrent(){}});
          lab.pcLedger.push(state.charges.map(row=>row.label));
        }
        return result;
      };
      lab.show=()=>root.render(<LocalLanLogin storageReady currentDeviceId={deviceId} pairedMode staffMembers={[actor]}
        pairedHubStatus={{nativeAvailable:true,paired:true,realmId,platform:'android',storeId:actor.storeId,deviceId,networkConnected:true}}
        authenticateStaff={async({staffId,mode,pin})=>{
          lab.calls.push([staffId,mode,pin==='428671']);
          await syncBeforeEntry(()=>lab.refresh(),()=>true);
          return actor;
        }}
        onAuthenticated={()=>{
          lab.entered++;lab.opened=[...lab.customers];
          const device={platform:'android',realmId,deviceId,storeId:actor.storeId,paired:true,
            nativeAvailable:true,authenticated:true,networkConnected:true,actorId:actor.id,actorRole:actor.role,
            attributionAuthGrantId:actor.authGrantId};
          if(initialWorkspaceMode({edition:'store',local:true,search:'',width:innerWidth})==='staff' &&
             openCustomerListOnLogin({local:true,device})){
            root.render(<StaffApp {...lab.snapshot} actor={actor} role={actor.role} pairedHubStatus={device}
              deviceKind="android_foldable" currentDeviceId={deviceId} storageReady staffMembers={[actor]}
              displaySettings={{storeName:'검수'}} voice={{recording:false}} initialNav="customers"
              chartSessionByVisitId={new Map()} unscopedChartByCustomerId={new Map()} careRecordByVisitId={new Map()}/>);
          }
          return true;
        }}/>);
      lab.show();
    };
  `;
  const {outputFiles}=await build({stdin:{contents,resolveDir:process.cwd(),loader:'jsx'},bundle:true,write:false,
    plugins:[{name:'worklet-url',setup(b){
      b.onLoad({filter:/liveCaptionWorklet[.]js$/},async ({path})=>({loader:'dataurl',contents:await readFile(path)}));
    }}],
    outdir:'memory',jsx:'automatic',define:{'import.meta.env':JSON.stringify({MODE:'store-local',VITE_BC_EDITION:'store'})},
    loader:Object.fromEntries(['.png','.woff','.woff2','.svg','.jpg','.ttf','.webp'].map(x=>[x,'dataurl']))});
  const errors=[];p.on('pageerror',err=>errors.push(err.message));
  t.after(()=>assert.deepEqual(errors,[]));
  await p.addStyleTag({content:outputFiles.find(f=>f.path.endsWith('.css')).text});
  await p.addScriptTag({content:outputFiles.find(f=>f.path.endsWith('.js')).text});
  await p.evaluate(r=>lab.prepare(r),realmId);
  const id=await p.evaluate(()=>lab.add('첫검수'));
  await p.evaluate(()=>{lab.hold=true;});
  await p.getByRole('button',{name:/본인을 선택하세요/}).click();
  await p.getByRole('button',{name:/검수원장/}).click();
  async function login(){
    await p.getByLabel('내 PIN 6자리').fill('428671');
    await p.getByRole('button',{name:'업무 시작'}).click();
  }
  await login();await p.waitForFunction(()=>!!lab.release);
  assert.equal(await p.evaluate(()=>lab.entered),0);
  await p.evaluate(()=>{lab.hold=false;lab.release();});
  await p.waitForFunction(()=>lab.entered===1);
  assert.deepEqual(await p.evaluate(()=>[lab.calls,lab.opened,lab.intakes,lab.charts,lab.pcLedger]),[[['local-owner','online',true]],[id],1,1,[['검수장부']]]);
  await p.getByText('첫검수',{exact:true}).first().waitFor();
  if(process.env.LOCAL_LOGIN_PROOF)await p.screenshot({path:join(process.env.LOCAL_LOGIN_PROOF,'first-login-customers.png')});
  await p.evaluate(()=>lab.show());
  await p.getByRole('button',{name:/본인을 선택하세요/}).click();
  await p.getByRole('button',{name:/검수원장/}).click();
  const second=await p.evaluate(()=>lab.add('두번째검수'));
  await p.evaluate(()=>{lab.disconnect=true;});await login();
  await p.getByText(/PC 자료 수신을 확인하지 못했습니다/).waitFor();
  assert.deepEqual(await p.evaluate(()=>[lab.entered,lab.customers]),[1,[id]]);
  await p.evaluate(()=>{lab.disconnect=false;});await login();await p.waitForFunction(()=>lab.entered===2);
  assert.deepEqual(await p.evaluate(()=>[lab.opened,lab.intakes,lab.charts,lab.pcLedger]),[[id,second].sort(),2,2,[['검수장부'],['검수장부']]]);
  await p.getByText('두번째검수',{exact:true}).first().waitFor();
  // A login queued behind an older refresh must run its own pull.
  assert.equal(await p.evaluate(async()=>{
    const before=lab.pulls;
    await Promise.all([lab.refresh('manual_refresh'),lab.refresh()]);
    return lab.pulls-before;
  }),2);
});
