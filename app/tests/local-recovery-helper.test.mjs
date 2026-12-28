import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLocalRecoveryHelper } from "../scripts/lib/localRecoveryHelperServer.mjs";

test("로컬판 복구 도우미는 같은 설치 위치의 로컬 차팅만 다시 연다", async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "bc-helper-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runtimeRoot = join(root, "paired-hub");
  const local = "bodyconditioner-charting-local.exe";
  await mkdir(runtimeRoot);
  await mkdir(join(root, "other"));
  for (const [appPath, allowed] of [
    [join(root, local), true],
    [join(root, "bodyconditioner-charting-demo.exe"), false],
    [join(root, "other", local), false],
  ]) {
    await writeFile(appPath, "fixture", { flag: "wx" });
    const opened = [];
    const helper = await createLocalRecoveryHelper({
      runtimeRoot, appPath, openApp: async path => { opened.push(path); },
    });
    try {
      const headers = {
        Origin: helper.origin,
        Authorization: "Bearer " + new URL(helper.url).hash.slice(1),
        "Content-Type": "application/json",
      };
      const status = await fetch(helper.origin + "/api/status", { headers });
      assert.equal(status.status, 200);
      assert.equal((await status.json()).canOpenApp, allowed);
      const response = await fetch(helper.origin + "/api/open-app", { method: "POST", headers, body: "{}" });
      assert.equal(response.status, allowed ? 200 : 409);
      const result = await response.json();
      assert.equal(allowed ? result.result : result.code, allowed ? "launch_requested" : "APP_LOCATION_UNCONFIRMED");
      assert.deepEqual(opened, allowed ? [appPath] : []);
    } finally {
      await helper.close();
    }
  }
});
