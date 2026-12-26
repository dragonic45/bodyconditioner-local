// Website membership is the identity source. These DTOs never grant program roles.
export const WEBSITE_ADMIN_SCHEMA = 'BC-WEBSITE-ADMINISTRATION-1';
export const WEBSITE_ADMIN_PATH = '/hq/v1/website-administration';
export const WEBSITE_ADMIN_SITE_PATH = '/api/program/headquarters-members';
export const WEBSITE_ADMIN_PAGE_SIZE = 25;
export const WEBSITE_ADMIN_DOCUMENT_MAX_BYTES = 8 * 1024 * 1024;
export const WEBSITE_ADMIN_ACTIONS = Object.freeze(['status','members','member','stores','applications','document','assign','review']);
export const WEBSITE_ADMIN_ROLES = Object.freeze(['viewer','editor','manager']);
const fail=code=>{throw Object.assign(new Error(code),{code});};
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype;
const exact=(v,keys)=>object(v)&&Object.keys(v).sort().join() === [...keys].sort().join();
const text=(v,max=200)=>typeof v==='string'&&v.length<=max&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(v);
export const websiteMemberId=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
const positive=v=>Number.isSafeInteger(v)&&v>0;
const role=v=>WEBSITE_ADMIN_ROLES.includes(v);
const pageInput=v=>exact(v,['query','page'])&&text(v.query,80)&&positive(v.page)&&v.page<=100000;
export const websiteAdministrationWrite=v=>['assign','review'].includes(v?.action);
export function validateWebsiteAdministrationRequest(value){
 if(!exact(value,['action','request'])||!WEBSITE_ADMIN_ACTIONS.includes(value.action))fail('HQ_WEBSITE_ADMIN_INPUT_INVALID');
 const r=value.request;let ok=false;
 switch(value.action){
  case 'status':case 'stores':ok=exact(r,[]);break;
  case 'members':ok=pageInput(r);break;
  case 'member':ok=exact(r,['memberId'])&&websiteMemberId(r.memberId);break;
  case 'applications':ok=exact(r,['status','page'])&&['pending','all'].includes(r.status)&&positive(r.page)&&r.page<=100000;break;
  case 'document':ok=exact(r,['applicationId','expectedRevision'])&&websiteMemberId(r.applicationId)&&positive(r.expectedRevision);break;
  case 'assign':ok=exact(r,['operationId','memberId','businessId','roleKey','confirmed'])&&websiteMemberId(r.operationId)&&websiteMemberId(r.memberId)&&websiteMemberId(r.businessId)&&role(r.roleKey)&&r.confirmed===true;break;
  case 'review':ok=exact(r,['operationId','applicationId','expectedRevision','decision','note','roleKey','businessMatch','relationshipMatch','confirmed'])&&websiteMemberId(r.operationId)&&websiteMemberId(r.applicationId)&&positive(r.expectedRevision)&&['approved','needs_info','rejected'].includes(r.decision)&&text(r.note,500)&&role(r.roleKey)&&typeof r.businessMatch==='boolean'&&typeof r.relationshipMatch==='boolean'&&r.confirmed===true&&(r.decision!=='approved'||r.businessMatch&&r.relationshipMatch)&&(!['needs_info','rejected'].includes(r.decision)||r.note.trim().length>0);break;
 }
 if(!ok)fail('HQ_WEBSITE_ADMIN_INPUT_INVALID');return value;
}
const store=v=>exact(v,['id','name'])&&websiteMemberId(v.id)&&text(v.name,200)&&v.name.length>0;
const assignment=v=>exact(v,['id','name','roleKey'])&&websiteMemberId(v.id)&&text(v.name,200)&&role(v.roleKey);
const member=v=>exact(v,['id','nickname','status','stores'])&&websiteMemberId(v.id)&&text(v.nickname,200)&&text(v.status,40)&&Array.isArray(v.stores)&&v.stores.length<=200&&v.stores.every(assignment);
const email=v=>text(v,320)&&v.includes('@');
const application=v=>exact(v,['id','memberId','memberName','businessId','businessName','relation','status','revision','createdAt','deleteAfter','documentAvailable'])&&websiteMemberId(v.id)&&(v.memberId===null||websiteMemberId(v.memberId))&&text(v.memberName,200)&&websiteMemberId(v.businessId)&&text(v.businessName,200)&&text(v.relation,40)&&['uploading','submitted','needs_info','approving','approved','rejected','withdrawn','expired'].includes(v.status)&&positive(v.revision)&&text(v.createdAt,40)&&Number.isFinite(Date.parse(v.createdAt))&&text(v.deleteAfter,40)&&Number.isFinite(Date.parse(v.deleteAfter))&&typeof v.documentAvailable==='boolean';
export function validateWebsiteAdministrationResult(input,value){
 validateWebsiteAdministrationRequest(input);const base=['schema','action'];
 if(!object(value)||value.schema!==WEBSITE_ADMIN_SCHEMA||value.action!==input.action)fail('HQ_WEBSITE_ADMIN_RESPONSE_INVALID');let ok=false;
 switch(input.action){
  case 'status':ok=exact(value,[...base,'available','operator'])&&typeof value.available==='boolean'&&(value.operator===null||exact(value.operator,['memberId','displayName'])&&websiteMemberId(value.operator.memberId)&&text(value.operator.displayName,200))&&(value.available?value.operator!==null:value.operator===null);break;
  case 'members':ok=exact(value,[...base,'items','page','hasMore'])&&value.page===input.request.page&&typeof value.hasMore==='boolean'&&Array.isArray(value.items)&&value.items.length<=WEBSITE_ADMIN_PAGE_SIZE&&value.items.every(member);break;
  case 'member':ok=exact(value,[...base,'member'])&&exact(value.member,['id','nickname','status','stores','email','emailConfirmed'])&&member(Object.fromEntries(Object.entries(value.member).filter(([k])=>!['email','emailConfirmed'].includes(k))))&&value.member.id===input.request.memberId&&(value.member.email===null||email(value.member.email))&&typeof value.member.emailConfirmed==='boolean';break;
  case 'stores':ok=exact(value,[...base,'items'])&&Array.isArray(value.items)&&value.items.length<=1000&&value.items.every(store);break;
  case 'applications':ok=exact(value,[...base,'items','page','hasMore'])&&value.page===input.request.page&&typeof value.hasMore==='boolean'&&Array.isArray(value.items)&&value.items.length<=WEBSITE_ADMIN_PAGE_SIZE&&value.items.every(application);break;
  case 'document':ok=exact(value,[...base,'document'])&&exact(value.document,['id','revision','mediaType','size','sha256','base64'])&&value.document.id===input.request.applicationId&&value.document.revision===input.request.expectedRevision&&['image/jpeg','image/png','image/webp'].includes(value.document.mediaType)&&positive(value.document.size)&&value.document.size<=WEBSITE_ADMIN_DOCUMENT_MAX_BYTES&&/^[a-f0-9]{64}$/.test(value.document.sha256)&&typeof value.document.base64==='string'&&value.document.base64.length<=Math.ceil(WEBSITE_ADMIN_DOCUMENT_MAX_BYTES/3)*4&&/^[A-Za-z0-9+/]+={0,2}$/.test(value.document.base64);break;
  case 'assign':ok=exact(value,[...base,'operationId','memberId','businessId','roleKey','preservedExisting'])&&value.operationId===input.request.operationId&&value.memberId===input.request.memberId&&value.businessId===input.request.businessId&&role(value.roleKey)&&typeof value.preservedExisting==='boolean';break;
  case 'review':ok=exact(value,[...base,'operationId','application'])&&value.operationId===input.request.operationId&&application(value.application)&&value.application.id===input.request.applicationId&&value.application.status===input.request.decision;break;
 }
 if(!ok)fail('HQ_WEBSITE_ADMIN_RESPONSE_INVALID');return value;
}
