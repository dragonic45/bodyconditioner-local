// Only reachable on the authenticated Windows desk. No PCM, secrets, file
// paths or cross-visit identifiers are returned to the webview.
import {randomUUID} from 'node:crypto';
import {setImmediate as yieldToHub} from 'node:timers/promises';

const deny=()=>{throw Object.assign(new Error('LIVE_CAPTION_FORBIDDEN'),{code:'LIVE_CAPTION_FORBIDDEN',statusCode:403});};
const validId=v=>typeof v==='string' && v.length>0 && v.length<=160;
const uuid=v=>typeof v==='string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
const owner=c=>JSON.stringify([c.storeId,c.deviceId,c.actorId,c.generation,c.authorizationId]);
const same=(a,b)=>a.recordingId===b.recordingId && a.visitId===b.visitId && a.customerId===b.customerId;
const time=()=>Date.now();
const fields=(input,names)=>{
  if(Object.keys(input).sort().join()!==['action','customerId','visitId',...names].sort().join())deny();
};
const shortened=(rows,checkpoints,since=0,after=0)=>({
  rows:rows.filter(r=>r.id>since).slice(0,14),last:rows.at(-1)?.id||0,
  checkpoints:checkpoints.filter(c=>c.through>after).slice(0,8),lastCheckpoint:checkpoints.at(-1)?.through||0
});

// Scan in place, including partial frames and pauses spanning segment boundaries.
// Millisecond bounds are inclusive at the start and exclusive at the end.
async function scan(read,from,to,trim,progress){
  const ranges=[];
  let activeStart=null,lastEnd=from,power=0,n=0,pos=from;
  if(!trim)return [[from,to]];
  function frame(){
    const end=pos+n/16;
    if(power>=n*120**2){
      if(activeStart===null) activeStart=pos-from>=10000?pos-500:from;
      else if(pos-lastEnd>=10000){
        ranges.push([activeStart,lastEnd+500]);activeStart=pos-500;
      }
      lastEnd=end;
    }
    pos=end;power=n=0;
  }
  for await(const pcm of read(from,to)){
    for(let i=0;i<pcm.length;i+=2){
      const x=pcm.readInt16LE(i);
      power+=x*x;
      if(++n===320)frame();
    }
    progress(Math.floor(pos-from));
  }
  if(n)frame();
  if(activeStart!==null)ranges.push([activeStart,to-lastEnd>=10000?lastEnd+500:to]);
  return ranges;
}

// Keep the memory bound independent of the original recording length.
async function* portions(read,ranges){
  for(const [start,end] of ranges){
    let from=start;
    while(from<end){
      const until=Math.min(end,from+60000);
      const chunks=[];
      for await(const chunk of read(from,until)) chunks.push(chunk);
      const bytes=Buffer.concat(chunks);
      if(bytes.length!==(until-from)*32)deny();
      let stop=until;
      if(until<end){
        // Don't make a separate request for a sliver of padding at a boundary.
        stop=Math.min(until,end-5000);
        // Prefer a break between words to splitting right at 60 seconds.
        let low=0;
        for(let i=(stop-from)*32-2;i>32000*42;i-=2){
          low=Math.abs(bytes.readInt16LE(i))<180?low+1:0;
          if(low>=3200){stop=from+Math.floor((i+3200)/32);break;}
        }
      }
      yield {from,to:stop,pcm:bytes.subarray(0,(stop-from)*32)};
      from=stop;
    }
  }
}

export function createRecordingHistory({db,encrypt,decrypt}){
  let job=null,closed=false,ready=false;
  function init(){
    if(closed)deny();
    if(ready)return;
    db.exec(`
      CREATE TABLE IF NOT EXISTS pc_voice_reviews(
        id TEXT PRIMARY KEY, recording_id TEXT NOT NULL REFERENCES recordings(recording_id),
        kind TEXT NOT NULL, created_ms INTEGER NOT NULL, state TEXT NOT NULL,
        cipher BLOB NOT NULL, iv BLOB NOT NULL, tag BLOB NOT NULL
      );
      CREATE INDEX IF NOT EXISTS pc_voice_by_recording ON pc_voice_reviews(recording_id,created_ms);
      CREATE TRIGGER IF NOT EXISTS pc_voice_forget AFTER UPDATE OF deleted_at_ms ON segments
      WHEN NEW.deleted_at_ms IS NOT NULL BEGIN
        DELETE FROM pc_voice_reviews WHERE recording_id=NEW.recording_id;
      END;
    `);
    ready=true;
  }
  const aad=(rec,id,kind)=>JSON.stringify(['pc-voice-v1',rec,id,kind]);
  function write(rec,id,kind,state,data,update=false){
    init();
    const sealed=encrypt(Buffer.from(JSON.stringify(data)),aad(rec,id,kind));
    const values=[state,sealed.ciphertext,sealed.iv,sealed.tag,rec,id,kind];
    const result=update
      ?db.prepare("UPDATE pc_voice_reviews SET state=?,cipher=?,iv=?,tag=? WHERE recording_id=? AND id=? AND kind=? AND state='running'").run(...values)
      :db.prepare('INSERT INTO pc_voice_reviews(state,cipher,iv,tag,recording_id,id,kind,created_ms) VALUES(?,?,?,?,?,?,?,?)').run(...values,time());
    if(result.changes!==1)deny();
  }
  function get(rec,id){
    const row=db.prepare('SELECT * FROM pc_voice_reviews WHERE recording_id=? AND id=?').get(rec,id);
    if(!row || row.state==='running' && job?.id===id && job.state==='running')deny();
    return JSON.parse(decrypt(row,'',aad(rec,id,row.kind)).toString('utf8'));
  }
  function versions(recordingId){
    return db.prepare('SELECT id,kind,created_ms AS at,state FROM pc_voice_reviews WHERE recording_id=? ORDER BY created_ms DESC,rowid DESC').all(recordingId)
      .map(v=>v.state==='running' && (job?.id!==v.id || job?.state!=='running')?{...v,state:'interrupted'}:v);
  }
  function list(input,ctx){
    return db.prepare(`SELECT r.recording_id AS recordingId,r.started_at_ms AS at,r.state,
        CAST(MAX(s.end_sample*1000.0/s.sample_rate) AS INTEGER) AS durationMs,
        MIN(s.deleted_at_ms IS NULL AND s.pc_acknowledged_at_ms IS NOT NULL AND s.state='received'
          AND s.sample_rate=16000 AND s.channels=1 AND s.codec='pcm_s16le') AS available
      FROM recordings r JOIN segments s USING(recording_id)
      WHERE r.store_id=? AND r.customer_id=? AND r.visit_id=? AND r.scope_kind='visit'
        AND r.state IN ('stopped','interrupted') GROUP BY r.recording_id ORDER BY r.started_at_ms DESC`)
      .all(ctx.storeId,input.customerId,input.visitId).map(x=>({...x,available:!!x.available,versions:versions(x.recordingId)}));
  }
  function saveLive(session){
    if(!session.api?.closed || session.historySaved || session.audioState!=='saved' || !session.recording)return;
    const data=session.api.snapshot?.();
    if(!data?.rows?.length)return;
    const rec=session.recording.recordingId;
    init();
    if(db.prepare('SELECT 1 FROM segments WHERE recording_id=? AND deleted_at_ms IS NOT NULL').get(rec))deny();
    if(!db.prepare('SELECT 1 FROM pc_voice_reviews WHERE id=? AND recording_id=?').get(session.id,rec)){
      write(rec,session.id,'live',data.issue?'interrupted':'done',data);
    }
    session.historySaved=true;
  }
  function reader(rec,assertActive){
    const rows=db.prepare(`SELECT s.start_sample,s.end_sample,s.byte_length,u.upload_id,u.chunk_size
      FROM segments s JOIN uploads u USING(segment_id)
      WHERE s.recording_id=? AND s.deleted_at_ms IS NULL AND u.committed_at_ms IS NOT NULL ORDER BY s.sequence`).all(rec);
    let previous=0;
    for(const part of rows){
      if(part.start_sample!==previous || part.end_sample<=previous || part.byte_length!==(part.end_sample-previous)*2 || !(part.chunk_size>0))deny();
      previous=part.end_sample;
    }
    const read=db.prepare('SELECT * FROM audio_chunks WHERE upload_id=? AND chunk_index=?');
    return async function* (from,to){
      let bytes=0;
      for(const part of rows){
        const start=Math.max(0,from*32-part.start_sample*2);
        const end=Math.min(part.byte_length,to*32-part.start_sample*2);
        if(end<=start)continue;
        for(let idx=Math.floor(start/part.chunk_size);idx*part.chunk_size<end;idx++){
          await yieldToHub();
          assertActive();
          const row=read.get(part.upload_id,idx);
          if(!row || row.byte_offset!==idx*part.chunk_size)deny();
          const plain=decrypt(row,'','audio-chunk:'+part.upload_id+':'+idx);
          if(!plain || plain.length!==row.byte_length)deny();
          const partBytes=plain.subarray(Math.max(0,start-row.byte_offset),end-row.byte_offset);
          if(partBytes.length%2)deny();
          bytes+=partBytes.length;
          yield partBytes;
        }
      }
      if(bytes!==(to-from)*32)deny();
    };
  }
  function check(j,reading=false){
    if(closed || job!==j || j.controller.signal.aborted)deny();
    if(reading && time()-j.checked<80)return;
    j.assertCurrent();
    if(db.prepare('SELECT 1 FROM segments WHERE recording_id=? AND deleted_at_ms IS NOT NULL').get(j.recordingId))deny();
    j.checked=time();
  }
  const status=j=>({id:j.id,state:j.state,step:j.step,processed:j.processed,total:j.total,issue:j.issue,
    ...(j.state==='ready'?{ranges:j.ranges}:{} )});
  function error(j,error){
    j.state='interrupted';
    j.issue=j.controller.signal.aborted?'cancelled':(['auth','quota','budget','empty','advice','slow'].includes(error?.message)?error.message:'failed');
  }
  async function process(j,api,ranges){
    const rec=j.recordingId;
    const data={rows:[],checkpoints:[],sentMs:0,ranges,grouped:true};
    const persist=state=>write(rec,j.id,'file',state,data,true);
    try{
      const read=reader(rec,()=>check(j,true));
      let group=[];
      async function summarize(){
        if(!group.length)return;
        check(j);
        const tip=await api.summarize(group);
        check(j);
        if(tip) data.checkpoints.push({from:group[0].id,through:group.at(-1).id,tip});
        group=[];
        persist('running');
      }
      for await(const {from,to,pcm} of portions(read,ranges)){
        check(j);
        const row=await api.transcribe(pcm);
        check(j);
        const entry={...row,id:data.rows.length+1,startMs:from,endMs:to};
        data.rows.push(entry);data.sentMs+=to-from;j.processed=data.sentMs;
        persist('running');
        if(!row.held)group.push(entry);
        if(group.length>=6)await summarize();
      }
      await summarize();
      if(!data.rows.some(r=>!r.held))throw Error('empty');
      persist('done');j.state='done';
    }catch(e){
      error(j,e); data.issue=j.issue;
      if(!closed)try{persist('interrupted');}catch{j.issue='storage';}
    }finally{api.close();}
  }
  async function handle(input,ctx,openAi){
    if(closed || ctx.role!=='director' || !validId(ctx.storeId) || !validId(ctx.actorId) ||
       !validId(input.customerId) || !validId(input.visitId))deny();
    ctx.assertCurrent();
    init();
    const items=list(input,ctx);
    if(input.action==='history-list'){
      fields(input,[]);
      return {items};
    }
    const rec=input.recordingId, item=items.find(x=>x.recordingId===rec);
    if(!item?.available)deny();
    const requireFields=names=>fields(input,['recordingId',...names]);
    if(input.action==='history-read'){
      requireFields(['id','since','afterCheckpoint']);
      if(![input.since,input.afterCheckpoint].every(i=>Number.isSafeInteger(i)&&i>=0))deny();
      const data=get(rec,input.id);
      return {...shortened(data.rows,data.checkpoints,input.since,input.afterCheckpoint),closed:true,
        tip:data.checkpoints.at(-1)?.tip,issue:data.issue,adviceIssue:data.adviceIssue,grouped:data.grouped,
        sentMs:data.sentMs,draft:data.draft,cutoff:data.cutoff};
    }
    if(input.action==='history-save'){
      requireFields(['id','source','cutoff','text']);
      if(!uuid(input.id)||typeof input.text!=='string'||input.text.length>4000||!input.text.trim())deny();
      const data=input.source?get(rec,input.source):{rows:[],checkpoints:[],sentMs:0};
      if(input.cutoff!==0 && !data.rows.some(r=>r.id===input.cutoff && !r.held))deny();
      const prior=item.versions.find(v=>v.id===input.id);
      if(prior){
        const saved=get(rec,input.id);
        if(prior.kind!=='note' || saved.source!==input.source || saved.draft!==input.text || saved.cutoff!==input.cutoff)deny();
      }else write(rec,input.id,'note','done',{...data,source:input.source,draft:input.text,cutoff:input.cutoff});
      return {id:input.id};
    }
    if(input.action==='history-scan'){
      requireFields(['from','to','trim']);
      const {from,to,trim}=input;
      if(![from,to].every(Number.isSafeInteger)||from<0||to<=from||to>item.durationMs||typeof trim!=='boolean')deny();
      if(job?.state==='running')deny();
      if(job)job.controller.abort();
      const j=job={id:randomUUID(),owner:owner(ctx),assertCurrent:ctx.assertCurrent,controller:new AbortController(),
        state:'running',step:'scan',customerId:input.customerId,visitId:input.visitId,recordingId:rec,
        total:to-from,processed:0,expires:time()+15*60000};
      Promise.resolve().then(()=>scan(reader(rec,()=>check(j,true)),from,to,trim,n=>{j.processed=n;})).then(ranges=>{
        check(j);j.ranges=ranges;j.state='ready';
      }).catch(e=>error(j,e));
      return {id:j.id};
    }
    const j=job;
    if(!j||input.id!==j.id||!same(j,input)||owner(ctx)!==j.owner)deny();
    if(input.action==='history-status'){requireFields(['id']);return status(j);}
    if(input.action==='history-cancel'){
      requireFields(['id']);j.controller.abort();
      if(j.state==='ready')error(j);
      return status(j);
    }
    if(input.action!=='history-start')deny();
    requireFields(['id','selected','api']);
    const ids=input.selected;
    if(!Array.isArray(ids)||!ids.length||!ids.every((x,i)=>Number.isSafeInteger(x)&&x>=0&&x<j.ranges?.length&&(!i||x>ids[i-1])))deny();
    if(j.step==='file'){
      if(JSON.stringify(ids)!==JSON.stringify(j.selected))deny();
      return status(j);
    }
    if(j.state!=='ready'||time()>j.expires || !openAi || !input.api?.advice)deny();
    check(j);
    const ranges=ids.map(i=>j.ranges[i]);
    const api=openAi.files(input.api,ctx,j.controller.signal);
    // First persist a unique attempt. A lost response, restart or second click
    // can only show the prior attempt, never silently submit its audio again.
    try{write(rec,j.id,'file','running',{rows:[],checkpoints:[],sentMs:0,ranges,grouped:true});}
    catch(e){api.close();throw e;}
    Object.assign(j,{state:'running',step:'file',selected:ids,processed:0,total:ranges.reduce((s,[a,b])=>s+b-a,0)});
    void process(j,api,ranges);
    return status(j);
  }
  return {handle,saveLive,close(){closed=true;job?.controller.abort();}};
}
