import type {Composition} from './composition';
export const CLOUD_PRESETS = {
  '1080p': {label:'1080p',width:1920,height:1080,defaultFps:60},
  '2k': {label:'2K (1440p)',width:2560,height:1440,defaultFps:60},
  '4k': {label:'4K',width:3840,height:2160,defaultFps:60},
} as const;
export const EXPORT_RUNNERS = ['auto','colab','gpu','cpu'];
export const EXPORT_ACTIVE = ['uploading','submitting','submission_unknown','queued','running','cancelling'];
export const EXPORT_TERMINAL = ['complete','failed','cancelled'];
export const EXPORT_UUID = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/;
export function exportFilename(name:string,preset:string,fps:number) {
  return `${name.replace(/[<>:"/\\|?*\x00-\x1f]/g,'-').replace(/[. ]+$/,'').slice(0,100)||'lyrics-video'}-${preset}-${fps}fps-hevc.mp4`;
}
export function cleanExportFilename(value:string,fallback:string) {
  const name=String(value||fallback).replace(/[<>:"/\\|?*\x00-\x1f]/g,'-').replace(/[. ]+$/,'').slice(0,160)||fallback;
  return /\.mp4$/i.test(name)?name:name+'.mp4';
}
/** Reject malformed frozen values before a paid-in-time worker allocation. */
export function validateComposition(scene:Composition):Composition {
  const invalid=()=>{throw Error('Invalid artwork composition settings or chorus sections.');};
  if(!scene||typeof scene.songId!=='string'||!scene.songId||scene.songId.length>256||
    [scene.title,scene.artist].some(s=>typeof s!=='string'||s.length>512))return invalid();
  const c=scene.config,art=scene.art;
  const preset=(p:string)=>['gold_dust','embers','sparks','fireflies','smoke','leaves','petals','feathers','confetti','snow','rain','stars','bokeh','grain_specks','none'].includes(p);
  const inRange=(v:number,min:number,max:number)=>Number.isFinite(v)&&v>=min&&v<=max;
  if(!c?.layout||!c.streak||!c.pushIn||!c.foil||!c.elements?.intervalBackup||!c.chorusEmphasis||!art)return invalid();
  const e=c.elements,b=e.intervalBackup,l=c.layout,em=c.chorusEmphasis,st=c.streak;
  if([c.enabled,c.artworkSide,c.titleUnderArtwork,st.enabled,c.foil.enabled,c.pushIn.enabled,e.enabled,e.introShower,b.enabled,em.enabled].some(v=>typeof v!=='boolean'))return invalid();
  if(!inRange(l.size,100,920)||!inRange(l.radius,0,200)||!inRange(l.lift,-200,200)||!inRange(l.titleGap,0,150)||[l.titleScale,l.artistScale].some(v=>v!==undefined&&!inRange(v,.5,2))||
    (l.spring!==undefined&&(!inRange(l.spring?.frequency,1,40)||!inRange(l.spring?.damping,.2,.99)))||
    (l.handoff!==undefined&&(![l.handoff?.appear,l.handoff?.sharp,l.handoff?.glide].every(v=>inRange(v,0,1))||l.handoff.sharp<=l.handoff.appear||
      !inRange(l.handoff.scale,1,2)||!inRange(l.handoff.blur,0,120)))||
    !inRange(st.intervalMin,.1,3600)||!inRange(st.intervalMax,st.intervalMin,3600)||!inRange(st.angle,-180,180)||
    ![l.move,l.lyricFade,l.titleFade,st.duration,e.rampIn,e.taper,em.seconds].every(v=>inRange(v,.01,120))||
    ![l.right,l.safe,st.opacity,st.width,c.foil.opacity,b.intensity,em.brighten,art.luminance,art.saturation].every(v=>inRange(v,0,1))||
    ![l.lyricDelay,l.titleDelay,e.lead,b.minGap,b.burst,b.clearance].every(v=>inRange(v,0,3600))||
    !inRange(c.pushIn.endScale,1,2)||!inRange(em.scale,1,1.5)||!inRange(e.finalChorusBoost,0,3)||!inRange(e.maxCount,0,150)||
    !(e.preset==='auto'||preset(e.preset))||!preset(art.suggestion)||!Array.isArray(art.accents)||art.accents.length<1||art.accents.length>3||
    ![art.dominant,...art.accents].every(v=>/^#[0-9a-f]{6}$/i.test(v)))return invalid();
  const v=c.living,unit=(p:unknown)=>typeof p==='number'&&inRange(p,0,1);
  if(![undefined,'card','living'].includes(c.style)||(c.style==='living'&&!v)||
    (v!==undefined&&(!v||!inRange(v.loop,2,120)||!inRange(v.depth,0,.08)||!inRange(v.motion,0,1.5)||![v.haze,v.glow,v.sparkle].every(unit)))||
    (art.depth!==undefined&&(typeof art.depth!=='string'||!/^[A-Za-z0-9+/]{87382}==$/.test(art.depth)))||
    (art.sparks!==undefined&&(!Array.isArray(art.sparks)||art.sparks.length>48||art.sparks.some(s=>!Array.isArray(s)||s.length!==3||!s.every(unit)))))return invalid();
  if(!Array.isArray(scene.sections)||scene.sections.length>10000||scene.sections.some((s,i)=>!s||!inRange(s.start,0,3600)||!inRange(s.end,s.start,3600)||
    s.end===s.start||(i>0&&s.start<scene.sections[i-1].end)))return invalid();
  if(scene.interludes!==undefined&&(!Array.isArray(scene.interludes)||scene.interludes.length>1000||
    scene.interludes.some((s,i)=>!s||!inRange(s.start,0,3600)||!inRange(s.end,s.start,3600)||(i>0&&s.start<scene.interludes![i-1]!.end))))return invalid();
  return structuredClone(scene);
}
export function cloudSnapshot(input:any) {
  if(input?.execution!==undefined&&!EXPORT_RUNNERS.includes(input.execution))throw Error('Choose Colab, Kaggle GPU or CPU execution.');
  if(!input||input.version!==1||!Object.hasOwn(CLOUD_PRESETS,input.preset)||![30,60].includes(input.fps)||![8,10].includes(input.depth))throw Error('Choose a valid resolution, frame rate and bit depth.');
  if(!['standard','high','max'].includes(input.quality))throw Error('Choose Standard, High or Max quality.');
  if(!Number.isFinite(input.duration)||input.duration<=0||input.duration>3600||!Number.isFinite(input.seconds)||input.seconds<=0||input.seconds>input.duration||!Number.isFinite(input.start)||input.start<0||input.start>=input.duration||!Number.isFinite(input.trimStart)||input.trimStart<0)throw Error('Invalid export time range.');
  if(input.introDuration!==undefined&&![2,3,4].includes(input.introDuration))throw Error('Choose a 2, 3 or 4 second intro.');
  if(input.orientation!=='landscape')throw Error('Portrait is awaiting a renderer matching the portrait fullscreen preview.');
  if(input.ambientSettings?.renderer!=='apple'||input.imageClips?.length)throw Error('Cloud export currently requires Apple ambient and no image clips.');
  if(input.hiddenLayers?.audio)throw Error('Muted audio export is awaiting verification.');
  if(!input.analysis||!Number.isFinite(input.audioDuration)||!Number.isFinite(input.analysis.duration_seconds)||Math.abs(input.audioDuration-input.analysis.duration_seconds)>1||!Array.isArray(input.analysis.bands?.kick?.hits)||input.analysis.bands.kick.hits.length>100000||input.analysis.bands.kick.hits.some((h:any)=>!Number.isFinite(h.time)||h.time<0||!Number.isFinite(h.strength)))throw Error('The exact saved beat analysis for this audio is required.');
  if(!Array.isArray(input.lines)||input.lines.length>10000||input.lines.some((l:any)=>typeof l.text!=='string'||l.text.length>20000||(l.timestamp!==null&&(!Number.isFinite(l.timestamp)||l.timestamp<0))))throw Error('Invalid synced lyrics.');
  if(!Array.isArray(input.posterColors)||!input.posterColors.length||input.posterColors.length>32||input.posterColors.some((c:any)=>typeof c!=='string'||!/^#[a-f\d]{6}$/i.test(c)))throw Error('Invalid poster colours.');
  const keys=['version','name','preset','fps','depth','quality','seconds','start','duration','audioDuration','trimStart','introDuration','orientation','posterColors','analysis','lines','ambientSettings','lyricSettings','visualizerSettings','hiddenLayers'];
  const project=structuredClone(Object.fromEntries(keys.map(k=>[k,input[k]])));
  if(input.renderMode==='draft')project.renderMode='draft';
  if(input.composition!==undefined)project.composition=validateComposition(input.composition);
  if(input.execution!==undefined)project.execution=input.execution;
  project.name=String(project.name||'Lyrics video').slice(0,160);project.imageClips=[];
  project.filename=cleanExportFilename(input.filename,exportFilename(project.name,project.preset,project.fps));
  const preset=CLOUD_PRESETS[project.preset as keyof typeof CLOUD_PRESETS];
  project.frames=Math.min(Math.floor(project.seconds*project.fps+1e-7),Math.floor((project.duration-project.start)*project.fps+1e-7));
  if(project.frames<1)throw Error('Less than one frame remains in this range.');
  project.seconds=project.frames/project.fps;project.width=preset.width;project.height=preset.height;
  return JSON.parse(JSON.stringify(project));
}

// Only bounded, known progress fields may travel from notebook logs into the UI.
export function parseCloudProgress(text:string,nonce:string) {
  let latest:any=null;
  for(const line of text.split('\n')){
    let raw=line;
    try{if(line.startsWith('data: '))raw=JSON.parse(line.slice(6)).data;
      for(const message of String(raw).split('\n')){try{
        const value=JSON.parse(message);
        if(value.event!=='lyric-export-progress'||value.nonce!==nonce)continue;
        if(!Number.isSafeInteger(value.completed)||value.completed<0||!Number.isSafeInteger(value.frames)||value.frames<1||value.completed>value.frames)continue;
        latest={stage:String(value.stage||'working').slice(0,96),completed:value.completed,frames:value.frames,
          fps:Number.isFinite(value.fps)&&value.fps>0?value.fps:null,elapsed:Number.isFinite(value.elapsed)&&value.elapsed>=0?value.elapsed:null,
          eta:Number.isFinite(value.eta)&&value.eta>=0?value.eta:null};
      }catch{}}
    }catch{}
  }
  return latest;
}
