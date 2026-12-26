import {DatabaseSync} from 'node:sqlite';
import {signatureFail} from '../../src/domain/customerSignatures.js';
const fail=()=>signatureFail('CUSTOMER_SIGNATURE_INVALID','현재 기기의 모델 표시 정보를 확인해 주세요.');
export function createCustomerDevicePresentations({databasePath,realmId,storeId,now=()=>new Date()}) {
  const db=new DatabaseSync(databasePath,{timeout:5000});
  db.exec(`CREATE TABLE IF NOT EXISTS customer_device_presentations(
    realm_id TEXT NOT NULL,store_id TEXT NOT NULL,device_id TEXT NOT NULL,
    manufacturer TEXT NOT NULL,model TEXT NOT NULL,kind TEXT NOT NULL,last_response_at TEXT NOT NULL,
    PRIMARY KEY(realm_id,store_id,device_id));`);
  return {
    observe(value,context){
      if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join()!=='kind,manufacturer,model'
        ||!['tablet','phone'].includes(value.kind)||[value.manufacturer,value.model].some(v=>typeof v!=='string'||!v.trim()||v.length>80||/[\u0000-\u001f\u007f]/.test(v))
        ||context.realmId!==realmId||context.storeId!==storeId||typeof context.deviceId!=='string')fail();
      context.assertCurrent?.();
      db.prepare(`INSERT INTO customer_device_presentations VALUES(?,?,?,?,?,?,?) ON CONFLICT(realm_id,store_id,device_id)
        DO UPDATE SET manufacturer=excluded.manufacturer,model=excluded.model,kind=excluded.kind,last_response_at=excluded.last_response_at`)
        .run(realmId,storeId,context.deviceId,value.manufacturer.trim(),value.model.trim(),value.kind,new Date(now()).toISOString());
    },
    decorate(devices){return devices.map(device=>{
      const value=db.prepare('SELECT * FROM customer_device_presentations WHERE realm_id=? AND store_id=? AND device_id=?').get(realmId,storeId,device.deviceId);
      const customerOnly=!!db.prepare('SELECT 1 FROM customer_terminal_devices WHERE realm_id=? AND store_id=? AND device_id=?').get(realmId,storeId,device.deviceId);
      if(!value&&!customerOnly)return device;
      const model=value?(value.model.toLowerCase().startsWith(value.manufacturer.toLowerCase())?value.model:`${value.manufacturer} ${value.model}`):device.displayName;
      return {...device,displayName:model,customerOnly,...(value?{deviceKind:value.kind,lastResponseAt:value.last_response_at}:{})};
    });},
    close(){db.close();}
  };
}
