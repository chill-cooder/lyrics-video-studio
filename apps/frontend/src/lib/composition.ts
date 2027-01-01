import type { LyricLine } from './lyrics';

export const PRESETS = ['gold_dust','embers','sparks','fireflies','smoke','leaves','petals','feathers','confetti','snow','rain','stars','bokeh','grain_specks','none'] as const;
export type Preset = typeof PRESETS[number];
export type Handoff={appear:number;sharp:number;glide:number;scale:number;blur:number};
export const DEFAULT_COMPOSITION = {
  enabled: true, artworkSide: true, titleUnderArtwork: true,
  layout: {size:640, right:.09, safe:.07, lift:42, radius:24, move:1.8, spring:{frequency:4.5, damping:.84} as {frequency:number;damping:number}|undefined,
    // Fractions of the intro: the living picture takes over in place, then glides.
    handoff:{appear:.45,sharp:.62,glide:.69,scale:1.08,blur:18} as Handoff|undefined, lyricDelay:.2, lyricFade:.6, titleDelay:.3, titleFade:.55, titleGap:28,
    /** Multipliers of the normal song and artist name sizes. */ titleScale:1 as number|undefined, artistScale:1 as number|undefined},
  streak: {enabled:true, intervalMin:8, intervalMax:12, duration:1.6, opacity:.35, width:.35, angle:25},
  // Frozen projects from before this setting have neither field and keep the card.
  style:'living' as 'living'|'card'|undefined,
  living:{loop:15,depth:.03,motion:1,haze:.3,glow:.16,sparkle:1} as {loop:number;depth:number;motion:number;haze:number;glow:number;sparkle:number}|undefined,
  foil: {enabled:true, opacity:.075}, pushIn: {enabled:true,endScale:1.06},
  elements: {enabled:true,preset:'auto' as Preset|'auto',lead:1,rampIn:2.5,taper:3,finalChorusBoost:1.4,maxCount:150,
    intervalBackup:{enabled:true,minGap:50,burst:10,intensity:.6,clearance:10},introShower:false},
  chorusEmphasis:{enabled:false,scale:1.03,seconds:.6,brighten:.045},
  analysis:{nearBlack:.055,nearWhite:.94, lowSaturation:.2,highNoise:.075,redMax:25,redMin:340,redDark:.35,
    goldMin:30,goldMax:60,goldDark:.5,greenMin:70,greenMax:160,orangeMin:15,orangeMax:45,orangeSat:.5,orangeLight:.4,
    pinkMin:300,pinkMax:345,pinkLight:.5,blueMin:180,blueMax:260,blueDark:.4},
};
/** The borderless picture is larger and its title rests on the lower fade. */
export const TITLE_SCALE={min:.5,max:2};
export const LIVING_LAYOUT={...DEFAULT_COMPOSITION.layout,size:800,right:.055,titleGap:4};
export type CompositionConfig = typeof DEFAULT_COMPOSITION;
export type Section = {start:number;end:number;source:'tag'|'repeat'|'energy'|'edit'};
export type ArtworkAnalysis = {luminance:number;saturation:number;hue:number|null;noise:number;accents:string[];dominant:string;brightSpots:number[][];suggestion:Preset;
  /** Base64 of 256 x 256 bytes, 255 nearest. */ depth?:string; /** x, y and strength of small highlights. */ sparks?:number[][]};
export type Composition = {config:CompositionConfig;songId:string;art:ArtworkAnalysis;sections:Section[];title:string;artist:string;
  /** Instrumental stretches, in project time; absent in projects frozen before they existed. */ interludes?:{start:number;end:number}[]};
export const clamp01=(x:number)=>Math.max(0,Math.min(1,x));
export function randomStream(id:string) {
  let seed=2166136261;
  for(let i=0;i<id.length;i++)seed=Math.imul(seed^id.charCodeAt(i),16777619);
  return ()=>{seed=(seed+0x6D2B79F5)|0;let n=Math.imul(seed^(seed>>>15),1|seed);n^=n+Math.imul(n^(n>>>7),61|n);return ((n^(n>>>14))>>>0)/4294967296;};
}
const lum=(p:number[])=> (.2126*p[0]+.7152*p[1]+.0722*p[2])/255;
const sat=(p:number[])=>1-Math.min(...p)/(Math.max(...p)||1);
function hueOf(p:number[]){
  const [r,g,b]=p, max=Math.max(...p), d=max-Math.min(...p);
  if(d<1)return null;
  return (360+60*(max===r?(g-b)/d:max===g?2+(b-r)/d:4+(r-g)/d))%360;
}
const hex=(rgb:number[])=>'#'+rgb.map(v=>Math.round(v).toString(16).padStart(2,'0')).join('');
export function suggestPreset(l:number,s:number,h:number|null,noise:number,r=DEFAULT_COMPOSITION.analysis):Preset {
  if(s<r.lowSaturation&&noise>r.highNoise)return 'grain_specks';
  if(h===null)return 'bokeh';
  if((h<=r.redMax||h>=r.redMin)&&l<r.redDark)return 'embers';
  if(h>=r.goldMin&&h<=r.goldMax&&l<r.goldDark)return 'gold_dust';
  if((h>=r.greenMin&&h<=r.greenMax)||(h>=r.orangeMin&&h<=r.orangeMax&&s>r.orangeSat&&l>r.orangeLight))return 'leaves';
  if(h>=r.pinkMin&&h<=r.pinkMax&&l>r.pinkLight)return 'petals';
  if(h>=r.blueMin&&h<=r.blueMax)return l<r.blueDark?'stars':'snow';
  return 'bokeh';
}
export function analyzePixels(data:ArrayLike<number>,w:number,h:number,r=DEFAULT_COMPOSITION.analysis):ArtworkAnalysis {
  const colors:number[][]=[], luma=new Float32Array(w*h);
  let l=0,s=0,noise=0;
  for(let i=0;i<w*h;i++){
    const a=data[4*i+3]/255,p=[0,1,2].map(k=>data[4*i+k]*a),v=lum(p);
    luma[i]=v;l+=v;s+=Math.max(...p)>0?sat(p):0;
    if(v>r.nearBlack&&v<r.nearWhite)colors.push(p);
  }
  l/=w*h;s/=w*h;
  for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++){
    const i=y*w+x;noise+=Math.abs(4*luma[i]-luma[i-1]-luma[i+1]-luma[i-w]-luma[i+w]);
  }
  noise/=Math.max(1,(w-2)*(h-2));
  // Farthest-first initial centres also capture small saturated lettering on dark covers.
  const centers:number[][]=[],dist=colors.map(()=>Infinity),counts:number[]=[];
  let candidate=0;
  for(let k=0;k<Math.min(5,colors.length);k++){
    const c=colors[candidate];centers.push(c.slice());let largest=0;
    colors.forEach((p,i)=>{dist[i]=Math.min(dist[i],p.reduce((sum,v,j)=>sum+(v-c[j])**2,0));if(dist[i]>largest){largest=dist[i];candidate=i;}});
    if(largest<1)break;
  }
  for(let n=0;n<10;n++){
    const sums=centers.map(()=>[0,0,0]);counts.fill(0);for(let j=0;j<centers.length;j++)counts[j]=0;
    for(const p of colors){
      let best=0,min=Infinity;
      for(let j=0;j<centers.length;j++){const c=centers[j],d=(p[0]-c[0])**2+(p[1]-c[1])**2+(p[2]-c[2])**2;if(d<min){best=j;min=d;}}
      counts[best]++;for(let c=0;c<3;c++)sums[best][c]+=p[c];
    }
    let movement=0;
    centers.forEach((p,j)=>{if(counts[j])for(let c=0;c<3;c++){const v=sums[j][c]/counts[j];movement+=Math.abs(p[c]-v);p[c]=v;}});
    if(movement<.1)break;
  }
  const ranked=centers.map((p,i)=>({p,n:counts[i]})).filter(x=>x.n).sort((a,b)=>b.n*sat(b.p)-a.n*sat(a.p));
  const dominant=ranked[0]?.p??[150,150,150], hue=hueOf(dominant);
  const accents=ranked.sort((a,b)=>sat(b.p)*lum(b.p)-sat(a.p)*lum(a.p)).slice(0,3).map(x=>hex(x.p));
  if(!accents.length)accents.push(hex(dominant));
  const top=Array.from(luma.keys()).sort((a,b)=>luma[b]-luma[a]||a-b).slice(0,Math.ceil(w*h*.005));
  const marked=new Set(top),spots:number[][]=[];
  for(const index of top){
    if(!marked.delete(index))continue;
    const group=[index];let x=0,y=0;
    for(let j=0;j<group.length;j++){const i=group[j];x+=i%w;y+=Math.floor(i/w);
      for(const next of [i-w,i+w,...(i%w?[i-1]:[]),...(i%w<w-1?[i+1]:[])])if(marked.delete(next))group.push(next);}
    spots.push([x/group.length/w,y/group.length/h,group.length]);
  }
  return {luminance:l,saturation:s,hue,noise,dominant:hex(dominant),accents,brightSpots:spots.sort((a,b)=>b[2]-a[2]).slice(0,24),suggestion:suggestPreset(l,s,hue,noise,r)};
}
export function detectSections(lines:LyricLine[], rms:number[],duration:number):Section[]{
  const cues=lines.filter(l=>Number.isFinite(l.timestamp)&&l.text.trim()).sort((a,b)=>a.timestamp!-b.timestamp!);
  const tagged=cues.some(l=>l.chorusGroup!==undefined);
  const keys=cues.map(l=>l.text.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}\s]/gu,'').trim().replace(/\s+/g,' '));
  const counts=new Map<string,number>();for(const key of keys)if(key)counts.set(key,1+(counts.get(key)??0));
  // Consecutive pairs identify repeated blocks, so an ad-lib beside a chorus stays
  // out of it. Songs that repeat no block fall back to single repeated lines.
  const pairs=new Map<string,number>(),pair=(i:number)=>keys[i]&&keys[i+1]?keys[i]+'\n'+keys[i+1]:'';
  keys.forEach((_,i)=>{if(pair(i))pairs.set(pair(i),1+(pairs.get(pair(i))??0));});
  const repeats=(i:number)=>(pairs.get(pair(i))??0)>=2;
  const blocks=keys.some((_,i)=>repeats(i));
  const member=(i:number)=>tagged?cues[i].chorusGroup!==undefined:blocks?repeats(i)||repeats(i-1):(counts.get(keys[i])??0)>=2;
  // A long instrumental separates two repeats even without a lyric between them.
  const joined=(i:number)=>tagged?cues[i+1].chorusGroup===cues[i].chorusGroup:
    cues[i+1].timestamp!-(cues[i].words?.at(-1)?.end??cues[i].timestamp!)<=15;
  const sections:Section[]=[];
  for(let i=0;i<cues.length;i++){
    if(!member(i))continue;
    const start=cues[i].timestamp!;
    while(i+1<cues.length&&member(i+1)&&joined(i))i++;
    const last=cues[i],next=cues[i+1]?.timestamp??duration;
    // A lone word's end can be a guess from its length, which says nothing about the section.
    const final=last.words?.at(-1),sungEnd=last.words?.length===1&&final?.endInferred?undefined:final?.end;
    const end=Math.min(duration,next,last.chorusEnd??sungEnd??(tagged?next:last.timestamp!+8));
    if(end>start)sections.push({start,end,source:tagged?'tag':'repeat'});
  }
  if(tagged||sections.length||!rms.length)return sections;
  const sorted=rms.slice().sort((a,b)=>a-b), threshold=sorted[Math.floor((sorted.length-1)*.75)];
  for(let i=0;i<rms.length;i++){
    if(rms[i]<=threshold)continue;
    const start=i;while(i+1<rms.length&&rms[i+1]>threshold)i++;
    const end=Math.min(duration,i+1);if(end-start>=8)sections.push({start,end,source:'energy'});
  }
  return sections;
}
export function projectSections(sections:Section[],trim:number,duration:number):Section[]{
  return sections.map(s=>({...s,start:Math.max(0,s.start-trim),end:Math.min(duration,s.end-trim)}))
    .filter(s=>s.start<s.end).sort((a,b)=>a.start-b.start);
}
export type Burst={start:number;end:number;gain:number;chorus:boolean};
export function scheduleBursts(sections:Section[],duration:number,settled:number,c:CompositionConfig,interludes:{start:number;end:number}[]=[]):Burst[]{
  const e=c.elements,b=e.intervalBackup;
  const bursts:Burst[]=sections.map((s,i)=>({...s,gain:i===sections.length-1?e.finalChorusBoost:1,chorus:true}));
  if(b.enabled)for(const gap of interludes){
    // Let the opening finish, and use only the part that no chorus covers.
    let start=Math.max(gap.start,settled),end=Math.min(gap.end,duration);
    for(const c of sections)if(c.start-e.lead<end&&c.end>start){if(c.start>start+4)end=c.start-e.lead;else start=c.end;}
    if(end-start>=4)bursts.push({start,end,gain:1,chorus:false});
  }
  let previous=0;
  for(const next of [...sections,{start:duration,end:duration}]){
    const gap=next.start-previous,mid=previous+gap/2;
    const taken=bursts.some(x=>x.start<mid+b.burst/2+e.taper&&x.end+e.taper>mid-b.burst/2);
    if(b.enabled&&!taken&&gap>b.minGap&&(next.start===duration||next.start-mid-b.burst/2>=b.clearance))
      bursts.push({start:mid-b.burst/2,end:mid+b.burst/2,gain:b.intensity,chorus:false});
    previous=Math.max(previous,next.end);
  }
  if(e.introShower)bursts.push({start:settled,end:settled+3,gain:.6,chorus:false});
  return bursts;
}
export function burstEnvelope(t:number,b:Burst,c:CompositionConfig){
  const e=c.elements,begin=b.start-(b.chorus?e.lead:0);
  if(t<begin||t>=b.end+e.taper)return 0;
  return Math.min(clamp01((Math.min(t,b.end)-begin)/e.rampIn),clamp01(1-(t-b.end)/e.taper));
}
