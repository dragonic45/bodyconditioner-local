import { STORE_NAMES } from '../domain/clinic.js';
import { assertStrictTransaction } from './durableTransactions.js';
const id = receipt => `das-edit:${receipt.id}`;
const fail = () => { throw Object.assign(new Error('임시 기록의 원본과 저장 확인 내용이 다릅니다. 원본은 보관됩니다.'), { code: 'STORAGE_EDIT_ACK_MISMATCH' }); };
const cleanupBlocked = () => {
  throw Object.assign(new Error('고객정보 정리 대상에 포함된 임시 원본입니다. 현재 기록을 다시 열어 저장해주세요.'), { code: 'CUSTOMER_DATA_REQUEST_CLEANUP_PENDING' });
};
const request = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
function validate(receipt) {
  if (!receipt || !/^[a-f\d-]{36}$/i.test(receipt.id) || !/^[a-f\d]{64}$/.test(receipt.digest) || !/^[a-f\d]{32}$/.test(receipt.workspaceId)) fail();
}
export async function readEditReceipt(tx, receipt) {
  if (!receipt) return null;
  validate(receipt); assertStrictTransaction(tx);
  const saved = await request(tx.objectStore(STORE_NAMES.syncMeta).get(id(receipt)));
  if (saved && (saved.digest !== receipt.digest || saved.workspaceId !== receipt.workspaceId || saved.database !== tx.db.name)) fail();
  if (saved?.result?.customerDataRequestRedacted === true) cleanupBlocked();
  return saved ?? null;
}
export function writeEditReceipt(tx, receipt, result) {
  if (!receipt) return;
  validate(receipt); assertStrictTransaction(tx);
  tx.objectStore(STORE_NAMES.syncMeta).put({ id: id(receipt), editId: receipt.id, digest: receipt.digest, workspaceId: receipt.workspaceId,
    database: tx.db.name, durability: 'strict', result: structuredClone(result) });
}
export async function verifyEditCommit(db, receipt) {
  validate(receipt);
  const tx = db.transaction(STORE_NAMES.syncMeta, 'readonly');
  const done = new Promise((resolve,reject) => { tx.oncomplete=resolve;tx.onabort=tx.onerror=()=>reject(tx.error); });
  const saved = await request(tx.objectStore(STORE_NAMES.syncMeta).get(id(receipt))); await done;
  if (!saved || saved.digest!==receipt.digest || saved.workspaceId!==receipt.workspaceId || saved.database!==db.name || saved.durability!=='strict') fail();
  if (saved.result?.customerDataRequestRedacted === true) cleanupBlocked();
  return { id: receipt.id, digest: saved.digest, workspaceId: saved.workspaceId, database: db.name, durability: saved.durability };
}
