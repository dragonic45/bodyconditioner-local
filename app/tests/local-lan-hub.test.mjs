import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join, resolve } from "node:path";
import { registerHooks } from "node:module";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { assertLocalHubStage, localHubOverrides, localHubSourcePlan } from "../scripts/lib/localHubRuntime.mjs";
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
const {computePublicKeyFingerprint, createLocalHub, createSyntheticSecurityStore, DESKTOP_BRIDGE_COMMANDS, startDesktopBridgeServer} =
  await import(url("server/local-hub/index.js"));

test("local hub rejects duplicate sources and refuses a stale stage without deleting it", async t => {
  const source = "server/local-hub/desktopBridge.js";
  assert.throws(() => localHubSourcePlan([source, source.toUpperCase()]), /Duplicate/);
  const dir = await mkdtemp(join(tmpdir(), "bc-lan-stage-"));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const stale = "server/local-hub/storeSubscriptionSiteBridge.js";
  assert.throws(() => localHubSourcePlan([stale]), /retired/);
  await mkdir(dirname(join(dir, stale)), {recursive:true});
  await writeFile(join(dir, stale), "old stage");
  await assert.rejects(assertLocalHubStage(dir), /LOCAL_RUNTIME_CLEAN_STAGE_REQUIRED/);
  assert.equal(await readFile(join(dir, stale), "utf8"), "old stage");
});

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
  async function call(action, payload = {}, allowed = true, expectedStatus) {
    const response = await fetch(bridge.url, {method:"POST",headers:{"Content-Type":"application/json","X-BC-Desktop-Token":token},
      body:JSON.stringify({contractVersion:1, action, payload, syntheticDataOnly:true, realCustomerDataAllowed:false})});
    const body = await response.json();
    if (expectedStatus !== undefined) assert.equal(response.status,expectedStatus,action);
    assert.equal(body.ok, allowed, action+" HTTP "+response.status+" "+(body.errorCode || ""));
    assert.equal(JSON.stringify(body).includes(ownerPin),false);
    assert.equal(JSON.stringify(body).includes(pin),false);
    return allowed ? body.result : body.errorCode;
  }
  async function checkRemovedRoutes() {
    for (const key of ["storePaymentMethodRegistration","storeSubscriptionExchange","storeTrialExchange","storePlanExchange"]) {
      assert.equal(key in bridge,false,key);
    }
    for (const action of ["store-subscription-exchange","store-trial-exchange","store-plan-exchange",
      "store-payment-method-registration","store-subscription-site","store-support-site",
      "central-email-entry","social-entry","store-self-registration"]) {
      assert.equal(DESKTOP_BRIDGE_COMMANDS.includes(action),false,action);
      assert.equal(await call(action,{},false,403),"EDITION_ACTION_UNAVAILABLE",action);
    }
    assert.equal(await call("social-login",{action:"resume-entry"},false,403),"EDITION_ACTION_UNAVAILABLE");
    assert.equal(await call("business-exchange",{request:{action:"directory.releaseVerification.start"}},false,403),
      "EDITION_ACTION_UNAVAILABLE");
    for (const path of ["store-payment-method-registration","store-payment-method-registration/callback",
      "store-payment-method-registration/result","store-subscription-site/redeem","store-subscription-site/exchange",
      "store-support-site/redeem","store-support-site/exchange"]) {
      const response = await fetch(new URL("/desktop/v1/"+path,bridge.url),{method:"POST",redirect:"error"});
      assert.equal(response.status,403,path);
      assert.equal((await response.json()).errorCode,"EDITION_ACTION_UNAVAILABLE",path);
    }
  }
  await checkRemovedRoutes();
  const initial = await call("first-owner-status");
  assert.equal(initial.available, true);
  for (const entry of ["socialEntry","emailEntry","selfRegistration"]) assert.equal(initial[entry].enabled,false);
  const owner = {displayName:"first_owner", pin:ownerPin, storeName, ownerId:"first_owner"};
  await call("create-first-owner",{...owner,ownerId:"bad id"},false);
  await call("create-first-owner",{...owner, storeName:"  "},false);
  assert.equal((await call("first-owner-status")).available,true);
  await call("create-first-owner",owner);
  assert.equal((await call("first-owner-status")).storeName,storeName);
  await call("create-first-owner",{...owner, storeName:"다른 매장"},false);
  const list = (await call("staff-directory")).staffMembers;
  assert.equal(list.length,1);
  const director = list[0];
  assert.equal(director.role,"director");
  assert.equal(director.id,"first_owner");
  await call("authenticate",{staffId:director.id,pin:ownerPin});
  await checkRemovedRoutes();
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
  await checkRemovedRoutes();
  await call("email-entry",{},false);
  await call("manage-staff",{...staff,staffId:"another"},false);
  const trail = JSON.stringify(store.listAuditEvents());
  assert.equal(trail.includes(ownerPin) || trail.includes(pin),false);
  await call("logout");
});
