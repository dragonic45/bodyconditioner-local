import test from 'node:test';
import assert from 'node:assert/strict';
import { buildConsultationAssist as build } from '../src/charting/consultationAssist.js';

const row = (id, text, fields = {}) => ({
  id, text, startMs: 1000 * id, endMs: 1000 * id + 900, speaker: 'other',
  confirmed: true, final: true, needsReview: false, ...fields,
});
const question = (result, id) => result.questions.find(item => item.id === id);
const all = result => [...result.questions, ...result.directions, ...result.evidence];

test('empty, staff and partial rows never seed content', () => {
  const empty = { questions: [], directions: [], evidence: [], pendingCount: 0 };
  for (const input of [undefined, null, {}, [], [null, row(1, '  ')],
    [row(1, '왼쪽 허리가 아프세요?', { speaker: 'staff' }), row(2, '갑자기 아파요', { final: false })]]) {
    assert.deepEqual(build(input), empty);
  }
});

test('no quotes, hints or source IDs from unconfirmed, unedited review or unknown rows', () => {
  const blocked = [
    row(2, '왼쪽 무릎이 아파요', { confirmed: false }),
    row(3, '어제부터 오른쪽이요', { needsReview: true }),
    row(4, '가슴이 갑자기 아파요', { speaker: 'unknown' }),
    row(5, '검토 전', { confirmed: 'true' }),
  ];
  const result = build(blocked);
  assert.equal(result.pendingCount, 4);
  assert.deepEqual(result.evidence, []);
  assert.deepEqual(result.directions, []);
  assert.ok(question(result, 'speaker'));
  assert.ok(all(result).every(item => !item.sourceIds.length));
  assert.deepEqual(result, build(blocked.map(r => ({ ...r, text: '다른 말' }))));
});

test('exact confirmed text only, including an edited review row, no implicit selection', () => {
  const text = '  오른쪽 어깨가\n뻐근해요.  ';
  const result = build([row(0, text, { needsReview: true, edited: true }), row(1, '왼쪽이요', { final: false })]);
  assert.equal(result.pendingCount, 0);
  assert.equal(result.evidence.length, 1);
  assert.equal(result.evidence[0].text, text);
  assert.deepEqual(result.evidence[0].sourceIds, [0]);
  assert.ok(result.directions.length > 0);
  for (const item of [...result.questions, ...result.directions]) {
    assert.ok(item.reason && item.text && item.id);
    assert.deepEqual(Object.keys(item).sort(), ['id', 'reason', 'sourceIds', 'text']);
    assert.ok(item.sourceIds.every(id => id === 0));
  }
  assert.deepEqual(Object.keys(result.evidence[0]).sort(), ['id', 'sourceIds', 'text']);
});

test('questions follow confirmed answers and reappear after unconfirmation without retaining state', () => {
  const first = row(7, '어깨가 뻐근해요.');
  const initial = build([first]);
  for (const key of ['side', 'timing', 'trigger', 'impact', 'goal']) assert.ok(question(initial, key), key);
  const more = [
    row(8, '왼쪽이에요.'), row(9, '어제부터요.'), row(10, '팔을 올릴 때 불편해요.'),
    row(11, '잠을 자기가 어려워요.'), row(12, '편하게 자고 싶어요.'),
  ];
  const next = build([first, ...more]);
  for (const key of ['side', 'timing', 'trigger', 'impact', 'goal']) assert.ok(!question(next, key), key);
  assert.ok(question(build([first, ...more.map(r => ({ ...r, confirmed: false }))]), 'side'));
  assert.deepEqual(build([first]), initial);
});

test('side and onset corrections ask again with just the conflicting IDs', () => {
  const result = build([row(5, '왼쪽 어깨가 어제부터 아파요.'), row(6, '오른쪽이 아니라 왼쪽이요.'),
    row(7, '정정할게요. 사흘 전부터요.'), row(8, '운동하고 싶어요.')]);
  assert.deepEqual(question(result, 'sideCheck').sourceIds, [5, 6]);
  assert.deepEqual(question(result, 'timeCheck').sourceIds, [5, 7]);
  assert.ok(!question(result, 'side') && !question(result, 'timing'));
  assert.ok(result.directions.every(d => !/[좌우]측|왼쪽|오른쪽|어제|사흘/.test(d.text)));
});

test('same area conflict differs from independent areas, unrelated conversation and duration of activity', () => {
  const r = build([row(1, '왼쪽 무릎이 이틀 전부터 아파요'), row(2, '오른쪽 무릎이 어제부터 불편해요')]);
  assert.deepEqual(question(r, 'sideCheck').sourceIds, [1, 2]);
  assert.deepEqual(question(r, 'timeCheck').sourceIds, [1, 2]);
  const separate = build([row(1, '왼쪽 무릎이 이틀 전부터 아파요'), row(2, '오른쪽 어깨가 어제부터 불편해요'),
    row(3, '왼쪽 주차장에 차를 댔어요'), row(4, '30분 걸으면 힘들어요')]);
  assert.ok(!question(separate, 'sideCheck') && !question(separate, 'timeCheck'));
  assert.ok(question(build([row(1, '어깨가 뻐근해요'), row(2, '오른쪽 주차장이에요')]), 'side'));
});

test('negatives, mixed reports and an ambiguous companion do not become positive findings', () => {
  for (const text of ['통증은 없어요.', '왼쪽 무릎은 안 아파요', '어깨가 아프지 않아요', '불편한 곳은 없습니다']) {
    const r = build([row(1, text)]);
    assert.ok(!question(r, 'timing') && !question(r, 'trigger') && !question(r, 'side'));
    assert.equal(r.evidence[0].text, text);
  }
  const conflict = build([row(1, '허리가 아파요'), row(2, '허리 통증은 없어요')]);
  assert.deepEqual(question(conflict, 'clarify').sourceIds, [1, 2]);
  const accompanied = build([row(3, '같이 온 어머니가 오른쪽 무릎이 아파요.')]);
  assert.ok(question(accompanied, 'speaker'));
  assert.equal(accompanied.evidence.length, 0);
  assert.equal(accompanied.directions.length, 0);
  assert.ok(!question(accompanied, 'timing'));
});

test('unclear answers and safety concerns prioritize checking over routine suggestions', () => {
  for (const text of ['어깨인지 잘 모르겠어요.', '맞나요?', '아마도요']) {
    const r = build([row(1, text)]);
    assert.ok(question(r, 'clarify'));
    assert.equal(r.directions.length, 0);
  }
  const urgent = build([row(2, '갑자기 가슴이 아프고 숨이 차요.'), row(3, '강하게 받고 싶어요.')]);
  assert.equal(urgent.questions[0].id, 'safety');
  assert.deepEqual(urgent.questions[0].sourceIds, [2]);
  assert.ok(urgent.directions.every(d => d.id === 'safety' && d.text.includes('보류')));
  assert.ok(!question(build([row(2, '가슴 통증은 없어요')]), 'safety'));
});

test('invalid or duplicated IDs cannot bind another quote and scope is rebuilt from the current rows', () => {
  const r = build([row(2, '무릎이 아파요'), row(2, '그건 아니에요'), row(-1, '아파요'), row(3.2, '불편해요'),
    row(12, '앉을 때 허리가 뻐근해요')]);
  assert.deepEqual(r.evidence.map(x => x.sourceIds), [[12]]);
  assert.ok(all(r).every(item => item.sourceIds.every(id => id === 12)));
  assert.deepEqual(build([]).evidence, []);
});

test('short replies clarify missing site, severity and time, with no duplicate prompt for equivalent spans', () => {
  const problem = row(1, '걷다 보면 아파요.');
  const first = build([problem]);
  assert.ok(question(first, 'location'));
  assert.ok(question(first, 'intensity'));
  const next = build([problem, row(2, '오른쪽 무릎이요.'), row(3, '이틀 전부터요.'), row(4, '2일 전부터 5점 정도예요.')]);
  for (const id of ['location', 'side', 'timing', 'intensity', 'timeCheck']) assert.ok(!question(next, id), id);
});

test('negative in one clause does not hide a new concern, and an uncertain switch holds the prior quote', () => {
  const safety = build([row(1, '가슴 통증은 없지만 갑자기 숨이 차요.')]);
  assert.ok(question(safety, 'safety'));
  assert.ok(!question(build([row(1, '숨이 차지는 않아요')]), 'safety'));
  const r = build([row(4, '왼쪽 어깨가 아파요.'), row(6, '아니, 반대쪽이에요.')]);
  assert.deepEqual(question(r, 'sideCheck').sourceIds, [4, 6]);
  assert.deepEqual(r.evidence, []);
});

test('unrelated dates, quoted questions and non-final rows do not overwrite timing', () => {
  const r = build([row(1, '왼쪽 무릎이 아파요'), row(2, '어제 주차했어요'), row(3, '지난주 아닌가요?', { speaker: 'staff' })]);
  assert.ok(question(r, 'timing'));
  assert.ok(!question(r, 'timeCheck'));
  const corrected = build([row(1, '왼쪽 무릎이 아파요'), row(2, '3일 전이 아니라 2주 전이에요.')]);
  assert.deepEqual(question(corrected, 'timeCheck').sourceIds, [2]);
});

test('changing a confirmed row clears stale directions and never rewrites the quote', () => {
  const r = row(1, '계단에서 무릎이 아파요.');
  const before = build([r]);
  assert.ok(before.directions.some(item => item.id === 'baseline'));
  const next = build([{ ...r, text: '계단에서 통증이 없어요.', edited: true }]);
  assert.ok(!next.directions.some(item => item.id === 'baseline'));
  assert.equal(next.evidence[0].text, '계단에서 통증이 없어요.');
  assert.equal(before.evidence[0].text, r.text);
});

test('negative review of safety, new symptoms and an isolated activity are distinguished', () => {
  const r = build([row(1, '가슴 통증은 없고 무릎이 아파요.')]);
  assert.ok(!question(r, 'safety'));
  const pending = build([row(2, '숨이 차요.', { needsReview: true, edited: false })]);
  assert.equal(pending.pendingCount, 1);
  assert.deepEqual(all(pending), []);
  const specific = build([row(3, '왼쪽 무릎이 아파요'), row(4, '퇴근할 때 주차장에 들러요.')]);
  assert.ok(question(specific, 'trigger'));
  assert.ok(!specific.directions.some(item => item.id === 'movement'));
});

test('follow-up evaluation candidates depend on a stated change and respect stated preferences', () => {
  const r = build([row(1, '어깨가 아파요.'), row(2, '지난번보다 조금 나아졌어요.'), row(3, '강하게 하지 말아 주세요.')]);
  assert.deepEqual(r.directions.find(item => item.id === 'change')?.sourceIds, [2]);
  assert.deepEqual(r.directions.find(item => item.id === 'preference')?.sourceIds, [3]);
  assert.ok(!question(r, 'preference'));
  assert.ok(!r.directions.some(item => /진단|처방|치료|시술|강하게/.test(item.text)));
});

test('a bare response, an uncertain duration and a non-committal preference are not findings', () => {
  for (const short of ['네.', '글쎄요', '모르겠어요', '잘 몰라요']) {
    const r = build([row(2, short)]);
    assert.ok(question(r, 'clarify'), short);
    assert.deepEqual(r.evidence, []);
  }
  const vague = build([row(3, '무릎이 몇 주 전부터 아팠어요.')]);
  assert.deepEqual(question(vague, 'timeCheck').sourceIds, [3]);
  const wish = build([row(4, '통증이 없었으면 좋겠어요.')]);
  assert.ok(question(wish, 'clarify'));
  assert.ok(!wish.directions.some(item => item.id === 'baseline'));
});

test('long synthetic visit is deterministic, input stays unchanged, references resolve exactly once', () => {
  const rows = Object.freeze(Array.from({ length: 1200 }, (_, i) =>
    Object.freeze(row(i, '어깨가 뻐근해요.', { speaker: i % 3 ? 'other' : 'staff' }))));
  const r = build(rows);
  assert.equal(r.evidence.length, 800);
  assert.deepEqual(build(rows), r);
  for (const group of [r.questions, r.directions, r.evidence]) {
    assert.equal(new Set(group.map(x => x.id)).size, group.length);
    for (const item of group) {
      assert.equal(new Set(item.sourceIds).size, item.sourceIds.length);
      assert.ok(item.sourceIds.every(id => rows[id]?.speaker === 'other'));
    }
  }
});

