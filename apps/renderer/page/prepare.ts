import { prepareArtworkSource } from './source/lib/ambientArtworkSource';
declare const window:any;
window.__prepareInputs = async () => {
  const job=window.__job;
  const img=new Image();img.src='./poster';await img.decode();
  const art=prepareArtworkSource(img);
  const stored={...art,lab:Array.from(art.lab)};
  const uploaded=await fetch('./artwork',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(stored)});
  if(!uploaded.ok)throw Error('Artwork archive failed: '+await uploaded.text());
  const end=job.trimStart+job.start+job.outputSeconds, rate=48000;
  const ctx=new OfflineAudioContext(2,Math.ceil((end+.1)*rate),rate);
  const decoded=await ctx.decodeAudioData(await(await fetch('./audio')).arrayBuffer());
  const source=ctx.createBufferSource();source.buffer=decoded;
  const analyser=ctx.createAnalyser();analyser.fftSize=1024;analyser.minDecibels=-90;analyser.maxDecibels=-8;analyser.smoothingTimeConstant=.06;
  source.connect(analyser);analyser.connect(ctx.destination);source.start();
  const count=Math.ceil(end*job.fps)+1, rows=new Float32Array(count*512);rows.fill(-Infinity,0,512);
  const stops=[];for(let n=1;n<count;n++)stops.push(ctx.suspend(n/job.fps));
  const running=ctx.startRendering();
  for(let n=1;n<count;n++){await stops[n-1];analyser.getFloatFrequencyData(rows.subarray(n*512,(n+1)*512));void ctx.resume();}
  await running;source.disconnect();
  const response=await fetch('./fft',{method:'POST',body:rows});if(!response.ok)throw Error('FFT archive failed: '+await response.text());
  return {sampleRate:rate,fftSize:1024,frames:count,bytes:rows.byteLength,artworkPixels:art.lab.length/4};
};
