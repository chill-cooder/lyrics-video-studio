'use client';
import {useEffect,useMemo,useState} from 'react';
import {analyzePixels,DEFAULT_COMPOSITION,LIVING_LAYOUT,TITLE_SCALE,detectSections,projectSections,PRESETS,type ArtworkAnalysis,type Composition,type Preset,type Section} from '../lib/composition';
import {findSparks} from '../lib/compositionLiving';
import {estimateDepth} from '../lib/artworkDepth';
import type {LyricLine} from '../lib/lyrics';
import {findInterludes} from '../lib/interludes';

export type SongOptions={enabled:boolean;style:'living'|'card';motion:number;haze:boolean;glow:boolean;sparkle:boolean;artworkSide:boolean;titleUnderArtwork:boolean;streak:boolean;foil:boolean;pushIn:boolean;particles:boolean;backup:boolean;introShower:boolean;emphasis:boolean;preset:'auto'|Preset;title:string;artist:string;titleScale:number;artistScale:number;sections:Section[]|null};
const defaults:SongOptions={enabled:true,style:'living',motion:1,haze:true,glow:true,sparkle:true,artworkSide:true,titleUnderArtwork:true,streak:true,foil:true,pushIn:true,particles:true,backup:true,introShower:false,emphasis:false,preset:'auto',title:'',artist:'',titleScale:1,artistScale:1,sections:null};
export const MAX_MOTION=1.5;
function readSong(id:string):SongOptions{
  try{
    const saved=JSON.parse(localStorage.getItem('lyrics-video.composition.v1.'+id)??'{}'),opts={...defaults};
    for(const key of Object.keys(defaults) as (keyof SongOptions)[]){
      if(typeof defaults[key]==='boolean'&&typeof saved[key]==='boolean')Object.assign(opts,{[key]:saved[key]});
    }
    for(const key of ['title','artist'] as const)if(typeof saved[key]==='string')opts[key]=saved[key].slice(0,512);
    if(saved.style==='living'||saved.style==='card')opts.style=saved.style;
    if(Number.isFinite(saved.motion))opts.motion=Math.max(0,Math.min(MAX_MOTION,saved.motion));
    for(const key of ['titleScale','artistScale'] as const)if(Number.isFinite(saved[key]))opts[key]=Math.max(TITLE_SCALE.min,Math.min(TITLE_SCALE.max,saved[key]));
    if(PRESETS.includes(saved.preset))opts.preset=saved.preset;
    if(Array.isArray(saved.sections)&&saved.sections.every((s:Section)=>Number.isFinite(s.start)&&Number.isFinite(s.end)&&s.start>=0&&s.end>s.start))opts.sections=saved.sections;
    return opts;
  }catch{return {...defaults};}
}
async function artwork(url:string){
  const img=new Image();img.src=url;await img.decode();
  const sample=document.createElement('canvas');sample.width=sample.height=128;
  const g=sample.getContext('2d',{willReadFrequently:true})!;g.drawImage(img,0,0,128,128);
  const analysis=analyzePixels(g.getImageData(0,0,128,128).data,128,128);
  // Sparkle points need more detail, and the same centred square the renderer shows.
  const side=Math.min(img.naturalWidth,img.naturalHeight);sample.width=sample.height=384;
  g.drawImage(img,(img.naturalWidth-side)/2,(img.naturalHeight-side)/2,side,side,0,0,384,384);
  return {...analysis,sparks:findSparks(g.getImageData(0,0,384,384).data,384,384)};
}
async function rmsWindows(url:string,signal:AbortSignal){
  const data=await (await fetch(url,{signal})).arrayBuffer();
  const buffer=await new OfflineAudioContext(1,1,12000).decodeAudioData(data);
  const rate=buffer.sampleRate,result=new Float64Array(Math.ceil(buffer.length/rate));
  for(let c=0;c<buffer.numberOfChannels;c++){
    const pcm=buffer.getChannelData(c);
    for(let i=0;i<result.length;i++){
      const stop=Math.min(pcm.length,(i+1)*rate);let sum=0;
      for(let n=i*rate;n<stop;n++)sum+=pcm[n]*pcm[n];
      result[i]+=sum/((stop-i*rate)*buffer.numberOfChannels);
    }
  }
  return Array.from(result,Math.sqrt);
}
export function useComposition(songId:string,name:string|null,poster:string|null,audio:string|null,lines:LyricLine[],trim:number,duration:number,fullDuration:number){
  const [saved,setSaved]=useState({id:'',options:defaults});
  const [art,setArt]=useState<{url:string;value?:ArtworkAnalysis;error?:string}>();
  const [depth,setDepth]=useState<{url:string;value?:string;error?:string}>();
  const [energy,setEnergy]=useState<{url:string;values?:number[];error?:string}>();
  useEffect(()=>{setSaved({id:songId,options:readSong(songId)});},[songId]);
  const options=saved.id===songId?saved.options:defaults;
  function update(changes:Partial<SongOptions>){
    setSaved(previous=>{
      const next={...(previous.id===songId?previous.options:readSong(songId)),...changes};
      try{if(songId)localStorage.setItem('lyrics-video.composition.v1.'+songId,JSON.stringify(next));}catch{}
      return {id:songId,options:next};
    });
  }
  useEffect(()=>{
    if(!poster||!options.enabled)return;let live=true;
    artwork(poster).then(value=>{if(live)setArt({url:poster,value});},()=>{if(live)setArt({url:poster,error:'The artwork could not be decoded.'});});
    return ()=>{live=false;};
  },[poster,options.enabled]);
  const needDepth=options.enabled&&options.artworkSide&&options.style==='living'&&options.motion>0;
  const depthReady=depth?.url===poster;
  useEffect(()=>{
    if(!poster||!needDepth||depthReady)return;
    const abort=new AbortController();
    estimateDepth(poster,abort.signal).then(value=>{if(!abort.signal.aborted)setDepth({url:poster,value});},
      error=>{if(!abort.signal.aborted){console.warn('Artwork depth unavailable',error);setDepth({url:poster,error:'The depth model could not run, so this artwork uses simpler motion.'});}});
    return ()=>abort.abort();
  },[poster,needDepth,depthReady]);
  const lyricSections=useMemo(()=>detectSections(lines,[],fullDuration),[lines,fullDuration]);
  const needEnergy=options.enabled&&(options.particles||options.emphasis)&&options.sections===null&&!lyricSections.length;
  useEffect(()=>{
    if(!audio||!needEnergy||energy?.url===audio)return;
    const abort=new AbortController();
    rmsWindows(audio,abort.signal).then(values=>{if(!abort.signal.aborted)setEnergy({url:audio,values});},()=>{if(!abort.signal.aborted)setEnergy({url:audio,error:'Audio energy could not be decoded. Enter chorus times or choose an empty section list.'});});
    return ()=>abort.abort();
  },[audio,needEnergy,energy?.url]);
  const detected=useMemo(()=>lyricSections.length?lyricSections:detectSections([],energy?.url===audio?energy?.values??[]:[],fullDuration),[lyricSections,energy,audio,fullDuration]);
  const sections=useMemo(()=>projectSections(options.sections??detected,trim,duration),[options.sections,detected,trim,duration]);
  const interludes=useMemo(()=>findInterludes(lines).map(g=>({start:Math.max(0,g.start-trim),end:Math.min(duration,g.end-trim)})).filter(g=>g.end>g.start),[lines,trim,duration]);
  const title=options.title||name?.replace(/\.[^.]+$/,'')||'';
  // One object per artwork: a new title must not look like a new picture.
  const picture=useMemo(()=>art?.value&&options.style==='living'&&depthReady&&depth?.value?{...art.value,depth:depth.value}:art?.value,[art,options.style,depthReady,depth]);
  const scene=useMemo<Composition|undefined>(()=>{
    if(!options.enabled||!poster||art?.url!==poster||!picture||!songId)return undefined;
    const d=DEFAULT_COMPOSITION,living=options.style==='living';
    return {songId,title,artist:options.artist,art:picture,sections,interludes,config:{...d,
      style:options.style,layout:{...(living?LIVING_LAYOUT:d.layout),titleScale:options.titleScale,artistScale:options.artistScale},
      living:{...d.living!,motion:options.motion,haze:options.haze?d.living!.haze:0,glow:options.glow?d.living!.glow:0,sparkle:options.sparkle?d.living!.sparkle:0},enabled:options.enabled,artworkSide:options.artworkSide,titleUnderArtwork:options.titleUnderArtwork,
      streak:{...d.streak,enabled:options.streak},foil:{...d.foil,enabled:options.foil},pushIn:{...d.pushIn,enabled:options.pushIn},
      elements:{...d.elements,enabled:options.particles,preset:options.preset,introShower:options.introShower,intervalBackup:{...d.elements.intervalBackup,enabled:options.backup}},
      chorusEmphasis:{...d.chorusEmphasis,enabled:options.emphasis}}};
  },[songId,title,options,art?.url,picture,poster,sections,interludes]);
  const pending=options.enabled&&audio&&poster?(art?.url===poster&&art.error?art.error:!scene?'Preparing artwork composition…':needDepth&&!depthReady?'Reading the depth of this artwork. The first time also downloads a 27 MB model.':needEnergy&&energy?.url===audio&&energy.error?energy.error:needEnergy&&energy?.url!==audio?'Analyzing audio energy…':null):null;
  function editSections(rows:Section[]){
    const end=trim+duration, existing=options.sections??detected;
    const before=existing.filter(s=>s.start<trim).map(s=>({...s,end:Math.min(s.end,trim)}));
    const after=existing.filter(s=>s.end>end).map(s=>({...s,start:Math.max(end,s.start)}));
    update({sections:[...before,...rows.map(s=>({...s,start:s.start+trim,end:s.end+trim,source:'edit' as const})),...after]});
  }
  return {scene,options,update,sections,editSections,title,pending,suggestion:art?.url===poster?art?.value?.suggestion:undefined,
    depthError:needDepth&&depthReady?depth?.error:undefined,retryDepth:()=>setDepth(undefined)};
}
