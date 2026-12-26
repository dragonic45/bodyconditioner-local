import { createHash, createPublicKey, randomUUID, sign } from "node:crypto";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

const PC_SCHEMA = "BC-DIRECT-OFFICE-1";
const version = "0.3.137";
const uid = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const exact = (obj, fields) => !!obj && typeof obj === 'object' && !Array.isArray(obj) && Object.keys(obj).sort().join(',') === fields;
const signedBytes = p => JSON.stringify([PC_SCHEMA, p.version, p.action, p.requestId, p.nonce, p.target, p.principal, p.authorizationVersion, p.sentAt]);
const hash = input => createHash("sha256").update(input).digest("hex");
const unavailable = () => { throw new Error("DIRECT_STORE_OFFICE_UNAVAILABLE"); };
const endpoint = "https://office.invalid/api/office/pc";

// Only a deliberately enrolled Windows account has the office dispatch credential.
// It is outside the workspace, never part of the installation, UI or app logs.
async function loadConnection() {
  if (process.platform !== "win32" || process.env.BC_STORE_DIRECT_OFFICE !== "1") unavailable();
  const script = [
    "$ErrorActionPreference='Stop'",
    "Add-Type -AssemblyName System.Security",
    "$root=[Environment]::GetFolderPath('LocalApplicationData')",
    "$path=[IO.Path]::Combine($root,'BodyConditioner','DirectOffice','registration-v1.dpapi')",
    "$data=[IO.File]::ReadAllBytes($path)",
    "if ($data.Length -gt 4096) {exit 2}",
    "$context=[Text.Encoding]::UTF8.GetBytes('BC-DIRECT-OFFICE-1')",
    "$clear=[Security.Cryptography.ProtectedData]::Unprotect($data,$context,'CurrentUser')",
    "try{[Console]::Out.Write([Text.Encoding]::UTF8.GetString($clear))}finally{[Array]::Clear($clear,0,$clear.Length)}"
  ].join(";");
  const shell = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const { stdout } = await promisify(execFile)(shell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
    { windowsHide:true, encoding:"utf8", timeout:7500, maxBuffer:4096 });
  return JSON.parse(stdout);
}

function validReply(result, input) {
  if (!exact(result, "data,nonce,ok,requestId,schema") || result.schema !== PC_SCHEMA || result.ok !== true
    || result.nonce !== input.nonce || result.requestId !== input.requestId) return false;
  const d = result.data;
  if (!exact(d,"active,checkedAt,credits,operations,revision,verified") || typeof d.active !== "boolean"
    || !Number.isSafeInteger(d.revision) || d.revision < (d.active ? 1 : 0)
    || typeof d.checkedAt !== "string" || !Number.isFinite(Date.parse(d.checkedAt))
    || Math.abs(Date.now() - Date.parse(d.checkedAt)) > 60000
    || !exact(d.operations,"appointments,surveys") || d.operations.appointments !== d.active || d.operations.surveys !== d.active
    || d.verified !== (input.action === "verify" && d.active)) return false;
  return d.active ? exact(d.credits,"brief,deep,standard") && Object.values(d.credits).every(v => v === 0) : d.credits === null;
}

// Never accepts credentials, routing, actor IDs or pricing from the renderer.
export async function requestDirectStoreOffice({request,identity,organizationId,storeId,accountId,authorizationVersion,assertCurrent}) {
  try {
    if (!exact(request, "action,requestId") || !["status","verify"].includes(request.action) || !uid(request.requestId)
      || ![organizationId,storeId,accountId].every(id => typeof id === "string" && /^[a-zA-Z0-9_:.-]{1,200}$/.test(id))
      || !Number.isSafeInteger(authorizationVersion) || authorizationVersion < 1) unavailable();
    assertCurrent();
    const target = hash("BC-OFFICE-STORE-1/" + organizationId + "/" + storeId);
    const principal = hash("BC-OFFICE-ACTOR-1/" + target + "/" + accountId);
    const spki = createPublicKey(identity.publicKeyPem).export({ type:"spki", format:"der" });
    const fingerprint = hash("sha256:" + createHash("sha256").update(spki).digest("base64url"));
    const config = await loadConnection();
    if (config.schema !== PC_SCHEMA || config.target !== target || config.principal !== principal
      || config.fingerprint !== fingerprint || config.authorizationVersion !== authorizationVersion
      || typeof config.dispatch !== "string" || !/^[A-Za-z0-9._~-]{32,512}$/.test(config.dispatch)) unavailable();
    assertCurrent();
    const packet = {version, action: request.action, requestId: request.requestId, nonce: randomUUID(),
      target, principal, authorizationVersion, sentAt: Date.now()};
    const signature = sign("sha256", Buffer.from(signedBytes(packet)), {key:identity.privateKeyPem, dsaEncoding:"ieee-p1363"}).toString("base64");
    const reply = await fetch(endpoint, { method:"POST", redirect:"error", cache:"no-store",
      signal:AbortSignal.timeout(8000), headers: {"Content-Type":"application/json","OAI-Sites-Authorization":"Bearer " + config.dispatch},
      body:JSON.stringify({...packet, publicKey:spki.toString("base64"),signature}) });
    if (reply.status !== 200 || !reply.headers.get("content-type")?.startsWith("application/json")) unavailable();
    const text = await reply.text();
    if (text.length > 2048) unavailable();
    const result = JSON.parse(text);
    if (!validReply(result, packet)) unavailable();
    assertCurrent();
    return result.data;
  } catch { return unavailable(); }
}
