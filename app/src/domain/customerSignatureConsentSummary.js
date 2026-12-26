const fields = [
  ['items', '항목', '항목:'],
  ['purpose', '목적', '목적:'],
  ['period', '기간', '보관·이용기간:'],
  ['decision', '선택·거절 안내'],
];
const paragraphs = section => Array.isArray(section?.paragraphs)
  ? section.paragraphs.filter(value => typeof value === 'string' && value.trim()) : [];
const uniqueSection = (document, id) => {
  if (typeof id !== 'string') return null;
  const matches = (Array.isArray(document.sections) ? document.sections : []).filter(section => section?.id === id);
  return matches.length === 1 ? matches[0] : null;
};
const decisions = values => values.filter(value => /동의하지|거부|거절|불이익/.test(value));

// Display only: every sentence comes from this document's stored paragraphs.
// Missing/older wording is never filled from the current builder or retention.
export function customerSignatureConsentSummary(document, sectionId) {
  if (document?.kind !== 'privacy_consent') return null;
  const section = uniqueSection(document, sectionId), own = paragraphs(section);
  const health = ['healthCurrent', 'healthRevisit'].includes(section?.id)
    && section.choice?.id === section.id;
  const healthNotice = health ? paragraphs(uniqueSection(document, 'healthNotice')) : [];
  const conditions = section?.id === 'healthCurrent' && health ? own.filter(value =>
    value.startsWith('아래 재방문 활용에 동의하지 않고 현재 관리에만 동의하시면')
    || value.startsWith('이 종이 건강 메모·차트는')) : [];
  const rows = fields.map(([id, label, prefix]) => ({
    id, label, paragraphs: prefix ? own.filter(value => value.startsWith(prefix))
      .map(value => value.slice(prefix.length).trimStart()).filter(value => value.trim()) : decisions(own),
  }));
  let missingHealthItems = false;
  if (health) {
    const referencedItems = healthNotice.filter(value => value.startsWith('필요한 경우 확인할 항목은'));
    missingHealthItems = !referencedItems.length && rows[0].paragraphs.some(value => /^위 (건강정보|항목)/.test(value));
    rows[0].paragraphs.unshift(...referencedItems);
    rows[3].paragraphs = [...decisions(healthNotice), ...decisions(own).filter(value => !conditions.includes(value))];
  }
  if (section?.id === 'healthRevisit' && health) {
    rows[2].paragraphs.push(...own.filter(value => value.startsWith('다른 관리의 이용이나 단순 연락')));
  }
  return {
    rows: rows.filter(row => row.paragraphs.length),
    missing: rows.filter(row => !row.paragraphs.length || row.id === 'items' && missingHealthItems).map(row => row.label),
    conditions,
  };
}
