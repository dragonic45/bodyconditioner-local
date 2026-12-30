import assert from 'node:assert/strict';
import test from 'node:test';
import { visibleCaption, timeOrTextMatch } from '../src/charting/pcTranscriptSafety.js';
import { conversationCues } from '../src/charting/consultationCues.js';
import { buildConsultationAssist } from '../src/charting/consultationAssist.js';
import { prepareManagementCaseDraft } from '../src/charting/managementCaseDraft.js';

const first = Object.freeze({id:1, startMs:123, endMs:1570, text:'오래 앉아 있으면 어깨가 불편해요.', speaker:'other',
  included:false,confirmed:false,edited:false,needsReview:false,final:true});
const recordingId='2fcaa111-d1ac-42cb-ad21-7b7d859c0cb4';
const actor={id:'a',authenticated:true, storeId:'dry',role:'director'};
const visit={id:'v',customerId:'c',storeId:'dry',visitedAt:'2026-01-03T12:00:00Z'};
const source={recordingId,revision:'1',phase:'stopped',visitId:'v',customerId:'c',storeId:'dry',lines:[{...first,included:true,confirmed:true}]};
const request={actor, visit, customerId:visit.customerId,src:source,source,currentSource:source,reviewedPc:true};
const direction={label:'검토한 관리 방향',text:'목표와 진행 의사를 먼저 확인하기',sourceIds:[first.id]};
const prepare=(entry,extra={},state={records:[]})=>prepareManagementCaseDraft(state,{...request,entries:[entry],...extra});
test('long consultations support time and text search without losing sub-second starts',()=>{
  const row={text:'다시 말씀', startMs:4050980, endMs:4053010};
  for(const q of ['다시', ' 말씀 ', '67:30','1:07:30','01:07:33','67:31']) assert.ok(timeOrTextMatch(row,q),q);
  for(const q of ['67:29','01:07:34','01:60:23','과거']) assert.ok(!timeOrTextMatch(row,q),q);
  assert.ok(!timeOrTextMatch({...row,endMs:4053000},'67:33'));
});
test('placeholder, repeated boilerplate or failed refinement cannot become evidence',()=>{
  for(const text of ['한국어 상담.', '한국어 상담 한국어 상담', 'SYSTEM','자막 제공','user']){
    for(const final of [false,true]){
      const held=visibleCaption({...first,text,final});
      assert.equal(held.text,'');assert.equal(held.alternative,undefined);assert.ok(held.needsReview);
      assert.equal(buildConsultationAssist([held]).evidence.length,0);
    }
  }
  assert.ok(visibleCaption({...first,refinementFailed:true}).held);
  assert.equal(visibleCaption({...first,text:'한국어 상담이 가능한 시간에 방문하겠습니다.'}).held,undefined);
});
test('extreme expansion and overlap are held, and both sides of a split require comparison',()=>{
  const bad=visibleCaption({...first,originalDraft:'네',reviewFlags:['low-agreement']});
  assert.equal(bad.text,'');assert.equal(bad.alternative,first.text);assert.equal(bad.speaker,'unknown');
  assert.ok(visibleCaption({...first,mixedSpeakers:true}).held);
  const cut={...first,reviewFlags:['forced-cut']};
  assert.ok(visibleCaption(cut).held);
  assert.ok(visibleCaption({...first,startMs:cut.endMs},cut).held);
  assert.ok(!visibleCaption({...first,startMs:cut.endMs+500},cut).held);
  assert.ok(visibleCaption({...first,text:'오른쪽은 아프지 않아요.'}).needsReview);
  assert.ok(visibleCaption({...first,speaker:'unknown'}).needsReview);
});
test('unconfirmed symptoms prompt neutral questions without signed-off findings or draft text',()=>{
  const cue=conversationCues([first]);
  assert.match(cue.question,/어느 쪽/);assert.ok(cue.excerpts.length);
  const out=buildConsultationAssist([first]);assert.equal(out.evidence.length,0);assert.equal(out.directions.length,0);
  for(const row of [{...first,final:false},{...first,calibration:true},{...first,speaker:'staff'},{...first,text:'아내가 불편했어요.'},{...first,speaker:'unknown'}]){
    assert.equal(conversationCues([row]).excerpts.length,0);
  }
  assert.equal(conversationCues([{...first,final:false}]).question,'');
  assert.equal(conversationCues(Array(1200).fill(first)).excerpts.length,1);
});
test('a proposed direction needs a reviewed line in the same stopped or paused visit',()=>{
  const accepted=prepare(direction);
  assert.equal(accepted.created,true);assert.equal(accepted.record.saved,null);
  assert.equal(prepare({...direction,sourceIds:[]}),null);
  assert.equal(prepare({...direction,sourceIds:[8]}),null);
  assert.equal(prepare({...direction,label:'질문'}),null);
  assert.equal(prepare({...direction,text:'검토\n고객이 말한 내용: 잘못된 구분'}),null);
  assert.equal(prepare(direction,{currentSource:{...source}}),null);
  assert.equal(prepare(direction,{actor:{...actor,storeId:'other'}}),null);
  assert.equal(prepare(direction,{visit:{...visit,id:'other'}}),null);
  for(const patch of [{needsReview:true,edited:false},{confirmed:false},{final:false},{speaker:'staff'},{speaker:'unknown'}]){
    const changed={...source,lines:[{...source.lines[0],...patch}]};
    assert.equal(prepare(direction,{source:changed,currentSource:changed}),null);
  }
  assert.equal(prepare(direction,{},accepted.state),null);
  const second=prepareManagementCaseDraft(accepted.state,{...request,entries:[]});
  assert.equal(second.state,accepted.state);
  assert.equal(second.created,false);
  assert.equal(prepare(direction,{reviewedPc:false}),null);
  const live={...source,phase:'recording'};
  assert.equal(prepare(direction,{source:live,currentSource:live}),null);
});
test('unverified customer text and assistant questions are never copied as a direct statement',()=>{
  const quote={label:'고객이 말한 내용',sourceIds:[1],text:first.text};
  assert.ok(prepare(quote));
  assert.equal(prepare({...quote,text:first.text+' 편안해졌음'}),null);
  assert.equal(prepare({...quote,label:'확정한 사실'}),null);
  assert.equal(prepare({...quote,sourceIds:[1,1]}),null);
  assert.equal(prepare({...quote,sourceIds:[]}),null);
  assert.equal(prepare(quote,{restricted:true}),null);
  assert.equal(prepare(quote,{alreadyOpened:true}),null);
});
