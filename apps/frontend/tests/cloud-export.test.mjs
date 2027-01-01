import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve,dirname,extname} from 'node:path';
import {stripTypeScriptTypes} from 'node:module';
import {createHash} from 'node:crypto';
import './ts-modules.mjs';
const {resolveCloudExecution}=await import('../src/lib/server/cloudExecution.ts');
import {SourceTextModule,SyntheticModule} from 'node:vm';

const execution=async(mode='gpu')=>resolveCloudExecution({preset:'1080p',fps:30,depth:8,quality:'high',execution:mode},JSON.parse(await readFile(resolve('src/lib/server/cloudWorkerSource.json'),'utf8')).sourceSHA256);
const fixture=()=>({id:'db7c4a2a-0787-4bbc-8745-e9af99a5dfb5',state:'uploading',nonce:'identity',slug:'lyrics-export-test',version:1,progress:{},snapshot:{frames:150,preset:'1080p',width:1920,height:1080,fps:30,depth:8,seconds:5,start:0,name:'Test',analysis:{bands:{kick:{hits:[]}}}}});
async function coordinator(initial=fixture(),options={}){
  let row=structuredClone(initial),helpers=0,submits=0,cleanups=0,submission,cancelledSessions=[],sessionLookups=[];
  class KaggleError extends Error{constructor(message,status=502,ambiguous=false){super(message);Object.assign(this,{status,ambiguous});}}
  class KaggleApi{
    async submit(args){submission=args;submits++;if(options.submitError)throw new KaggleError('Lost acknowledgement',502,true);return {version:1};}
    async status(){if(options.statusError)throw new KaggleError('Not ready',404);return {status:options.status||'RUNNING'};}
    async outputs(){return {files:options.report?[{fileName:'hevc-results/report.json',url:'https://storage.googleapis.com/test'},{fileName:'hevc-results/output.mp4',url:'https://www.kaggleusercontent.com/kf/1/output.mp4'}]:[]};}
    async download(url,_signal,range){if(options.media&&url.endsWith('.mp4'))return options.media(range);return Response.json(options.report);}
    async logs(){return new Response('');}
    async kernel(run){return {metadata:{ref:options.wrongOwner?'someone/another-job':process.env.KAGGLE_USERNAME+'/'+run.slug,isPrivate:true,currentVersionNumber:99}};}
    async ownedSessionId(run){sessionLookups.push(run);return 360118904;}
    async cancelOwnedSession(id){cancelledSessions.push(id);return {};}
  }
  const store={EXPORT_TABLE:'exports',exportId:id=>id,storedJob:async()=>structuredClone(row),updateJob:async(_previous,changes)=>{row={...row,...changes};return structuredClone(row);},assetLinks:async()=>({}),saveColabCell:async()=>{},uploadTickets:async()=>({}),removeExportAssets:async()=>{cleanups++;return options.cleanupError?'pending':null;},exportStore:()=>({from:()=>({
    select:()=>({eq:()=>({maybeSingle:async()=>({data:structuredClone(row)})})}),
    update:changes=>({eq:()=>({eq:()=>({select:()=>({maybeSingle:async()=>{if(row.state!=='uploading')return {data:null};row={...row,...changes};return {data:structuredClone(row)};}})})})})
  })})};
  const overrides=new Map([
    [resolve('src/lib/server/kaggle.ts'),{KaggleApi,KaggleError,safeKaggleOutputURL:url=>new URL(url)}],
    [resolve('src/lib/server/cloudExportStore.ts'),store],
    [resolve('src/lib/server/colabHelper.ts'),{canStartColabHelper:()=>Boolean(options.local),startColabHelper:()=>{helpers++;}}],
    [resolve('src/lib/server/cloudNotebook.ts'),{cloudNotebook:()=>({cells:[{source:''}]})}],
  ]),cache=new Map();
  async function load(id){
    if(cache.has(id))return cache.get(id);
    if(overrides.has(id)||extname(id)==='.json'||!id.endsWith('.ts')){
      const values=overrides.get(id)||(extname(id)==='.json'?{default:JSON.parse(await readFile(id,'utf8'))}:await import(id));
      const m=new SyntheticModule(Object.keys(values),function(){for(const [k,v]of Object.entries(values))this.setExport(k,v);});cache.set(id,m);return m;
    }
    const m=new SourceTextModule(stripTypeScriptTypes(await readFile(id,'utf8')),{identifier:id});cache.set(id,m);
    await m.link((s,parent)=>load(s.startsWith('.')?resolve(dirname(parent.identifier),extname(s)?s:s+'.ts'):s));return m;
  }
  const module=await load(resolve('src/lib/server/cloudExport.ts'));await module.evaluate();
  return {api:module.namespace,get row(){return row;},get submits(){return submits;},get helpers(){return helpers;},get cleanups(){return cleanups;},get submission(){return submission;},cancelledSessions,sessionLookups};
}

test('two simultaneous starts issue exactly one cloud submission',async()=>{
  const c=await coordinator({...fixture(),progress:{execution:await execution()}});await Promise.all([c.api.startCloudExport(c.row.id),c.api.startCloudExport(c.row.id)]);
  assert.equal(c.submits,1);assert.equal(c.row.state,'queued');assert.match(c.row.progress.rendererSourceSHA256,/^[a-f0-9]{64}$/);
});

test('the frozen GPU policy reaches submission unchanged and needs no private dataset',async()=>{
  const {createCloudExport}=(await coordinator()).api;assert.equal(typeof createCloudExport,'function');
  const row=fixture();row.progress.execution=await execution();
  const c=await coordinator(row);await c.api.startCloudExport(c.row.id);
  assert.equal(c.submission.gpu,true);assert.deepEqual(c.submission.datasetSources,[]);assert.deepEqual(c.row.progress.execution,row.progress.execution);
});

test('a finished GPU export is accepted, downloads under its own name and can be resumed',async()=>{
  const sha=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex'),row=fixture();
  row.state='running';row.snapshot.filename='ਪੰਜਾਬ.mp4';row.progress.execution=await execution();row.progress.rendererSourceSHA256=row.progress.execution.rendererSourceSHA256;
  const p=row.snapshot,report={status:'complete',encoder:'hevc_nvenc',execution:{mode:'gpu',nvidiaVerified:true},project:{width:p.width,height:p.height,fps:p.fps,depth:p.depth,frames:p.frames},snapshotSHA256:sha(p),analysisSHA256:sha(p.analysis),validation:{passed:true},outputBytes:10,
    cloudJob:{id:row.id,nonce:row.nonce,rendererSourceSHA256:row.progress.rendererSourceSHA256,executionSHA256:sha(row.progress.execution)}};
  const ranges=[],media=range=>{ranges.push(range);return range?new Response('56789',{status:206,headers:{'Content-Range':'bytes 5-9/10','Content-Length':'5'}}):new Response('0123456789');};
  const c=await coordinator(row,{status:'COMPLETE',report,media});await c.api.refreshCloudExport(row.id);
  assert.equal(c.row.error,null);assert.equal(c.row.state,'complete');
  const whole=await c.api.cloudDownload(row.id),etag=whole.headers.get('etag');
  assert.equal(whole.status,200);assert.equal(whole.headers.get('accept-ranges'),'bytes');assert.equal(whole.headers.get('content-length'),'10');assert.ok(whole.headers.get('content-disposition').includes(encodeURIComponent('ਪੰਜਾਬ.mp4')));
  const rest=await c.api.cloudDownload(row.id,{range:'bytes=5-',ifRange:etag});
  assert.equal(rest.status,206);assert.equal(rest.headers.get('content-range'),'bytes 5-9/10');assert.equal(await rest.text(),'56789');
  assert.equal((await c.api.cloudDownload(row.id,{range:'bytes=5-',ifRange:'"another"'})).status,200);
  assert.equal((await c.api.cloudDownload(row.id,{range:'bytes=0-1,5-6'})).status,200);assert.deepEqual(ranges,[undefined,'bytes=5-',undefined,undefined]);
  const direct=await c.api.cloudDownload(row.id,{direct:true});assert.equal(direct.status,302);assert.match(direct.headers.get('location'),/^https:\/\/www\.kaggleusercontent\.com\//);

  for(const change of [{validation:{passed:false}},{encoder:'libx265'},{execution:{mode:'gpu',nvidiaVerified:false}},{project:{...report.project,fps:1}}]){
    const bad=await coordinator(row,{status:'COMPLETE',report:{...report,...change}});await bad.api.refreshCloudExport(row.id);assert.equal(bad.row.state,'failed');
  }
});

test('recovering and resuming uploads keeps requested Auto distinct from resolved GPU and legacy omission',async()=>{
  const {cloudSnapshot}=await import('../src/lib/cloudExportPolicy.ts');
  for(const requested of [undefined,'auto']){
    const row=fixture();row.snapshot=cloudSnapshot({version:1,name:'Resume',preset:'1080p',fps:30,depth:8,quality:'high',seconds:5,start:0,duration:10,audioDuration:10,trimStart:0,orientation:'landscape',posterColors:['#123456'],analysis:{duration_seconds:10,bands:{kick:{hits:[]}}},lines:[{text:'Test',timestamp:1}],ambientSettings:{renderer:'apple'},execution:requested});
    row.progress.execution={mode:requested?'gpu':'cpu'};
    const c=await coordinator(row),recovered=c.api.publicJob(c.row);
    const snapshot={...c.row.snapshot,execution:recovered.settings.requestedExecution??undefined};
    const resumed=await c.api.createCloudExport({id:row.id,snapshot});
    assert.equal(resumed.job.id,row.id);assert.equal(c.submits,0);assert.equal(c.row.snapshot.execution,requested);
    assert.equal(resumed.job.settings.requestedExecution,requested??null);
  }
});

test('a deployment cannot replace an uploading job frozen to a different renderer',async()=>{
  const row=fixture();row.progress.execution={rendererSourceSHA256:'a'.repeat(64),mode:'cpu'};
  const c=await coordinator(row);await assert.rejects(c.api.startCloudExport(row.id),/renderer was updated/);assert.equal(c.submits,0);
});

test('a verified worker failure preserves its actionable GPU error',async()=>{
  const row=fixture();row.state='running';row.progress.rendererSourceSHA256='a'.repeat(64);row.progress.execution={mode:'gpu'};
  const report={status:'failed',error:'NVIDIA OpenGL rendering is unavailable; no software rendering was substituted.',cloudJob:{id:row.id,nonce:row.nonce,rendererSourceSHA256:row.progress.rendererSourceSHA256}};
  const c=await coordinator(row,{status:'COMPLETE',report});await c.api.refreshCloudExport(row.id);
  assert.equal(c.row.state,'failed');assert.match(c.row.error,/NVIDIA OpenGL rendering is unavailable/);
});
test('a lost submission acknowledgement is reconciled without submitting again',async()=>{
  const c=await coordinator({...fixture(),progress:{execution:await execution()}},{submitError:true});await c.api.startCloudExport(c.row.id);
  assert.equal(c.row.state,'submission_unknown');await c.api.startCloudExport(c.row.id);assert.equal(c.submits,1);
});
test('a wrong cloud nonce permanently blocks the output download',async()=>{
  const row=fixture();row.state='running';const c=await coordinator(row,{status:'COMPLETE',report:{cloudJob:{id:row.id,nonce:'wrong'},status:'complete'}});
  await c.api.refreshCloudExport(row.id);assert.equal(c.row.state,'failed');assert.match(c.row.error,/identity/);assert.equal(c.cleanups,1);
});
test('delayed artifacts get bounded retries rather than a false completion',async()=>{
  const row=fixture();row.state='running';const c=await coordinator(row,{status:'COMPLETE'});
  for(let i=1;i<=5;i++){await c.api.refreshCloudExport(row.id);assert.equal(c.row.state,'running');assert.equal(c.row.progress.validationAttempts,i);}
  await c.api.refreshCloudExport(row.id);assert.equal(c.row.state,'failed');assert.equal(c.cleanups,1);
});
test('cancel before submission cleans inputs and never starts a worker',async()=>{
  const c=await coordinator();await c.api.cancelCloudExport(c.row.id);assert.equal(c.row.state,'cancelled');assert.equal(c.submits,0);assert.equal(c.cleanups,1);assert.equal(c.row.progress.inputCleanup,'complete');
});
test('terminal cleanup failure remains diagnostic and is retried on recovery',async()=>{
  const row=fixture();row.state='complete';const c=await coordinator(row,{cleanupError:true});
  await c.api.refreshCloudExport(row.id);await c.api.refreshCloudExport(row.id);
  assert.equal(c.row.state,'complete');assert.equal(c.row.progress.inputCleanup,'pending');assert.equal(c.cleanups,2);
});
test('cancellation survives a temporarily unpublished session identity',async()=>{
  const row=fixture();row.state='cancelling';row.version=null;const c=await coordinator(row,{statusError:true});
  assert.equal((await c.api.refreshCloudExport(row.id)).state,'cancelling');assert.equal(c.submits,0);
});

test('queued cancellation uses the owned exact version even when no signed output or log exists',async()=>{
  const row=fixture();row.state='queued';
  const c=await coordinator(row,{status:'QUEUED'});await c.api.cancelCloudExport(row.id);
  assert.equal(c.row.state,'cancelling');assert.equal(c.row.cancel_requested,true);assert.deepEqual(c.cancelledSessions,[360118904]);assert.equal(c.sessionLookups[0].version,1);assert.equal(c.sessionLookups[0].slug,row.slug);assert.equal(c.submits,0);
  const denied=await coordinator(row,{status:'QUEUED',wrongOwner:true});await denied.api.cancelCloudExport(row.id);assert.equal(denied.cancelledSessions.length,0);assert.equal(denied.sessionLookups.length,0);
});

test('a Colab export never reaches Kaggle and waits for the helper',async()=>{
  const c=await coordinator({...fixture(),progress:{execution:await execution('colab')}},{statusError:true});
  const job=await c.api.startCloudExport(c.row.id);
  assert.equal(c.submits,0);assert.equal(job.status,'queued');assert.match(job.stage,/your PC/);assert.equal(c.helpers,1);
  assert.equal((await c.api.refreshCloudExport(c.row.id)).state,'queued');
  // Nobody has picked it up, so cancelling is immediate instead of blocking the next export.
  assert.equal((await c.api.cancelCloudExport(c.row.id)).status,'cancelled');
});
test('a running Colab export is cancelled by its helper, or at once when the helper is gone',async()=>{
  const running=async age=>({...fixture(),state:'running',cancel_requested:false,updated_at:new Date(Date.now()-age).toISOString(),progress:{helper:true,execution:await execution('colab')}});
  const live=await coordinator(await running(1000));await live.api.cancelCloudExport(live.row.id);assert.equal(live.row.state,'cancelling');
  const gone=await coordinator(await running(600000));assert.match((await gone.api.refreshCloudExport(gone.row.id)).progress.stage,/stopped answering/);
  await gone.api.cancelCloudExport(gone.row.id);assert.equal(gone.row.state,'cancelled');
});
