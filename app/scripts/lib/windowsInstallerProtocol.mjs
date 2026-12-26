import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, lstat, realpath } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';

export const WINDOWS_INSTALLER_PROTOCOL = 'BC-WINDOWS-CONTROLLED-UPDATE-1';
export const WINDOWS_INSTALLER_OPTION = '/BC-CONTROLLED-UPDATE-v1';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const fail = () => { throw Object.assign(new Error('RELEASE_INSTALLER_PROTOCOL_INVALID'), { code: 'RELEASE_INSTALLER_PROTOCOL_INVALID' }); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const hooks = ['installer-hooks.nsh', 'controlled-update.nsh'];
async function physical(file) {
  file = path.resolve(file);
  for (let current = file; ; current = path.dirname(current)) {
    const s = await lstat(current);
    if (s.isSymbolicLink() || (current === file ? !s.isFile() : !s.isDirectory())
      || (await realpath(current)).toLowerCase() !== current.toLowerCase()) fail();
    if (path.dirname(current) === current) break;
  }
  const before = await lstat(file, { bigint: true }), bytes = await readFile(file), after = await lstat(file, { bigint: true });
  if ([before.dev, before.ino, before.size, before.mtimeNs, before.ctimeNs].join() !== [after.dev, after.ino, after.size, after.mtimeNs, after.ctimeNs].join()) fail();
  return bytes;
}
async function inputs(configuration) {
  const { projectRoot, generatedScriptPath, templatePath, makensisPath } = configuration;
  const values = await Promise.all(hooks.map(name => physical(path.join(projectRoot, 'src-tauri/windows', name))));
  const hookSha256 = hash(JSON.stringify(hooks.map((name, i) => ({ path: name, bytes: values[i].length, sha256: hash(values[i]) }))));
  const generated = await physical(generatedScriptPath), template = await physical(templatePath), compiler = await physical(makensisPath);
  // This pin is selected in protected configuration after source review. Never
  // derive a trusted pin from candidate bytes or accept one in a job request.
  if (hash(generated) !== configuration.expectedGeneratedScriptSha256) fail();
  const source = generated.toString('utf8').replace(/^\ufeff/u, '');
  const hookPath = path.join(projectRoot, 'src-tauri/windows/installer-hooks.nsh');
  if (!source.includes(`!include "${hookPath}"`) || !/^!define INSTALLMODE "currentUser"\r?$/mu.test(source)
    || !/^!define MAINBINARYNAME "bodyconditioner-charting-demo"\r?$/mu.test(source)
    || !/^!define OUTFILE "[^"\r\n]+"\r?$/mu.test(source)) fail();
  const mainDeclaration = source.match(/^!define MAINBINARYSRCPATH "([^"\r\n]+)"\r?$/mu);
  let main = null, bundledMain = null;
  if (mainDeclaration) {
    const expected = path.join(projectRoot, 'src-tauri/target/release/bodyconditioner-charting-demo.exe');
    if (path.resolve(mainDeclaration[1]).toLowerCase() !== expected.toLowerCase()) fail();
    main = await physical(expected); bundledMain = Buffer.from(main);
    const marker = Buffer.from('__TAURI_BUNDLE_TYPE_VAR_UNK'), offset = main.indexOf(marker);
    if (offset < 0 || main.indexOf(marker, offset + 1) >= 0) fail();
    Buffer.from('__TAURI_BUNDLE_TYPE_VAR_NSS').copy(bundledMain, offset);
  }
  return { source, bundledMain, digests: { hookSha256, templateSha256: hash(template), generatedScriptSha256: hash(generated), makensisSha256: hash(compiler),
    mainExecutableSha256: main ? hash(main) : null, bundledMainSha256: bundledMain ? hash(bundledMain) : null } };
}
function compileSource(configuration, captured) {
  let source = captured.source.replace(/^!define OUTFILE "[^"\r\n]+"\r?$/mu, `!define OUTFILE "${path.join(configuration.buildDirectory, 'compiled.exe')}"`);
  if (captured.bundledMain) source = source.replace(/^!define MAINBINARYSRCPATH "[^"\r\n]+"\r?$/mu,
    `!define MAINBINARYSRCPATH "${path.join(configuration.buildDirectory, 'bundled-main.exe')}"`);
  return `\ufeff!addincludedir "${path.dirname(configuration.generatedScriptPath)}"\n` + source;
}
export function validateManagedInstallerConfiguration(value) {
  const paths = ['projectRoot', 'generatedScriptPath', 'templatePath', 'makensisPath', 'buildDirectory'];
  const keys = [...paths, 'expectedGeneratedScriptSha256'];
  if (!value || Object.keys(value).sort().join() !== keys.sort().join()
    || paths.some(key => typeof value[key] !== 'string' || !path.isAbsolute(value[key]) || /["$\r\n]/u.test(value[key]))
    || !/^[a-f0-9]{64}$/u.test(value.expectedGeneratedScriptSha256)) fail();
  return value;
}
// Only a managed development executor calls this function. No renderer/input
// evidence JSON or arbitrary command is accepted. The new directory is owned
// by the same protected executor as its existing producer configuration.
export async function buildManagedWindowsInstaller(configuration) {
  validateManagedInstallerConfiguration(configuration);
  const captured = await inputs(configuration), directory = configuration.buildDirectory;
  await mkdir(directory); // Never overwrite an earlier build or its evidence.
  const output = path.join(directory, 'compiled.exe'), sourcePath = path.join(directory, 'compiled.nsi');
  const compiledSource = compileSource(configuration, captured);
  if (captured.bundledMain) await writeFile(path.join(directory, 'bundled-main.exe'), captured.bundledMain, { flag: 'wx' });
  await writeFile(sourcePath, compiledSource, { flag: 'wx' });
  await new Promise((resolve, reject) => {
    const child = spawn(configuration.makensisPath, ['/NOCONFIG', '/NOCD', '/V2', sourcePath], { cwd: path.dirname(configuration.generatedScriptPath), windowsHide: true, stdio: 'ignore' });
    child.once('error', reject); child.once('exit', code => code === 0 ? resolve() : reject(Object.assign(new Error('RELEASE_INSTALLER_BUILD_FAILED'), { code: 'RELEASE_INSTALLER_BUILD_FAILED' })));
  });
  const compiled = await physical(output);
  if (!same((await inputs(configuration)).digests, captured.digests) || !same(await physical(sourcePath), Buffer.from(compiledSource))
    || captured.bundledMain && !(await physical(path.join(directory, 'bundled-main.exe'))).equals(captured.bundledMain)) fail();
  const record = { schema: 'BC-WINDOWS-MANAGED-NSIS-BUILD-1', protocol: WINDOWS_INSTALLER_PROTOCOL, option: WINDOWS_INSTALLER_OPTION,
    ...captured.digests, compiledScriptSha256: hash(Buffer.from(compiledSource)), unsignedInstallerSha256: hash(compiled) };
  await writeFile(path.join(directory, 'build.json'), JSON.stringify(record), { flag: 'wx' });
  return record;
}

// Signing may update only PE checksum/security-directory, append zero alignment
// padding, and append WIN_CERTIFICATE. Compare every other byte to the retained
// actual compiler output; do not trust a claimed PE version/resource marker.
export function unsignedInstallerContent(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 256 || bytes.toString('ascii', 0, 2) !== 'MZ') fail();
  const pe = bytes.readUInt32LE(60), optional = pe + 24;
  if (pe < 64 || optional + 96 > bytes.length || bytes.readUInt32LE(pe) !== 0x4550) fail();
  const magic = bytes.readUInt16LE(optional), directory = optional + (magic === 0x10b ? 96 : magic === 0x20b ? 112 : -10000);
  if (directory < optional || directory + 40 > bytes.length) fail();
  const certificate = bytes.readUInt32LE(directory + 32), size = bytes.readUInt32LE(directory + 36);
  if ((certificate === 0) !== (size === 0) || certificate && (certificate % 8 !== 0 || certificate < directory + 40 || certificate + size !== bytes.length)) fail();
  const result = Buffer.from(bytes.subarray(0, certificate || bytes.length));
  result.fill(0, optional + 64, optional + 68); result.fill(0, directory + 32, directory + 40);
  return result;
}
export async function verifyManagedWindowsInstaller(configuration, profile, installerPath) {
  validateManagedInstallerConfiguration(configuration);
  const captured = await inputs(configuration), recordBytes = await physical(path.join(configuration.buildDirectory, 'build.json'));
  const record = JSON.parse(recordBytes.toString('utf8'));
  const keys = ['schema', 'protocol', 'option', 'hookSha256', 'templateSha256', 'generatedScriptSha256', 'makensisSha256', 'mainExecutableSha256', 'bundledMainSha256', 'compiledScriptSha256', 'unsignedInstallerSha256'];
  if (!record || Object.keys(record).sort().join() !== keys.sort().join() || record.schema !== 'BC-WINDOWS-MANAGED-NSIS-BUILD-1'
    || record.protocol !== WINDOWS_INSTALLER_PROTOCOL || record.option !== WINDOWS_INSTALLER_OPTION
    || Object.entries(captured.digests).some(([key, value]) => record[key] !== value)
    || ['protocol', 'hookSha256', 'templateSha256', 'makensisSha256', 'generatedScriptSha256'].some(key => record[key] !== profile[key])) fail();
  const compiled = await physical(path.join(configuration.buildDirectory, 'compiled.exe'));
  const script = await physical(path.join(configuration.buildDirectory, 'compiled.nsi'));
  const expectedScript = compileSource(configuration, captured);
  if (hash(compiled) !== record.unsignedInstallerSha256 || hash(script) !== record.compiledScriptSha256 || !script.equals(Buffer.from(expectedScript))
    || captured.bundledMain && !(await physical(path.join(configuration.buildDirectory, 'bundled-main.exe'))).equals(captured.bundledMain)) fail();
  const signed = await physical(installerPath), original = unsignedInstallerContent(compiled), actual = unsignedInstallerContent(signed);
  if (actual.length < original.length || actual.length - original.length > 7 || !actual.subarray(0, original.length).equals(original)
    || actual.subarray(original.length).some(value => value !== 0)) fail();
  if (!same((await inputs(configuration)).digests, captured.digests) || !(await physical(path.join(configuration.buildDirectory, 'build.json'))).equals(recordBytes)
    || !(await physical(path.join(configuration.buildDirectory, 'compiled.exe'))).equals(compiled)
    || !(await physical(path.join(configuration.buildDirectory, 'compiled.nsi'))).equals(script) || !(await physical(installerPath)).equals(signed)) fail();
  return { protocol: WINDOWS_INSTALLER_PROTOCOL, option: WINDOWS_INSTALLER_OPTION, installerSha256: hash(signed), hookSha256: record.hookSha256,
    templateSha256: record.templateSha256, generatedScriptSha256: record.generatedScriptSha256, buildBindingSha256: hash(recordBytes), makensisSha256: record.makensisSha256 };
}
