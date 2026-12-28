// Test-only SQLite fixture. No device, location, PIN or local store is read.
import { strict as assert } from "node:assert";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { registerHooks } from "node:module";
import { localHubOverrides } from "../scripts/lib/localHubRuntime.mjs";

const root = resolve(process.env.BC_TEST_LOCAL_RUNTIME || join(import.meta.dirname, ".."));
const url = name => pathToFileURL(join(root, name)).href;
if (!process.env.BC_TEST_LOCAL_RUNTIME) {
  const sources = new Map(Array.from(await localHubOverrides(root), ([name, contents]) => [url(name), contents]));
  registerHooks({load(file, ctx, next) {
    return sources.has(file) ? {format:"module", source:sources.get(file), shortCircuit:true} : next(file, ctx);
  }});
}
const {createLocalHub} = await import(url("server/local-hub/index.js"));

test("store mobile refresh paginates only visible programs, including empty, sparse and final pages", async t => {
  const dir = await mkdtemp(join(tmpdir(),"local-program-cursor-"));
  const databasePath = join(dir,"test.sqlite");
  const realmId = "demo-paired-fold";
  const hub = createLocalHub({databasePath,realmId});
  const db = new DatabaseSync(databasePath);
  t.after(async () => {db.close();hub.close();await rm(dir,{recursive:true,force:true});});
  const insert = db.prepare(`INSERT INTO change_log (
    server_seq,realm_id,transaction_id,transaction_index,transaction_size,operation_id,store_name,
    record_id,record_revision,tombstone,payload_hash,change_json,committed_at_hub)
    VALUES (?,?,?,0,1,?,?,?,1,0,'test',?,?)`);
  function add(seq, storeName="customerWorkspaces", storeId="A"){
    const id="synthetic-"+seq;
    const change={realmId,storeName,serverSeq:seq,recordId:id,payload:{storeId}};
    insert.run(seq,realmId,id,id,storeName,id,JSON.stringify(change),new Date().toISOString());
  }
  function read(after, expected, more, high=null, limit=1) {
    const page=hub.pull({requestedRealmId:realmId,afterServerSeq:after,highWatermarkServerSeq:high,limit,
      programScope:{storeId:"A",priorCopy:false}});
    assert.deepEqual(page.changes.map(row=>row.serverSeq),expected);
    assert.equal(page.nextAfterServerSeq,expected.at(-1) ?? after);
    assert.equal(page.hasMore,more);
    assert.ok(!more || (expected.length && page.nextAfterServerSeq<page.highWatermarkServerSeq));
    return page.highWatermarkServerSeq;
  }
  add(1);add(2,"programs","B");
  read(0,[],false);
  add(3,"programs");add(4);add(5,"programs");add(6);
  const top=read(0,[3],true);
  add(7,"programs");
  read(3,[5],false,top);
  read(5,[],false,top);
  read(5,[7],false);
  read(0,[3,5,7],false,null,5);
  read(0,[],false,0);
  assert.equal(hub.pull({requestedRealmId:realmId}).changes.length,7);
});
