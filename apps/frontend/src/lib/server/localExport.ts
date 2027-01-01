import {spawn,type ChildProcess} from 'node:child_process';
import {access,mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createInterface} from 'node:readline';
import os from 'node:os';
import path from 'node:path';
import {cloudSnapshot,EXPORT_UUID} from '../cloudExportPolicy';
import {exportVideo} from '../exportVideo';
import {MAX_AUDIO_BYTES} from '../audioLimits';
import {RequestError} from './security';

const LOOPBACK=['localhost','127.0.0.1','[::1]'];
const loopback=(host:string|null)=>{try{return LOOPBACK.includes(new URL('http://'+host).hostname);}catch{return false;}};
/** Only a studio running on this computer and opened on this computer may render here. */
export const canRenderHere=(req:Request)=>!process.env.VERCEL&&loopback(req.headers.get('host'))&&LOOPBACK.includes(new URL(req.url).hostname);
/** Any website can send requests to localhost, so changes must come from the studio page. */
export function fromStudio(req:Request) {
  const origin=req.headers.get('origin'),site=req.headers.get('sec-fetch-site');
  return origin==='http://'+req.headers.get('host')&&(site===null||site==='same-origin');
}

// Kept across the reloads `next dev` makes while an export is running.
type Running={job:any;child:ChildProcess|null};
const store=globalThis as typeof globalThis&{__localExport?:Running};
export const localJob=()=>store.__localExport?.job??null;
const busy=()=>['running','cancelling'].includes(localJob()?.status);

async function freeName(folder:string,filename:string) {
  const {name,ext}=path.parse(filename);
  for(let n=1;;n++){const file=path.join(folder,n===1?filename:`${name} (${n})${ext}`);if(!await access(file).then(()=>true,()=>false))return file;}
}
export async function startLocalExport(id:string,input:any,audio:Blob,poster:Blob) {
  if(!EXPORT_UUID.test(id))throw new RequestError(400,'Invalid export job.');
  if(busy())throw new RequestError(409,'Another export is running on this computer. Wait for it or cancel it first.');
  if(!audio.size||audio.size>MAX_AUDIO_BYTES||!poster.size||poster.size>20*1024*1024)throw new RequestError(400,'The song or cover is missing or too large.');
  let p:any;try{p=cloudSnapshot({...input,execution:undefined});}catch(error){throw new RequestError(400,(error as Error).message);}
  const job:any={id,status:'running',stage:'Starting',completed:0,frames:p.frames,filename:p.filename,savedTo:null,kickCount:p.analysis.bands.kick.hits.length,
    settings:{preset:p.preset,width:p.width,height:p.height,fps:p.fps,depth:p.depth,quality:p.quality,seconds:p.seconds,start:p.start,duration:p.duration,draft:p.renderMode==='draft',name:p.name,requestedExecution:'local'},execution:{mode:'local',rendererSourceSHA256:'local'}};
  const state:Running=store.__localExport={job,child:null};
  const folder=await mkdtemp(path.join(os.tmpdir(),'lyrics-export-'));
  try{
    const downloads=path.join(os.homedir(),'Downloads');await mkdir(downloads,{recursive:true});
    const output=await freeName(downloads,p.filename);
    await Promise.all([writeFile(path.join(folder,'project.json'),JSON.stringify(p)),writeFile(path.join(folder,'job.json'),JSON.stringify({video:{gpu:exportVideo(p,true),cpu:exportVideo(p,false)}})),
      writeFile(path.join(folder,'audio'),Buffer.from(await audio.arrayBuffer())),writeFile(path.join(folder,'poster'),Buffer.from(await poster.arrayBuffer()))]);
    // The renderer, Chrome and FFmpeg never need the studio's keys.
    const env:any=Object.fromEntries(Object.entries(process.env).filter(([name])=>!/KEY|TOKEN|PASSWORD|SECRET|SUPABASE/i.test(name)));delete env.NODE_OPTIONS;
    const script=path.resolve(/*turbopackIgnore: true*/ process.cwd(),'../renderer/worker/local.mjs');
    const child=state.child=spawn(process.execPath,['--no-warnings',script,folder,output],{env,windowsHide:true,stdio:['pipe','pipe','ignore']});
    child.stdin!.on('error',()=>{});
    const fail=(message:string)=>{if(job.status!=='running'&&job.status!=='cancelling')return;job.error=job.status==='cancelling'?undefined:message;job.status=job.status==='cancelling'?'cancelled':'failed';job.stage=job.status==='failed'?'The export stopped':'Cancelled';};
    createInterface({input:child.stdout!}).on('line',line=>{
      let value:any;try{value=JSON.parse(line);}catch{return;}
      if(value.done)Object.assign(job,{status:'complete',stage:'Finished',completed:p.frames,savedTo:output,outputBytes:value.done.outputBytes,fps:value.done.fps,eta:0,report:{fps:value.done.fps,encoder:value.done.encoder,gpu:value.done.gpu,format:value.done.format}});
      else if(value.error){job.report={log:value.log};fail(value.error);}
      else if(job.status==='running')Object.assign(job,value);
    });
    child.on('error',()=>fail('The renderer could not start. Run npm ci, then try again.'));
    child.on('close',()=>{state.child=null;fail('The renderer closed unexpectedly. Try a lower resolution.');});
    return job;
  }catch(error){await rm(folder,{recursive:true,force:true});job.status='failed';job.error='The export could not be prepared on this computer.';throw error;}
}
export function cancelLocalExport() {
  const state=store.__localExport;
  if(state&&state.job.status==='running'){state.job.status='cancelling';state.job.stage='Cancelling';if(state.child)state.child.stdin!.end();else state.job.status='cancelled';}
  return localJob();
}
