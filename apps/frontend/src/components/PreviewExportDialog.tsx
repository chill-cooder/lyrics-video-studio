'use client';
import {useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {previewExportBlock,snapshotPreviewExport,type PreviewExportSource} from '../lib/previewExport';
import {CLOUD_PRESETS,EXPORT_ACTIVE,exportFilename} from '../lib/cloudExportPolicy';
import {uploadCloudAsset} from '../lib/cloudAssetUpload';
import {createExportStatusPoller} from '../lib/cloudExportPolling';
import {Button} from './ui/button';
import {GlassSurface,StudioScene} from './ui/glass';
import {Segmented} from './ui/segmented';
import {Select} from './ui/select';
import {encodeCloudExportRequest} from '../lib/cloudExportPayload';
import {exportSizeLimitMB} from '../lib/exportVideo';
import {OWNER_ONLY} from '../lib/ownerAccess';
import {CLOUD_AUDIO_BYTES,CLOUD_AUDIO_SECONDS,CLOUD_SONG_LIMIT} from '../lib/audioLimits';
import ExportAtHome from './ExportAtHome';
type Job={id:string;status:string;stage:string;completed:number;frames:number;fps?:number;elapsed?:number;eta?:number;error?:string;outputBytes?:number;filename:string;savedTo?:string|null;kickCount?:number;settings:any;report?:any;execution?:{mode:string;rendererSourceSHA256:string}};
const duration=(n:number)=>!Number.isFinite(n)?'measuring':n>=3600?`${Math.floor(n/3600)}h ${Math.floor(n%3600/60)}m`:n<60?`${Math.ceil(n)}s`:`${Math.floor(Math.ceil(n)/60)}m ${Math.ceil(n)%60}s`;
async function call(path='',init:RequestInit={}){const response=await fetch('/api/exports'+path,{...init,cache:'no-store'});if(!response.ok){let message=`Export service returned HTTP ${response.status}`;try{message=(await response.json()).error||message;}catch{}throw Error(message);}return response;}
type LocalStatus={available:boolean;job:Job|null};
async function local(init:RequestInit={}){const response=await fetch('/api/local-export',{...init,cache:'no-store'}),value=await response.json().catch(()=>null);if(!response.ok)throw Error(value?.error||`Export service returned HTTP ${response.status}`);return value;}
const onThisComputer=(job:Job|null)=>job?.execution?.mode==='local';
function LocalProgress({job}:{job:Job}){
  if(!EXPORT_ACTIVE.includes(job.status))return <p>Took {duration(job.elapsed||0)}.</p>;
  const left=job.eta,known=typeof left==='number'&&Number.isFinite(left)&&job.completed>0;
  return <>
    <p className="mt-1 text-base font-semibold">{!known?'Estimating the time left…':left<1?'Almost done':`About ${duration(left)} left`}{known&&left>=60?` · finishes around ${new Date(Date.now()+left*1000).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})}`:''}</p>
    <p className="text-white/70">{Math.round(100*job.completed/Math.max(1,job.frames))}% · {job.completed} of {job.frames} frames · {job.fps?`${job.fps.toFixed(1)} per second · `:''}{duration(job.elapsed||0)} so far</p>
  </>;
}
export default function PreviewExportDialog({source,backdrop,onClose,onLock}:{source:PreviewExportSource;backdrop?:React.ReactNode;onClose:()=>void;onLock:(locked:boolean)=>void}){
  const [preset,setPreset]=useState<keyof typeof CLOUD_PRESETS>('2k'),[fps,setFps]=useState(60),[depth,setDepth]=useState(10),[quality,setQuality]=useState('max');
  const [execution,setExecution]=useState('colab'),[rendererVersion,setRendererVersion]=useState('legacy');
  const [draft,setDraft]=useState(false);
  const [range,setRange]=useState('full'),[start,setStart]=useState(source.currentTime),[end,setEnd]=useState(source.duration),[filename,setFilename]=useState(exportFilename(source.name,'2k',60));
  const [job,setJob]=useState<Job|null>(null),[busy,setBusy]=useState(false),[stage,setStage]=useState(''),[error,setError]=useState(''),[ready,setReady]=useState(false),[lastSpeed,setLastSpeed]=useState<number|null>(null);
  const [connectionError,setConnectionError]=useState(''),[localReady,setLocalReady]=useState(false);
  const upload=useRef<AbortController|null>(null),mounted=useRef(true),watched=useRef('');
  const active=busy||Boolean(job&&EXPORT_ACTIVE.includes(job.status)),field='glass-field mt-1 w-full px-3 py-2',locked=active||Boolean(job),pick='mt-1 w-full';
  const block=previewExportBlock(source),selectedStart=range==='full'?0:Math.max(0,start);
  const seconds=job?job.settings.seconds:range==='full'?source.duration:range==='selection'?Math.min(source.duration,end)-selectedStart:Math.min(Number(range),source.duration-selectedStart);
  const resolvedMode=execution==='cpu'||execution==='local'?execution:'gpu',speedVersion=execution==='local'?'local':rendererVersion;
  const cacheKey=`hevc-cloud-speed-${preset}-${fps}-${depth}-${quality}-${resolvedMode}-${speedVersion}`;
  const refresh=async(id?:string)=>{
    let result:any,current:Job|null;
    if(id&&onThisComputer(job))result=current=(await local() as LocalStatus).job;
    else{
      const here:LocalStatus=id?{available:false,job:null}:await local().catch(()=>({available:false,job:null}));
      if(here.available&&mounted.current)setLocalReady(true);
      if(here.job&&EXPORT_ACTIVE.includes(here.job.status))result={job:here.job};
      // Without cloud accounts, this computer is the only place left to render.
      else try{result=await(await call(id?'/'+id:'')).json();}catch(e){if(!here.available)throw e;if(mounted.current)setExecution('local');result={job:null};}
      current=id?result:result.job;
    }
    if(mounted.current){if(!id){setRendererVersion(result.rendererSourceSHA256||'legacy');}setJob(current);setReady(true);if(current){localStorage.setItem('hevc-cloud-job',current.id);const p=current.settings;setDraft(Boolean(p.draft));setPreset(p.preset);setFps(p.fps);setDepth(p.depth);setQuality(p.quality);setExecution(p.requestedExecution||current.execution?.mode||'auto');setStart(p.start);setEnd(p.start+p.seconds);setRange(p.start===0&&p.duration-p.seconds<1/p.fps?'full':'selection');setFilename(current.filename);}}return current;};
  useEffect(()=>{mounted.current=true;void refresh().catch(e=>{if(mounted.current){setError(e.message);setReady(true);}});return()=>{mounted.current=false;};},[]);
  useEffect(()=>{onLock(active);return()=>onLock(false);},[active,onLock]);
  useEffect(()=>{const cached=Number(localStorage.getItem(cacheKey));setLastSpeed(Number.isFinite(cached)&&cached>0?cached:null);},[cacheKey]);
  useEffect(()=>{
    if(!job||!EXPORT_ACTIVE.includes(job.status))return;
    watched.current=job.id;
    const here=onThisComputer(job),poller=createExportStatusPoller(async()=>here?((await local() as LocalStatus).job??{...job,status:'failed',stage:'The export stopped',error:'The studio was restarted during the export.'}):await(await call('/'+job.id)).json(),next=>{if(mounted.current)setJob(next);},message=>{if(mounted.current)setConnectionError(message);});
    const timer=setInterval(()=>void poller.poll(),here?1500:7000);void poller.poll();return()=>{poller.stop();clearInterval(timer);};
  },[job?.id,job?.status]);
  const download=(current=job)=>{if(!current)return;const anchor=document.createElement('a');anchor.href='/api/exports/'+current.id+'/download';anchor.download=current.filename;document.body.append(anchor);anchor.click();anchor.remove();};
  useEffect(()=>{
    if(job?.status!=='complete')return;
    if(job.report?.fps&&job.execution){const key=`hevc-cloud-speed-${job.settings.preset}-${job.settings.fps}-${job.settings.depth}-${job.settings.quality}-${job.execution.mode}-${job.execution.rendererSourceSHA256}`;localStorage.setItem(key,String(job.report.fps));if(key===cacheKey)setLastSpeed(job.report.fps);}
    // Only a video that finished while this window was open downloads by itself.
    // An older one waits for its Download button.
    if(!job.savedTo&&watched.current===job.id){watched.current='';download(job);}
  },[job?.status,job?.id]);
  useEffect(()=>{if(!active)return;const stop=(e:KeyboardEvent)=>{if(e.target instanceof Element&&e.target.closest('[role="dialog"]'))return;e.stopImmediatePropagation();};window.addEventListener('keydown',stop,true);return()=>window.removeEventListener('keydown',stop,true);},[active]);
  const begin=async()=>{
    setError('');setBusy(true);upload.current=new AbortController();
    try{
      const id=job?.status==='uploading'?job.id:crypto.randomUUID();localStorage.setItem('hevc-cloud-job',id);setStage('Freezing project and stored beat analysis');
      const snapshot={...(draft?{renderMode:'draft'}:{}),...snapshotPreviewExport(source,{preset,fps,depth,start:selectedStart,seconds}),quality,filename,execution:job?.status==='uploading'?(job.settings.requestedExecution??undefined):execution};
      if(draft && snapshot.composition) snapshot.composition.config.elements.maxCount=Math.min(45,snapshot.composition.config.elements.maxCount);
      if(execution==='local'){
        const form=new FormData(),file=async(url:string)=>await(await fetch(url)).blob();
        form.set('id',id);form.set('snapshot',new Blob([JSON.stringify(snapshot)]));form.set('audio',await file(source.audioUrl!));form.set('poster',await file(source.posterUrl!));
        setStage('Starting the renderer');setJob((await local({method:'POST',body:form,signal:upload.current.signal})).job);return;
      }
      if(source.audioDuration>CLOUD_AUDIO_SECONDS||(await(await fetch(source.audioUrl!)).blob()).size>CLOUD_AUDIO_BYTES)throw Error(CLOUD_SONG_LIMIT);
      const payload=await encodeCloudExportRequest({id,snapshot});
      const created=await(await call('',{method:'POST',headers:payload.headers,body:payload.body,signal:upload.current.signal})).json();setJob(created.job);
      for(const [slot,url] of [['audio',source.audioUrl],['poster',source.posterUrl]] as const){if(created.uploads[slot].alreadyUploaded)continue;setStage('Uploading '+slot+' privately');await uploadCloudAsset(url!,created.uploads[slot],upload.current.signal,percent=>{if(mounted.current)setStage(`Uploading ${slot}: ${percent}%`);});}
      setStage('Submitting private cloud batch');const next=await(await call('/'+id+'/start',{method:'POST'})).json();if(mounted.current)setJob(next);
    }catch(e){setError((e as Error).name==='AbortError'?'Upload cancelled.':String((e as Error).message||e));}
    finally{setBusy(false);setStage('');upload.current=null;}
  };
  const cancel=async()=>{upload.current?.abort();if(job)try{setJob(onThisComputer(job)?await local({method:'DELETE'}):await(await call('/'+job.id,{method:'DELETE'})).json());setError('');}catch(e){setError((e as Error).message+' Reopen this job to confirm cancellation.');}};
  const diagnostics=async()=>{try{let data:any={error,connectionError};if(job&&onThisComputer(job))data={...job,connectionError};else if(job){try{data={...await(await call('/'+job.id+'/diagnostics')).json(),clientError:error,connectionError};}catch(e){data={jobId:job.id,lastKnownStatus:job.status,lastKnownStage:job.stage,settings:job.settings,clientError:error,connectionError,diagnosticsError:(e as Error).message};}}await navigator.clipboard.writeText(JSON.stringify(data,null,2));setStage('Diagnostics copied');}catch(e){setError((e as Error).message);}};
  const another=()=>{setJob(null);setFilename(exportFilename(source.name,preset,fps));setError('');setConnectionError('');setStage('');localStorage.removeItem('hevc-cloud-job');};
  const reconnect=async()=>{try{await refresh(job?.id);setError('');setConnectionError('');}catch(e){setConnectionError((e as Error).message);}};
  return createPortal(<StudioScene className="fixed inset-0 isolate z-[400] flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Export video">{backdrop}<GlassSurface as="section" enter floating radius={32} className="flex max-h-[92vh] w-full max-w-2xl flex-col text-sm text-white"><div className="min-h-0 overflow-x-hidden overflow-y-auto rounded-[32px] p-6">
    <div className="flex justify-between items-center"><h2 className="text-xl font-semibold">Export video</h2><Button variant="secondary" size="icon" onClick={onClose} disabled={active} aria-label="Close export">✕</Button></div>
    {error===OWNER_ONLY?<ExportAtHome/>:!ready?<p role="status" className="my-3 text-white/70">Opening…</p>:<>
    <p className="my-3 text-white/70">MP4 · H.265 / HEVC · AAC audio. Matches the fullscreen preview; the small editor card has a different layout.</p>
    <p className="mb-4 rounded-2xl bg-black/25 p-3 text-white/80">{execution==='local'?'Rendered by this computer, with no account needed. It uses your graphics card heavily, so other apps may slow down. It needs the latest Chrome and FFmpeg. If your graphics driver has crashed before, choose a cloud option.':'Rendered on a free cloud NVIDIA GPU, never on this computer. With Google Colab, the finished video saves itself in your Downloads folder. Keep this PC on until then.'}</p>
    {job&&<p className="mb-3 text-white/70">Project: {job.settings.name}</p>}
    <fieldset disabled={active||Boolean(job)} className="grid gap-3 sm:grid-cols-2">
      <div className="sm:col-span-2">
        <Segmented aria-label="Render mode" disabled={locked} value={draft?'Draft':fps===60&&depth===10&&quality==='max'&&preset!=='1080p'?preset:''} options={[{value:'Draft',label:'Draft · 1080p30'},{value:'2k',label:'2K · 60 fps · max'},{value:'4k',label:'4K · 60 fps · max'}]}
          onValueChange={mode=>{const quick=mode==='Draft',size=quick?'1080p':mode as '2k'|'4k',rate=quick?30:60;setDraft(quick);setPreset(size);setFps(rate);setDepth(quick?8:10);setQuality(quick?'standard':'max');setFilename(exportFilename(source.name,size,rate));}}/>
      </div>
      <div>Resolution<Select size="default" className={pick} disabled={locked} aria-label="Export resolution" value={preset} onValueChange={raw=>{const value=raw as keyof typeof CLOUD_PRESETS;setDraft(false);setPreset(value);setFps(CLOUD_PRESETS[value].defaultFps);setFilename(exportFilename(source.name,value,CLOUD_PRESETS[value].defaultFps));}} options={Object.entries(CLOUD_PRESETS).map(([key,p])=>({value:key,label:`${p.label} — ${p.width}×${p.height}`}))}/></div>
      <div>Frame rate<Select size="default" className={pick} disabled={locked} aria-label="Export frame rate" value={String(fps)} onValueChange={raw=>{const value=Number(raw);setDraft(false);setFps(value);setFilename(exportFilename(source.name,preset,value));}} options={[{value:'30',label:'30 fps'},{value:'60',label:'60 fps'}]}/></div>
      <div>Bit depth<Select size="default" className={pick} disabled={locked} aria-label="Export bit depth" value={String(depth)} onValueChange={value=>setDepth(Number(value))} options={[{value:'10',label:'10-bit — smoothest gradients'},{value:'8',label:'8-bit — older players'}]}/></div>
      <div>Quality<Select size="default" className={pick} disabled={locked} aria-label="Export quality" value={quality} onValueChange={setQuality} options={[{value:'max',label:'Max — highest bitrate'},{value:'high',label:'High'},{value:'standard',label:'Standard — smallest file'}]}/></div>
      <div>Time range<Select size="default" className={pick} disabled={locked} aria-label="Export time range" value={range} onValueChange={setRange} options={[{value:'full',label:'Full song'},{value:'selection',label:'Selected range'},{value:'20',label:'20-second preview'},{value:'30',label:'30-second preview'}]}/></div>
      <div>Execution<Select size="default" className={pick} disabled={locked} aria-label="Export execution" value={execution==='gpu'?'auto':execution} onValueChange={setExecution} options={[...(localReady?[{value:'local',label:'This computer — no account needed'}]:[]),{value:'colab',label:'Google Colab GPU — free'},{value:'auto',label:'Kaggle GPU — free, long queue'},{value:'cpu',label:'CPU — very slow'}]}/></div>
      {range!=='full'&&<label>Start (seconds)<input aria-label="Export start time" className={field} type="number" min={0} max={source.duration} step={.1} value={start} onChange={e=>setStart(Number(e.target.value))}/></label>}
      {range==='selection'&&<label>End (seconds)<input aria-label="Export end time" className={field} type="number" min={start} max={source.duration} step={.1} value={end} onChange={e=>setEnd(Number(e.target.value))}/></label>}
      <label className="sm:col-span-2">File name<input aria-label="Export file name" className={field} value={filename} onChange={e=>setFilename(e.target.value)}/></label>
    </fieldset>
    <p className="mt-3 text-white/75">{Math.max(0,seconds).toFixed(2)} seconds · {Math.max(0,Math.floor(seconds*fps))} frames. {lastSpeed?`Estimated export time: ${duration(seconds*fps/lastSpeed)}, based on your last export with these settings. Queue time is extra.`:''}</p>
    <p className="mt-2 text-white/75">File size: up to {exportSizeLimitMB({preset,fps,depth,quality},Math.max(0,seconds))} MB at this quality.</p>
    <p className="mt-2 text-white/75">{job?.kickCount??source.analysis?.bands.kick.hits.length??0} saved kick hits from your beat analysis are used.</p>
    {block&&!job&&<p role="status" className="mt-3 text-amber-200">{block}</p>}
    {error&&<p role="alert" className="my-3 rounded bg-red-900/30 p-3 text-red-100">{error}</p>}
    {connectionError&&<p role="status" className="my-3 rounded bg-amber-900/30 p-3 text-amber-100">{connectionError}</p>}
    {(job||stage)&&<div role="status" className="my-4"><p>{stage||job?.stage}</p>{job&&<><progress className="w-full" value={job.completed} max={job.frames}/>{onThisComputer(job)?<LocalProgress job={job}/>:<p>{Math.round(100*job.completed/Math.max(1,job.frames))}% · {job.completed}/{job.frames} frames · {job.fps?.toFixed(2)||'—'} fps · elapsed {duration(job.elapsed||0)} · ETA {job.eta==null?'measuring / queue unknown':duration(job.eta)}</p>}</>}</div>}
    {job?.status==='complete'&&<p className="my-3 text-emerald-100">Ready: HEVC {job.settings.depth===10?'Main10':'Main'}{job.report?.format?.level?` L${(job.report.format.level/30).toFixed(1)}`:''} · {job.settings.width}×{job.settings.height} · {job.settings.fps} fps · {((job.outputBytes||0)/1e6).toFixed(2)} MB · {((job.outputBytes||0)*8/job.settings.seconds/1e6).toFixed(2)} Mbps total average · {duration(job.settings.seconds)}.{job.savedTo?` Saved to ${job.savedTo}`:' Use Download MP4 if it has not started by itself.'}</p>}
    {job?.error&&<p role="alert" className="my-3 text-red-100">{job.error}</p>}
    <div className="mt-4 flex flex-wrap gap-2">
      {!job&&!active&&<Button disabled={!ready||Boolean(block)||seconds<=0} onClick={()=>void begin()}>Export MP4</Button>}
      {active&&<Button variant="danger" onClick={()=>void cancel()} disabled={job?.status==='cancelling'}>Cancel export</Button>}
      {job?.status==='uploading'&&!busy&&<Button onClick={()=>void begin()}>Resume upload</Button>}
      {job?.status==='complete'&&!job.savedTo&&<><Button onClick={()=>download()}>Download MP4</Button><Button variant="secondary" onClick={()=>window.open('/api/exports/'+job.id+'/download?direct','_blank','noopener')}>Open direct link</Button></>}
      {job&&!active&&<Button variant="secondary" onClick={another}>New export</Button>}
      <Button variant="secondary" onClick={()=>void diagnostics()}>Copy diagnostics</Button>
      {(error||connectionError)&&<Button variant="secondary" onClick={()=>void reconnect()}>Reconnect / try again</Button>}
    </div>
    {active&&<p className="mt-3 text-amber-100">Editor controls are locked. {onThisComputer(job)?'Keep the studio running until the video is saved.':'You can close this tab after upload and submission; rendering continues. Reopen Export to recover progress and download. The preview may slow while uploading.'}</p>}
    <p className="mt-3 text-xs text-white/70">Free jobs may queue or be interrupted. No paid fallback. Some browsers cannot play HEVC; download for YouTube. Portrait and image-clip projects are awaiting export support.</p>
    </>}
  </div></GlassSurface></StudioScene>,document.body);
}
