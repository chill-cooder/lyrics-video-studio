'use client';
import {useState} from 'react';
import {PRESETS,TITLE_SCALE,type Section} from '../lib/composition';
import {Button} from './ui/button';
import {Select} from './ui/select';
import {Slider} from './ui/slider';
import {Switch} from './ui/switch';
import {MAX_MOTION,type useComposition,type SongOptions} from '../hooks/useComposition';
const particleName=(p:string)=>p==='grain_specks'?'Dust':p==='none'?'None':(p[0]!.toUpperCase()+p.slice(1)).replace('_',' ');
type Model=ReturnType<typeof useComposition>;
const toggles: [keyof SongOptions,string][]=[['artworkSide','Artwork on the right'],['titleUnderArtwork','Title under artwork'],['pushIn','Slow push-in'],['particles','Timed particles'],['backup','Burst in long gaps'],['introShower','Intro shower'],['emphasis','Chorus emphasis']];
const styleToggles:Record<SongOptions['style'],[keyof SongOptions,string][]>={living:[['haze','Drifting haze'],['glow','Light glow'],['sparkle','Sparkles']],card:[['streak','Light streak'],['foil','Foil sheen']]};
function Sections({rows,save,duration,reset}:{rows:Section[];save:(r:Section[])=>void;duration:number;reset:()=>void}){
  const [draft,setDraft]=useState(()=>rows.map(s=>({start:String(+s.start.toFixed(3)),end:String(+s.end.toFixed(3)),source:s.source})));
  const [error,setError]=useState('');
  function apply(){
    const times=draft.map(r=>({start:Number(r.start),end:Number(r.end),source:'edit' as const})).sort((a,b)=>a.start-b.start);
    if(draft.some(r=>!r.start.trim()||!r.end.trim())||times.some((s,i)=>!Number.isFinite(s.start+s.end)||s.start<0||s.end<=s.start||s.end>duration||(i>0&&s.start<times[i-1].end))){setError('Use non-overlapping times within the song, with end after start.');return;}
    save(times);setError('');
  }
  return <fieldset className="mt-4"><legend>Chorus sections · seconds</legend>
    {!draft.length&&<p className="text-faint">No chorus sections</p>}
    {draft.map((r,i)=><div key={i} className="my-2 flex flex-wrap items-center gap-2">
      {(['start','end'] as const).map(k=><label key={k}>{k} <input className="glass-field w-20 px-2 py-1" aria-label={'Section '+(i+1)+' '+k} type="number" min="0" step=".001" value={r[k]} onChange={e=>setDraft(draft.map((v,j)=>i===j?{...v,[k]:e.target.value}:v))}/></label>)}
      <small>{r.source}</small><Button variant="ghost" size="sm" onClick={()=>setDraft(draft.filter((_,j)=>i!==j))}>Remove</Button></div>)}
    <div className="mt-3 flex flex-wrap gap-2"><Button variant="secondary" size="sm" onClick={()=>setDraft([...draft,{start:'',end:'',source:'edit'}])}>Add section</Button><Button variant="secondary" size="sm" onClick={apply}>Save times</Button><Button variant="ghost" size="sm" onClick={reset}>Use detected times</Button></div>
    {error&&<p role="alert">{error}</p>}</fieldset>;
}
export default function CompositionControls({model:m,duration,identity}:{model:Model;duration:number;identity:string}){
  const [revision,setRevision]=useState(0);
  return <section className="border-b border-white/10 px-5 py-5 text-sm text-fg">
    <label className="flex items-center justify-between gap-3 text-base font-semibold">Show the artwork beside the lyrics<Switch checked={m.options.enabled} onCheckedChange={on=>m.update({enabled:on})} aria-label="Show the artwork beside the lyrics"/></label>
    {m.options.enabled&&<div className="mt-3"><div className="grid gap-3 sm:grid-cols-2">
      {(['title','artist'] as const).map(k=><label key={k}>{k==='title'?'Song title':'Artist'}<input className="glass-field mt-1 block w-full px-3 py-2" maxLength={512} value={m.options[k]} placeholder={k==='title'?m.title:''} onChange={e=>m.update({[k]:e.target.value})}/></label>)}</div>
      <div className="mt-4 grid gap-x-5 gap-y-3 sm:grid-cols-2">{([['titleScale','Song name size'],['artistScale','Artist name size']] as const).map(([k,label])=><div key={k}>
        <span className="mb-1 flex justify-between gap-3"><span>{label}</span><span className="font-mono text-xs tabular-nums text-soft">{Math.round(m.options[k]*100)}%</span></span>
        <Slider aria-label={label} min={TITLE_SCALE.min} max={TITLE_SCALE.max} step={.05} value={m.options[k]} disabled={!m.options.titleUnderArtwork||!m.options.artworkSide} onValueChange={value=>m.update({[k]:value})}/></div>)}</div>
      <div className="mt-3 space-y-3">
        <div className="flex items-center justify-between gap-3">Artwork style <Select aria-label="Artwork style" value={m.options.style} onValueChange={value=>m.update({style:value as SongOptions['style']})} options={[{value:'living',label:'Living · blended and moving'},{value:'card',label:'Card · framed and still'}]}/></div>
        {m.options.style==='living'&&<div className="flex items-center gap-3">Motion <Slider aria-label="Motion" className="flex-1" min={0} max={MAX_MOTION} step={.05} value={m.options.motion} getValueText={v=>v?Math.round(v*100)+'%':'Still'} onValueChange={value=>m.update({motion:value})}/><span className="w-10 tabular-nums text-faint">{m.options.motion?Math.round(m.options.motion*100)+'%':'Still'}</span></div>}
      </div>
      {m.depthError&&<p className="mt-2" role="status">{m.depthError} <button type="button" className="underline" onClick={m.retryDepth}>Retry</button></p>}
      <div className="mt-3 flex items-center justify-between gap-3">Particle preset <Select aria-label="Particle preset" value={m.options.preset} onValueChange={value=>m.update({preset:value as SongOptions['preset']})} options={[{value:'auto',label:'Auto'+(m.suggestion?' · '+particleName(m.suggestion):'')},...PRESETS.map(p=>({value:p as string,label:particleName(p)}))]}/></div>
      <details className="mt-3"><summary>Effects and timing</summary><div className="my-3 space-y-3">{[...toggles,...styleToggles[m.options.style]].map(([k,label])=><label key={k} className="flex items-center justify-between gap-3">{label}<Switch checked={Boolean(m.options[k])} onCheckedChange={on=>m.update({[k]:on})} aria-label={label}/></label>)}</div></details>
      <Sections key={identity+JSON.stringify(m.sections)+revision} rows={m.sections} duration={duration} save={m.editSections} reset={()=>{m.update({sections:null});setRevision(v=>v+1);}}/>
      {m.pending&&<p role="status">{m.pending}</p>}</div>}</section>;
}
