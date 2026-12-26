import { chartViews, symptomPalettes } from '../data.js';

const text = value => value == null ? '' : String(value);
const copy = value => structuredClone(value);
const knownView = id => chartViews.find(view => view.id === id);
const shown = value => value === '' || value == null ? '미입력' : typeof value === 'object'
  ? Object.entries(value).map(([key, item]) => `${key}: ${shown(item)}`).join(' · ') : String(value);

function detailRows(records = {}) {
  return Object.entries(records).map(([key, value]) => {
    if (value?.kind === 'measurement') return { label: `${knownView(value.viewId)?.label ?? '측정값'} · ${value.label || '항목명 미입력'}`, value: `${shown(value.value)}${value.unit ? ` ${value.unit}` : ''}` };
    const view = chartViews.find(item => key.startsWith(`${item.id}-`));
    const label = view ? `${view.label} · ${key.slice(view.id.length + 1)}` : key;
    if (value && typeof value === 'object' && ('side' in value || 'severity' in value)) {
      const parts = [];
      if ('side' in value) parts.push(`방향 ${shown(value.side)}`);
      if ('severity' in value) parts.push(`강도 ${shown(value.severity)}`);
      for (const [name, item] of Object.entries(value)) if (!['side', 'severity'].includes(name)) parts.push(`${name}: ${shown(item)}`);
      return { label, value: parts.join(' · ') };
    }
    return { label, value: shown(value) };
  });
}

export function buildChartRecordPaperModel({ customer = {}, record = null, visits = [], storeName = '', programs = [], blank = false } = {}) {
  const saved = record?.saved ?? record;
  const sourceCustomer = saved?.customerId ?? record?.customerId;
  if (!blank && sourceCustomer != null && String(sourceCustomer) !== String(customer.id)) {
    throw Object.assign(new Error('선택한 고객의 기록을 다시 확인해 주세요.'), { code: 'CHART_PAPER_SCOPE_MISMATCH' });
  }
  const document = saved?.payload?.document;
  const payload = saved?.payload ?? {};
  const content = record?.content ?? record?.draft?.content;
  const legacy = record?.legacy === true;
  const blocks = blank ? [] : copy(legacy ? [{ text: payload.memo ?? '', size: 16, color: 'ink', bold: false }]
    : content?.blocks ?? document?.blocks ?? [{ text: payload.memo ?? '', size: 16, color: 'ink', bold: false }]);
  const drawings = blank ? {} : copy(content?.drawings ?? payload.annotationsByView ?? {});
  const pendingDrawingText = blank ? '' : text(record?.draft?.pendingDrawingText ?? record?.pendingDrawingText);
  const dirty = !!record?.draft && (!record.saved || JSON.stringify(record.draft.content) !== JSON.stringify(record.draft.baseline) || !!pendingDrawingText.trim());
  const state = blank ? 'blank' : !record ? 'empty' : record.state ?? (dirty ? 'draft' : 'saved');
  const visit = visits.find(item => item.id === (record?.visitId ?? saved?.visitId));
  const author = document?.authorName ?? (record?.author === '기존 기록' ? '' : record?.author) ?? '';
  const figures = Object.entries(drawings).filter(([, marks]) => Array.isArray(marks) && marks.length).map(([id, marks]) => {
    const view = knownView(id);
    return { id, view, label: view?.label ?? '그림 방향 확인 필요', annotations: marks,
      notes: marks.map((mark, index) => ({ number: index + 1,
        tool: ({ brush: '칠하기', point: '점 표시', line: '화살표', text: '글 메모' })[mark.tool] ?? '그림 표시',
        symptom: (symptomPalettes[view?.domain]?.find(item => item.id === mark.symptom)
          ?? Object.values(symptomPalettes).flat().find(item => item.id === mark.symptom))?.label ?? (mark.symptom ? '표시 항목 확인 필요' : ''),
        severity: mark.severity == null ? '' : String(mark.severity), text: text(mark.text) })) };
  });
  const selectedPrograms = blank ? [] : (payload.selectedPrograms ?? []).map(id => {
    const program = programs.find(item => String(item.id) === String(id));
    return program?.name ?? '프로그램 이름 확인 필요';
  });
  return { state, storeName: text(storeName), hasRecord: !!record, origin: blank ? '' : text(record?.origin ?? document?.origin), customer: {
    name: text(customer.name), birth: text(customer.birth ?? customer.birthDate), phone: text(customer.phone ?? customer.contact),
  }, date: blank ? '' : text(record?.date ?? document?.date ?? visit?.visitedAt ?? visit?.date),
  author: blank ? '' : text(author), at: blank ? '' : text(record?.at ?? document?.at ?? saved?.createdAt),
  updatedAt: blank ? '' : text(saved?.updatedAt), visitAt: blank ? '' : text(visit?.visitedAt ?? visit?.date),
  blocks, figures, drawings, pendingDrawingText, assessment: blank ? '' : text(saved?.assessment),
  detailRows: blank ? [] : detailRows(payload.records), selectedPrograms, customFields: blank ? [] : (payload.customFields ?? []).map(text),
  extraMemo: !blank && document && payload.memo !== document.blocks.map(block => block.text).join('\n') ? text(payload.memo) : '' };
}
