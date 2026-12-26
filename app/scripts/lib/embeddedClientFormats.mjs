import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { lstat, mkdtemp, readFile, readdir, realpath, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { validateClientFormats, validateEmbeddedClientFormatReport } from "../../src/domain/headquartersClientFormats.js";

const fail = code => { throw Object.assign(new Error(code), { code }); };
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const identity = stat => [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].map(String).join(":");
const samePath = (a, b) => a.toLowerCase() === b.toLowerCase();

// Only the managed verifier supplies bytes already compared with its fixed
// native build. Run an isolated copy, never an installer or the installed app.
export async function inspectEmbeddedClientFormats({ bytes, expectedSha256, edition, expectedFormats }) {
  validateClientFormats(expectedFormats);
  if (process.platform !== "win32") fail("RELEASE_CLIENT_PLATFORM_UNSUPPORTED");
  if (!["store", "headquarters"].includes(edition) || !Buffer.isBuffer(bytes) || !bytes.length
    || bytes.length > 256 * 1024 * 1024 || !/^[a-f0-9]{64}$/u.test(expectedSha256 ?? "")
    || hash(bytes) !== expectedSha256) fail("RELEASE_CLIENT_EXECUTABLE_MISMATCH");
  // An older app ignores unknown arguments and would open normal UI. Do not
  // execute it merely to discover that the headless entry does not exist.
  if (!bytes.includes(Buffer.from("--bc-client-formats"))) fail("RELEASE_CLIENT_PROBE_UNAVAILABLE");
  const tempRoot = await realpath(tmpdir()), directory = await mkdtemp(join(tempRoot, "bc-client-formats-"));
  const executable = join(directory, "format-probe.exe");
  try {
    const dir = await lstat(directory, { bigint: true });
    if (!dir.isDirectory() || dir.isSymbolicLink() || !samePath(await realpath(directory), resolve(directory))) fail("RELEASE_CLIENT_PATH_REJECTED");
    await writeFile(executable, bytes, { flag: "wx" });
    const before = await lstat(executable, { bigint: true });
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n
      || hash(await readFile(executable)) !== expectedSha256) fail("RELEASE_CLIENT_EXECUTABLE_MISMATCH");
    const systemRoot = process.env.SystemRoot || process.env.WINDIR;
    if (!systemRoot) fail("RELEASE_CLIENT_ENVIRONMENT_UNAVAILABLE");
    const result = await new Promise((accept, reject) => execFile(executable, ["--bc-client-formats"], {
      cwd: directory, windowsHide: true, encoding: "utf8", timeout: 10000, maxBuffer: 64 * 1024,
      env: { SystemRoot: systemRoot, WINDIR: systemRoot, PATH: join(systemRoot, "System32"), TEMP: directory, TMP: directory },
    }, (error, stdout, stderr) => error ? reject(Object.assign(new Error("RELEASE_CLIENT_PROBE_FAILED"), { code: "RELEASE_CLIENT_PROBE_FAILED" })) : accept({ stdout, stderr })));
    const after = await lstat(executable, { bigint: true });
    if (!after.isFile() || after.isSymbolicLink() || after.nlink !== 1n || identity(before) !== identity(after)
      || hash(await readFile(executable)) !== expectedSha256) fail("RELEASE_CLIENT_EXECUTABLE_CHANGED");
    if (JSON.stringify(await readdir(directory)) !== '["format-probe.exe"]') fail("RELEASE_CLIENT_PROBE_SIDE_EFFECT");
    if (result.stderr.trim() || !/^\{[^\r\n]+\}\r?\n?$/u.test(result.stdout)) fail("RELEASE_CLIENT_REPORT_INVALID");
    let report;
    try { report = validateEmbeddedClientFormatReport(JSON.parse(result.stdout), edition); }
    catch { fail("RELEASE_CLIENT_REPORT_INVALID"); }
    if (Object.keys(expectedFormats).some(key => report.formats[key] !== expectedFormats[key])) fail("RELEASE_CLIENT_FORMATS_MISMATCH");
    return report;
  } finally {
    // Delete only this invocation's exact copied executable. Unexpected files
    // are preserved; never recursively remove a directory a process changed.
    if (samePath(dirname(directory), tempRoot) && samePath(await realpath(directory).catch(() => ""), directory)) {
      await rm(executable, { force: true }).catch(() => {});
      await rmdir(directory).catch(() => {});
    }
  }
}
