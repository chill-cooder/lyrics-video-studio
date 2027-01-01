"use client";
import { useEffect, useRef, useState } from 'react';
import { downloadBlob, renderAmbientExportFrame } from '../lib/ambientProofExport';
import type { AppleAmbientFrameParams } from '../lib/appleAmbient';
import { beginPreviewGpuRun, cancelPreviewGpuRun, completePreviewGpuRunDraw, finishPreviewGpuRun, markPreviewPhase, preparePreviewGpuRunDraw, previewGpuRunSnapshot, previewPerfSnapshot, setPreviewPerfEnabled } from '../lib/previewPerf';
import PreviewPerfOverlay from './PreviewPerfOverlay';
import { createAppleAmbientRenderer } from '../lib/appleAmbient';

type Proof = {canvas:HTMLCanvasElement;sourceUrl:string;params:AppleAmbientFrameParams;palette:string[];gpu:string;render:(t:number,p:Partial<AppleAmbientFrameParams>,readGeometry?:boolean)=>unknown;internalReaction:()=>Record<string,unknown>;pollGpuTimers?:()=>{sourceId:number;timerSupported:boolean;pendingSubmissionIds:number[]}|undefined};
type Tracks = {sample:(t:number)=>Partial<AppleAmbientFrameParams>;kickHits:{time:number;strength:number}[]};
function live() {
  const w=window as unknown as {__ambientProof?:Proof;__beatTracks?:Tracks};
  if(!w.__ambientProof) throw new Error('Renderer is not ready');
  return {proof:w.__ambientProof,tracks:w.__beatTracks};
}
const yieldUI=()=>new Promise<void>(resolve=>setTimeout(resolve,0));
const compressed=async(b:Blob)=>new Response(b.stream().pipeThrough(new CompressionStream('gzip'))).blob();
const canvasBlob=(c:HTMLCanvasElement)=>new Promise<Blob>((resolve,reject)=>c.toBlob(b=>b?resolve(b):reject(Error('PNG failed')),'image/png'));
function proofBuildTag() {
  const scriptAssets=Array.from(document.scripts,script=>script.src).filter(src=>src.includes('/_next/')).map(src=>new URL(src).pathname).sort();
  const assetText=scriptAssets.join('\n');let hash=2166136261;
  for(let i=0;i<assetText.length;i++)hash=Math.imul(hash^assetText.charCodeAt(i),16777619)>>>0;
  return {method:'FNV1a32 of served Next script asset paths',hash:hash.toString(16).padStart(8,'0'),scriptAssets};
}

export default function AmbientProofPanel() {
  const [time,setTime]=useState(0),[part,setPart]=useState('A'),[label,setLabel]=useState('part0');
  const [info,setInfo]=useState('Waiting for production renderer'),[status,setStatus]=useState(''),[ready,setReady]=useState(false);
  const capture=useRef<{on:Blob;off?:Blob;meta:Record<string,unknown>}|null>(null);
  const [perfVisible,setPerfVisible] = useState(false);
  useEffect(()=>{const id=setInterval(()=>{try{const {proof,tracks}=live();setInfo(JSON.stringify({palette:proof.palette,gpu:proof.gpu,kicks:tracks?.kickHits.length??0,params:proof.params},null,2));}catch{}},1000);return()=>clearInterval(id);},[]);
  const draw=(t:number,beats:boolean,off=false,readGeometry=true)=>{
    const {proof,tracks}=live();
    const sample=beats ? tracks?.sample(t)??{} : {};
    return proof.render(t,{...sample,reaction:1,kickPulseAmount:1,kickPulseByOwner:off||!beats?[0,0,0,0]:sample.kickPulseByOwner??[0,0,0,0]},readGeometry);
  };
  const freeze=()=>{try{draw(time,part!=='A');setStatus(`Exact timeline ${time.toFixed(6)}s`);}catch(e){setStatus(String(e));}};
  const nativeStills=async()=>{
    try {
      const {proof}=live();
      for(const t of [0,10,20]) {draw(t,part!=='A');downloadBlob(await canvasBlob(proof.canvas),`${label}-still-${t}.png`);await yieldUI();}
      draw(time,part!=='A');setStatus('Native 0/10/20s PNGs saved');
    }catch(e){setStatus(String(e));}
  };
  const currentStill=async()=>{
    try { const {proof}=live();draw(time,part!=='A');downloadBlob(await canvasBlob(proof.canvas),`${label}-still-${time}.png`);setStatus(`Native exact ${time}s PNG saved`); }
    catch(e){setStatus(String(e));}
  };
  const appearanceBatch=async()=>{
    try {
      const {proof}=live();
      const frames=[];
      for(const [song,file] of [['farzi','farzi.jfif'],['52bars','52bars-reference-crop.png'],['goat','young-goat.jpg'],['jawani','jawani.jpg']]) {
        const canvas=document.createElement('canvas');
        const renderer=await createAppleAmbientRenderer(canvas,`/dev-posters/${file}`);
        if(!renderer) throw Error('Appearance renderer unavailable');
        try {
          renderer.setSize(1180,820,1);
          for(const t of [0,10,20]) {
            renderer.render({...proof.params,t,driftPhase:t,kickPulseByOwner:[0,0,0,0]});
            frames.push({song,time:t,png:canvas.toDataURL('image/png').split(',')[1]});
            setStatus(`Appearance batch: ${song} ${t}s`);await yieldUI();
          }
        } finally {renderer.dispose();}
      }
      downloadBlob(new Blob([JSON.stringify({params:proof.params,buildTag:proofBuildTag(),nativeSize:{width:1180,height:820},frames})],{type:'application/json'}),`${label}-appearance-batch.json`);
      setStatus('Appearance batch saved: four covers at 0/10/20s, 1180x820');
    } catch(e) {setStatus(String(e));}
  };
  const parity=async()=>{
    try {
      const {proof,tracks}=live(); const rows=[];
      const pixels=(canvas:HTMLCanvasElement)=>{const c=document.createElement('canvas');c.width=canvas.width;c.height=canvas.height;const ctx=c.getContext('2d',{willReadFrequently:true})!;ctx.drawImage(canvas,0,0);return ctx.getImageData(0,0,c.width,c.height).data;};
      const gpuPixels=(canvas:HTMLCanvasElement)=>{
        const gl=canvas.getContext('webgl2')!,data=new Uint8ClampedArray(canvas.width*canvas.height*4);
        gl.readPixels(0,0,canvas.width,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,data);return data;
      };
      const pngPixels=async(blob:Blob)=>{
        const bitmap=await createImageBitmap(blob,{colorSpaceConversion:'none',premultiplyAlpha:'none'});
        const c=document.createElement('canvas');c.width=bitmap.width;c.height=bitmap.height;
        const ctx=c.getContext('2d',{willReadFrequently:true})!;ctx.drawImage(bitmap,0,0);bitmap.close();
        return ctx.getImageData(0,0,c.width,c.height).data;
      };
      const encode=(blob:Blob)=>new Promise<string>(resolve=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.readAsDataURL(blob);});
      const compare=(a:Uint8ClampedArray,b:Uint8ClampedArray)=>{
        let changedChannels=0,maxByteError=0;const firstDifferences=[];
        for(let i=0;i<a.length;i++){const d=Math.abs(a[i]-b[i]);if(d){changedChannels++;if(firstDifferences.length<8)firstDifferences.push({channelIndex:i,preview:a[i],export:b[i]});}maxByteError=Math.max(maxByteError,d);}
        return {changedChannels,maxByteError,equal:changedChannels===0,firstDifferences};
      };
      const rawTextureProof=(canvas:HTMLCanvasElement)=>canvas.dataset.ambientRawTextureProof
        ? JSON.parse(canvas.dataset.ambientRawTextureProof) : null;
      for(const t of [0,10,20]) {
        const sample=part==='A'?{kickPulseByOwner:[0,0,0,0] as [number,number,number,number]}:tracks?.sample(t)??{};
        const previewGeometry=draw(t,part!=='A');const beforeGPU=gpuPixels(proof.canvas),before=pixels(proof.canvas),previewPNG=await canvasBlob(proof.canvas);
        const exportParams={...proof.params,...sample};
        const exported=await renderAmbientExportFrame(proof.sourceUrl,proof.canvas.width,proof.canvas.height,exportParams,t*60,60);
        const afterGPU=gpuPixels(exported),after=pixels(exported),exportPNG=await canvasBlob(exported);
        rows.push({time:t,frameIndex:t*60,previewSize:{width:proof.canvas.width,height:proof.canvas.height},exportSize:{width:exported.width,height:exported.height},...compare(await pngPixels(previewPNG),await pngPixels(exportPNG)),gpuFramebuffer:compare(beforeGPU,afterGPU),rawCanvasCopy:compare(before,after),previewPNG:await encode(previewPNG),exportPNG:await encode(exportPNG),previewSourceHash:proof.canvas.dataset.ambientSourceHash,exportSourceHash:exported.dataset.ambientSourceHash,
          previewRawTextureProof:rawTextureProof(proof.canvas),exportRawTextureProof:rawTextureProof(exported),
          sample,previewParams:{...proof.params,...sample,t,driftPhase:t,reaction:1,kickPulseAmount:1},
          exportParams:{...exportParams,t,driftPhase:t},previewGeometry});
      }
      downloadBlob(new Blob([JSON.stringify({rows,part,sourceUrl:proof.sourceUrl,buildTag:proofBuildTag(),gpu:proof.gpu,scope:'Independent background-frame export renderer; native preview/export PNGs decoded through identical paths and compared byte for byte; raw WebGL-to-2D copies retained separately; zero export lead; exact preview sampling; no full video exporter'},null,2)],{type:'application/json'}),`${label}-export-parity.json`);
      draw(time,part!=='A');setStatus(`Export parity: ${rows.every(r=>r.equal)?'PASS':'FAIL'}`);
    }catch(e){setStatus(String(e));}
  };
  const frameCost=async()=>{
    try {
      setPerfVisible(true);await yieldUI();setPreviewPerfEnabled(true);
      const {proof,tracks}=live();const cpu:number[]=[],cpuDraws:{drawIndex:number;time:number;ms:number}[]=[];
      if(part!=='A'&&!tracks)throw Error('Real song analysis is required for beat-on frame cost');
      const timerState=proof.pollGpuTimers?.();
      if(!timerState)throw Error('Production renderer GPU timer polling is unavailable');
      const nativeSize={width:proof.canvas.width,height:proof.canvas.height,devicePixelRatio:window.devicePixelRatio};
      const buildTag=proofBuildTag();
      for(let i=0;i<660;i++) {
        await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
        const t=(i+1)/60;
        if(i===60)beginPreviewGpuRun(timerState.sourceId,600);
        if(i>=60)preparePreviewGpuRunDraw(i-60,t);
        // Geometry readback is required for reaction proofs, but it can stall
        // submission on the GPU and is absent from the production preview.
        const start=performance.now();draw(t,part!=='A',false,false);
        const elapsed=performance.now()-start;markPreviewPhase('ambient render',start);
        if(i>=60){completePreviewGpuRunDraw();cpu.push(elapsed);cpuDraws.push({drawIndex:i-60,time:t,ms:elapsed});}
        if(i%60===0)setStatus(`Frame cost ${i}/660`);
      }
      const overlaySnapshot=previewPerfSnapshot();
      const drainStartedAt=performance.now();let drainFrames=0,remaining=proof.pollGpuTimers!()!;
      // Poll existing asynchronous query objects only. No extra render, pixel
      // readback, gl.finish(), or unbounded wait can fill a missing timer slot.
      while(drainFrames<30){
        const run=previewGpuRunSnapshot();
        if(run.coverage.complete||!remaining.pendingSubmissionIds.some(id=>run.coverage.missingSubmissionIds.includes(id)))break;
        await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));drainFrames++;
        remaining=proof.pollGpuTimers!()!;
      }
      const gpuRun=finishPreviewGpuRun();
      const drain={maxAnimationFrames:30,animationFrames:drainFrames,elapsedMs:performance.now()-drainStartedAt,pendingSubmissionIds:remaining.pendingSubmissionIds};
      cpu.sort((a,b)=>a-b);
      downloadBlob(new Blob([JSON.stringify({cpu:{samples:cpu.length,medianMs:cpu[Math.floor(cpu.length*.5)],p95Ms:cpu[Math.floor(cpu.length*.95)],meanMs:cpu.reduce((a,b)=>a+b,0)/cpu.length},gpu:gpuRun.gpu,gpuRun,cpuDraws,drain,overlaySnapshot,overlaySnapshotAfterDrain:previewPerfSnapshot(),part,nativeSize,nativeSizeAfter:{width:proof.canvas.width,height:proof.canvas.height},buildTag,sourceUrl:proof.sourceUrl,sourceHash:proof.canvas.dataset.ambientSourceHash,params:proof.params,device:proof.gpu,method:'660 production draws paced by requestAnimationFrame; first 60 warmup draws excluded from both CPU and GPU; every remaining GPU sample matched by renderer and submission ID to the same 600 CPU draws; bounded asynchronous query polling with no extra production draws or GPU finish; rolling ten-second overlay retained separately'},null,2)],{type:'application/json'}),`${label}-frame-cost.json`);
      draw(time,part!=='A');setStatus(`Frame cost saved; matched GPU coverage ${gpuRun.coverage.matchedSamples}/600 (${gpuRun.coverage.complete?'complete':'INVALID'})`);
    }catch(e){cancelPreviewGpuRun();setStatus(String(e));}
  };
  const internalReaction=()=>{
    try {
      const {proof}=live();
      const result:Record<string,unknown>={...proof.internalReaction(),gpu:proof.gpu,buildTag:proofBuildTag(),posterColorSource:'Actual uploaded artwork texture',params:proof.params};
      downloadBlob(new Blob([JSON.stringify(result,null,2)],{type:'application/json'}),`${label}-internal-reaction.json`);
      setStatus(`Internal reaction GPU proof saved: ${JSON.stringify(result.checks)}`);
    }catch(e){setStatus(String(e));}
  };
  const contact=async()=>{
    try {
      const {proof}=live(); const c=document.createElement('canvas'); c.width=1440;c.height=477;
      const ctx=c.getContext('2d')!;ctx.fillStyle='#181818';ctx.fillRect(0,0,c.width,c.height);
      for(let i=0;i<18;i++){const t=i*2;draw(t,part==='C');const x=(i%6)*240,y=Math.floor(i/6)*159;ctx.drawImage(proof.canvas,x,y,240,135);ctx.fillStyle='white';ctx.fillText(`${t}s`,x+8,y+151);await yieldUI();}
      downloadBlob(await canvasBlob(c),`${label}-contact-sheet.png`);draw(time,part!=='A');setStatus('18 exact frames saved, every 2 seconds from 0 to 34');
    }catch(e){setStatus(String(e));}
  };
  const captureFrames=async()=>{
    setReady(false);capture.current=null;
    try {
      const {proof,tracks}=live();
      if(part!=='A'&&!tracks) throw Error('Real song analysis is required');
      let hits:Tracks['kickHits']=[];
      if(part==='B') {
        // Isolate the return portion from a second real kick in the window.
        const isolated=tracks!.kickHits.filter((h,i,all)=>h.time>.3&&h.strength>=.8&&(!all[i+1]||all[i+1].time-h.time>.55)&&(!all[i-1]||h.time-all[i-1].time>.25));
        for(const h of isolated) {if(!hits.length||h.time-hits[hits.length-1].time>.8)hits.push(h);if(hits.length===8)break;}
        if(hits.length!==8)throw Error('Need eight real kick hits');
      }
      const width=part==='B'?320:240,height=part==='B'?180:135;
      const times=part==='B'?hits.flatMap(h=>Array.from({length:44},(_,i)=>h.time+(i-13)/60)):Array.from({length:1021},(_,i)=>i/30);
      const c=document.createElement('canvas');c.width=width;c.height=height;const ctx=c.getContext('2d',{willReadFrequently:true})!;
      const on=new Uint8Array(times.length*width*height*3),off=part==='B'?new Uint8Array(on.length):undefined;
      const take=(data:Uint8Array,i:number)=>{ctx.drawImage(proof.canvas,0,0,width,height);const p=ctx.getImageData(0,0,width,height).data;for(let k=0;k<width*height;k++)for(let ch=0;ch<3;ch++)data[(i*width*height+k)*3+ch]=p[k*4+ch];};
      const geometry:unknown[]=[];
      for(let i=0;i<times.length;i++) {
        const onGeometry=draw(times[i],part!=='A');take(on,i);
        if(off){const restGeometry=draw(times[i],true,true);take(off,i);if(i%44===16)geometry.push({kick:hits[Math.floor(i/44)],time:times[i],ageMs:50,envelope:tracks!.sample(times[i]).kickPulseByOwner,peak:onGeometry,rest:restGeometry,method:'Same timeline time; gl.getUniform of actual uploaded uMass geometry'});}
        if(i%20===0){setStatus(`Exact captures ${i}/${times.length}; no real-time pacing`);await yieldUI();}
      }
      const meta={part,label,width,height,nativeWidth:proof.canvas.width,nativeHeight:proof.canvas.height,times,fps:part==='B'?60:30,kickHits:hits,geometry,params:proof.params,palette:proof.palette,gpu:proof.gpu,buildTag:proofBuildTag(),paired:!!off,method:'Built-in browser, production renderer, exact timeline times, full background only; no frame pacing'};
      capture.current={on:new Blob([on]),off:off?new Blob([off]):undefined,meta};setReady(true);setStatus(`Captured ${times.length} exact frames`);draw(time,part!=='A');
    }catch(e){setStatus(String(e));}
  };
  const reactionSheet=async()=>{
    try {
      const {proof}=live();const hits=(capture.current?.meta.kickHits??[]) as Tracks['kickHits'];if(hits.length<4)throw Error('Capture Part B first');
      const offsets=[-.1,0,2/60,4/60,6/60,.2,.4];const tile=document.createElement('canvas');tile.width=240;tile.height=135;const tctx=tile.getContext('2d',{willReadFrequently:true})!;
      const sheet=document.createElement('canvas');sheet.width=1680;sheet.height=680;const sctx=sheet.getContext('2d')!;sctx.fillStyle='#181818';sctx.fillRect(0,0,sheet.width,sheet.height);
      for(let k=0;k<4;k++) {
        draw(hits[k].time-1/60,true);tctx.drawImage(proof.canvas,0,0,240,135);const base=tctx.getImageData(0,0,240,135).data.slice();
        for(let j=0;j<7;j++){draw(hits[k].time+offsets[j],true);tctx.drawImage(proof.canvas,0,0,240,135);const d=tctx.getImageData(0,0,240,135);for(let i=0;i<d.data.length;i+=4)for(let ch=0;ch<3;ch++)d.data[i+ch]=128+8*(d.data[i+ch]-base[i+ch]);tctx.putImageData(d,0,0);sctx.drawImage(tile,j*240,k*170);sctx.fillStyle='white';sctx.fillText(`kick ${hits[k].time.toFixed(3)} | ${(offsets[j]*1000).toFixed(0)}ms`,j*240+5,k*170+154);await yieldUI();}
      }
      downloadBlob(await canvasBlob(sheet),`${label}-reaction-difference-x8.png`);draw(time,true);setStatus('Four real kicks saved; signed differences centered at grey, ×8');
    }catch(e){setStatus(String(e));}
  };
  return <>{perfVisible&&<PreviewPerfOverlay />}<aside className="absolute left-3 top-3 z-30 max-h-[95vh] w-96 overflow-auto rounded-xl bg-black/75 p-3 text-xs text-white">
    <p>Production ambient proof · exact timeline</p>
    <label>Capture label <input aria-label="Capture label" className="m-1 w-24 bg-gray-700 p-1" value={label} onChange={e=>setLabel(e.target.value)}/></label>
    <label>Part <select aria-label="Proof part" className="m-1 bg-gray-700" value={part} onChange={e=>setPart(e.target.value)}><option>A</option><option>B</option><option>C</option></select></label>
    <label>Exact time (seconds) <input aria-label="Exact time (seconds)" type="number" step="0.0166666667" className="m-1 w-24 bg-gray-700 p-1" value={time} onChange={e=>setTime(Number(e.target.value))}/></label>
    <div className="flex flex-wrap gap-2 py-2">{[['Freeze at exact time',freeze],['Save flow contact sheet',contact],['Capture deterministic pixels',captureFrames],['Save four-kick difference sheet',reactionSheet],['Save internal reaction shader proof',internalReaction]].map(([name,fn])=><button className="rounded bg-gray-700 p-2" key={String(name)} onClick={fn as ()=>void}>{String(name)}</button>)}</div>
    {ready&&<div className="flex flex-wrap gap-2"> <button onClick={async()=>downloadBlob(await compressed(capture.current!.on),`${label}-${part}.rgb.gz`)}>Download captured pixels</button>{capture.current?.off&&<button onClick={async()=>downloadBlob(await compressed(capture.current!.off!),`${label}-${part}-off.rgb.gz`)}>Download reaction-off pixels</button>}<button onClick={()=>downloadBlob(new Blob([JSON.stringify(capture.current!.meta)],{type:'application/json'}),`${label}-${part}-metadata.json`)}>Download measurement metadata</button></div>}
    <p role="status">{status}</p><pre className="mt-2 whitespace-pre-wrap break-all">{info}</pre>
    <div className="flex flex-wrap gap-2"><button onClick={nativeStills}>Save native 0/10/20 stills</button><button onClick={currentStill}>Save native at exact time</button><button onClick={appearanceBatch}>Save appearance batch</button><button onClick={parity}>Check export parity</button><button onClick={frameCost}>Measure frame cost</button></div>
  </aside></>;
}
