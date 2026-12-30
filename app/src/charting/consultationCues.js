// Live cues are prompts to ask, not verified answers. No strings from an
// unconfirmed recording are inserted in a chart or echoed as a diagnosis.
const patterns = [
  ['확인할 표현', /아니[라고요]|정정|다시 말|정확하|없었|기억이|말고|다른 쪽|헷갈/],
  ['부위·방향', /턱|입을|목이|어깨|골반|등이|허리|무릎|발목|손목|왼|오른|양쪽|좌측|우측/],
  ['시점·정도', /지난|언제|어제|오늘|처음|부터|전보다|점이|시간|[0-9]|일주일|개월/],
  ['자세·동작', /움직|앉|서서|일어나|운동|돌릴|계단|걸을|걷|달리|뛸|뛰|누우|누울|일할|운전/],
  ['목표·요청', /원해|원하|받고|싶|바라|좋겠|살살|피하|목표|목적|부담/],
];
const area = /턱|목이|어깨|골반|등이|허리|무릎|발목|손목/;
const symptoms = /소리가|소리[가를]|아프|아파|아픈|통증|불편|저리|저려|뻐근|당겨|걸리|뻣뻣/;
const side = /왼|오른|양쪽|좌측|우측/;
const since = /부터|어제|오늘|지난|전부터|며칠|일주일|개월|주일|시작했/;
const trigger = /[할을는릴갈울] 때|[으이하]면|마다|움직|서서|앉아/;
const companion = /엄마|아빠|어머[님니]|아버[지님]|동행|남편|아내|보호자|친구/;

export function rowTopics(text) {
  return patterns.filter(([, pattern]) => pattern.test(text)).map(([name]) => name);
}
export function conversationCues(rows) {
  const topics = patterns.map(([name]) => ({name, ids:[]}));
  const recent = [];
  for (const row of rows) {
    if (!row?.final || row.calibration || row.speaker === 'staff' || !row.text?.trim()) continue;
    const matched = rowTopics(row.text);
    for (const topic of topics) if (matched.includes(topic.name)) topic.ids.push(row.id);
    if (!row.confirmed) recent.push(row);
  }
  // An already reviewed final reply must not resurrect a stale prompt.
  const last = rows.at(-1);
  const tail = last?.confirmed || last?.calibration || last?.held
    || !last || last.endMs - (recent.at(-1)?.endMs ?? 0) > 30000 ? [] : recent.slice(-5);
  const item = tail.at(-1);
  let question = '';
  if (item) {
    // Ask neutrally if attribution or the words themselves are uncertain.
    if (item.speaker !== 'other' || companion.test(item.text)) question = '방금 하신 이야기는 어느 분이 직접 겪으신 일인가요?';
    else if (/쪽|좌측|우측|왼|오른/.test(item.text) && item.needsReview) question = '어느 부위의 어느 쪽인지 다시 한 번 짚어 주시겠어요?';
    else if (item.needsReview && /\d+\s*(?:분|초|시간)|[이삼사오육칠팔구십]\s*분/.test(item.text)) question = '각각 어떤 상황에서 걸린 시간인지 말씀해 주시겠어요?';
    else if (item.needsReview || patterns[0][1].test(item.text)) question = '제가 정확히 기록할 수 있게 방금 말씀을 한 번 더 짚어 주시겠어요?';
    else {
      const nearby = tail.filter(row => item.endMs - row.endMs <= 45000 && row.speaker === 'other'
        && !row.needsReview && !companion.test(row.text)).map(row => row.text).join(' ');
      if (symptoms.test(nearby)) {
        if (!area.test(nearby)) question = '어느 부위에서 가장 잘 느껴지나요?';
        else if (!side.test(nearby)) question = '어느 쪽인지, 양쪽인지 짚어 주시겠어요?';
        else if (!since.test(nearby)) question = '처음 느끼신 건 언제인가요?';
        else if (!trigger.test(nearby)) question = '어떤 자세나 동작에서 달라지나요?';
        else question = '일상에서 특히 불편했던 순간은 언제인가요?';
      } else if (area.test(item.text) || patterns[3][1].test(item.text))
        question = '그때와 지금은 어떤 차이가 있나요?';
      else if (patterns[4][1].test(item.text)) question = '오늘 먼저 확인하면 좋을 한 가지는 무엇인가요?';
    }
  }
  const excerpts = new Map();
  const seen = new Set();
  let risk = 0;
  // Prefer a verified statement, then a recent unambiguous one. Collapse
  // repetitions and keep staff / third-party statements out of the shortlist.
  for (const row of rows) {
    if (!row.final || row.calibration || !row.text?.trim() || row.speaker === 'staff') continue;
    if (row.held || row.speaker !== 'other' || !row.confirmed && row.needsReview || companion.test(row.text)) {
      risk++;
      continue;
    }
    const topicsHere = rowTopics(row.text);
    if (!topicsHere.length) continue;
    const key = row.text.replace(/[^\p{L}\p{N}]/gu,'');
    if (seen.has(key) && !row.confirmed) continue;
    seen.add(key);
    const name = topicsHere.find(name => !excerpts.has(name)) ?? topicsHere[0];
    if (row.confirmed || !excerpts.get(name)?.confirmed) {
      excerpts.set(name, {name, id:row.id, text:row.text, at:row.startMs, confirmed:row.confirmed});
    }
  }
  // A new answer may be a retraction. Keep quotes inspectable but do not use
  // the shortlist as a source for a chart entry.
  return {topics:topics.filter(topic => topic.ids.length), question, anchor:question ? item.id : null,
    excerpts:[...excerpts.values()], risk};
}
