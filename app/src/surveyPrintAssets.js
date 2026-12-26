export async function waitForSurveyPrintAssets(root,{timeoutMs=10000}={}) {
  if(!root)throw Error('인쇄할 설문을 다시 열어 주세요.');
  let timer;
  const ready=async()=>{
    await root.ownerDocument.fonts?.ready;
    await Promise.all([...root.querySelectorAll('img')].map(async image=>{
      if(typeof image.decode==='function')await image.decode();
      else if(!image.complete)await new Promise((resolve,reject)=>{image.addEventListener('load',resolve,{once:true});image.addEventListener('error',reject,{once:true});});
      if(!image.naturalWidth)throw Error('설문 그림을 불러오지 못했습니다. 다시 출력해 주세요.');
    }));
  };
  try{await Promise.race([ready(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('인쇄용 글꼴·그림 준비가 지연됐습니다. 다시 출력해 주세요.')),timeoutMs);})]);}finally{clearTimeout(timer);}
}
