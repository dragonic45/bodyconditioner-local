// JWE Compact Serialization: RSA-OAEP-256 + A256GCM. No identity is put in the header.
const encoder=new TextEncoder(),decoder=new TextDecoder();
export const SURVEY_RELAY_DAYS=7;
export function surveyBase64(bytes){let raw='';for(const byte of new Uint8Array(bytes))raw+=String.fromCharCode(byte);return btoa(raw).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');}
export function surveyBytes(value){if(typeof value!=='string'||!/^[A-Za-z0-9_-]*$/.test(value))throw new Error('설문 암호문 형식을 확인해 주세요.');return Uint8Array.from(atob(value.replaceAll('-','+').replaceAll('_','/')),char=>char.charCodeAt(0));}
export async function surveyDigest(value){return surveyBase64(await crypto.subtle.digest('SHA-256',encoder.encode(value)));}
const validId=value=>typeof value==='string'&&/^[a-zA-Z0-9_-]{16,128}$/.test(value);
export function surveyJweHeader(jwe){
  if(typeof jwe!=='string'||jwe.length>180000)throw new Error('설문 암호문 크기를 확인해 주세요.');
  const parts=jwe.split('.');if(parts.length!==5||parts.some(part=>!part||!/^[A-Za-z0-9_-]+$/.test(part))||parts[0].length>1800)throw new Error('설문 암호문 형식을 확인해 주세요.');
  const header=JSON.parse(decoder.decode(surveyBytes(parts[0])));
  if(Object.keys(header).sort().join()!=='alg,enc,id,kid,receiptHash,receiverId,requestId,typ'||header.alg!=='RSA-OAEP-256'||header.enc!=='A256GCM'||header.typ!=='bc-survey+jwe'
    ||!['id','kid','receiptHash','receiverId','requestId'].every(key=>validId(header[key]))||surveyBytes(parts[2]).length!==12||surveyBytes(parts[4]).length!==16)throw new Error('지원하는 설문 암호화 형식이 아닙니다.');
  return header;
}
export async function encryptCustomerSurvey(form,receiver,{id=crypto.randomUUID(),requestId=crypto.randomUUID(),receiptToken=surveyBase64(crypto.getRandomValues(new Uint8Array(32)))}={}){
  const header={alg:'RSA-OAEP-256',enc:'A256GCM',typ:'bc-survey+jwe',kid:receiver.keyId,receiverId:receiver.receiverId,id,requestId,receiptHash:await surveyDigest(receiptToken)};
  const protectedHeader=surveyBase64(encoder.encode(JSON.stringify(header))),key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},true,['encrypt']),iv=crypto.getRandomValues(new Uint8Array(12));
  const rsa=await crypto.subtle.importKey('jwk',receiver.publicKey,{name:'RSA-OAEP',hash:'SHA-256'},false,['encrypt']);
  const wrapped=await crypto.subtle.encrypt('RSA-OAEP',rsa,await crypto.subtle.exportKey('raw',key));
  const encrypted=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:encoder.encode(protectedHeader),tagLength:128},key,encoder.encode(JSON.stringify({id,requestId,form}))));
  const jwe=[protectedHeader,surveyBase64(wrapped),surveyBase64(iv),surveyBase64(encrypted.slice(0,-16)),surveyBase64(encrypted.slice(-16))].join('.');
  surveyJweHeader(jwe);return {jwe,id,requestId,receiptToken};
}
export async function decryptCustomerSurvey(jwe,privateKey,receiver){
  const header=surveyJweHeader(jwe),parts=jwe.split('.');
  if(header.receiverId!==receiver.receiverId||header.kid!==receiver.keyId)throw new Error('이 매장의 설문 암호문이 아닙니다.');
  const rsa=await crypto.subtle.importKey('jwk',privateKey,{name:'RSA-OAEP',hash:'SHA-256'},false,['decrypt']);
  const key=await crypto.subtle.importKey('raw',await crypto.subtle.decrypt('RSA-OAEP',rsa,surveyBytes(parts[1])),{name:'AES-GCM'},false,['decrypt']);
  const data=surveyBytes(parts[3]),tag=surveyBytes(parts[4]),combined=new Uint8Array(data.length+tag.length);combined.set(data);combined.set(tag,data.length);
  const plain=JSON.parse(decoder.decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:surveyBytes(parts[2]),additionalData:encoder.encode(parts[0]),tagLength:128},key,combined)));
  if(Object.keys(plain).sort().join()!=='form,id,requestId'||plain.id!==header.id||plain.requestId!==header.requestId)throw new Error('설문의 접수 정보가 일치하지 않습니다.');
  return {...plain,header};
}
