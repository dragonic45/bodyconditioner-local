export const INK = { ink: "#14233c", blue: "#0b55d4", red: "#a82438" };
export const fontSize = (size) => {
  const number = { small: 15, normal: 16, large: 21 }[size] ?? Number(size);
  return Number.isFinite(number) ? Math.max(12, Math.min(32, number)) : 16;
};
export const fontPoints = (pixels) => fontSize(pixels) * 0.75;
export const fontPixels = (points) => fontSize(Number(points) / 0.75);
export const textOf = (blocks) => blocks.map((block) => block.text).join("\n");
export function blockAt(blocks, offset) {
  let start = 0;
  for (let index = 0; index < blocks.length; index++) {
    const end = start + blocks[index].text.length;
    if (offset <= end || index === blocks.length - 1) return { index, start, offset: Math.max(0, Math.min(offset - start, blocks[index].text.length)) };
    start = end + 1;
  }
  return { index: 0, start: 0, offset: 0 };
}
export function replaceRange(blocks, selection, inserted, makeId) {
  const all = textOf(blocks);
  const from = Math.max(0, Math.min(selection.start, all.length));
  const to = Math.max(from, Math.min(selection.end, all.length));
  const first = blockAt(blocks, from), last = blockAt(blocks, to);
  const lines = (blocks[first.index].text.slice(0, first.offset) + inserted.replace(/\r\n?/g, "\n") + blocks[last.index].text.slice(last.offset)).split("\n");
  const replacement = lines.map((text, index) => ({ ...blocks[first.index], id: index === 0 ? blocks[first.index].id : makeId(), text }));
  return { blocks: [...blocks.slice(0, first.index), ...replacement, ...blocks.slice(last.index + 1)], caret: from + inserted.replace(/\r\n?/g, "\n").length };
}
export function formatRange(blocks, selection, patch) {
  const first = blockAt(blocks, selection.start).index;
  const last = blockAt(blocks, Math.max(selection.start, selection.end - 1)).index;
  return blocks.map((block, index) => index < first || index > last ? block : { ...block, ...patch });
}
export const chartWritingTemplates = [
  { id: 'care-outline', alias: '기록', label: '관리 기록 틀', text: '{{방문일}} · {{작성자}}\n고객이 말한 내용: \n관리사 관찰: \n실제로 수행한 관리: \n다음 확인사항: ' },
  { id: 'customer-report', alias: '말씀', label: '고객이 말한 내용', text: '고객이 말한 내용: ' },
  { id: 'observation', alias: '관찰', label: '관리사 관찰', text: '관리사 관찰: ' },
  { id: 'performed-care', alias: '관리', label: '실제로 수행한 관리', text: '실제로 수행한 관리: ' },
  { id: 'next-check', alias: '다음', label: '다음 확인사항', text: '다음 확인사항: ' },
];
// Existing saved preferences (including an empty list) are loaded as-is.
export const defaultMacros = () => chartWritingTemplates.map(({ id, alias, text }) => ({ id: `macro-${id}`, alias, text, enabled: true }));

const careOutlineMacroId = 'macro-care-outline';
export function newRecordMacro(macros, { useBuiltIn = true } = {}) {
  const enabled = macros.filter(item => item.enabled && typeof item.text === 'string' && item.text.trim());
  const chosen = enabled.find(item => item.defaultForNew === true);
  // An older preference list can lack any choice. A saved false is an explicit choice.
  const hasChoice = macros.some(item => typeof item.defaultForNew === 'boolean');
  return chosen ?? (useBuiltIn && !hasChoice ? enabled.find(item => item.id === careOutlineMacroId) : null) ?? null;
}

export function setNewRecordMacro(macros, id) {
  return macros.map(item => item.id === careOutlineMacroId || item.id === id || item.defaultForNew === true
    ? { ...item, defaultForNew: item.id === id } : item);
}
export const TOKEN_NAMES = ["오늘", "시간", "방문일", "고객명", "작성자"];
export function validateMacro(candidate, list) {
  if (!/^[\p{L}\p{N}_-]{1,24}$/u.test(candidate.alias.trim())) return "약어는 공백 없이 1~24자로 적어 주세요.";
  if (!candidate.text.trim() || candidate.text.length > 2000) return "넣을 문구를 1~2,000자로 적어 주세요.";
  if (list.some((item) => item.id !== candidate.id && item.alias.toLocaleLowerCase() === candidate.alias.trim().toLocaleLowerCase())) return "같은 약어가 있습니다. 다른 약어를 적어 주세요.";
  if ([...candidate.text.matchAll(/\{\{(.*?)\}\}/g)].some((match) => !TOKEN_NAMES.includes(match[1]))) return "사용할 수 있는 자동 항목은 오늘·시간·방문일·고객명·작성자입니다.";
  return "";
}
export function macroContext({ now = new Date(), visitDate, customer = "", author = "" }) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now).map(({ type, value }) => [type, value]));
  return { 오늘: `${parts.year}.${parts.month}.${parts.day}`, 시간: `${parts.hour}:${parts.minute}`, 방문일: visitDate.replaceAll("-", "."), 고객명: customer, 작성자: author };
}
export const expandMacro = (text, context) => text.replace(/\{\{(.*?)\}\}/g, (whole, name) => context[name] ?? whole);
export function macroCandidates(text, caret, macros, composing = false) {
  if (composing) return null;
  const match = text.slice(0, caret).match(/(?:^|[\s(])([\p{L}\p{N}_-]{1,24})$/u);
  if (!match) return null;
  const word = match[1];
  const items = macros.filter((item) => item.enabled && item.alias.toLocaleLowerCase().startsWith(word.toLocaleLowerCase())).slice(0, 5);
  return items.length ? { start: caret - word.length, end: caret, items } : null;
}
