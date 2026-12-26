export const PROGRAM_DESIGN_LIMITS = Object.freeze({ items: 50, logoBytes: 1024 * 1024, photoBytes: 4 * 1024 * 1024, jsonBytes: 8 * 1024 * 1024 });
const DESIGN = 'bodyconditioner.program-design', TEMPLATE = 'bodyconditioner.program-template';
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const object = (value, keys, label) => {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))
    || Object.keys(value).some(key => !keys.includes(key))) fail('DESIGN_INPUT', `${label} 형식을 확인해주세요.`);
};
const text = (value, max, label, required = false, multiline = false) => {
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)
    || !multiline && /[\r\n\t]/u.test(value) || required && !value.trim()) fail('DESIGN_INPUT', `${label}을 확인해주세요. 최대 ${max}자입니다.`);
  return value.trim();
};
const identity = value => text(value, 160, '항목 식별자', true);
const integer = (value, min, max, label) => {
  if (!Number.isSafeInteger(value) || value < min || value > max) fail('DESIGN_INPUT', `${label}을 확인해주세요.`);
  return value;
};
const bounded = value => {
  let serialized;
  try { serialized = JSON.stringify(value); } catch { fail('DESIGN_INPUT', '제작 문서의 형식을 확인해주세요.'); }
  if (!serialized || new TextEncoder().encode(serialized).byteLength > PROGRAM_DESIGN_LIMITS.jsonBytes) fail('DESIGN_SIZE', '제작 문서는 이미지 포함 8MB 이하로 준비해주세요.');
};
function image(value, label, maxBytes) {
  if (value === null) return null;
  if (typeof value !== 'string' || value.length > Math.ceil(maxBytes / 3) * 4 + 50) fail('DESIGN_IMAGE', `${label} 파일 용량을 줄여주세요.`);
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match || match[2].length % 4 !== 0) fail('DESIGN_IMAGE', `${label}은 PNG·JPEG·WebP 이미지만 사용할 수 있습니다.`);
  let bytes;
  try { bytes = atob(match[2]); } catch { fail('DESIGN_IMAGE', `${label}을 읽지 못했습니다.`); }
  if (bytes.length > maxBytes) fail('DESIGN_IMAGE', `${label} 파일 용량을 줄여주세요.`);
  const valid = match[1] === 'png' ? bytes.startsWith('\x89PNG\r\n\x1a\n')
    : match[1] === 'jpeg' ? bytes.startsWith('\xff\xd8\xff') : bytes.startsWith('RIFF') && bytes.slice(8, 12) === 'WEBP';
  if (!valid) fail('DESIGN_IMAGE', `${label}의 실제 이미지 형식을 확인해주세요.`);
  return value;
}
const sharedKeys = ['schemaVersion', 'kind', 'name', 'title', 'subtitle', 'footer', 'layout', 'format', 'accent', 'fontScale', 'appearance', 'logo', 'photo', 'items'];
const appearanceKeys = ['titlePt', 'namePt', 'bodyPt', 'pricePt', 'spacing', 'align'];
function appearance(value) {
  object(value, appearanceKeys, '글자·배치 설정');
  if (Object.keys(value).length !== appearanceKeys.length
    || ['titlePt', 'namePt', 'bodyPt', 'pricePt'].some(key => !Number.isFinite(value[key]) || value[key] < 6 || value[key] > 144)
    || !['compact', 'normal', 'roomy'].includes(value.spacing) || !['left', 'center'].includes(value.align))
    fail('DESIGN_INPUT', '글자 크기는 6~144pt로 입력하고 간격·정렬을 확인해주세요.');
  return Object.fromEntries(appearanceKeys.map(key => [key, value[key]]));
}
export function designAppearancePreset(layout) {
  if (!['menu', 'bundle', 'poster'].includes(layout)) fail('DESIGN_INPUT', '서식을 확인해주세요.');
  return layout === 'poster'
    ? { titlePt: 52, namePt: 34, bodyPt: 20, pricePt: 44, spacing: 'roomy', align: 'center' }
    : { titlePt: 40, namePt: 24, bodyPt: 16, pricePt: 28, spacing: 'normal', align: 'left' };
}
export function getDesignAppearance(design) {
  if (Object.hasOwn(design, 'appearance')) return appearance(design.appearance);
  const logicalToPt = (design.format === 'a3-landscape' ? 420 : 297) / 1000 * 72 / 25.4 * design.fontScale;
  return { titlePt: 48 * logicalToPt, namePt: (design.layout === 'menu' ? 27 : 32) * logicalToPt,
    bodyPt: 19 * logicalToPt, pricePt: 29 * logicalToPt, spacing: 'normal', align: 'left' };
}
const itemKeys = ['id', 'name', 'category', 'description', 'composition', 'priceKRW', 'priceDisplay', 'durationMinutes', 'priceLabel', 'source'];
const sharedItemKeys = ['name', 'category', 'description', 'composition', 'durationMinutes', 'priceLabel'];
function priceDisplay(value) {
  if (value === null) return null;
  object(value, ['mode', 'minKRW', 'maxKRW'], '가격 표시');
  if (Object.keys(value).length !== 3 || value.mode !== 'range') fail('DESIGN_INPUT', '가격 표시 방식을 확인해주세요.');
  // Keep incomplete/reversed edits in drafts; only verified ranges may export.
  // The catalog snapshot price remains independent from this display override.
  return { mode: 'range',
    minKRW: value.minKRW === null ? null : integer(value.minKRW, 0, Number.MAX_SAFE_INTEGER, '최저 금액'),
    maxKRW: value.maxKRW === null ? null : integer(value.maxKRW, 0, Number.MAX_SAFE_INTEGER, '최고 금액') };
}
function priceWarning(row) {
  if (row.priceDisplay) {
    if (row.priceDisplay.minKRW === null || row.priceDisplay.maxKRW === null) return '가격대의 최저·최고 금액을 모두 입력해주세요.';
    if (row.priceDisplay.minKRW > row.priceDisplay.maxKRW) return '최저 금액은 최고 금액보다 클 수 없습니다.';
    return '';
  }
  return row.priceKRW === null ? '매장 가격 적용 대기: 가격을 확인해주세요.' : '';
}
export function formatDesignPrice(row) {
  if (row.priceDisplay != null) {
    let range;
    try { range = priceDisplay(row.priceDisplay); } catch { return '가격대 확인 필요'; }
    if (range.minKRW === null || range.maxKRW === null) return '가격대 미입력';
    if (range.minKRW > range.maxKRW) return '가격대 확인 필요';
    if (range.minKRW === range.maxKRW) return `${range.minKRW.toLocaleString('ko-KR')}원`;
    if (range.minKRW >= 10000 && range.minKRW % 10000 === 0 && range.maxKRW % 10000 === 0)
      return `${(range.minKRW / 10000).toLocaleString('ko-KR')}만~${(range.maxKRW / 10000).toLocaleString('ko-KR')}만원`;
    return `${range.minKRW.toLocaleString('ko-KR')}~${range.maxKRW.toLocaleString('ko-KR')}원`;
  }
  return Number.isSafeInteger(row.priceKRW) && row.priceKRW >= 0 ? `${row.priceKRW.toLocaleString('ko-KR')}원` : '가격 미입력';
}
function source(value) {
  if (value === null) return null;
  object(value, ['kind', 'id', 'storeId', 'revision'], '원본 연결');
  if (!['program', 'bundle'].includes(value.kind)) fail('DESIGN_INPUT', '원본 종류를 확인해주세요.');
  return { kind: value.kind, id: identity(value.id), storeId: identity(value.storeId), revision: integer(value.revision, 0, Number.MAX_SAFE_INTEGER, '원본 버전') };
}
function item(value, template = false) {
  object(value, template ? sharedItemKeys : itemKeys, '프로그램 항목');
  if (!['1회', '결합상품 총액', '직접 입력'].includes(value.priceLabel)) fail('DESIGN_INPUT', '가격 표시 단위를 확인해주세요.');
  const result = { name: text(value.name, 120, '프로그램명', true), category: text(value.category, 80, '분류'),
    description: text(value.description, 2000, '소개 문구', false, true), composition: text(value.composition === undefined ? '' : value.composition, 2000, '결합상품 구성', false, true),
    durationMinutes: value.durationMinutes === null ? null : integer(value.durationMinutes, 1, 1440, '관리 시간'), priceLabel: value.priceLabel };
  return template ? result : { id: identity(value.id), ...result,
    priceKRW: value.priceKRW === null ? null : integer(value.priceKRW, 0, Number.MAX_SAFE_INTEGER, '원화 가격'),
    ...(Object.hasOwn(value, 'priceDisplay') ? { priceDisplay: priceDisplay(value.priceDisplay) } : {}), source: source(value.source) };
}
function shared(input, template = false) {
  if (input.schemaVersion !== 1 || input.kind !== (template ? TEMPLATE : DESIGN)) fail('DESIGN_VERSION', '지원하는 제작 문서 형식이 아닙니다.');
  if (!['menu', 'poster', 'bundle'].includes(input.layout) || !['a3-portrait', 'a3-landscape', 'square', 'portrait'].includes(input.format)
    || typeof input.accent !== 'string' || !/^#[\da-f]{6}$/i.test(input.accent)
    || !Number.isFinite(input.fontScale) || input.fontScale < 0.5 || input.fontScale > 2) fail('DESIGN_INPUT', '서식·크기·색상·글씨 배율을 확인해주세요.');
  if (!Array.isArray(input.items) || input.items.length > PROGRAM_DESIGN_LIMITS.items) fail('DESIGN_ITEMS', '프로그램은 최대 50개까지 배치할 수 있습니다.');
  return { schemaVersion: 1, kind: input.kind, name: text(input.name, 120, '제작물 이름', true), title: text(input.title, 200, '제목', false, true),
    subtitle: text(input.subtitle, 600, '부제목', false, true), footer: text(input.footer, 1200, '하단 안내', false, true),
    layout: input.layout, format: input.format, accent: input.accent.toLowerCase(), fontScale: input.fontScale,
    ...(Object.hasOwn(input, 'appearance') ? { appearance: appearance(input.appearance) } : {}),
    logo: image(input.logo, '로고', PROGRAM_DESIGN_LIMITS.logoBytes), photo: image(input.photo, '사진', PROGRAM_DESIGN_LIMITS.photoBytes),
    items: input.items.map(value => item(value, template)) };
}
export function validateDesign(input) {
  object(input, [...sharedKeys, 'id', 'brand'], '제작 문서'); bounded(input);
  const result = { ...shared(input), id: identity(input.id), brand: text(input.brand, 160, '매장명') };
  if (new Set(result.items.map(row => row.id)).size !== result.items.length) fail('DESIGN_ITEMS', '배치 항목의 번호가 겹칩니다.');
  return result;
}
export function createDesign(overrides = {}) {
  return validateDesign({ schemaVersion: 1, kind: DESIGN, id: crypto.randomUUID(), name: '새 프로그램 메뉴판', brand: '', title: '프로그램 안내', subtitle: '', footer: '',
    layout: 'menu', format: 'a3-portrait', accent: '#174b7d', fontScale: 1, logo: null, photo: null, items: [], ...overrides });
}
function available(record, storeId) {
  if (!record || record.storeId !== storeId) fail('DESIGN_SOURCE_STORE', '현재 매장의 프로그램·상품만 적용할 수 있습니다.');
  if (record.deletedAt || record.active === false || record.hidden === true) fail('DESIGN_SOURCE_UNAVAILABLE', '숨기거나 정리한 항목은 새로 적용할 수 없습니다.');
  identity(storeId); identity(record.id);
  integer(record.price, 0, Number.MAX_SAFE_INTEGER, '확인된 원본 가격');
}
export function programDesignItem(program, storeId) {
  available(program, storeId);
  return item({ id: crypto.randomUUID(), name: program.name, category: program.category ?? '', description: program.description ?? '', priceKRW: program.price,
    durationMinutes: integer(program.duration, 1, 1440, '프로그램 관리 시간'), priceLabel: '1회',
    source: { kind: 'program', id: program.id, storeId, revision: program.revision ?? 0 } });
}
export function bundleDesignItem(bundle, storeId) {
  available(bundle, storeId);
  let composition = '';
  if (bundle.slots !== undefined) {
    if (!Array.isArray(bundle.slots) || !bundle.slots.length || bundle.slots.length > 20) fail('DESIGN_INPUT', '결합상품의 저장된 구성을 확인해주세요.');
    composition = bundle.slots.map(slot => {
      const name = text(slot?.name, 60, '결합상품 구성 이름', true), quantity = integer(slot?.quantity, 1, 999, '결합상품 구성 횟수');
      if (!Array.isArray(slot.programIds) || !slot.programIds.length || slot.programIds.length > 20
        || new Set(slot.programIds).size !== slot.programIds.length) fail('DESIGN_INPUT', '결합상품 구성의 선택 후보를 확인해주세요.');
      slot.programIds.forEach(identity);
      return `${name} ${quantity}회${slot.programIds.length > 1 ? ` (${slot.programIds.length}개 중 선택)` : ''}`;
    }).join(' · ');
  }
  return item({ id: crypto.randomUUID(), name: bundle.name, category: '결합상품', description: bundle.description ?? '', composition, priceKRW: bundle.price,
    durationMinutes: null, priceLabel: '결합상품 총액', source: { kind: 'bundle', id: bundle.id, storeId, revision: bundle.revision ?? 0 } });
}
export function exportTemplate(design) {
  const document = validateDesign(design);
  const { id: _id, brand: _brand, ...content } = document;
  // Only structured store identity/prices are removed. User copy and image
  // pixels remain intact and must be reviewed before sharing the template.
  const output = { ...content, kind: TEMPLATE,
    items: content.items.map(({ name, category, description, composition, durationMinutes, priceLabel }) => ({ name, category, description, composition, durationMinutes, priceLabel })) };
  bounded(output); return output;
}
export function importTemplate(input) {
  if (typeof input === 'string') {
    if (new TextEncoder().encode(input).byteLength > PROGRAM_DESIGN_LIMITS.jsonBytes) fail('DESIGN_SIZE', '서식 파일은 8MB 이하로 선택해주세요.');
    try { input = JSON.parse(input); } catch { fail('DESIGN_INPUT', '서식 JSON 파일을 읽지 못했습니다.'); }
  }
  object(input, sharedKeys, '공통 서식'); bounded(input);
  const template = shared(input, true);
  return createDesign({ ...template, kind: DESIGN, items: template.items.map(row => ({ ...row, id: crypto.randomUUID(), priceKRW: null, source: null })) });
}
function findSource(row, programs, bundles, storeId) {
  if (row.source.storeId !== storeId) fail('DESIGN_SOURCE_STORE', '다른 매장의 원본입니다. 현재 매장 항목을 다시 적용해주세요.');
  const list = row.source.kind === 'program' ? programs : bundles;
  const record = list.find(value => value.id === row.source.id && value.storeId === storeId);
  if (!record) fail('DESIGN_SOURCE_UNAVAILABLE', '원본 항목을 찾지 못했습니다. 이전 값은 유지됩니다.');
  const projected = row.source.kind === 'program' ? programDesignItem(record, storeId) : bundleDesignItem(record, storeId);
  if (row.source.kind === 'bundle' && Array.isArray(record.slots)) for (const slot of record.slots) for (const id of slot.programIds ?? []) {
    const program = programs.find(value => value.id === id && value.storeId === storeId);
    available(program, storeId);
  }
  return projected;
}
export function designSourceWarnings(design, programs = [], bundles = [], storeId) {
  const document = validateDesign(design), warnings = [];
  for (const row of document.items) {
    const priceIssue = priceWarning(row);
    if (priceIssue) warnings.push({ itemId: row.id, message: priceIssue });
    if (!row.source) continue;
    try {
      const latest = findSource(row, programs, bundles, storeId);
      if (latest.source.revision !== row.source.revision || latest.priceKRW !== row.priceKRW || latest.name !== row.name || latest.durationMinutes !== row.durationMinutes
        || latest.category !== row.category || latest.priceLabel !== row.priceLabel || latest.composition !== row.composition) warnings.push({ itemId: row.id, message: '원본 내용·가격이 바뀌었습니다. 현재 값을 확인하고 갱신해주세요.' });
    } catch (error) { warnings.push({ itemId: row.id, message: error.message }); }
  }
  return warnings;
}
export function refreshDesignSources(design, programs = [], bundles = [], storeId) {
  const document = validateDesign(design), warnings = [];
  document.items = document.items.map(row => {
    if (!row.source) return row;
    try { return { ...findSource(row, programs, bundles, storeId), id: row.id, description: row.description,
      ...(Object.hasOwn(row, 'priceDisplay') ? { priceDisplay: row.priceDisplay } : {}) }; }
    catch (error) { warnings.push({ itemId: row.id, message: error.message }); return row; }
  });
  return { document: validateDesign(document), warnings };
}
