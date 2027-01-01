import crypto from 'node:crypto';
import {KaggleApi,KaggleError,safeKaggleOutputURL} from './kaggle';
import {cloudNotebook} from './cloudNotebook';
import {assetLinks,EXPORT_TABLE,exportStore,storedJob,updateJob,uploadTickets,removeExportAssets,saveColabCell,exportId} from './cloudExportStore';
import {cloudSnapshot,EXPORT_ACTIVE,EXPORT_TERMINAL,parseCloudProgress,exportFilename} from '../cloudExportPolicy';
import {RequestError,readBoundedBody} from './security';
import {canStartColabHelper,startColabHelper} from './colabHelper';
import {CLOUD_AUDIO_SECONDS,CLOUD_SONG_LIMIT} from '../audioLimits';
import rendererSource from './cloudWorkerSource.json';
import {resolveCloudExecution} from './cloudExecution';

const digest=(value:any)=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const api=()=>new KaggleApi({token:process.env.KAGGLE_API_TOKEN!,owner:process.env.KAGGLE_USERNAME!});
const run=(row:any)=>({owner:process.env.KAGGLE_USERNAME!,slug:row.slug,version:row.version||1});
async function cleanupInputs(row:any) {
  if(!EXPORT_TERMINAL.includes(row.state)||row.progress?.inputCleanup==='complete')return row;
  const error=await removeExportAssets(row.id).catch(()=> 'Private input cleanup is pending.');
  return updateJob(row,{progress:{...row.progress,inputCleanup:error?'pending':'complete'}});
}
export function publicJob(row:any) {
  const p=row.snapshot;
  return {id:row.id,status:row.state,stage:row.progress?.stage||row.state,createdAt:row.created_at,completed:row.progress?.completed||0,frames:p.frames,
    fps:row.progress?.fps,elapsed:row.progress?.elapsed,eta:row.progress?.eta,error:row.error,outputBytes:row.report?.outputBytes,
    kickCount:p.analysis.bands.kick.hits.length,settings:{preset:p.preset,width:p.width,height:p.height,fps:p.fps,depth:p.depth,quality:p.quality,seconds:p.seconds,start:p.start,duration:p.duration,draft:p.renderMode==='draft',name:p.name,requestedExecution:p.execution??null},
    savedTo:row.progress?.savedTo||null,filename:p.filename||exportFilename(p.name,p.preset,p.fps),experimental:true,execution:row.progress?.execution||null,report:row.report?{encoder:row.report.encoder,gpu:row.report.gpu,execution:row.report.execution,format:row.report.format,encoderDevice:row.report.encoderDevice,seconds:row.report.seconds,stageMsPerFrame:row.report.stageMsPerFrame,gpuUsage:row.report.gpuUsage,memory:row.report.memory,validation:row.report.validation,fps:row.report.fps,elapsed:row.report.elapsed}:null};
}
export async function createCloudExport(input:any) {
  const id=exportId(input.id),snapshot=cloudSnapshot(input.snapshot);if(snapshot.audioDuration>CLOUD_AUDIO_SECONDS)throw new RequestError(400,CLOUD_SONG_LIMIT);if(snapshot.execution!=='colab')api();
  const store=exportStore();const existing=await store.from(EXPORT_TABLE).select('*').eq('id',id).maybeSingle();
  if(existing.error)throw new RequestError(503,'Cloud export queue is unavailable.');
  if(existing.data){if(digest(existing.data.snapshot)!==digest(snapshot)){
      // JSONB key order is not significant. Compare values canonically.
      const canonical=(v:any):string=>JSON.stringify(v&&typeof v==='object'?Array.isArray(v)?v.map(x=>JSON.parse(canonical(x))):Object.fromEntries(Object.keys(v).sort().map(k=>[k,JSON.parse(canonical(v[k]))])):v);
      if(canonical(existing.data.snapshot)!==canonical(snapshot))throw new RequestError(409,'This request ID already belongs to a different frozen project.');
    }return {job:publicJob(existing.data),uploads:existing.data.state==='uploading'?await uploadTickets(id):null};}
  const execution=resolveCloudExecution(snapshot,rendererSource.sourceSHA256);
  const row={id,snapshot,nonce:crypto.randomUUID(),slug:'lyrics-export-'+id,state:'uploading',progress:{execution}};
  const {data,error}=await store.from(EXPORT_TABLE).insert(row).select('*').single();
  if(error){if(error.code==='23505')throw new RequestError(409,'Another export is active. Open its progress or cancel it first.');throw new RequestError(503,'Cannot create the cloud export job.');}
  return {job:publicJob(data),uploads:await uploadTickets(id)};
}
export async function startCloudExport(id:string) {
  let row=await storedJob(id);
  if(row.state!=='uploading')return publicJob(await refreshCloudExport(id));
  const assets=await assetLinks(id,row.snapshot);
  const execution=row.progress?.execution;
  if(execution?.version!==2||execution.rendererSourceSHA256!==rendererSource.sourceSHA256)throw new RequestError(409,'The renderer was updated before submission. Start a new export to freeze the current version.');
  const claim=await exportStore().from(EXPORT_TABLE).update({state:'submitting',updated_at:new Date().toISOString(),progress:{...row.progress,execution,stage:'Submitting private Kaggle batch',rendererSourceSHA256:rendererSource.sourceSHA256}}).eq('id',id).eq('state','uploading').select('*').maybeSingle();
  if(claim.error)throw new RequestError(503,'Cannot claim the cloud export job.');
  if(!claim.data)return publicJob(await storedJob(id));
  const claimed=claim.data;
  // Only the optimistic-update winner can submit. A competing caller rereads
  // the new row and never issues another SaveKernel.
  row=claimed;
  try{
    const fresh=await storedJob(id);if(fresh.cancel_requested)return publicJob(await cleanupInputs(await updateJob(fresh,{state:'cancelled'})));
    if(execution.service==='colab'){
      await saveColabCell(id,cloudNotebook(row,assets,{output:'/content/hevc-results'}).cells[0].source);
      row=await updateJob(await storedJob(id),{version:1,state:'queued',progress:{...row.progress,stage:canStartColabHelper()?'Starting Google Colab':COLAB_WAITING}});
      startColabHelper();return publicJob(row);
    }
    const result=await api().submit({slug:row.slug,title:'Lyrics export '+row.id,notebook:cloudNotebook(row,assets),datasetSources:[],gpu:execution.mode==='gpu',timeout:43200});
    const current=await storedJob(id);
    row=await updateJob(current,{version:result.version,state:current.cancel_requested?'cancelling':'queued',progress:{...current.progress,stage:'Queued for a free cloud worker'}});
  }catch(error){
    const current=await storedJob(id);const ambiguous=error instanceof KaggleError&&error.ambiguous;
    row=await updateJob(current,{state:ambiguous?'submission_unknown':'failed',error:ambiguous?'Submission response was lost. Reconciling the exact private job; no duplicate will be submitted.':error instanceof RequestError||error instanceof KaggleError?error.message:'Cloud submission failed. Copy diagnostics for details.'});
    if(!ambiguous)row=await cleanupInputs(row);
  }
  return publicJob(row);
}

const COLAB_WAITING='Waiting for your PC. It must be on and signed in',COLAB_LOST='Your PC stopped answering. Turn it on to continue';
const isColab=(row:any)=>row.progress?.execution?.service==='colab';
const helperAlive=(row:any)=>Boolean(row.progress?.helper)&&Date.now()-Date.parse(row.updated_at)<120000;
/** Every check a finished run must pass before its MP4 is offered. */
export function checkReport(row:any,report:any) {
  if(report.cloudJob?.id!==row.id||report.cloudJob?.nonce!==row.nonce)throw new RequestError(502,'Cloud output identity differs from this project.');
  if(row.progress?.rendererSourceSHA256&&report.cloudJob.rendererSourceSHA256!==row.progress.rendererSourceSHA256)throw new RequestError(502,'The cloud renderer version differs from the submitted job.');
  if(report.status!=='complete')throw new RequestError(502,String(report.error||'The cloud worker could not complete the export.').slice(0,500));
  const execution=row.progress?.execution,p=row.snapshot;
  if(execution&&(report.cloudJob.executionSHA256!==digest(execution)||report.execution?.mode!==execution.mode||report.encoder!==execution.encoder||(execution.mode==='gpu'&&report.execution?.nvidiaVerified!==true)))throw new RequestError(502,'The cloud output did not use its frozen rendering and encoding policy.');
  if(report.snapshotSHA256!==digest(p)||report.project?.width!==p.width||report.project?.height!==p.height||report.project?.fps!==p.fps||report.project?.depth!==p.depth||report.project?.frames!==p.frames||report.analysisSHA256!==digest(p.analysis)||!report.validation?.passed)throw new RequestError(502,'The MP4 did not pass its requested settings, stored-analysis or validation checks.');
}
async function outputFile(client:KaggleApi,row:any,name:string) {
  let token:string|undefined;
  for(let page=0;page<20;page++){
    const outputs=await client.outputs(run(row),token);const file=outputs.files?.find((f:any)=>f.fileName===name);
    if(file)return file;token=outputs.nextPageToken;if(!token)break;
  }throw new RequestError(502,'The completed cloud job is missing '+name.split('/').at(-1)+'.');
}
async function readProgress(client:KaggleApi,row:any) {
  const signal=AbortSignal.timeout(2500);let text='';
  try{
    const response=await client.logs(run(row),signal),reader=response.body!.getReader(),decoder=new TextDecoder();
    try{for(;;){const item=await reader.read();if(item.done)break;text+=decoder.decode(item.value,{stream:true});if(text.length>2*1024*1024)break;}}
    finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  }catch{/* The persisted status is still valid when live logs are not ready. */}
  return parseCloudProgress(text,row.nonce);
}
async function cancelRemote(client:KaggleApi,row:any) {
  // Resolve our exact version even before signed output/log URLs exist.
  // No session ID comes from browser input or another notebook's latest run.
  const kernel=await client.kernel(run(row));
  if(kernel.metadata?.ref!==`${process.env.KAGGLE_USERNAME}/${row.slug}`||kernel.metadata?.isPrivate!==true)throw new RequestError(502,'Cannot verify cloud job ownership for cancellation.');
  const session=await client.ownedSessionId(run(row));
  await client.cancelOwnedSession(session);
}
export async function refreshCloudExport(id:string) {
  let row=await storedJob(id);if(EXPORT_TERMINAL.includes(row.state))return cleanupInputs(row);
  if(row.state==='uploading'){
    if(Date.now()-Date.parse(row.created_at)>2*60*60*1000){row=await cleanupInputs(await updateJob(row,{state:'cancelled',error:'The unfinished upload expired. Start a new export.'}));}return row;
  }
  if(isColab(row)){
    // Only the helper on the owner's computer moves these jobs forward.
    if(row.cancel_requested&&!helperAlive(row))return cleanupInputs(await updateJob(row,{state:'cancelled'}));
    // Picks the job up again after a restart or a crash of the helper.
    if(!helperAlive(row))startColabHelper();
    if(row.state==='running'&&!helperAlive(row)&&!canStartColabHelper()&&row.progress?.stage!==COLAB_LOST)return {...row,progress:{...row.progress,stage:COLAB_LOST}};
    return row;
  }
  const client=api();let state;
  try{state=await client.status(run(row));}
  catch(error){
    if((error as KaggleError).status===404&&['submitting','submission_unknown','cancelling'].includes(row.state))return row;
    throw error;
  }
  if(state.status==='COMPLETE'){
    try{
      const file=await outputFile(client,row,'hevc-results/report.json');
      const response=await client.download(file.url,AbortSignal.timeout(20000));
      const report=JSON.parse((await readBoundedBody(response,1024*1024,20000)).toString('utf8'));
      checkReport(row,report);const p=row.snapshot;
      await outputFile(client,row,'hevc-results/output.mp4');
      row=await updateJob(row,{state:'complete',report,error:null,progress:{...row.progress,stage:'Complete',completed:p.frames,frames:p.frames,fps:report.fps,elapsed:report.elapsed,eta:0}});
    }catch(error){
      // Artifacts may appear after COMPLETE. Retry publication/network failures
      // with a bound; identity or format failures never enable a download.
      const transient=!(error instanceof RequestError)||/missing .*json|missing .*mp4/.test(error.message);
      const attempts=(row.progress?.validationAttempts||0)+1;
      if(transient&&attempts<6)return await updateJob(row,{progress:{...row.progress,stage:'Waiting for cloud output publication / validation',validationAttempts:attempts},error:'Cloud output is not ready yet; retrying validation.'});
      row=await updateJob(row,{state:'failed',error:error instanceof RequestError?error.message:'Cannot validate the completed cloud output after six attempts. Copy diagnostics.'});
    }
    return cleanupInputs(row);
  }
  if(['ERROR','CANCEL_ACKNOWLEDGED'].includes(state.status)){
    row=await updateJob(row,{state:state.status==='CANCEL_ACKNOWLEDGED'?'cancelled':'failed',error:state.status==='ERROR'?'Kaggle stopped the job. Its runtime or free capacity may have been interrupted. Copy diagnostics for the exact run.':null});
    return cleanupInputs(row);
  }
  if(row.cancel_requested){
    try{await cancelRemote(client,row);}catch{return await updateJob(row,{state:'cancelling',progress:{...row.progress,stage:'Waiting for cloud cancellation acknowledgement'}});}
    return await updateJob(row,{state:'cancelling',progress:{...row.progress,stage:'Cancelling cloud session'}});
  }
  const progress=state.status==='RUNNING'?await readProgress(client,row):null;
  return await updateJob(row,{version:row.version||1,state:state.status==='RUNNING'?'running':'queued',error:null,progress:progress?{...row.progress,...progress}:{...row.progress,stage:state.status==='RUNNING'?'Starting cloud renderer':'Queued for a free cloud worker'}});
}
export async function cancelCloudExport(id:string) {
  let row=await storedJob(id);if(EXPORT_TERMINAL.includes(row.state))return publicJob(row);
  const wasUploading=row.state==='uploading';row=await updateJob(row,{cancel_requested:true,state:wasUploading?'cancelled':'cancelling'});
  if(wasUploading)return publicJob(await cleanupInputs(row));
  return publicJob(await refreshCloudExport(id));
}
export async function recentCloudExport() {
  const store=exportStore();const {data,error}=await store.from(EXPORT_TABLE).select('*').order('created_at',{ascending:false}).limit(1).maybeSingle();
  if(error)throw new RequestError(503,'Cannot read the export queue.');return data?publicJob(await refreshCloudExport(data.id)):null;
}
/** Streams the finished MP4 under its project name. A 4K export is several
 * gigabytes, so the browser can resume (Range) after an interruption, and
 * `direct` hands it Google's own signed link instead of passing through here. */
export async function cloudDownload(id:string,options:{signal?:AbortSignal;range?:string|null;ifRange?:string|null;direct?:boolean}={}) {
  const row=await refreshCloudExport(id);if(row.state!=='complete')throw new RequestError(409,'The MP4 is not complete and validated yet.');
  if(isColab(row))throw new RequestError(409,'This video was saved on your computer: '+(row.progress.savedTo||'Downloads'));
  const client=api(),file=await outputFile(client,row,'hevc-results/output.mp4');
  if(options.direct)return new Response(null,{status:302,headers:{Location:safeKaggleOutputURL(file.url).href,'Cache-Control':'no-store','Referrer-Policy':'no-referrer'}});
  const etag=`"${row.id}"`,range=options.range&&/^bytes=(\d+-\d*|-\d+)$/.test(options.range)&&(!options.ifRange||options.ifRange===etag)?options.range:undefined;
  const response=await client.download(file.url,options.signal,range);
  const headers=new Headers({'Content-Type':'video/mp4','Cache-Control':'private, no-store','Accept-Ranges':'bytes',ETag:etag,'Content-Disposition':`attachment; filename="lyrics-video-hevc.mp4"; filename*=UTF-8''${encodeURIComponent(row.snapshot.filename||exportFilename(row.snapshot.name,row.snapshot.preset,row.snapshot.fps))}`,'X-Content-Type-Options':'nosniff'});
  const part=response.status===206;
  for(const name of part?['content-range','content-length']:[]){const value=response.headers.get(name);if(value)headers.set(name,value);}
  if(!part&&row.report?.outputBytes)headers.set('Content-Length',String(row.report.outputBytes));
  return new Response(response.body,{status:part?206:200,headers});
}
