const encoder = new TextEncoder();
export const utf8 = text => encoder.encode(text);
export const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

export function documentText(value) {
  if (value !== null && value !== undefined && !["string", "number", "boolean"].includes(typeof value)) {
    throw new Error("열람 자료에 표시할 수 없는 값이 있습니다. 자료를 다시 준비해주세요.");
  }
  const text = String(value ?? "");
  // XML 1.0 cannot represent these characters. Failing is preferable to silently
  // dropping staff data or making a file that Office repairs by deleting content.
  if (/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u.test(text)) {
    throw new Error("열람 자료에 문서 형식으로 표시할 수 없는 제어문자가 있습니다. 원문을 확인해주세요.");
  }
  return text;
}

export const xmlText = value => documentText(value).replace(/&/g, "&amp;").replace(/</g, "&lt;")
  .replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;").replace(/\r/g, "&#13;");

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xEDB88320 ^ value >>> 1 : value >>> 1;
  return value >>> 0;
});
function crc32(bytes) {
  let crc = 0xFFFFFFFF;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ crc >>> 8;
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

// Small, deterministic, uncompressed ZIP writer. No current time, platform path,
// filesystem or runtime dependency is included in the document. ZIP64 is rejected.
export function storedZip(entries) {
  if (entries.length > 65535) throw new Error("파일 항목 수가 너무 많습니다. 기간을 나누어 준비해주세요.");
  const files = entries.map(([name, text]) => {
    const filename = utf8(name), data = typeof text === "string" ? utf8(text) : text;
    if (filename.length > 65535 || data.length > 0xFFFFFFFF) throw new Error("파일이 너무 큽니다. 기간을 나누어 준비해주세요.");
    return { filename, data, crc: crc32(data) };
  });
  const contentSize = files.reduce((size, file) => size + 30 + file.filename.length + file.data.length, 0);
  const directorySize = files.reduce((size, file) => size + 46 + file.filename.length, 0);
  if (contentSize + directorySize + 22 > 0xFFFFFFFF) throw new Error("파일이 너무 큽니다. 기간을 나누어 준비해주세요.");
  const bytes = new Uint8Array(contentSize + directorySize + 22), view = new DataView(bytes.buffer);
  const u16 = (offset, value) => view.setUint16(offset, value, true);
  const u32 = (offset, value) => view.setUint32(offset, value, true);
  let offset = 0, directory = contentSize;
  for (const file of files) {
    u32(offset, 0x04034B50); u16(offset + 4, 20); u16(offset + 6, 0x0800);
    u16(offset + 12, 33); // 1980-01-01, 00:00:00; method 0 (stored).
    u32(offset + 14, file.crc); u32(offset + 18, file.data.length); u32(offset + 22, file.data.length);
    u16(offset + 26, file.filename.length);
    bytes.set(file.filename, offset + 30); bytes.set(file.data, offset + 30 + file.filename.length);
    u32(directory, 0x02014B50); u16(directory + 4, 20); u16(directory + 6, 20); u16(directory + 8, 0x0800);
    u16(directory + 14, 33); u32(directory + 16, file.crc); u32(directory + 20, file.data.length);
    u32(directory + 24, file.data.length); u16(directory + 28, file.filename.length); u32(directory + 42, offset);
    bytes.set(file.filename, directory + 46);
    offset += 30 + file.filename.length + file.data.length;
    directory += 46 + file.filename.length;
  }
  u32(directory, 0x06054B50); u16(directory + 8, files.length); u16(directory + 10, files.length);
  u32(directory + 12, directorySize); u32(directory + 16, contentSize);
  return bytes;
}

export const relationships = items => XML + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
  + items.map(([id, type, target]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/${type}" Target="${target}"/>`).join("") + "</Relationships>";

export const coreProperties = title => XML + '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">'
  + `<dc:title>${xmlText(title)}</dc:title><dc:creator>바디컨디셔너</dc:creator></cp:coreProperties>`;

export function contentTypes(parts) {
  return XML + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
    + parts.map(([path, type]) => `<Override PartName="/${path}" ContentType="${type}"/>`).join("") + "</Types>";
}

// Estimate visual lines conservatively and split without deleting or inserting
// characters. This also keeps Excel cells far below its 32,767-character limit.
export function textChunks(value, width, maxLines = 18) {
  const chunks = []; let chunk = "", line = 1, used = 0;
  for (const char of value) {
    const units = char === "\t" ? 4 : char.codePointAt(0) > 255 ? 2 : 1;
    const lineBreak = char === "\n" || char === "\r";
    const nextLine = lineBreak ? line + 1 : used + units > width ? line + 1 : line;
    if (chunk && (nextLine > maxLines || chunk.length + char.length > 30000)) {
      chunks.push(chunk); chunk = ""; line = 1; used = 0;
    }
    if (lineBreak) { line++; used = 0; }
    else if (used + units > width) { line++; used = units; }
    else used += units;
    chunk += char;
  }
  chunks.push(chunk);
  return chunks;
}

export function visualLines(text, width) {
  let lines = 1, used = 0;
  for (const char of text) {
    const units = char === "\t" ? 4 : char.codePointAt(0) > 255 ? 2 : 1;
    if (char === "\n" || char === "\r") { lines++; used = 0; }
    else if (used + units > width) { lines++; used = units; }
    else used += units;
  }
  return lines;
}
