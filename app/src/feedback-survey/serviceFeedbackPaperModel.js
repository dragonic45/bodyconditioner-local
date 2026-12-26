const text = value => value == null ? '' : String(value);

export function serviceFeedbackPaperDate(value) {
  if (typeof value !== 'string' || !value) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value.replaceAll('-', '.');
  return Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', hour12: false }) : value;
}

/** Display only: the stored question snapshot remains the authority. */
export function buildServiceFeedbackPaperModel({ value = null, blank = false } = {}) {
  const questions = structuredClone(value?.questions ?? []);
  const answers = value?.answers ?? {};
  const mode = blank ? 'blank' : value?.status === 'saved' ? 'saved' : 'draft';
  const website = !blank && value?.inputMode === 'website';
  const rows = questions.map(question => {
    const answer = blank ? null : answers[question.id];
    const unanswered = answer == null || answer === '';
    const options = (question.options ?? []).map(option => ({ ...option, selected: !unanswered && Object.is(answer, option.value) }));
    const selected = options.find(option => option.selected);
    return { id: question.id, label: text(question.label), kind: question.kind,
      options, unanswered, answer: unanswered ? (question.kind === 'text' ? '미작성' : '선택 없음') : selected?.label ?? text(answer),
      unlistedAnswer: !unanswered && options.length > 0 && !selected ? text(answer) : '' };
  });
  return { title: '관리 이용 후기 설문', caption: '매장 확인·보관용', mode, website,
    storeName: blank ? '' : text(value?.storeName),
    answeredAt: blank ? '' : serviceFeedbackPaperDate(website ? value?.receivedAt : value?.answeredAt),
    savedAt: blank ? '' : serviceFeedbackPaperDate(website ? value?.receivedAt : value?.savedAt),
    operatorName: blank ? '' : text(value?.operator?.displayName), rows };
}
