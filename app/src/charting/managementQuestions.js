// General wording reviewed after scripts/prepare-management-catalog.py. Only the
// fixed topic list is used there. The customer's visit is evaluated offline.
const catalog = {
  goal: ['방문 목적', '오늘 방문하셔서 어떤 점을 기대하시나요?'],
  reason: ['목적을 정한 이유', '그 부분을 먼저 살펴보고 싶은 이유가 있을까요?'],
  location: ['불편한 곳', '불편하신 곳은 어느 쪽 어느 부위인가요?'],
  timing: ['시작 시점', '언제부터 불편하셨나요?'],
  trigger: ['일상에서의 변화', '어떤 상황에서 더 불편하거나 편해지시나요?'],
  other: ['그 밖의 불편함', '그 밖에 신경 쓰이는 점이 있으신가요?'],
  priority: ['관리 목적', '오늘 가장 먼저 살펴보길 원하시는 부분은 어디인가요?'],
  timeCheck: ['시간·기간 확인', '말씀하신 시간이나 기간을 다시 한번 알려주시겠어요?'],
  sideCheck: ['방향 확인', '말씀하신 곳이 어느 쪽인지 다시 알려주시겠어요?'],
  companion: ['동행 관계', '괜찮으시다면 함께 오신 분과 어떤 사이신지 여쭤봐도 될까요?'],
  speaker: ['발언 주체 확인', '말씀하신 내용은 어느 분이 겪으신 일인가요?'],
  clarify: ['다시 확인할 말', '잘 듣지 못한 부분을 다시 한번 말씀해 주시겠어요?'],
  change: ['전후 변화', '처음과 비교하면 지금은 어떠신가요?'],
  preference: ['관리 시 요청', '원하지 않는 방식이나 피하고 싶은 부분이 있으신가요?'],
  impact: ['일상에서의 영향', '일상에서 어떤 변화가 있으면 좋겠다고 생각하시나요?'],
};

const direction = /왼쪽|왼 |우측|오른쪽|오른 |좌측|양쪽|양측|반대편/;
const duration = /(?:\d+|한|두|세|네|십|일곱|스무|몇)\s*(?:분|시간|주일|주째|일째|개월|년|달|초)/;
const complaint = /아프|아파|불편|뻐근|당기|통증|저리|소리|뻣뻣|결려|무겁|어렵|힘들/;
const multi = /동행|함께 왔|같이 왔|같이 온|함께 오|두 분|세 분|옆에 계신/;
const relation = /친구|가족|엄마|아빠|부모|형제|자매|배우자|아내|남편|딸|아들|누나|동생|언니|오빠|동료|지인|연인|부부/;
const uncertain = /아니[고라]|정정|잘못|반대|다시 말|아닌|모르겠|헷갈/;

// Text hints only. Questions never assert a diagnosis, role, relationship or answer.
// Bare partials and staff prompts cannot fill a missing customer response.
export function suggestManagementQuestions(lines = []) {
  const rows = lines.filter(r => r && r.final !== false && Number.isSafeInteger(r.id)
    && typeof r.text === 'string' && r.text.trim());
  if (!rows.length) return [];
  const candidates = rows.filter(r => r.speaker !== 'staff');
  const reliable = candidates.filter(r => r.speaker === 'other' && (!r.needsReview || r.edited)
    && !/[?？]\s*$/.test(r.text));
  const find = (set, re) => set.filter(r => re.test(r.text));
  const has = re => reliable.some(r => re.test(r.text));
  const uncertainRows = candidates.filter(r => (r.needsReview && !r.edited) || uncertain.test(r.text));
  const symptoms = find(reliable, complaint);
  const companions = find(rows, multi);
  const result = [];
  function add(id, reason, evidence = []) {
    const [label, question] = catalog[id];
    const sourceIds = [...new Set(evidence.map(r => r.id))].slice(-3);
    result.push({id, label, question, reason, sourceIds});
  }
  const directions = find(candidates, direction);
  const mixed = find(directions, /오른|우측/).length && find(directions, /왼|좌측/).length;
  if (mixed || find(uncertainRows, direction).length) {
    add('sideCheck', '좌우 표현이 여러 개이거나 인식이 불분명합니다.', directions);
  }
  const times = find(uncertainRows, duration);
  if (times.length) add('timeCheck', '시간 표현과 함께 정정 또는 재확인 표시가 있습니다.', times);
  const unclear = candidates.filter(r => r.needsReview && !r.edited);
  if (unclear.length) add('clarify', '자막의 뜻을 확인한 뒤 필요한 부분만 다시 물어보세요.', unclear);
  if (companions.length && !has(relation)) add('companion', '동행 언급이 있습니다. 관계는 직접 확인하세요.', companions);
  const unknown = candidates.filter(r => r.speaker === 'unknown');
  if (unknown.length || companions.length) add('speaker', '발언자와 실제 경험한 사람이 같은지 확인하세요.', unknown.length ? unknown : companions);
  if (!has(/목적|방문한|싶|확인하러|받으러|왔어요|왔습니다|때문에 왔/)) {
    add('goal', '방문 목적에 해당하는 답을 찾기 어렵습니다.');
  }
  if (!has(/목표|우선|먼저|관리받|나아지|편해졌으면|할 수 있으면|하고 싶|받고 싶/)) {
    add('priority', '이번 관리의 우선순위를 확인하세요.', symptoms);
  }
  if (!has(/때문|위해|위해서|하고자|불편해서|힘들어서|어려워서|하고 싶어서|하려고/)) {
    add('reason', '왜 그 목표를 정했는지 확인하세요.', find(reliable,/목표|싶|먼저|목적/));
  }
  if (symptoms.length) {
    if (!has(/턱|얼굴|무릎|다리|허리|등이|목이|목을|어깨|팔|발목|손|발|골반|머리|종아리|허벅지/)) add('location', '불편한 위치를 확인하세요.', symptoms);
    if (!has(/부터|전부터|시작|지난|어제|그저께|올해|작년|처음에/)) add('timing', '언제 시작됐는지 확인하세요.', symptoms);
    if (!has(/때|하면|할수록|마다|가만히|동안|이후/)) add('trigger', '불편함이 달라지는 상황을 확인하세요.', symptoms);
    if (!has(/일상|출근|직장|집안일|운동|걷기|수면|생활|업무/)) add('impact', '생활에서 원하는 변화를 확인하세요.', symptoms);
    if (has(/지난번|저번|이전 관리|지난 관리/) && !has(/변화|나아|비슷|달라|그대로/)) add('change', '이전 방문과 비교해 보세요.', symptoms);
  }
  if (!has(/그 밖|그 외|또 다른|다른 (?:데|곳|부분|불편)|말고는|추가로|외에는/)) add('other', '다른 불편함도 있는지 확인하세요.');
  if (!has(/피하고|원하지|하지 말|싫어|부담스|조심해/)) add('preference', '시작 전에 원하는 방식도 확인할 수 있습니다.');
  return result;
}
