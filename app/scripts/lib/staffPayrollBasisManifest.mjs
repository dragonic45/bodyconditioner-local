import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { canonicalizeJson } from "../../src/domain/deviceSync.js";
import { createBundledStaffPayrollBasisCatalog } from "../../src/domain/staffPayrollBasisCatalog.js";
import { STAFF_PAYROLL_BASIS_SOURCE_PATHS } from "../../src/domain/headquartersPayrollBasis.js";

export const STAFF_PAYROLL_BASIS_MANIFEST_SCHEMA = "BC-STAFF-PAYROLL-BASIS-MANIFEST-1";
// Fixed public source only. No profiles, environment, employee data or arbitrary
// directories enter the manifest. This is not a complete application build hash.
const sourcePaths = STAFF_PAYROLL_BASIS_SOURCE_PATHS;
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const jsonDigest = value => digest(canonicalizeJson(value));

export async function createBundledStaffPayrollBasisManifest() {
  const codeFiles = await Promise.all(sourcePaths.map(async path => {
    const bytes = await readFile(new URL(`../../${path}`, import.meta.url));
    return { path, byteLength: bytes.length, sha256: digest(bytes) };
  }));
  const content = { schema: STAFF_PAYROLL_BASIS_MANIFEST_SCHEMA,
    purpose: "local_bundled_basis_inspection", catalog: await createBundledStaffPayrollBasisCatalog(),
    codeHashScope: "listed_source_files_only", codeFiles, codeSetSha256: jsonDigest(codeFiles),
    authoritativeUpdatePackage: false };
  return { ...content, manifestSha256: jsonDigest(content) };
}

// Equality with this checkout, not publisher authentication or permission to
// apply downloaded rules. Additional/changed data must not pass this check.
export async function matchesCurrentBundledStaffPayrollBasisManifest(value) {
  return canonicalizeJson(value) === canonicalizeJson(await createBundledStaffPayrollBasisManifest());
}
