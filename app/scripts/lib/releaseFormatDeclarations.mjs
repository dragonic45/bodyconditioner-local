import { createHash } from "node:crypto";
import { releaseFormatSources, validateReleaseFormatDeclarations } from "../../src/domain/headquartersReleaseFormats.js";

const fail = code => { throw Object.assign(new Error(code), { code }); };

// This checks only the prologue before the known declaration, not arbitrary
// JavaScript. Ambiguous slash/template syntax is unsupported rather than
// guessed. No candidate module, expression, import or VM is ever executed.
function assertModulePosition(prefix) {
  const stack = []; let previous = null;
  for (let index = 0; index < prefix.length;) {
    const char = prefix[index];
    if (/\s/u.test(char)) { index++; continue; }
    if (prefix.startsWith("//", index)) {
      const end = prefix.slice(index + 2).search(/[\r\n\u2028\u2029]/u);
      if (end === -1) fail("RELEASE_FORMAT_DECLARATION_INVALID");
      index += end + 2; continue;
    }
    if (prefix.startsWith("/*", index)) {
      const end = prefix.indexOf("*/", index + 2);
      if (end === -1) fail("RELEASE_FORMAT_DECLARATION_INVALID");
      index = end + 2; continue;
    }
    if (char === "'" || char === '"') {
      const quote = char; let closed = false; index++;
      while (index < prefix.length) {
        const next = prefix[index++];
        if (next === quote) { closed = true; break; }
        if (next === "\\") {
          if (index >= prefix.length) fail("RELEASE_FORMAT_DECLARATION_INVALID");
          if (prefix[index] === "\r" && prefix[index + 1] === "\n") index++;
          index++;
        } else if (/[\r\n\u2028\u2029]/u.test(next)) fail("RELEASE_FORMAT_DECLARATION_INVALID");
      }
      if (!closed) fail("RELEASE_FORMAT_DECLARATION_INVALID");
      previous = quote; continue;
    }
    if (char === "/" || char === "`" || char === "\\") fail("RELEASE_FORMAT_SYNTAX_UNSUPPORTED");
    if ("({[".includes(char)) stack.push(char);
    if (")}]".includes(char) && stack.pop() !== ({ ")": "(", "}": "{", "]": "[" })[char]) fail("RELEASE_FORMAT_DECLARATION_INVALID");
    previous = char; index++;
  }
  if (stack.length || previous !== null && previous !== ";") fail("RELEASE_FORMAT_DECLARATION_INVALID");
}

function declaration(bytes, symbol) {
  let text;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { fail("RELEASE_FORMAT_SOURCE_INVALID"); }
  if (!text || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(text)) fail("RELEASE_FORMAT_SOURCE_INVALID");
  // Count all textual introductions, including commented lookalikes: one real
  // declaration plus a fake second claim is ambiguous and is also rejected.
  const matches = [...text.matchAll(new RegExp(`\\bexport\\s+const\\s+${symbol}\\b`, "gu"))];
  if (!matches.length) fail("RELEASE_FORMAT_DECLARATION_MISSING");
  if (matches.length !== 1) fail("RELEASE_FORMAT_DECLARATION_DUPLICATE");
  const offset = matches[0].index, startOfLine = text.lastIndexOf("\n", offset - 1) + 1;
  if (!/^[\t ]*$/u.test(text.slice(startOfLine, offset))) fail("RELEASE_FORMAT_DECLARATION_INVALID");
  assertModulePosition(text.slice(0, offset));
  const literal = text.slice(offset).match(new RegExp(`^export[\\t ]+const[\\t ]+${symbol}[\\t ]*=[\\t ]*([1-9][0-9]*)[\\t ]*;[\\t ]*(?:\\r?\\n|$)`, "u"));
  if (!literal || !Number.isSafeInteger(Number(literal[1]))) fail("RELEASE_FORMAT_DECLARATION_INVALID");
  return Number(literal[1]);
}

export async function collectReleaseFormatDeclarations({ edition, compare }) {
  const required = releaseFormatSources(edition);
  if (typeof compare !== "function") fail("RELEASE_FORMAT_COMPARE_REQUIRED");
  const prefix = edition === "store" ? "paired-hub" : "resources/headquarters", declarations = {}, sources = [];
  for (const source of required) {
    const path = `${prefix}/${source.path}`, compared = await compare(path, source.path);
    if (!Buffer.isBuffer(compared)) fail("RELEASE_FORMAT_SOURCE_INVALID");
    const bytes = Buffer.from(compared);
    declarations[source.id] = declaration(bytes, source.symbol);
    sources.push({ id: source.id, path, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
  }
  validateReleaseFormatDeclarations(declarations, edition);
  return { method: "packaged_source_literals", declarations, sources };
}
