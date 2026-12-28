import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { bundledUsbRecovery } from "../scripts/lib/bundledUsbRecovery.mjs";

test("local USB recovery needs a configured and complete Windows bundle", t => {
  const dir = mkdtempSync(join(tmpdir(), "bc-install-help-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = pathToFileURL(dir + sep);
  const set = (name, resources) => writeFileSync(new URL(name, root), JSON.stringify({ bundle: { resources } }));
  const resource = { "resources/android-installer/": "android-installer/" };
  set("tauri.conf.json", {});
  set("tauri.windows.conf.json", {});
  set("tauri.local.windows.conf.json", {});
  assert.equal(bundledUsbRecovery(root, () => true), false, "orphaned files cannot enable it");
  set("tauri.conf.json", resource);
  assert.equal(bundledUsbRecovery(root, () => true), true);
  for (const file of ["adb.exe", "AdbWinApi.dll", "AdbWinUsbApi.dll", "NOTICE.txt", "source.properties"]) {
    assert.equal(bundledUsbRecovery(root, url => !url.pathname.endsWith("/" + file)), false, file);
  }
  set("tauri.local.windows.conf.json", { "resources/android-installer/": null });
  assert.equal(bundledUsbRecovery(root, () => true), false, "local override takes priority");
});

