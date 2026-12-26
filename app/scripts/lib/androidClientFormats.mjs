import { createHash } from "node:crypto";
import { brotliDecompressSync } from "node:zlib";
import { readAndroidNativeLibrary } from "./androidCompiledFormats.mjs";
import { CLIENT_FORMAT_ASSET, validateClientFormats } from "../../src/domain/headquartersClientFormats.js";
import { ANDROID_CLIENT_FORMAT_LIBRARY, ANDROID_CLIENT_FORMAT_SECTION, validateAndroidClientFormatReport } from "../../src/domain/headquartersAndroidClientFormats.js";

const fail = code => { throw Object.assign(new Error(`RELEASE_ANDROID_CLIENT_${code}`), { code: `RELEASE_ANDROID_CLIENT_${code}` }); };
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const MAX_NATIVE_BYTES = 256 * 1024 * 1024, MAX_SECTION_BYTES = 16384, MAX_ASSET_BYTES = 8192;
const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).sort().join() === [...keys].sort().join();

// A named, allocated, read-only ELF section, referenced by the generated Tauri
// asset map itself. This never guesses a string occurrence inside native code.
export function inspectAndroidClientFormatElf(bytes, expectedFormats) {
  try { validateClientFormats(expectedFormats); } catch { fail("EXPECTATION_INVALID"); }
  if (!Buffer.isBuffer(bytes) || bytes.length < 64 || bytes.length > MAX_NATIVE_BYTES
    || !bytes.subarray(0, 7).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]))
    || bytes.readUInt16LE(16) !== 3 || bytes.readUInt16LE(18) !== 183 || bytes.readUInt32LE(20) !== 1
    || bytes.readUInt16LE(52) !== 64) fail("ELF_INVALID");
  const u64 = position => {
    const value = bytes.readBigUInt64LE(position);
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) fail("ELF_INVALID");
    return Number(value);
  };
  const bounded = (offset, size) => {
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size) || offset < 0 || size < 0 || offset + size > bytes.length) fail("ELF_INVALID");
  };
  const phoff = u64(32), shoff = u64(40), phnum = bytes.readUInt16LE(56), shnum = bytes.readUInt16LE(60), stringIndex = bytes.readUInt16LE(62);
  if (bytes.readUInt16LE(54) !== 56 || phnum < 1 || phnum > 128 || phoff < 64
    || bytes.readUInt16LE(58) !== 64 || shnum < 2 || shnum > 8192 || shoff < 64 || stringIndex < 1 || stringIndex >= shnum) fail("ELF_INVALID");
  bounded(phoff, phnum * 56); bounded(shoff, shnum * 64);
  const section = index => {
    const position = shoff + index * 64;
    return { name: bytes.readUInt32LE(position), type: bytes.readUInt32LE(position + 4), flags: bytes.readBigUInt64LE(position + 8),
      address: u64(position + 16), offset: u64(position + 24), size: u64(position + 32), alignment: u64(position + 48) };
  };
  const strings = section(stringIndex);
  if (strings.type !== 3 || strings.size < 1 || strings.size > 1024 * 1024) fail("ELF_INVALID");
  bounded(strings.offset, strings.size);
  const names = bytes.subarray(strings.offset, strings.offset + strings.size), matches = [];
  for (let index = 1; index < shnum; index++) {
    const item = section(index);
    if (item.name >= names.length) fail("ELF_INVALID");
    const end = names.indexOf(0, item.name);
    if (end < 0) fail("ELF_INVALID");
    if (names.subarray(item.name, end).equals(Buffer.from(ANDROID_CLIENT_FORMAT_SECTION))) matches.push(item);
  }
  if (matches.length !== 1) fail("SECTION_MISSING_OR_DUPLICATE");
  const item = matches[0];
  // SHF_ALLOC is required; WRITE, EXECINSTR and encoded/compressed ELF sections
  // are rejected. GNU_RETAIN is permitted for compiler/linker retention.
  if (item.type !== 1 || !(item.flags & 2n) || (item.flags & ~0x200002n) !== 0n
    || item.size < 1 || item.size > MAX_SECTION_BYTES || item.alignment < 1 || item.alignment > 65536
    || (item.alignment & (item.alignment - 1)) !== 0 || !Number.isSafeInteger(item.address + item.size)) fail("SECTION_INVALID");
  bounded(item.offset, item.size);
  let mappings = 0;
  for (let index = 0; index < phnum; index++) {
    const position = phoff + index * 56;
    if (bytes.readUInt32LE(position) !== 1) continue;
    const flags = bytes.readUInt32LE(position + 4), offset = u64(position + 8), address = u64(position + 16), fileSize = u64(position + 32), memorySize = u64(position + 40);
    bounded(offset, fileSize);
    if (memorySize < fileSize || !Number.isSafeInteger(address + memorySize)) fail("ELF_INVALID");
    const fileOverlap = offset < item.offset + item.size && item.offset < offset + fileSize;
    const addressOverlap = address < item.address + item.size && item.address < address + memorySize;
    if (!fileOverlap && !addressOverlap) continue;
    // Android linkers may share a read-only segment with executable code;
    // the asset section itself must be non-executable and never writable.
    if (![4, 5].includes(flags) || item.offset < offset || item.offset + item.size > offset + fileSize
      || item.address < address || item.address + item.size > address + fileSize
      || item.address - address !== item.offset - offset) fail("SECTION_MAPPING_INVALID");
    mappings++;
  }
  if (mappings !== 1) fail("SECTION_MAPPING_INVALID");
  const compressed = bytes.subarray(item.offset, item.offset + item.size);
  let asset, descriptor;
  try {
    asset = brotliDecompressSync(compressed, { maxOutputLength: MAX_ASSET_BYTES });
    descriptor = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(asset));
  } catch { fail("ASSET_INVALID"); }
  if (!asset.length || !exact(descriptor, ["schema", "edition", "formats"]) || descriptor.schema !== "BC-CLIENT-FORMATS-1" || descriptor.edition !== "store") fail("ASSET_INVALID");
  try { validateClientFormats(descriptor.formats); } catch { fail("ASSET_INVALID"); }
  const formats = Object.fromEntries(["clinicDatabase", "deviceSync", "customerWorkspace"].map(key => [key, descriptor.formats[key]]));
  // The Vite producer owns this reserved asset and emits this exact form. This
  // check rejects duplicate JSON members and ambiguous/trailing content too.
  const canonical = Buffer.from(`${JSON.stringify({ schema: "BC-CLIENT-FORMATS-1", edition: "store", formats }, null, 2)}\n`);
  if (!asset.equals(canonical)) fail("ASSET_INVALID");
  if (Object.keys(formats).some(key => formats[key] !== expectedFormats[key])) fail("FORMAT_MISMATCH");
  return { section: { name: ANDROID_CLIENT_FORMAT_SECTION, bytes: compressed.length, sha256: hash(compressed), encoding: "brotli" },
    report: { schema: "BC-EMBEDDED-CLIENT-FORMATS-1", edition: "store", asset: { path: CLIENT_FORMAT_ASSET, bytes: asset.length, sha256: hash(asset) }, formats } };
}

export async function inspectAndroidClientFormats({ apkPath, expectedBytes, expectedSha256, expectedFormats, tools }) {
  let formats;
  try { formats = structuredClone(validateClientFormats(expectedFormats)); } catch { fail("EXPECTATION_INVALID"); }
  const observed = await readAndroidNativeLibrary({ apkPath, expectedBytes, expectedSha256, memberPath: ANDROID_CLIENT_FORMAT_LIBRARY, tools });
  const parsed = inspectAndroidClientFormatElf(observed.payload, formats);
  return validateAndroidClientFormatReport({ method: "tauri_embedded_asset_elf", apkSha256: observed.apkSha256,
    library: observed.library, ...parsed, tools: observed.tools }, expectedSha256);
}
