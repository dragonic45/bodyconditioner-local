import { readFileSync, lstatSync, realpathSync, mkdirSync, chmodSync, openSync, writeFileSync, fsyncSync, closeSync } from "node:fs";
import { dirname, join, isAbsolute } from "node:path";
import { isIP } from "node:net";
import { execFile } from "node:child_process";
import { createHash, createPrivateKey, generateKeyPairSync, randomBytes, randomUUID, X509Certificate } from "node:crypto";
import { createHeadquartersStorageInspector } from "../../server/headquarters/storageInspection.js";
import { validatePublicHeadquartersEndpoint } from "../../server/headquarters/connectionPackage.js";

const fail = code => { throw Object.assign(new Error(code), { code }); };
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).sort().join() === keys.sort().join();
const same = (a, b) => a?.dev === b?.dev && a?.ino === b?.ino;
const privateIp = host => isIP(host) === 4 && (/^10\./.test(host) || /^192\.168\./.test(host)
  || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || host === "127.0.0.1");
const passwordValid = value => typeof value === "string" && value.length >= 12 && value.length <= 256
  && !/[\x00-\x1f\x7f]/.test(value);
const eku = { server: "1.3.6.1.5.5.7.3.1", pc: "1.3.6.1.5.5.7.3.2" };

// Fixed executable + argument array, never a shell. Child diagnostics are not
// returned: OpenSSL errors may contain private paths or configuration material.
function execute(executable, args, { input = "", env = process.env, failureCode = "HQ_CERT_TOOL_FAILED" } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(executable, args, { windowsHide: true, timeout: 15000, maxBuffer: 128 * 1024, encoding: "utf8", env },
      (error, stdout) => error ? reject(Object.assign(new Error(failureCode), { code: failureCode })) : resolve(stdout));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

// Only the NEW, empty output directory is changed. Current user + SYSTEM on
// Windows; owner-only permissions on Linux. Secrets are written AFTER this.
export async function protectNewDirectory(path) {
  if (process.platform === "linux") {
    chmodSync(path, 0o700);
    if ((lstatSync(path).mode & 0o777) !== 0o700) fail("HQ_CERT_PRIVATE_DIRECTORY_REQUIRED");
    return;
  }
  if (process.platform !== "win32") fail("HQ_CERT_PLATFORM_UNSUPPORTED");
  const executable = join(process.env.SystemRoot || "C:\\Windows", "System32/WindowsPowerShell/v1.0/powershell.exe");
  const script = `$ErrorActionPreference='Stop'
$p=$env:BC_HQ_NEW_CERT_DIRECTORY
if (-not [IO.Directory]::Exists($p) -or ([IO.File]::GetAttributes($p) -band [IO.FileAttributes]::ReparsePoint)) { throw 'invalid' }
if ([IO.Directory]::GetFileSystemEntries($p).Length -ne 0) { throw 'not empty' }
$user=[Security.Principal.WindowsIdentity]::GetCurrent().User
$system=[Security.Principal.SecurityIdentifier]::new('S-1-5-18')
$acl=[Security.AccessControl.DirectorySecurity]::new()
$acl.SetAccessRuleProtection($true,$false)
foreach ($sid in @($user,$system)) {
  $rule=[Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit, ObjectInherit','None','Allow')
  $acl.AddAccessRule($rule)
}
[IO.Directory]::SetAccessControl($p,$acl)
$check=[IO.Directory]::GetAccessControl($p)
if (-not $check.AreAccessRulesProtected) { throw 'not protected' }
$rules=@($check.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
if ($rules.Count -lt 1) { throw 'no rule' }
foreach ($rule in $rules) {
  if ($rule.AccessControlType -ne 'Allow' -or $rule.IsInherited -or $rule.IdentityReference.Value -notin @($user.Value,$system.Value)) { throw 'unexpected rule' }
}
'PRIVATE'`;
  if ((await execute(executable, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
    { env: { ...process.env, BC_HQ_NEW_CERT_DIRECTORY: path }, failureCode: "HQ_CERT_PRIVATE_DIRECTORY_REQUIRED" })).trim() !== "PRIVATE") fail("HQ_CERT_PRIVATE_DIRECTORY_REQUIRED");
}

export function writeExclusive(path, bytes) {
  const fd = openSync(path, "wx", 0o600);
  try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
}

// Operator-only, offline preparation. Not imported by a server route, startup,
// PC renderer or updater. No CA/key discovery, replacement, trust installation,
// account/PC approval, database mutation, listener, download or cloud API call.
export async function prepareHeadquartersCertificates(filename, { now = () => Date.now() } = {}) {
  const inspect = createHeadquartersStorageInspector(), watched = new Map();
  const clock = () => { const at = now(); if (!Number.isSafeInteger(at) || at <= 0) fail("HQ_CERT_CLOCK_INVALID"); return at; };
  const read = (path, limit = 1024 * 1024) => {
    const checked = inspect(path);
    if (checked.info.size < 1 || checked.info.size > limit) fail("HQ_CERT_INPUT_INVALID");
    const bytes = readFileSync(checked.path), after = lstatSync(checked.path);
    if (after.isSymbolicLink() || !same(checked.info, after) || checked.info.size !== after.size || checked.info.mtimeMs !== after.mtimeMs) fail("HQ_CERT_CHANGED");
    watched.set(checked.path, { info: after, canonical: realpathSync(checked.path), hash: hash(bytes) });
    return bytes;
  };
  let input;
  try { input = JSON.parse(read(filename).toString("utf8")); }
  catch (error) { if (error.code?.startsWith("HQ_")) throw error; fail("HQ_CERT_INPUT_INVALID"); }
  const fields = ["schema", "kind", "label", "outputDirectory", "validDays", "opensslPath"];
  if (["server", "pc"].includes(input?.kind)) fields.push("issuerCertificatePath", "issuerKeyPath");
  if (input?.kind === "server") fields.push("host", ...(Object.hasOwn(input, "publicEndpoint") ? ["publicEndpoint"] : []));
  if (!exact(input, fields) || input.schema !== "BC-HQ-CERTIFICATE-1" || !["authority", "server", "pc"].includes(input.kind)
    || typeof input.label !== "string" || !input.label.trim() || input.label.length > 80 || /[\x00-\x1f\x7f]/.test(input.label)
    || !Number.isInteger(input.validDays) || input.validDays < 1 || input.validDays > 3650
    || typeof input.opensslPath !== "string" || !isAbsolute(input.opensslPath)) fail("HQ_CERT_INPUT_INVALID");
  if (input.kind === "server" && !privateIp(input.host)) fail("HQ_CERT_HOST_INVALID");
  const identities = input.kind === "server" ? [input.host] : [];
  if (Object.hasOwn(input, "publicEndpoint")) {
    validatePublicHeadquartersEndpoint(input.publicEndpoint);
    identities.push(new URL(input.publicEndpoint).hostname);
  }
  const output = inspect(input.outputDirectory, { directory: true, allowMissing: true });
  if (output.info) fail("HQ_CERT_OUTPUT_EXISTS");
  const parent = dirname(output.path), parentInfo = lstatSync(parent), parentCanonical = realpathSync(parent);
  if (parentInfo.isSymbolicLink()) fail("HQ_CERT_OUTPUT_INVALID");
  read(input.opensslPath, 64 * 1024 * 1024);
  const opensslEnvironment = { ...process.env, OPENSSL_CONF: process.platform === "win32" ? "NUL" : "/dev/null" };
  delete opensslEnvironment.OPENSSL_ENGINES; delete opensslEnvironment.OPENSSL_MODULES;
  const openssl = (args, passphrase = "") => execute(input.opensslPath, args, { env: opensslEnvironment, input: passphrase ? `${passphrase}\n` : "",
    failureCode: `HQ_CERT_OPENSSL_${args[0].toUpperCase()}_FAILED` });
  const version = (await openssl(["version"])).trim();
  if (!/^OpenSSL 3\.\d+\.\d+(?:[ -]|$)/.test(version) || version.length > 160) fail("HQ_CERT_OPENSSL_3_REQUIRED");
  let issuer, issuerPem, issuerKey;
  if (input.kind !== "authority") {
    issuerPem = read(input.issuerCertificatePath); issuerKey = read(input.issuerKeyPath);
    try { issuer = new X509Certificate(issuerPem); }
    catch { fail("HQ_CERT_ISSUER_INVALID"); }
    const algorithm = issuer.publicKey.asymmetricKeyType, details = issuer.publicKey.asymmetricKeyDetails;
    const strongKey = algorithm === "ec" && details?.namedCurve === "prime256v1" || algorithm === "rsa" && details?.modulusLength >= 2048;
    if (!issuer.ca || !strongKey || !issuer.verify(issuer.publicKey) || !issuer.checkIssued(issuer)
      || !/^-----BEGIN ENCRYPTED PRIVATE KEY-----/.test(issuerKey.toString("utf8"))) fail("HQ_CERT_ISSUER_INVALID");
  }
  const checkValidity = () => {
    const at = clock();
    if (issuer && (Date.parse(issuer.validFrom) > at || Date.parse(issuer.validTo) <= at
      || at + input.validDays * 86400000 > Date.parse(issuer.validTo))) fail("HQ_CERT_ISSUER_VALIDITY");
  };
  checkValidity();
  const at = clock();
  const view = { kind: input.kind, label: input.label, outputDirectory: output.path, validDays: input.validDays,
    identities, issuerFingerprint256: issuer?.fingerprint256 ?? null, opensslVersion: version,
    reviewId: randomUUID(), reviewExpiresAt: at + 5 * 60000 };
  const review = Object.freeze({ ...view, identities: Object.freeze([...identities]), reviewHash: hash(JSON.stringify(view)) });
  let closed = false, working = false, createdInfo;
  function assertCurrent() {
    if (closed || clock() < at || clock() >= review.reviewExpiresAt) fail("HQ_CERT_REVIEW_REQUIRED");
    for (const [path, before] of watched) {
      const checked = inspect(path);
      if (!same(before.info, checked.info) || before.canonical !== realpathSync(path) || before.hash !== hash(readFileSync(path))) fail("HQ_CERT_CHANGED");
    }
    if (!same(parentInfo, lstatSync(parent)) || parentCanonical !== realpathSync(parent)) fail("HQ_CERT_CHANGED");
    const current = inspect(output.path, { directory: true, allowMissing: true }).info;
    if (createdInfo ? !current || !same(createdInfo, current) : current) fail(createdInfo ? "HQ_CERT_CHANGED" : "HQ_CERT_OUTPUT_EXISTS");
    checkValidity();
  }
  return {
    review,
    cancel() { closed = true; if (!working) { issuerKey?.fill(0); issuerKey = null; } return { cancelled: true }; },
    async complete(passphrase, confirmation) {
      if (working) fail("HQ_CERT_BUSY");
      if (!exact(confirmation, ["confirmed", "reviewId", "reviewHash"]) || confirmation.confirmed !== true
        || confirmation.reviewId !== review.reviewId || confirmation.reviewHash !== review.reviewHash) fail("HQ_CERT_REVIEW_REQUIRED");
      if (!passwordValid(passphrase)) fail("HQ_CERT_PASSPHRASE_INVALID");
      assertCurrent(); working = true;
      let generatedKey;
      try {
        if (issuer) {
          try { if (!issuer.checkPrivateKey(createPrivateKey({ key: issuerKey, passphrase }))) fail("HQ_CERT_ISSUER_KEY_INVALID"); }
          catch { fail("HQ_CERT_ISSUER_KEY_INVALID"); }
        }
        // Reserve before writing; even a failed issuance is never overwritten.
        try { mkdirSync(output.path, { recursive: false, mode: 0o700 }); }
        catch (error) { fail(error.code === "EEXIST" ? "HQ_CERT_OUTPUT_EXISTS" : "HQ_CERT_OUTPUT_UNAVAILABLE"); }
        createdInfo = lstatSync(output.path);
        await protectNewDirectory(output.path); assertCurrent();
        const authority = input.kind === "authority", prefix = authority ? "authority" : input.kind;
        const keyPath = join(output.path, `${prefix}-key.pem`), certPath = join(output.path, `${prefix}.pem`);
        const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
        generatedKey = Buffer.from(privateKey.export({ type: "pkcs8", format: "pem", ...(authority ? { cipher: "aes-256-cbc", passphrase } : {}) }));
        writeExclusive(keyPath, generatedKey); generatedKey.fill(0); generatedKey = null;
        const extensions = authority ? ["basicConstraints=critical,CA:TRUE,pathlen:0", "keyUsage=critical,keyCertSign,cRLSign"]
          : ["basicConstraints=critical,CA:FALSE", "keyUsage=critical,digitalSignature", `extendedKeyUsage=${input.kind === "server" ? "serverAuth" : "clientAuth"}`,
            ...(identities.length ? [`subjectAltName=${identities.map(host => `${isIP(host) ? "IP" : "DNS"}:${host}`).join(",")}`] : [])];
        const configPath = join(output.path, "issuance.cnf");
        writeExclusive(configPath, `[req]\nprompt=no\ndistinguished_name=dn\n[dn]\nCN=BodyConditioner ${prefix}\n[certificate]\n${extensions.join("\n")}\nsubjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid:always\n`);
        const serial = `0x${randomBytes(16).toString("hex")}`;
        let pem;
        if (authority) {
          pem = await openssl(["req", "-new", "-x509", "-sha256", "-batch", "-key", keyPath, "-passin", "stdin", "-config", configPath,
            "-extensions", "certificate", "-days", String(input.validDays), "-set_serial", serial], passphrase);
        } else {
          const csrPath = join(output.path, "request.pem");
          writeExclusive(csrPath, await openssl(["req", "-new", "-sha256", "-batch", "-key", keyPath, "-config", configPath]));
          assertCurrent();
          pem = await openssl(["x509", "-req", "-sha256", "-in", csrPath, "-CA", input.issuerCertificatePath, "-CAkey", input.issuerKeyPath,
            "-passin", "stdin", "-set_serial", serial, "-days", String(input.validDays), "-extfile", configPath, "-extensions", "certificate"], passphrase);
        }
        assertCurrent();
        const cert = new X509Certificate(pem), root = issuer || cert;
        if (!cert.checkPrivateKey(privateKey) || cert.ca !== authority || !cert.checkIssued(root) || !cert.verify(root.publicKey)
          || Date.parse(cert.validFrom) > clock() || Date.parse(cert.validTo) <= clock()
          || issuer && Date.parse(cert.validTo) > Date.parse(issuer.validTo)
          || !authority && (cert.keyUsage?.length !== 1 || cert.keyUsage[0] !== eku[input.kind])
          || identities.some(host => !(isIP(host) ? cert.checkIP(host) : cert.checkHost(host, { subject: "never", partialWildcards: false })))) fail("HQ_CERT_RESULT_INVALID");
        writeExclusive(certPath, pem);
        if (issuerPem) writeExclusive(join(output.path, "authority.pem"), issuerPem);
        const manifest = { schema: "BC-HQ-CERTIFICATE-RESULT-1", complete: true, kind: input.kind, label: input.label,
          createdAt: new Date(clock()).toISOString(), validFrom: cert.validFrom, validTo: cert.validTo, fingerprint256: cert.fingerprint256,
          issuerFingerprint256: root.fingerprint256, identities, opensslVersion: version,
          files: [{ name: `${prefix}.pem`, sha256: hash(pem) }, { name: `${prefix}-key.pem`, sha256: hash(readFileSync(keyPath)) }],
          privateDirectoryProtected: true, authorityKeyEncrypted: authority, leafKeyRequiresPrivateStorage: !authority,
          registered: false, installed: false, operationalReady: false };
        assertCurrent(); writeExclusive(join(output.path, "certificate-result.json"), `${JSON.stringify(manifest, null, 2)}\n`);
        return { ...manifest, outputDirectory: output.path };
      } catch (error) {
        // A directory without certificate-result.json is incomplete. Leave only
        // our protected files for explicit operator review, never erase paths.
        if (error.code?.startsWith("HQ_")) throw error;
        fail("HQ_CERT_CREATION_FAILED");
      } finally { working = false; closed = true; passphrase = null; generatedKey?.fill(0); issuerKey?.fill(0); issuerKey = null; }
    },
  };
}
