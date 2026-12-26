import { ELEMENT_REFERENCE, SHINSAL_REFERENCE } from './sajuInterpretation.js';

export const SAJU_NARRATIVE_VERSION = 'bc-saju-reading-1';
const PILLAR_LABELS = { year: '년주', month: '월주', day: '일주', hour: '시주' };
const THEMES = [
  { id: 'self', gods: ['비견', '겁재'], title: '자기 기준과 역할 조율',
    meaning: '비견·겁재는 자기 판단과 동료 사이의 역할, 함께 사용하는 자원의 경계를 살피는 상징입니다.',
    caution: '자기 기준이 있다는 해석을 곧바로 고집이 세거나 협조하지 않는 사람이라는 평가로 바꾸지 마세요.',
    action: '선택지를 먼저 정리하고 고객이 직접 정할 부분과 직원이 설명할 부분을 나누어 안내합니다.',
    question: '설명을 들은 뒤 직접 고르는 방식과 추천을 먼저 받는 방식 중 어느 쪽이 편하신가요?' },
  { id: 'expression', gods: ['식신', '상관'], title: '표현과 구체적인 결과',
    meaning: '식신·상관은 생각을 표현하고 실제 결과로 옮기며, 익숙한 방식을 다르게 보는 주제입니다.',
    caution: '질문이나 다른 의견을 불만으로 단정하지 말고, 무엇을 기대하는지 구체적으로 확인합니다.',
    action: '설명을 길게 반복하기보다 진행 예시를 하나 보여 주고, 이해한 내용과 원하는 결과를 질문합니다.',
    question: '이번에는 어떤 점이 달라졌다고 느끼면 만족하실 것 같으신가요?' },
  { id: 'resource', gods: ['편재', '정재'], title: '선택의 쓰임과 계획',
    meaning: '편재·정재는 자원과 선택의 쓰임, 계획을 실제로 운영하는 주제로 읽습니다.',
    caution: '재성이 보인다는 이유로 소비력·재산·구매 가능성을 추정하지 않습니다.',
    action: '프로그램별 목적과 진행 순서를 나란히 설명하고 필요한 범위를 직접 고를 수 있게 합니다.',
    question: '진행 내용과 일정 중 먼저 비교해 보고 싶은 것은 무엇인가요?' },
  { id: 'responsibility', gods: ['편관', '정관'], title: '진행 기준과 책임',
    meaning: '편관·정관은 맡은 역할, 지켜야 할 기준과 외부 요구를 어떻게 다룰지 살피는 상징입니다.',
    caution: '책임의 상징을 실제 스트레스나 불안의 진단으로 읽지 마세요. 현재 상황은 별도로 확인합니다.',
    action: '시작 전에 진행 순서와 소요 범위를 설명하고, 변경되는 내용은 진행 중에 다시 확인합니다.',
    question: '진행 순서를 미리 자세히 아는 편이 좋으신가요, 필요한 단계마다 설명받는 편이 좋으신가요?' },
  { id: 'learning', gods: ['편인', '정인'], title: '이해와 준비의 근거',
    meaning: '편인·정인은 배움과 해석, 도움을 받는 방식과 준비한 것을 활용하는 주제입니다.',
    caution: '준비의 상징을 실행력이 부족하다는 평가로 연결하지 않습니다. 이미 아는 내용도 먼저 확인합니다.',
    action: '설명의 이유를 한 가지 근거와 함께 제시하고, 설명량과 질문할 시간을 고객에게 맞춥니다.',
    question: '원리부터 자세히 듣는 것과 핵심만 짧게 듣는 것 중 어느 쪽이 편하신가요?' },
];

function themeGroups(pillars) {
  const rows = THEMES.map(theme => ({ ...theme, hits: [] }));
  for (const pillar of pillars.filter(item => item?.text)) {
    for (const [position, god] of [['천간', pillar.stemTenGod], ['지지 본기', pillar.branchTenGod]]) {
      const group = rows.find(row => row.gods.includes(god));
      if (group) group.hits.push(`${pillar.label || PILLAR_LABELS[pillar.key] || '간지'} ${pillar.text}의 ${position} ${god}`);
    }
  }
  return rows.filter(row => row.hits.length).sort((a, b) => b.hits.length - a.hits.length);
}

function themeSections(pillars, prefix, max = 3) {
  return themeGroups(pillars).slice(0, max).map(theme => ({
    id: `${prefix}-${theme.id}`, title: theme.title, evidence: theme.hits,
    interpretation: `${theme.meaning} 확인한 글자에서 이 주제가 ${theme.hits.length}곳에 나타납니다. 이는 글자 관계의 반복이며 실제 성향의 강도 점수는 아닙니다.`,
    caution: theme.caution, action: theme.action, question: theme.question,
  }));
}

function relationSection(relations, prefix) {
  if (!relations?.length) return {
    id: `${prefix}-relations`, title: '글자 사이의 연결과 변화', evidence: ['확정한 글자에서 천간합·지지육합·지지충을 조회했습니다.'],
    interpretation: '이번에 살핀 세 종류의 직접 관계는 나타나지 않았습니다. 다른 명리 관계까지 없다는 뜻이나 좋은 시기라는 판정은 아닙니다.',
    caution: '관계가 적거나 많다는 이유만으로 순조로움이나 사건 발생을 단정하지 않습니다.',
    action: '현재의 일정과 원하는 설명 방식처럼 확인 가능한 내용을 먼저 묻습니다.',
    question: '오늘 진행에서 미리 알려 주거나 조정해 드리면 좋은 부분이 있나요?',
  };
  const combinations = relations.filter(item => item.type !== 'branch-clash');
  const clashes = relations.filter(item => item.type === 'branch-clash');
  const interpretation = combinations.length && clashes.length
    ? '연결·협의의 상징인 합과 조정·변화의 상징인 충이 함께 나타납니다. 한쪽 의미로 결론 내리기보다, 유지하려는 것과 바꾸려는 것을 나누어 읽는 구성이 적절합니다.'
    : clashes.length
      ? '충은 서로 다른 방향이 마주치는 관계로, 변화와 조정의 주제를 살피는 전통적 표현입니다. 사고나 갈등이 실제로 발생한다는 예측은 아닙니다.'
      : '합은 서로 이어지거나 관계를 맺는 주제를 살피는 전통적 표현입니다. 무조건 좋은 결과를 뜻하지 않으며, 합화나 용신을 확정한 계산도 아닙니다.';
  return { id: `${prefix}-relations`, title: '글자 사이의 연결과 변화',
    evidence: relations.map(item => item.body || `${item.source.label} ${item.source.text} ↔ ${item.target.label} ${item.target.text}: ${item.label}`),
    interpretation, caution: '합·충의 개수를 행운 점수나 고객의 현재 감정으로 바꾸지 않습니다.',
    action: clashes.length ? '예정된 설명·진행이 고객의 현재 기대와 같은지 먼저 확인하고, 바뀐 요구가 있으면 선택지를 나누어 다시 합의합니다.' : '직원의 추천과 고객의 선택을 구분해서 말하고, 함께 정한 진행 순서를 짧게 확인합니다.',
    question: '기존 방식에서 그대로 유지하고 싶은 부분과 바꿔 보고 싶은 부분이 각각 있나요?',
  };
}

function combinationSection(groups, prefix) {
  if (groups.length < 2) return null;
  const [first, second] = groups;
  return { id: `${prefix}-combined`, title: '두 주제를 함께 읽기', evidence: [...first.hits, ...second.hits],
    interpretation: `이번 글자 구성에서는 ‘${first.title}’와 ‘${second.title}’가 함께 드러납니다. 한 가지 단어로 사람을 분류하기보다 두 주제가 어떤 상황에서 다르게 나타나는지 질문으로 확인하는 편이 도움이 됩니다.`,
    caution: '두 주제가 같게 나온 고객도 실제 경험과 선호가 다릅니다. 이전 고객에게 했던 설명을 그대로 적용하지 않습니다.',
    action: `${first.action} 이어서 ${second.action}`,
    question: `${first.question} ${second.question}`,
  };
}

function periodLayerSection(entry) {
  const range = { year: '해의 배경', month: '절기에 따라 바뀌는 달의 배경', day: '하루의 주제' }[entry.key];
  if (!entry.text) return { id: `period-${entry.key}`, title: `${entry.label} · 경계 확인`,
    evidence: (entry.alternatives || []).map(item => `${item.text}: ${item.stemTenGod}·${item.branchTenGod}`),
    interpretation: `선택한 날짜에 ${entry.label}의 경계가 있어 하나의 간지로 확정하지 않습니다.`,
    caution: '두 후보 중 유리해 보이는 설명만 골라 확정하지 않습니다.',
    action: '경계 앞뒤 날짜를 따로 선택해 비교하고, 이 날짜의 해석은 두 가능성이 있다는 안내와 함께 읽습니다.',
    question: '예정된 방문이나 일정에서 실제로 확인할 수 있는 변화가 있나요?' };
  const groups = themeGroups([entry]);
  return { id: `period-${entry.key}`, title: `${entry.label} · ${entry.text}`, evidence: [
    `${entry.text} 천간 ${entry.stemTenGod}`, `${entry.text} 지지 본기 ${entry.branchTenGod}`,
  ], interpretation: `${range}에서는 ${groups.map(item => `‘${item.title}’`).join('와 ')}의 상징을 읽습니다. ${groups.map(item => item.meaning).join(' ')}`,
  caution: entry.key === 'day' ? '일진은 같은 간지가 반복되는 주기입니다. 같은 일진이 매번 같은 사건을 만든다는 뜻은 아닙니다.' : '긴 기간의 배경을 그 기간 모든 날에 똑같이 적용하지 않고, 다른 기간의 관계와 실제 상황을 함께 확인합니다.',
  action: groups.map(item => item.action).join(' '), question: groups[0]?.question || '오늘 원하는 진행 방식을 알려주시겠어요?' };
}

// Deterministic editorial analysis. No model, customer record, storage or network.
// Evidence and interpretation remain separate so the UI can explain every card.
export function buildSajuNarrative(analysis) {
  if (!analysis?.natal?.pillars || !analysis?.period) throw new TypeError('사주 계산 결과를 먼저 확인해주세요.');
  const { natal, period, daewoon } = analysis;
  const day = natal.pillars.find(item => item.key === 'day');
  const month = natal.pillars.find(item => item.key === 'month');
  const elements = natal.elements.filter(item => item.count > 0).sort((a, b) => b.count - a.count);
  const top = elements.filter(item => item.count === elements[0]?.count);
  const missing = natal.elements.filter(item => !item.count).map(item => item.label);
  const groups = themeGroups(natal.pillars);
  const base = ELEMENT_REFERENCE[natal.dayElement];
  const natalSections = [
    { id: 'natal-center', title: '일간과 주변 구성',
      evidence: [`일주 ${day.text}: 일간의 오행 ${natal.dayElement}`, month?.text ? `월주 ${month.text}: 천간 ${month.stemTenGod}, 지지 본기 ${month.branchTenGod}` : '출생 월주의 경계가 미확정입니다.'],
      interpretation: `${base.explanation} 종합해서 볼 때에는 일간 한 글자뿐 아니라 월주의 관계와 다른 글자의 반복을 함께 읽습니다. ${month?.text ? `이번 월주는 ${month.text}이며, 일간과 ${month.stemTenGod}·${month.branchTenGod} 관계를 맺습니다.` : '월주가 미확정이므로 월주에 의존하는 해석은 유보합니다.'}`,
      caution: '지장간 전체 가중치·계절의 세력·합화 조건을 모두 판단한 신강·신약 또는 용신 판정은 아닙니다.',
      action: '아래의 반복 주제와 응대 질문을 함께 보고, 실제로 확인한 선호를 우선합니다.', question: base.question },
    { id: 'natal-elements', title: '오행 분포에서 눈에 띄는 점',
      evidence: natal.elements.map(item => `${item.label} ${item.count}글자`),
      interpretation: `확정한 ${natal.countedCharacters}글자의 겉오행에서는 ${top.map(item => item.label).join('·')}이 각각 ${top[0]?.count ?? 0}글자로 가장 많이 나타납니다.${missing.length ? ` ${missing.join('·')}은 겉글자에 보이지 않지만 지장간이나 다른 해석까지 없다는 뜻은 아닙니다.` : ' 다섯 오행이 모두 겉글자에 나타납니다.'} 분포는 어떤 상징이 반복되는지 보는 출발점입니다.`,
      caution: '많은 오행을 장점, 없는 오행을 성격 결함이나 신체 문제로 연결하지 않습니다.',
      action: '분포만으로 결론 내리지 않고 다음 십성 주제와 실제 대화 내용을 함께 확인합니다.', question: '오늘은 설명을 충분히 들을 시간과 조용히 진행할 시간 중 어느 쪽이 더 필요하신가요?' },
    ...themeSections(natal.pillars, 'natal'),
    combinationSection(groups, 'natal'),
    relationSection(analysis.natalRelations || [], 'natal'),
  ].filter(Boolean);
  const periodPillars = [period.activeDaewoon, period.year, period.month, period.day].filter(item => item?.text);
  const periodGroups = themeGroups(periodPillars);
  const periodSections = [
    { id: 'period-context', title: '선택한 날짜를 큰 흐름 안에서 보기',
      evidence: [period.year, period.month, period.day].map(item => item?.text ? `${item.label}: ${item.text}` : `${item?.label || '기간'}: 경계 미확정`),
      interpretation: `세운은 해의 배경, 월운은 절기에 따라 바뀌는 달의 배경, 일진은 하루의 간지입니다. ${period.activeDaewoon?.text ? `이 날짜에는 ${period.activeDaewoon.text} 대운도 함께 참고합니다.` : daewoon?.status === 'ready' ? '대운이 바뀌는 날짜 또는 대운 시작 전이라 확정된 대운 해석을 덧붙이지 않습니다.' : '대운의 시작을 확정할 입력이 없어 해·달·날짜의 관계만 읽습니다.'} 하루의 상징 하나로 긴 시기의 의미를 대신하지 않습니다.`,
      caution: '선택한 날짜의 해석은 그날 실제 고객에게 일어난 일을 확인한 기록이 아닙니다.',
      action: '오늘의 실제 일정이나 최근 달라진 요청부터 듣고, 아래 항목은 설명과 질문을 준비하는 데 사용합니다.', question: '이번 방문에서는 지난번과 다르게 원하시는 점이 있나요?' },
    ...[period.year, period.month, period.day].map(periodLayerSection), combinationSection(periodGroups, 'period'),
    relationSection(period.relations || [], 'period'),
  ].filter(Boolean);
  const shinsal = [...new Set(periodPillars.map(item => item.shinsal).filter(Boolean))];
  if (shinsal.length) periodSections.push({ id: 'period-shinsal', title: '12신살의 보조 주제',
    evidence: periodPillars.filter(item => item.shinsal).map(item => `${item.label}: ${item.shinsal}`),
    interpretation: shinsal.map(name => `${name}은 ‘${SHINSAL_REFERENCE[name] || '전통적 관계'}’의 상징으로 참고합니다.`).join(' '),
    caution: '신살의 이름만으로 망신·사고·질병 같은 실제 사건을 예고하지 않습니다.',
    action: '앞의 원국·기간 관계와 함께 읽고, 직원의 질문을 준비하는 보조 항목으로 사용합니다.', question: '진행 중 특히 신경 써 드리면 좋은 점을 알려주시겠어요?' });
  return { version: SAJU_NARRATIVE_VERSION, source: 'local_rules',
    overview: { title: '원국과 기간을 연결한 종합 해설', paragraphs: [
      `${day.text} 일주를 중심으로 ${groups.slice(0, 2).map(item => `‘${item.title}’`).join('와 ')} 등의 주제를 함께 읽습니다.`,
      '각 항목은 계산 근거 → 전통 해석 → 주의할 점 → 응대 방법 → 확인 질문 순서입니다. 이 화면은 PC의 고정 규칙으로 작성하며 AI 응답이 아닙니다.',
    ] }, natalSections, periodSections,
    limitations: [...new Set([...(analysis.warnings || []), ...(natal.warnings || []),
      '전통 상징 해석이며 성격 검사, 건강 진단, 실제 미래 사건의 예측 확률이 아닙니다.',
      '용신·격국·합화·형·파·해 등 여기서 계산하지 않은 항목을 분석한 것처럼 제시하지 않습니다.'])] };
}
