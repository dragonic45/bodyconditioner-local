// This database is deliberately outside the clinic replica, native sync queues
// and shop roster. Only a random vault id and the login alias are in the index.
const databaseName = 'bc-device-workspaces-v1';
const enc = new TextEncoder(), dec = new TextDecoder('utf-8', { fatal: true });
const fail = code => { throw Object.assign(new Error(code), {code}); };
const random = size => crypto.getRandomValues(new Uint8Array(size));
const options = (scope, iv) => ({ name:'AES-GCM', iv, additionalData:enc.encode(JSON.stringify(scope)) });
const protect = async (key, scope, bytes) => {
  const iv=random(12);
  return {iv, blob:await crypto.subtle.encrypt(options(scope,iv),key,bytes)};
};
const recover = (key,scope,packet) => crypto.subtle.decrypt(options(scope,packet.iv),key,packet.blob);
async function passwordKey(pin,salt) {
  const source=await crypto.subtle.importKey('raw',enc.encode(pin),'PBKDF2',false,['deriveKey']);
  return crypto.subtle.deriveKey({name:'PBKDF2',salt,iterations:600000,hash:'SHA-256'},source,
    {name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}
export function deviceAlias(value) {
  const name=String(value??'').normalize('NFC').trim().toLowerCase();
  if(!/^[가-힣a-z0-9][가-힣a-z0-9._-]{1,31}$/.test(name)) fail('INVALID_ID');
  return name;
}
function checkPin(pin) {
  if(typeof pin!=='string'||!/^\d{6}$/.test(pin)) fail('INVALID_PIN');
}
function database() {
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open(databaseName,1);
    req.onupgradeneeded=()=>{
      const db=req.result;
      db.createObjectStore('accounts',{keyPath:'alias'});
      db.createObjectStore('customers',{keyPath:['owner','id']}).createIndex('owner','owner');
    };
    req.onerror=()=>reject(req.error);
    req.onblocked=()=>reject(new Error('STORAGE_BUSY'));
    req.onsuccess=()=>{req.result.onversionchange=()=>req.result.close();resolve(req.result);};
  });
}
// No read/modify/write spans a Web Crypto await inside an IndexedDB transaction.
async function transaction(table,write,work) {
  const db=await database();
  try {
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction(table,write?'readwrite':'readonly');
      const store=tx.objectStore(table);
      let result,failure;
      tx.oncomplete=()=>resolve(result);
      tx.onabort=()=>reject(failure||tx.error||new Error('STORAGE_FAILED'));
      const run=fn=>{try{result=fn();}catch(e){failure=e;tx.abort();}};
      const read=(req,fn)=>{req.onsuccess=()=>run(()=>fn(req.result));};
      run(()=>work(store,read));
    });
  } finally {db.close();}
}
const findAccount = alias => transaction('accounts',false,(store,read)=>read(store.get(alias),row=>row));
export async function deviceAccounts(){
  return transaction('accounts',false,(store,read)=>read(store.getAllKeys(),keys=>keys));
}
export async function createDeviceAccount(name,pin) {
  const alias=deviceAlias(name);
  checkPin(pin);
  if(await findAccount(alias)) fail('ID_TAKEN');
  const owner=crypto.randomUUID(),salt=random(16);
  const wrapping=await passwordKey(pin,salt);
  const secret=random(32);
  const device=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  try {
    const inner=await protect(wrapping,['pin',alias,owner],secret);
    const box=await protect(device,['device',alias,owner],inner.blob);
    await transaction('accounts',true,(store,read)=>read(store.get(alias),existing=>{
      if(existing) fail('ID_TAKEN');
      store.add({alias,owner,salt,device,box,iv:inner.iv,attempts:0,retryAt:0});
    }));
    return alias;
  } finally {secret.fill(0);}
}

export async function unlockDevice(name,pin) {
  const alias=deviceAlias(name);
  checkPin(pin);
  const account=await findAccount(alias);
  if(!account) fail('INVALID_PIN');
  if(account.retryAt>Date.now()) fail('PIN_LOCKED');
  const {owner,device,box,iv,salt}=account;
  const inner=await recover(device,['device',alias,owner],box);
  const wrapper=await passwordKey(pin,salt);
  let raw;
  try {raw=await recover(wrapper,['pin',alias,owner],{iv,blob:inner});}
  catch(err){if(err.name!=='OperationError') throw err;}
  try {
    const locked=await transaction('accounts',true,(store,read)=>read(store.get(alias),row=>{
      if(!row||row.owner!==owner) fail('ACCOUNT_CHANGED');
      if(row.retryAt>Date.now()) fail('PIN_LOCKED');
      row.attempts=raw?0:row.attempts+1;
      row.retryAt=row.attempts>=5?Date.now()+Math.min(900000,30000*2**(row.attempts-5)):0;
      store.put(row);
      return !!row.retryAt;
    }));
    if(!raw)fail(locked?'PIN_LOCKED':'INVALID_PIN');
    const key=await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt','decrypt']);
    return openVault(alias,owner,key);
  } finally {if(raw)new Uint8Array(raw).fill(0);}
}

function openVault(alias,owner,key) {
  const active=()=>{if(!key)fail('LOCKED');};
  const scope=(id,version)=>['customer-v1',owner,id,version];
  const decode=async row=>{
    active();
    if(!row||row.owner!==owner)fail('NOT_FOUND');
    const record=JSON.parse(dec.decode(await recover(key,scope(row.id,row.version),row)));
    active();
    if(record.id!==row.id||record.version!==row.version)fail('CORRUPT');
    return record;
  };
  async function get(id){
    active();
    return decode(await transaction('customers',false,(s,read)=>read(s.get([owner,id]),r=>r)));
  }
  async function list(){
    active();
    const rows=await transaction('customers',false,(s,read)=>read(s.index('owner').getAll(owner),r=>r));
    const index=[];
    for(const row of rows){
      const {id,name,phone,version,edited}=await decode(row);
      index.push({id,name,phone,version,edited});
    }
    active();
    return index.sort((a,b)=>b.edited.localeCompare(a.edited));
  }
  async function put(record){
    active();
    const {id,version:before}=record;
    if(!id||!record.name?.trim()||!Number.isSafeInteger(before)||before<0)fail('INVALID_RECORD');
    const version=before+1;
    const next={...record,version,edited:new Date().toISOString()};
    const packet=await protect(key,scope(id,version),enc.encode(JSON.stringify(next)));
    await transaction('customers',true,(store,read)=>read(store.get([owner,id]),existing=>{
      active();
      if((existing?.version??0)!==before) fail('CONFLICT');
      store.put({owner,id,version,...packet});
    }));
    active();
    return next;
  }
  return Object.freeze({alias,owner,list,get,put,close(){key=null;}});
}

export function deviceCharts(vault,customerId){
  async function charts(){return (await vault.get(customerId)).charts;}
  return {
    list:async()=> (await charts()).map(({id,title,date,revision})=>({id,title,date,revision})),
    read:async id=>(await charts()).find(row=>row.id===id),
    async save(input){
      const person=await vault.get(customerId);
      const {expectedRevision,id,title,date,blocks,annotationsByView,pendingDrawingText}=input;
      const prior=person.charts.find(row=>row.id===id);
      if(!id||(prior?.revision??0)!==expectedRevision) fail('CONFLICT');
      const chart={id,title,date,blocks,annotationsByView,pendingDrawingText,revision:expectedRevision+1};
      await vault.put({...person,charts:[chart,...person.charts.filter(row=>row.id!==id)]});
      return chart;
    },
  };
}
