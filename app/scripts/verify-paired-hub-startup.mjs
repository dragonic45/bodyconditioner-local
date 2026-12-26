import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { statSync } from 'node:fs';

// Run the packaged runtime and its real entry point, not the development tree.
// --help resolves imports then exits before reading secrets, opening databases,
// creating a listener or issuing an account/grant.
export function verifyPairedHubStartup(root) {
  const directory = path.resolve(root);
  const env = { ...process.env };
  delete env.NODE_OPTIONS; delete env.NODE_PATH;
  const result = spawnSync(path.join(directory, 'bodyconditioner-paired-hub.exe'),
    [path.join(directory, 'scripts', 'start-paired-synthetic-hub.mjs'), '--help'],
    { cwd: directory, env, encoding: 'utf8', windowsHide: true, timeout: 10000, maxBuffer: 1024 * 1024 });
  assert.equal(result.status, 0, `Packaged hub cannot start: ${result.error?.message ?? result.stderr}`);
  assert.match(result.stdout, /바디컨디셔너 paired synthetic TLS 허브/);
  assert.match(result.stdout, /--db <path>/);
  assert.doesNotMatch(result.stdout, /^READY /m, 'Help probe must not start a live service');
  const recovery = spawnSync(path.join(directory, 'bodyconditioner-paired-hub.exe'),
    [path.join(directory, 'scripts', 'start-local-recovery-helper.mjs'), '--help'],
    { cwd: directory, env, encoding: 'utf8', windowsHide: true, timeout: 10000, maxBuffer: 1024 * 1024 });
  assert.equal(recovery.status, 0, 'Packaged recovery helper cannot load');
  assert.match(recovery.stdout, /바디컨디셔너 독립 복구 도우미/);
  assert.doesNotMatch(recovery.stdout, /BC-LOCAL-RECOVERY-READY|http:\/\/127\.0\.0\.1/, 'Help must not start a recovery listener');
  for (const name of ['index.html', 'app.js', 'style.css']) {
    const info = statSync(path.join(directory, 'scripts', 'recovery-helper-ui', name));
    assert.ok(info.isFile() && info.size > 0, `Recovery UI asset missing: ${name}`);
  }
  return { entry: 'scripts/start-paired-synthetic-hub.mjs', standaloneImports: true, exitCode: result.status, recoveryHelpChecked: true };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assert.ok(process.argv[2], 'Pass an extracted/staged paired-hub directory');
  console.log(JSON.stringify(verifyPairedHubStartup(process.argv[2])));
}
