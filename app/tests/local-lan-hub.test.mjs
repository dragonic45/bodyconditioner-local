import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join, resolve } from "node:path";
import { registerHooks } from "node:module";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { localHubOverrides } from "../scripts/lib/localHubRuntime.mjs";
import { benefitBindingFromStatus } from "../src/native/benefitNativeClient.js";

// Source tests use the packager's exact replacements, scoped to this test
// process. The build acceptance step exercises the unmodified extracted files.
const base = dirname(dirname(fileURLToPath(import.meta.url)));
const staged = process.env.BC_TEST_LOCAL_RUNTIME;
const root = staged ? resolve(staged) : base;
const url = name => pathToFileURL(join(root, name)).href;
if (!staged) {
  const replacements = new Map(Array.from(await localHubOverrides(base), ([name, source]) => [url(name), source]));
  registerHooks({load(file, context, next) {
    return replacements.has(file) ? {format:"module", source:replacements.get(file), shortCircuit:true} : next(file, context);
  }});
}
assert.equal((await import(url("src/domain/localRuntime.js"))).LOCAL_RUNTIME, true);
const {computePublicKeyFingerprint, createLocalHub, createSyntheticSecurityStore, startDesktopBridgeServer} =
  await import(url("server/local-hub/index.js"));

test("local PC setup, lost creation reply, staff PIN, restart and LAN-only permissions", async t => {
  const dir = await mkdtemp(join(tmpdir(), "bc-lan-bootstrap-"));
  const realmId = "demo-paired-fold";
  const token = "X".repeat(43);
  const storeName = "로컬 검수실";
  const staffId = "local-b";
  const pin = "215964";
  const ownerPin = "419563";
  let store, hub, bridge;
  async function start() {
    store = createSyntheticSecurityStore({databasePath:join(dir, "security.sqlite"), realmId, securityPepper:"test-only-security-pepper-long-enough-32"});
    hub = createLocalHub({databasePath:join(dir, "hub.sqlite"), realmId});
    bridge = await startDesktopBridgeServer({hub, securityStore:store, token, identityPath:join(dir,"desktop-device.json"),port:0});
  }
  async function stop() {
    await bridge?.close();
    store?.close();
    hub?.close();
    bridge = store = hub = null;
  }
  t.after(async () => {
    await stop();
    assert.equal(dirname(dir), resolve(tmpdir()));
    await rm(dir, {recursive:true, force:true});
  });
  // If LAN code attempts to parse a prior uplink, initialization must fail.
  await writeFile(join(dir, "headquarters-uplink.json"), "invalid test config");
  await start();
  async function call(action, payload = {}, allowed = true) {
    const response = await fetch(bridge.url, {method:"POST",headers:{"Content-Type":"application/json","X-BC-Desktop-Token":token},
      body:JSON.stringify({contractVersion:1, action, payload, syntheticDataOnly:true, realCustomerDataAllowed:false})});
    const body = await response.json();
    assert.equal(body.ok, allowed, action+" HTTP "+response.status+" "+(body.errorCode || ""));
    assert.equal(JSON.stringify(body).includes(ownerPin),false);
    assert.equal(JSON.stringify(body).includes(pin),false);
    return allowed ? body.result : body.errorCode;
  }
  const initial = await call("first-owner-status");
  assert.equal(initial.available, true);
  for (const entry of ["socialEntry","emailEntry","selfRegistration"]) assert.equal(initial[entry].enabled,false);
  const owner = {displayName:"원장", pin:ownerPin, storeName};
  await call("create-first-owner",{...owner, storeName:"  "},false);
  assert.equal((await call("first-owner-status")).available,true);
  await call("create-first-owner",owner);
  assert.equal((await call("first-owner-status")).storeName,storeName);
  await call("create-first-owner",{...owner, storeName:"다른 매장"},false);
  const list = (await call("staff-directory")).staffMembers;
  assert.equal(list.length,1);
  const director = list[0];
  assert.equal(director.role,"director");
  await call("authenticate",{staffId:director.id,pin:ownerPin});
  const offer = bridge.issuePairingCodeForCurrentManager();
  assert.equal(offer.ok,true);
  const {publicKey} = generateKeyPairSync("ec",{namedCurve:"P-256"});
  const publicKeyPem = publicKey.export({type:"spki",format:"pem"});
  const tablet = store.pairDevice({code:offer.pairingCode, publicKeyPem,
    displayedFingerprint:computePublicKeyFingerprint(publicKeyPem), platform:"android", name:"검수 태블릿"});
  assert.equal(tablet.ok,true);
  const context = () => store.customerTerminalPcContext({sourceDeviceId:bridge.deviceId,deviceId:tablet.deviceId,localStoreId:director.storeId});
  assert.equal(context()?.actorId,director.id);
  assert.equal(store.approveSignedInMobileAccount({deviceId:tablet.deviceId,sessionId:"no-mobile-login"}),null);
  const staff = {action:"create",staffId,input:{displayName:"검수 직원",role:"therapist",employmentState:"active",pin}};
  await call("manage-staff", {...staff, input:{...staff.input,role:"hq"}},false);
  const saved = await call("manage-staff",staff);
  assert.equal(saved.staff.id,staffId);
  await call("logout");
  assert.equal(context(),null);
  await stop();
  await start();
  assert.equal((await call("first-owner-status")).storeName,storeName);
  assert.deepEqual((await call("staff-directory")).staffMembers.map(x => x.id).sort(),[director.id,staffId].sort());
  await call("authenticate",{staffId,pin:"753912"},false);
  await call("authenticate",{staffId,pin});
  assert.equal(context(),null);
  const status = await call("status");
  const expected = benefitBindingFromStatus({...status,nativeAvailable:true});
  assert.ok(expected);
  const request = {action:"issue", requestId:randomUUID(), supportsFreeLight:true, supportsRoleFeatureAccess:true};
  const result = await call("store-work-entitlement-exchange",{expected,request});
  assert.equal(result.data.freshness, "local_operation");
  assert.equal(result.data.proof,null);
  await call("store-work-entitlement-exchange",{expected,request:{...request,supportsRoleFeatureAccess:false}},false);
  for (const action of ["store-subscription-exchange","store-trial-exchange","store-plan-exchange","email-entry","social-entry"])
    await call(action,{},false);
  await call("manage-staff",{...staff,staffId:"another"},false);
  const trail = JSON.stringify(store.listAuditEvents());
  assert.equal(trail.includes(ownerPin) || trail.includes(pin),false);
  await call("logout");
});
