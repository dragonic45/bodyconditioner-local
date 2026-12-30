// Rebuild from the current visit on every revision. Only evidence is verbatim.
// A question or direction is a review prompt, never an answer or a chart edit.
const area = /어깨|팔꿈치|손목|손가락|손바닥|무릎|발목|발바닥|발가락|허리|골반|고관절|허벅지|종아리|엉덩이|등쪽|등이|등을|목(?!표|적|록|소리)|가슴|머리|팔(?![을로]\s*(?:올|들|뻗))|다리|손(?!님)|발(?!생|언)/;
const symptom = /아프|아파|아픈|아팠|통증|불편|결려|결리|뻐근|뻣뻣|저리|저려|저림|찌릿|쑤시|당기|당겨|시큰|눌리|욱신|뭉[치쳐]|붓|부었|어지러|힘이\s*빠/;
const negative = /안\s*(?:아|불편|저|결|당|뻐근)|(?:아프|불편하|저리|뻐근하|결리|당기|있|느껴지|차|답답하)지[는도]?\s*않|(?:통증|불편|아픈|아픔|저림|증상|이상|문제|아프|마비|호흡\s*곤란)[^.!?,]{0,14}(?:없|아니|않)|괜찮/;
const uncertain = /헷갈|가물가물|잘\s*모르|몰라|모르겠|불확실|어렴풋|확실하지|아마|인\s*듯|인\s*것\s*같|없었으면|[?？]|^(?:네|예|글쎄요|맞아요|아뇨|아니요)[.!…\s]*$/;
const correction = /아니[고라요]|아닌|말고|정정|반대[쪽편]|잘못\s*말|다시\s*말하|착각/;
const companion = /동행|같이\s*온|함께\s*오|보호자|저희\s*집|엄마|아빠|어머니|아버지|부모님|아내|남편|배우자|친구|동생|언니|오빠|누나|형님|할머니|할아버지|(?:아들|딸|아이)(?:이|가|은|는|도|의|한테)|본인\s*말고|다른\s*사람/;
const left = /왼쪽|왼편|좌측|왼\s*(?:팔|다리|무릎|어깨|손|발)/;
const right = /오른쪽|오른편|우측|오른\s*(?:팔|다리|무릎|어깨|손|발)/;
const onset = /엊그제|그저께|그제|어제|오늘|지난\s*(?:주|달|해)|작년|올해|며칠|(?:\d{1,4}|한|두|세|네|다섯|여섯|일곱|열|몇)\s*(?:개월|주일|시간|일|주|달|년|분)\s*(?:전|째|동안|부터)|(?:하루|이틀|사흘|나흘|일주일|보름|한\s*달)(?:\s*전)?/g;
const answerEnding = /^\s*(?:부터|쯤|정도|전|째)?\s*(?:이에요|이요|예요|요|입니다|됐어요|되었어요)?[.!?\s]*$/;
const trigger = /(?:할|을|릴|갈|설|날|줄|볼|울|길|실|쉴|잘|일|걸을|뛸|들|는)\s*때|(?:하|으|걸으|앉으|들|숙이|서|누우|뛰|구부리|일어나)면|할수록|마다|움직이|가만히|운동\s*후/;
const movement = /앉|일어|걷|걸으|걸을|뛰|누우|눕|서\s*있|움직|운동|숙이|구부리|들어|올리|올릴|돌릴|계단|가만히/;
const change = /나아[졌지]|호전|심해[졌지]|덜\s*(?:아|불편)|(?:지난번|전보다|처음).{0,16}(?:그대로|비슷|달라|좋아|나빠|차이)/;
const impact = /일상|생활|집안일|업무|출근|수면|잠을|잠이|자기[가에]|계단|걷기|운전|일하기/;
const goal = /싶|목적|목표|기대|바라|하려고|받으러|하러\s*왔|위해|으면\s*좋|원해|원하/;
const preference = /피하|피해|원하지|하지\s*말|싫어|부담스|조심해|살살|약하게|강하게|세게/;
const intensity = /(?:\d{1,2}|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열)\s*점|약간|살짝|조금|심해|심하|심한|가볍|참기\s*힘/;
const safety = /숨이?\s*(?:차|막|가쁘|쉬기\s*(?:어렵|힘))|호흡\s*곤란|가슴.{0,10}(?:아프|아파|통증|답답)|의식.{0,5}잃|실신|마비|갑자기.{0,16}(?:힘이?\s*빠|말이\s*어눌|심한|못\s*움직)|(?:다친|넘어진|사고)\s*(?:뒤|후)/;

function timeKey(value) {
  return value.replace(/\s|부터/g, '').replace(/^하루/, '1일').replace(/^이틀/, '2일')
    .replace(/^사흘/, '3일').replace(/^나흘/, '4일').replace(/^일주일/, '1주')
    .replace(/^한달/, '1개월').replace(/^두달/, '2개월').replace(/(\d)달/, '$1개월');
}

// A correction can be a short answer on a separate line. Do not use arbitrary
// mentions of directions or dates elsewhere in the conversation to fill gaps.
function details(text) {
  const site = text.match(area)?.[0];
  const sides = [];
  if (left.test(text)) sides.push('left');
  if (right.test(text)) sides.push('right');
  if (/양쪽|양측|양편/.test(text)) sides.push('both');
  if (/반대쪽|반대편/.test(text)) sides.push('opposite');
  const times = (text.match(onset) ?? []).map(timeKey);
  const changed = correction.test(text);
  const hasSymptom = symptom.test(text);
  const denied = negative.test(text);
  const shortAnswer = (sides.length && answerEnding.test(text.replace(/^(왼쪽|오른쪽|좌측|우측|양쪽|양측|왼편|오른편)/, '')))
    || (times.length && answerEnding.test(text.replace(onset, '')));
  const relevant = hasSymptom || changed || (site && (sides.length || text.length <= 10)) || shortAnswer || intensity.test(text);
  const unclear = uncertain.test(text) || (relevant && times.some(value => /^(?:몇|며칠)/.test(value)));
  return { site, sides: relevant ? sides : [], times: relevant ? times : [], changed, hasSymptom, denied, unclear };
}

function sourceIds(rows) {
  return [...new Set(rows.map(row => row.id))];
}

function conflicts(group, key) {
  const values = new Set();
  for (const row of group) for (const value of row[key]) values.add(value);
  return values.size > 1 || group.some(row => row[key].length && (row.changed || row.unclear));
}

export function buildConsultationAssist(rows = []) {
  const questions = [], directions = [], evidence = [];
  const result = { questions, directions, evidence, pendingCount: 0 };
  if (!Array.isArray(rows)) return result;
  const ids = new Set(), duplicates = new Set();
  for (const row of rows) {
    if (!row || !Number.isSafeInteger(row.id) || row.id < 0) continue;
    if (ids.has(row.id)) duplicates.add(row.id);
    ids.add(row.id);
  }

  const groups = new Map(), facts = [], verify = [], risks = [], companions = [];
  let speakerUnknown = false;
  let lastSite = '';
  for (const row of rows) {
    if (!row || row.final !== true || row.speaker === 'staff' || typeof row.text !== 'string' || !row.text.trim()) continue;
    if (row.speaker !== 'other') speakerUnknown = true;
    if (row.speaker !== 'other' || row.confirmed !== true || (row.needsReview && row.edited !== true)
      || !ids.has(row.id) || duplicates.has(row.id)) {
      result.pendingCount++;
      continue;
    }
    const text = row.text.trim();
    if (companion.test(text)) {
      companions.push(row);
      result.pendingCount++;
      lastSite = '';
      continue;
    }
    const item = { id: row.id, text: row.text, ...details(text) };
    if (safety.test(text) && text.split(/[.!?,。]|지만|는데|(?<=없고)|(?<=않고)/)
      .some(part => safety.test(part) && !negative.test(part))) risks.push(item);
    if (item.unclear || item.changed) verify.push(item);
    if (item.hasSymptom || item.sides.length || item.times.length || item.site) {
      const key = item.site || lastSite;
      if (!groups.has(key)) {
        // A short location answer can follow an unlocated complaint.
        const previous = groups.get('');
        if (!lastSite && item.site && !item.hasSymptom && previous?.some(r => r.hasSymptom)) {
          groups.set(key, previous);
          groups.delete('');
        } else groups.set(key, []);
      }
      groups.get(key).push(item);
      lastSite = key;
    }
    facts.push(item);
  }

  const add = (list, id, text, reason, from = []) => list.push({ id, text, reason, sourceIds: sourceIds(from) });
  if (risks.length) {
    add(questions, 'safety', '지금도 그 증상이 있나요? 언제부터 시작됐고 갑자기 달라졌나요?', '현재 상태와 안전을 먼저 확인하세요.', risks);
    add(directions, 'safety', '관리 진행을 보류하고 즉각적인 도움이 필요한지 먼저 확인하세요.', '직원이 직접 상태를 확인하기 전에는 진행을 제안하지 않습니다.', risks);
  }
  if (speakerUnknown || companions.length) {
    add(questions, 'speaker', '지금 말씀하신 내용은 어느 분이 직접 겪으신 일인가요?', '말씀하신 분과 경험한 분이 같은지 확인하세요.', companions);
  }
  const sideCheck = [], timeCheck = [], positives = [], missingSide = [], missingTime = [], missingSite = [];
  const hold = new Set(verify);
  for (const group of groups.values()) {
    const side = conflicts(group, 'sides');
    const time = conflicts(group, 'times');
    const positive = group.filter(item => item.hasSymptom && !item.denied && !item.unclear && !item.changed);
    const mixed = positive.length && group.some(item => item.denied);
    if (side) sideCheck.push(...group.filter(item => item.sides.length));
    if (time) timeCheck.push(...group.filter(item => item.times.length));
    if (mixed) verify.push(...group.filter(item => item.hasSymptom || item.denied));
    if (side || time || mixed) {
      for (const item of group) hold.add(item);
      continue;
    }
    positives.push(...positive);
    if (!group.some(item => item.site)) missingSite.push(...positive);
    if (!group.some(item => item.sides.length)) missingSide.push(...positive);
    if (!group.some(item => item.times.length)) missingTime.push(...positive);
  }
  if (sideCheck.length) add(questions, 'sideCheck', '어느 부위가 어느 쪽인지 다시 말씀해 주시겠어요?', '좌우 표현이 다르거나 정정된 부분을 확인하세요.', sideCheck);
  if (timeCheck.length) add(questions, 'timeCheck', '처음 시작된 시점과 이후 달라진 시점을 나눠 말씀해 주시겠어요?', '시점이나 기간을 한 가지로 정하기 어렵습니다.', timeCheck);
  const clarify = verify.filter(item => !item.sides.length && !item.times.length
    || !item.changed && !item.unclear);
  if (clarify.length) add(questions, 'clarify', '지금 상태를 다시 한번 말씀해 주시겠어요?', '뜻이 불분명하거나 앞뒤 내용이 달라 확인이 필요합니다.', clarify);

  const usable = facts.filter(item => !hold.has(item));
  result.pendingCount += hold.size;
  for (const item of usable) evidence.push({ id: item.id, text: item.text, sourceIds: [item.id] });
  if (!usable.length || risks.length) return result;

  const match = pattern => usable.filter(item => pattern.test(item.text));
  const goals = match(goal), preferences = match(preference), changes = match(change);
  const situations = match(trigger).filter(item => item.hasSymptom || movement.test(item.text));
  if (!goals.length) add(questions, 'goal', '오늘 가장 바라는 변화는 무엇인가요?', '방문 목적을 직접 확인하세요.');
  if (positives.length) {
    if (missingSite.length) add(questions, 'location', '어느 부위에서 느끼시나요?', '부위를 확인할 수 있는 답이 필요합니다.', missingSite);
    if (missingSide.length) add(questions, 'side', '어느 쪽인가요? 양쪽인가요?', '방향을 아직 확인하지 못했습니다.', missingSide);
    if (missingTime.length) add(questions, 'timing', '언제부터 그렇게 느끼셨나요?', '처음 느낀 시점을 확인하세요.', missingTime);
    if (!match(intensity).length) add(questions, 'intensity', '지금 느끼는 불편함은 어느 정도인가요?', '본인이 느끼는 정도를 확인하세요.', positives);
    if (!situations.length) add(questions, 'trigger', '어떤 자세나 동작에서 달라지나요?', '변화를 느끼는 상황을 확인하세요.', positives);
    if (!match(impact).length) add(questions, 'impact', '일상에서 특히 어려운 일이 있나요?', '생활에 미치는 영향을 확인하세요.', positives);
    if (!preferences.length) add(questions, 'preference', '피하고 싶은 동작이나 원하지 않는 방식이 있나요?', '진행 전 본인의 의사를 확인하세요.', positives);
    add(directions, 'baseline', '본인이 느끼는 불편 정도를 먼저 묻고 전후에 같은 기준으로 비교할지 검토하세요.', '변화를 비교할 기준을 함께 정할 수 있습니다.', positives);
    if (situations.length) add(directions, 'movement', '본인이 말한 자세나 동작에서 어떤 차이가 있는지 말로 확인해 보세요.', '불편이 달라지는 상황을 구체화할 수 있습니다.', situations);
  }
  if (changes.length) add(directions, 'change', '지난 상태와 지금을 같은 상황에서 비교할 수 있을지 확인해 보세요.', '무엇이 얼마나 달라졌는지 본인에게 확인하세요.', changes);
  if (goals.length) add(directions, 'goal', '원하는 변화 중 오늘 먼저 살펴볼 한 가지를 함께 정해 보세요.', '본인이 말한 목표를 기준으로 검토하세요.', goals);
  if (preferences.length) add(directions, 'preference', '원하는 방식과 피할 범위를 다시 확인해 진행 여부를 정하세요.', '요청한 범위를 먼저 확인하세요.', preferences);
  return result;
}

