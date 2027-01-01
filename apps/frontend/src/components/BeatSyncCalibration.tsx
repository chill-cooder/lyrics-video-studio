"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import AmbientBackground from "./AmbientBackground";
import { DEFAULT_AMBIENT_SETTINGS } from "../lib/ambientSettings";
import { audioOutputClockInfo, readPreviewCalibration, savePreviewCalibration } from "../lib/audioOutputClock";
import { buildAmbientBeatTracks } from "../lib/ambientBeatTracks";
import { getOrCreateVisualizerAudioEngine, resumeVisualizerAudio } from "../lib/visualizerAudio";
import { DEFAULT_EXPORT_SETTINGS } from "../lib/exportTiming";
const palette = ["#30184f","#743754","#17455d"];
const emptyBand = { hits: [], pulse_envelope: { fps: 200, values: [] }, ambient_envelope: { fps: 200, values: [] } };
const hits = Array.from({ length: 20 }, (_, i) => ({ time: 1 + i * .5, strength: 1 }));
const analysis = { duration_seconds: 12, bpm: 120, bands: { kick: { ...emptyBand, hits }, mid: emptyBand, snare: emptyBand, hats: emptyBand } };
/** Audible bass click -> existing media-element/analyser/output graph ->
 * existing shared ambient render tick. Calibration applies to preview only. */
export default function BeatSyncCalibration() {
  const audio = useRef<HTMLAudioElement>(null);
  const [offset, setOffset] = useState(0);
  const [poster, setPoster] = useState(1);
  const [difference, setDifference] = useState(false);
  const [status, setStatus] = useState("Press Play to measure twenty kicks.");
  const [fps, setFps] = useState<30 | 60>(DEFAULT_EXPORT_SETTINGS.fps);
  const [exportLead, setExportLead] = useState(0);
  useEffect(() => {
    setOffset(readPreviewCalibration());
    const tracks = buildAmbientBeatTracks(analysis)!;
    const global = window as unknown as Record<string, unknown>;
    global.__beatTracks = { sample: tracks.sample, kickHits: hits, duration: 12 };
    global.__audioClockDiagnostics = () => audio.current ? audioOutputClockInfo(audio.current) : null;
    const sr = 48000, samples = new Int16Array(sr * 12);
    for (const hit of hits) for (let i = 0; i < sr * .2; i++) {
      const age = i / sr;
      // Known exact start, with a short ramp to avoid a digital discontinuity.
      samples[Math.round(hit.time * sr) + i] = Math.round(24000 * Math.sin(2*Math.PI*65*age) * Math.exp(-age/.04) * Math.min(1,age/.002));
    }
    const wav = new ArrayBuffer(44 + samples.byteLength), view = new DataView(wav);
    const word = (at: number, value: string) => [...value].forEach((c,i)=>view.setUint8(at+i,c.charCodeAt(0)));
    word(0,"RIFF");view.setUint32(4,wav.byteLength-8,true);word(8,"WAVEfmt ");view.setUint32(16,16,true);
    view.setUint16(20,1,true);view.setUint16(22,1,true);view.setUint32(24,sr,true);view.setUint32(28,sr*2,true);
    view.setUint16(32,2,true);view.setUint16(34,16,true);word(36,"data");view.setUint32(40,samples.byteLength,true);
    for(let i=0;i<samples.length;i++) view.setInt16(44+i*2,samples[i],true);
    const url=URL.createObjectURL(new Blob([wav],{type:"audio/wav"}));audio.current!.src=url;
    const timer=setInterval(()=>{
      const probe=global.__beatLatency;
      if(probe)setStatus(JSON.stringify(probe,null,2));
    },250);
    return ()=>{clearInterval(timer);URL.revokeObjectURL(url);delete global.__beatTracks;delete global.__audioClockDiagnostics;};
  },[]);
  const settings = useMemo(() => ({...DEFAULT_AMBIENT_SETTINGS,debugBeatDiagnostics:true,debugReactionDifference:difference}), [difference]);
  const play=()=>{
    if(!audio.current)return;
    const engine=getOrCreateVisualizerAudioEngine(audio.current);
    resumeVisualizerAudio(engine);
    audio.current.currentTime=0;void audio.current.play();
  };
  return <main style={{height:"100vh",color:"white",background:"#171320",position:"relative",overflow:"hidden"}}>
    <AmbientBackground colors={palette} sourceUrl={`/dev-posters/poster${poster}.jpg`} audioRef={audio} beatAnalysis={analysis} fillParent settings={settings} />
    <section style={{position:"absolute",inset:"20px 20px auto auto",zIndex:10,width:"min(420px, calc(100% - 40px))",padding:20,background:"#14131be8",borderRadius:16,maxHeight:"90vh",overflow:"auto"}}>
      <h1 style={{fontSize:22}}>Beat sync calibration</h1>
      <p style={{margin:"12px 0"}}>Match the bass click and color pulse. Positive offset brings the pulse earlier. Saved offset affects preview only.</p>
      <button onClick={play} style={{padding:10,border:"1px solid #aaa",borderRadius:6}}>Play twenty clicks</button>
      <audio ref={audio} controls style={{width:"100%",margin:"12px 0"}} onPlay={()=>resumeVisualizerAudio(getOrCreateVisualizerAudioEngine(audio.current!))} />
      <label>Preview calibration: {offset.toFixed(0)} ms<input aria-label="Preview calibration" type="range" min={-250} max={250} step={1} value={offset} onChange={e=>setOffset(savePreviewCalibration(Number(e.target.value)))} style={{width:"100%"}} /></label>
      <button onClick={()=>setOffset(savePreviewCalibration(0))}>Reset measured default</button>
      <label style={{display:"block",margin:"12px 0"}}>Poster <select value={poster} onChange={e=>setPoster(Number(e.target.value))} style={{color:"black"}}>{[1,2,3].map(i=><option key={i} value={i}>{i}</option>)}</select></label>
      <label><input type="checkbox" checked={difference} onChange={e=>setDifference(e.target.checked)} /> Show reaction difference ×8</label>
      <details style={{marginTop:12}}><summary>Independent export timing</summary><p>Export sampling contract: frameIndex / fps + exportLeadFrames / fps. Preview offset and audio latency are excluded. The full video exporter is not implemented in this app.</p><label>FPS <select aria-label="Export FPS" value={fps} onChange={e=>setFps(Number(e.target.value) as 30|60)} style={{color:"black"}}><option>60</option><option>30</option></select></label><label style={{display:"block"}}>Export lead (frames)<input aria-label="Export lead frames" type="number" min={-10} max={10} step={1} value={exportLead} onChange={e=>setExportLead(Number(e.target.value))} style={{color:"black",width:60}} /></label></details>
      <pre style={{whiteSpace:"pre-wrap",fontSize:12,marginTop:12}}>{status}</pre>
    </section>
  </main>;
}
