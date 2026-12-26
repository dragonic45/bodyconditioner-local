import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { STAFF_PAYROLL_BASIS_ASSET, validatePayrollBasisManifest, payrollBasisReleaseText } from "../../src/domain/headquartersPayrollBasis.js";
import { createBundledStaffPayrollBasisManifest } from "./staffPayrollBasisManifest.mjs";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
export const payrollBasisReleaseBytes = manifest => Buffer.from(payrollBasisReleaseText(manifest), "utf8");
export function assertPayrollBasisManifestIntegrity(value) {
  return validatePayrollBasisManifest(value);
}
export async function createPayrollBasisReleaseAsset(readSource = path => readFile(new URL(`../../${path}`, import.meta.url))) {
  const manifest = assertPayrollBasisManifestIntegrity(await createBundledStaffPayrollBasisManifest());
  for (const file of manifest.codeFiles) {
    const bytes = await readSource(file.path);
    assert.equal(bytes.length, file.byteLength, `Payroll basis source size differs: ${file.path}`);
    assert.equal(hash(bytes), file.sha256, `Payroll basis source differs: ${file.path}`);
  }
  return payrollBasisReleaseBytes(manifest);
}
// Candidate modules are never imported. The trusted running verifier supplies
// the exact catalog and compares every listed source before emitting evidence.
export async function collectPayrollBasisReleaseVerification({ edition, compare, executable }) {
  const prefix = edition === "store" ? "paired-hub" : "resources/headquarters";
  const expected = await createPayrollBasisReleaseAsset(path => compare(`${prefix}/${path}`, path));
  const packagedPath = `${prefix}/${STAFF_PAYROLL_BASIS_ASSET}`;
  const stagedPath = `src-tauri/${edition === "store" ? "resources/paired-hub" : prefix}/${STAFF_PAYROLL_BASIS_ASSET}`;
  const bytes = await compare(packagedPath, stagedPath);
  assert.deepEqual(bytes, expected, "Packaged payroll basis differs from the verified calculation sources");
  return { method: "packaged_payroll_basis", asset: { path: packagedPath, bytes: bytes.length, sha256: hash(bytes) },
    executable, manifest: JSON.parse(bytes.toString("utf8")) };
}
