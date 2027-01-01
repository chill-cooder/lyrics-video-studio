'use client';

import { useState } from 'react';

const presets=[['1080p',1920,1080],['2K (1440p)',2560,1440],['4K',3840,2160]] as const;
export default function ExportCapabilitiesPage() {
  const [running,setRunning]=useState(false),[report,setReport]=useState<Record<string,unknown>|null>(null);
  const probe=async()=>{
    setRunning(true);
    const results:unknown[]=[];
    const globals=window as unknown as {VideoEncoder?:{isConfigSupported:(c:unknown)=>Promise<{supported:boolean}>};AudioEncoder?:{isConfigSupported:(c:unknown)=>Promise<{supported:boolean}>};showSaveFilePicker?:unknown};
    for(const [name,width,height]of presets)for(const fps of [30,60])for(const depth of [8,10])for(const hardwareAcceleration of ['prefer-hardware','prefer-software','no-preference']){
      const level=width===1920?(fps===30?120:123):width===3840&&fps===60?153:150;
      const config={codec:depth===10?`hvc1.2.4.L${level}.B0`:`hvc1.1.6.L${level}.B0`,width,height,framerate:fps,bitrate:8_000_000,bitrateMode:'variable',latencyMode:'quality',hardwareAcceleration,hevc:{format:'hevc'}};
      try{const value=await globals.VideoEncoder?.isConfigSupported(config);results.push({name,width,height,fps,depth,hardwareAcceleration,supported:value?.supported??false,config});}catch(e){results.push({name,fps,depth,hardwareAcceleration,supported:false,error:String(e)});}
    }
    let audio:unknown;try{audio=await globals.AudioEncoder?.isConfigSupported({codec:'mp4a.40.2',sampleRate:48000,numberOfChannels:2,bitrate:256000})??{supported:false};}catch(e){audio={supported:false,error:String(e)};}
    const canvas=document.createElement('canvas'),gl=canvas.getContext('webgl2');let gpu:unknown=null;
    if(gl){const debug=gl.getExtension('WEBGL_debug_renderer_info');gpu={renderer:gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL??gl.RENDERER),maxTextureSize:gl.getParameter(gl.MAX_TEXTURE_SIZE),maxRenderbufferSize:gl.getParameter(gl.MAX_RENDERBUFFER_SIZE),halfFloat:!!gl.getExtension('EXT_color_buffer_half_float'),float:!!gl.getExtension('EXT_color_buffer_float'),note:'Limits/extensions only. Full-size renderbuffer allocation and speed still require the guarded helper experiment.'};gl.getExtension('WEBGL_lose_context')?.loseContext();}
    setReport({at:new Date().toISOString(),userAgent:navigator.userAgent,video:results,audio,webgl2:gpu,fileSystemAccess:typeof globals.showSaveFilePicker==='function',sharedArrayBuffer:typeof SharedArrayBuffer!=='undefined',crossOriginIsolated,warning:'A supported config does not prove true 10-bit input precision, quality, performance or successful hardware encoding. Native helper capability and memory admission are separate.'});setRunning(false);
  };
  return <main className="mx-auto min-h-screen max-w-5xl bg-slate-950 p-6 text-white"><h1 className="text-2xl font-semibold">Export capability diagnostics</h1><p className="my-3">Probe this browser. Failed and unsupported combinations remain visible. This does not run a video export.</p><button className="rounded bg-emerald-700 px-4 py-2" disabled={running} onClick={()=>void probe()}>{running?'Checking…':'Run capability probe'}</button>{report&&<><button className="ml-3 rounded bg-slate-700 px-4 py-2" onClick={()=>void navigator.clipboard.writeText(JSON.stringify(report,null,2))}>Copy diagnostics</button><pre className="mt-4 overflow-auto whitespace-pre-wrap text-xs">{JSON.stringify(report,null,2)}</pre></>}</main>;
}
