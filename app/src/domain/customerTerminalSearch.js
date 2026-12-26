const fail=message=>{throw Object.assign(new Error(message),{code:'CUSTOMER_TERMINAL_INVALID'});};
export function terminalCustomerSearch(input={}) {
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!['query','unsignedOnly'].includes(key))
    ||typeof input.query!=='string'||input.unsignedOnly!==undefined&&typeof input.unsignedOnly!=='boolean')fail('고객 이름 또는 연락처를 입력해 주세요.');
  const query=input.query.normalize('NFKC').trim();
  if(query.length<2||query.length>80||/[\u0000-\u001f\u007f]/.test(query)
    ||/^[-\d\s()+.]+$/.test(query)&&query.replace(/\D/g,'').length<4)fail('이름은 두 글자 이상, 연락처는 네 자리 이상 입력해 주세요.');
  return {query,unsignedOnly:input.unsignedOnly!==false};
}
export function terminalCustomerChoice(customer,unsignedCount) {
  const digits=String(customer.phone||customer.phoneNormalized||'').replace(/\D/g,'');
  return {id:customer.id,name:customer.name||'이름 미입력',phoneLabel:digits.length>=7?`${digits.slice(0,3)}-****-${digits.slice(-4)}`:'연락처 미등록',unsignedCount};
}
