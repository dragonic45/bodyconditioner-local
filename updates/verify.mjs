import { createHash, verify } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { basename, join } from 'node:path';
import assert from 'node:assert/strict';

const key = { key:Buffer.from('MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAErzJFUgPw2w3YCsutWXc2VbHRUvDglVV1q6s2auaRWZ1Gly35yeT+JMWdJYP2Mr3p9BzQf1IIGIoi2BgIH7RmXQ==', 'base64'), type:'spki', format:'der' };
const json = async file => JSON.parse(await readFile(file, 'utf8'));
const config = await json(new URL('../app/src-tauri/platform-release.json',import.meta.url));
const { android, windows } = config;
const feed = process.argv[2] ?? fileURLToPath(new URL('.',import.meta.url));
const tag = 'v' + windows.version + '-local.1';
const decode = s => {
  const bytes = Buffer.from(s,'base64');
  assert.equal(bytes.toString('base64'),s);
  return bytes;
};
const digest = async p => {
  const h = createHash('sha256');
  for await (const b of createReadStream(p)) h.update(b);
  return h.digest('hex');
};
for (const platform of ['windows','android']) {
  const pc = platform === 'windows';
  const path = join(feed, platform + '.json');
  assert.ok((await stat(path)).size <= 16384);
  const envelope = await json(path);
  assert.deepEqual(Object.keys(envelope).sort(),['payload','signature']);
  const raw = decode(envelope.payload);
  assert.ok(verify('sha256', raw, key, decode(envelope.signature)), 'Untrusted release');
  const item = JSON.parse(raw.toString('utf8'));
  const version = pc ? windows.version : android.versionName;
  const versionCode = pc ? 0 : android.versionCode;
  const appId = pc ? 'kr.co.bodyconditioner.charting.local' : android.packageId;
  const file = 'BodyConditioner-Local-' + version + (pc ? '-x64-setup.exe' : '-' + versionCode + '-arm64.apk');
  assert.deepEqual(item,{schema:1,platform,appId,version,versionCode,tag,file,bytes:item.bytes,sha256:item.sha256});
  assert.match(item.sha256,/^[0-9a-f]{64}$/);
  assert.ok(Number.isSafeInteger(item.bytes) && item.bytes > 0);
  if (!pc) {
    assert.equal(item.sha256, android.sha256.toLowerCase());
    assert.equal(item.bytes, android.bytes);
  }
  const asset = process.argv[pc?3:4];
  if (asset) {
    assert.equal(basename(asset),file);
    assert.equal((await stat(asset)).size,item.bytes);
    assert.equal(await digest(asset),item.sha256);
  }
  console.log(platform,version,asset ? 'signature and file verified' : 'signature verified');
}
