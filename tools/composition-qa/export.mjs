// Invoke the studio's production coordinator, signed uploader, polling and download implementations.
// Run from repo root with node --env-file=apps/frontend/.env.local .../export.mjs palace RUN_NAME.
import fs from 'node:fs/promises';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {registerHooks,createRequire} from 'node:module';
import {createHash,randomUUID} from 'node:crypto';
import {createWriteStream} from 'node:fs';
import {pipeline} from 'node:stream/promises';
const [cover,run]=process.argv.slice(2);
if (!['palace','print','ember'].includes(cover)||!/^[-a-z0-9]+$/.test(run||'')) throw Error('Choose a fixture and a run name');
const fixture=path.resolve('docs/composition-verification/fixtures',cover);
const dir=path.resolve('docs/composition-verification/runs',run);
await fs.mkdir(dir,{recursive:true});
registerHooks({resolve(specifier,ctx,next){
  if(specifier.startsWith('.') && ctx.parentURL?.startsWith('file:') && !path.extname(specifier)
    && existsSync(fileURLToPath(new URL(specifier+'.ts',ctx.parentURL)))) specifier+='.ts';
  return next(specifier,ctx);
}, load(url,ctx,next){
  if(url.endsWith('.json')) return next(url,{...ctx,importAttributes:{type:'json'}});
  return next(url,ctx);
}});
const lib=name=>import('../../apps/frontend/src/lib/'+name+'.ts');
const {createCloudExport,startCloudExport,refreshCloudExport,cloudDownload}=await lib('server/cloudExport');
const {uploadCloudAsset}=await lib('cloudAssetUpload');
const {DEFAULT_AMBIENT_SETTINGS}=await lib('ambientSettings');
const {DEFAULT_LYRIC_SETTINGS}=await lib('lyricSettings');
const {DEFAULT_VISUALIZER_SETTINGS}=await lib('visualizerSettings');
const {parseLRC}=await lib('lyrics');
const sourceDuration={palace:20,print:18,ember:64}[cover];
const stress=process.argv.includes('--stress');
const duration=stress?305:sourceDuration;
let audio=await fs.readFile(fixture+'.wav');
const poster=await fs.readFile(fixture+'.png');
if(stress){
  // The generated fixtures have a canonical 44-byte mono, PCM16 WAV header.
  if(audio.toString('ascii',36,40)!=='data'||audio.readUInt16LE(22)!==1||audio.readUInt16LE(34)!==16)throw Error('Unexpected fixture WAV format');
  const source=audio,pcm=source.subarray(44),length=duration*source.readUInt32LE(24)*2;
  audio=Buffer.allocUnsafe(length+44);source.copy(audio,0,0,44);
  for(let position=44;position<audio.length;position+=pcm.length)pcm.copy(audio,position);
  audio.writeUInt32LE(length+36,4);audio.writeUInt32LE(length,40);
}
const text=await fs.readFile(fixture+'.lrc','utf8');
const lines=parseLRC(run.startsWith('baseline')||run==='off'?text.replace(/^\[\/?chorus\]\r?$/gm,''):text).map((line,i)=>({...line,id:'line-'+i}));
if(stress){
  const template=structuredClone(lines);
  for(let offset=sourceDuration;offset<duration;offset+=sourceDuration)for(const line of template){
    if(line.timestamp+offset+1>=duration)continue;
    lines.push({...line,id:line.id+'-'+offset,timestamp:line.timestamp+offset,
      chorusGroup:line.chorusGroup===undefined?undefined:line.chorusGroup+offset,
      chorusEnd:line.chorusEnd===undefined?undefined:line.chorusEnd+offset,
      words:line.words?.map(w=>({...w,start:w.start+offset,end:w.end+offset}))});
  }
}
const hits=Array.from({length:duration*2},(_,i)=>({time:i/2,strength:.8}));
const pulse={fps:30,values:Array.from({length:duration*30},(_,i)=>Math.exp(-(i%15)*.6))};
const band={hits,pulse_envelope:pulse,ambient_envelope:pulse};
const p={version:1,name:cover+' fixture',preset:'1080p',fps:60,depth:8,quality:'high',execution:process.argv.includes('--cpu')?'cpu':'gpu',introDuration:2,seconds:duration,start:0,duration,audioDuration:duration,trimStart:0,orientation:'landscape',posterColors:{palace:['#b99548','#422d15'],print:['#928b7e','#ad382d'],ember:['#da2925','#140b0c']}[cover],analysis:{duration_seconds:duration,bpm:120,bands:{kick:band,mid:band,snare:band,hats:band}},lines,ambientSettings:DEFAULT_AMBIENT_SETTINGS,lyricSettings:{...DEFAULT_LYRIC_SETTINGS,highlightMode:'word'},visualizerSettings:DEFAULT_VISUALIZER_SETTINGS,hiddenLayers:{},imageClips:[]};
if(!run.startsWith('baseline')&&run!=='off'){
  const {analyzePixels,detectSections,DEFAULT_COMPOSITION}=await lib('composition');
  const sharp=createRequire(path.resolve('apps/frontend/package.json'))('sharp');
  const pixels=await sharp(poster).resize(128,128).ensureAlpha().raw().toBuffer();
  p.composition={config:DEFAULT_COMPOSITION,songId:createHash('sha256').update(audio).digest('hex'),title:{palace:'Hall of Light',print:'A Letter in Sepia',ember:'Ember'}[cover],artist:'Studio Sessions',art:analyzePixels(pixels,128,128),sections:detectSections(lines,[],duration)};
  if(run==='disabled'||process.argv.includes('--master-off'))p.composition.config={...DEFAULT_COMPOSITION,enabled:false};
}
if(process.argv.includes('--from-preview')){
  if(stress)throw Error('Use the extended fixture for the duration stress test');
  const frozen=JSON.parse(await fs.readFile(path.resolve('docs/composition-verification/preview',cover,'project.json'),'utf8'));
  Object.assign(p,frozen,{execution:process.argv.includes('--cpu')?'cpu':'gpu'});
}
if(process.argv.includes('--card')&&p.composition)p.composition.config={...p.composition.config,style:'card'};
const clip=process.argv.find(a=>a.startsWith('--clip='))?.slice(7).split(',').map(Number);
if(clip)[p.start,p.seconds]=clip;
await fs.writeFile(path.join(dir,'project.json'),JSON.stringify(p));
if(process.argv.includes('--prepare-only')){console.log(p.composition?.art.suggestion,p.composition?.sections);process.exit(0);}
const idFile=path.join(dir,'job-id.txt');
const id=existsSync(idFile)?(await fs.readFile(idFile,'utf8')).trim():randomUUID();
await fs.writeFile(idFile,id);
let row=await createCloudExport({id,snapshot:p});
if(row.uploads){
  for(const [slot,bytes,mime] of [['poster',poster,'image/png'],['audio',audio,'audio/wav']]){
    if(row.uploads[slot].alreadyUploaded)continue;
    const url=URL.createObjectURL(new Blob([bytes],{type:mime}));
    try{await uploadCloudAsset(url,row.uploads[slot],AbortSignal.timeout(120000),()=>{});}finally{URL.revokeObjectURL(url);}
  }
}
let job=await startCloudExport(id);
console.log(run,job.status,job.error||'');
while(!['complete','failed','cancelled'].includes(job.status??job.state)){
  await new Promise(r=>setTimeout(r,20000));
  job=await refreshCloudExport(id);
  console.log(run,job.state,job.progress?.stage,job.progress?.completed||0);
}
if((job.status??job.state)!=='complete')throw Error(job.error||'Export failed');
const final=await refreshCloudExport(id);
await fs.writeFile(path.join(dir,'report.json'),JSON.stringify(final.report,null,2));
const response=await cloudDownload(id);
await pipeline(response.body,createWriteStream(path.join(dir,'output.mp4')));
const {KaggleApi}=await lib('server/kaggle');
const provider=new KaggleApi({owner:process.env.KAGGLE_USERNAME,token:process.env.KAGGLE_API_TOKEN});
const owned={owner:process.env.KAGGLE_USERNAME,slug:final.slug,version:final.version};
const {files}=await provider.outputs(owned);
for(const name of ['ffmpeg.log','gpu-usage.json']){
  const file=files?.find(entry=>entry.fileName==='hevc-results/'+name);
  if(file)await pipeline((await provider.download(file.url)).body,createWriteStream(path.join(dir,name)));
}
console.log('Downloaded',dir);
