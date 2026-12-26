import { sha256Base64Url } from '../domain/deviceSync.js';

// Persist only the codes of reviewed, fixed vocabulary, never a transcription
// or a substring supplied by an employee. Codes are stable across releases.
const terms = [
  ['01', '타부소리', '턱 소리'], ['02', '타브소리', '턱 소리'],
  ['03', '탑소리', '턱 소리'], ['04', '턱소리', '턱 소리'],
  ['05', '턱간절', '턱관절'], ['06', '턱 관절', '턱관절'],
  ['07', '무릅', '무릎'], ['08', '어께', '어깨'],
  ['09', '타부 소리', '턱 소리'], ['10', '승모군', '승모근'],
  ['11', '고간절', '고관절'], ['12', '탑 소리', '턱 소리'],
  ['13', '타브 소리', '턱 소리'], ['14', '발 목', '발목'],
  ['15', '손 목', '손목'], ['16', '견갑 골', '견갑골'],
  ['17', '아킬레스 건', '아킬레스건'], ['18', '겨드랑위', '겨드랑이'],
].map(([code, from, to]) => ({ code, from, to }));

// Match whole terms with optional Korean particles. Leave every other
// character, including direction, quantities and negation, untouched.
const termPattern = new RegExp(
  '(?<![\\p{L}\\p{N}_])(' + terms.map(term => term.from).join('|') + ')' +
  '(?=(?:이|가|을|를|에|에서|까지|의|로|으로|쪽|은|는|만|도|과|와|부터|보다|에는|에도|이나|나)?(?![\\p{L}\\p{N}_]))', 'gu');

function* replacements(text) {
  if (typeof text !== 'string' || text.length > 4000) return;
  for (const match of text.matchAll(termPattern)) {
    const term = terms.find(item => item.from === match[0]);
    yield { term, text: text.slice(0, match.index) + term.to + text.slice(match.index + match[0].length) };
  }
}

export function correctionCodes(rows, edits) {
  const changes = [];
  for (const row of rows) {
    if (!row.final || row.edited || !Number.isSafeInteger(row.id) || !Object.hasOwn(edits, row.id)) continue;
    let code = null;
    for (const replacement of replacements(row.text)) {
      if (replacement.text === edits[row.id]) { code = replacement.term.code; break; }
    }
    changes.push([row.id, code]);
  }
  return changes;
}

export function captionSuggestions(rows, edits, approved, hideStaff = false, skipped = new Set()) {
  if (!approved.length) return [];
  const result = [];
  for (const row of rows) {
    if (!row.final || hideStaff && row.speaker === 'staff') continue;
    for (const replacement of replacements(edits[row.id] ?? row.text)) {
      if (!approved.includes(replacement.term) || skipped.has(row.id + '/' + replacement.term.code)) continue;
      result.push({ ...replacement, row });
      break; // Applying one suggestion must not accept another.
    }
    if (result.length === 3) break;
  }
  return result;
}

const scopes = new Map();

export async function dictionaryForStore(storeId) {
  if (typeof storeId !== 'string' || !storeId.trim()) throw new Error('STORE_REQUIRED');
  const key = 'bc:caption-dictionary:v1:' + await sha256Base64Url(storeId) + ':';
  if (!scopes.has(key)) {
    if (scopes.size >= 16) scopes.delete(scopes.keys().next().value);
    scopes.set(key, createDictionary(key));
  }
  return scopes.get(key);
}

function createDictionary(prefix) {
  // Distinct utterances are tracked only for the lifetime of this window.
  const evidence = new Map(), dismissed = new Set();
  const key = term => prefix + term.code;
  return {
    ownsKey: value => !value || value.startsWith(prefix),
    observe(recordingId, changes) {
      if (!recordingId) return;
      for (const [id, code] of changes) {
        const utterance = recordingId + '/' + id;
        if (code) evidence.set(utterance, code);
        else evidence.delete(utterance); // Undoing an edit withdraws the evidence.
        if (evidence.size > 256) evidence.delete(evidence.keys().next().value);
      }
    },
    snapshot(storage = globalThis.localStorage) {
      const approved = terms.filter(term => storage.getItem(key(term)) === '1');
      const counts = new Map();
      for (const code of evidence.values()) counts.set(code, (counts.get(code) ?? 0) + 1);
      const pending = terms.filter(term =>
        !approved.includes(term) && !dismissed.has(term) && counts.get(term.code) >= 2);
      return { approved, pending };
    },
    choose(term, action, storage = globalThis.localStorage) {
      if (!terms.includes(term)) throw new Error('INVALID_TERM');
      if (action === 'approve') {
        if (!this.snapshot(storage).pending.includes(term)) return;
        storage.setItem(key(term), '1');
        dismissed.delete(term);
      } else if (action === 'remove' || action === 'dismiss') {
        if (action === 'remove') storage.removeItem(key(term));
        dismissed.add(term);
      }
    },
  };
}
