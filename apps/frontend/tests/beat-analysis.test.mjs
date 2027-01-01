import './ts-modules.mjs';
import test, {mock} from 'node:test';
import assert from 'node:assert/strict';

const {analyzeBeats,createFft,pickPeaks,SAMPLE_RATE}=await import('../src/lib/beatAnalysis.ts');

test('the FFT matches a direct transform at the sizes the analysis uses',()=>{
  for(const size of [8,372,743,1024]){
    const source=Float64Array.from({length:size},(_,i)=>Math.sin(i*.37)+Math.cos(i*i*.011)),re=source.slice(),im=new Float64Array(size);
    createFft(size)(re,im);
    for(const k of [0,1,3,size>>1,size-1]){
      let r=0,m=0;
      for(let i=0;i<size;i++){r+=source[i]*Math.cos(2*Math.PI*k*i/size);m-=source[i]*Math.sin(2*Math.PI*k*i/size);}
      assert.ok(Math.abs(re[k]-r)<1e-7&&Math.abs(im[k]-m)<1e-7,`size ${size}, bin ${k}`);
    }
  }
});

test('peaks must be local maxima above their surroundings, with a minimum gap',()=>{
  const settings={preMax:2,postMax:2,preAvg:3,postAvg:3,delta:.2,wait:3};
  assert.deepEqual(pickPeaks(Float32Array.of(0,0,1,0,.9,0,0,0,.8,0,0,.1,0),settings),[2,8]);
  assert.deepEqual(pickPeaks(new Float32Array(20),settings),[]);
});

test('kicks are found where they were placed, across a window boundary, at the right tempo',()=>{
  const seconds=34,samples=new Float32Array(seconds*SAMPLE_RATE),beats=[];
  for(let t=1;t<seconds-1;t+=.5){
    beats.push(t);
    const start=Math.round(t*SAMPLE_RATE);
    for(let i=0;i<.3*SAMPLE_RATE;i++){const age=i/SAMPLE_RATE;samples[start+i]+=.3*Math.sin(2*Math.PI*65*age)*Math.exp(-age/.065)*Math.min(1,age/.003);}
  }
  const progress=[],result=analyzeBeats(samples,value=>progress.push(value)),{hits}=result.bands.kick;
  assert.equal(result.duration_seconds,seconds);assert.equal(hits.length,beats.length);
  hits.forEach((hit,i)=>assert.ok(Math.abs(hit.time-beats[i])<=.015&&hit.strength>0&&hit.strength<=1,`kick ${i} at ${hit.time}`));
  // Tempo moves in whole frames, so 117.45 is the step nearest to 120.
  assert.ok(Math.abs(result.bpm-120)<3,`tempo ${result.bpm}`);
  assert.equal(progress.at(-1),1);assert.equal(progress.length,2);
  for(const band of Object.values(result.bands))for(const envelope of [band.pulse_envelope,band.ambient_envelope])
    assert.ok(envelope.values.length>=Math.floor(seconds*envelope.fps)-2&&envelope.values.every(v=>v>=0&&v<=1));
});

test('silence and a steady high tone contain no kicks, and empty audio is refused',()=>{
  const tone=Float32Array.from({length:4*SAMPLE_RATE},(_,i)=>.5*Math.sin(2*Math.PI*2500*i/SAMPLE_RATE));
  for(const samples of [new Float32Array(2*SAMPLE_RATE),tone]){
    const result=analyzeBeats(samples);
    assert.equal(result.bands.kick.hits.length,0);assert.ok(Number.isFinite(result.bpm));
  }
  assert.throws(()=>analyzeBeats(new Float32Array(0)),/no sound/);
});

// The importer runs for real; only the browser's decoder and worker are replaced.
let respond,decoded;
globalThis.OfflineAudioContext=class{async decodeAudioData(){if(decoded instanceof Error)throw decoded;return decoded;}};
globalThis.Worker=class{
  constructor(){workers.push(this);}
  postMessage(samples){queueMicrotask(()=>respond?.(this,samples));}
  terminate(){this.ended=true;}
};
const workers=[],audio=(duration=1)=>({duration,length:2,numberOfChannels:2,getChannelData:c=>c?Float32Array.of(0,1):Float32Array.of(1,0)});
const importer=await import('../src/lib/audioImport.ts');
const analysis={duration_seconds:8,bpm:125.123,bands:{kick:{hits:[{time:.123456,strength:.7654321}]}}};
const song=(text,name='song.wav')=>new File([text],name);

test('a song is analyzed on this device without any network request, then reused under a new name',async()=>{
  const network=mock.method(globalThis,'fetch',()=>{throw Error('no network expected');});
  let heard;decoded=audio();respond=(worker,samples)=>{heard=[...samples];worker.onmessage({data:{fraction:.5}});assert.equal(importer.getAnalysisProgress().percent,50);worker.onmessage({data:{analysis}});};
  workers.length=0;
  const first=await importer.analyzeAudioFile(song('same bytes')),second=await importer.analyzeAudioFile(song('same bytes','renamed.mp3'));
  assert.deepEqual(first.analysis,analysis);assert.deepEqual(second.analysis,analysis);assert.equal(second.cached,true);
  assert.deepEqual(heard,[.5,.5]);assert.equal(workers.length,1);assert.equal(workers[0].ended,true);assert.equal(network.mock.callCount(),0);
  network.mock.restore();
});

test('only one song is analyzed at a time, and cancelling stops the worker',async()=>{
  let started;const running=new Promise(resolve=>{started=resolve;});
  decoded=audio();respond=()=>started();workers.length=0;
  const first=importer.analyzeAudioFile(song('first'));await running;
  await assert.rejects(importer.analyzeAudioFile(song('second')),{message:importer.AUDIO_ANALYSIS_IN_PROGRESS_MESSAGE});
  importer.cancelAudioAnalysis();await assert.rejects(first,/cancelled/);
  assert.equal(workers[0].ended,true);assert.equal(importer.isAudioAnalysisInProgress(),false);
});

test('unreadable, overlong, unsupported and failed songs explain themselves and release the importer',async()=>{
  decoded=Error('bad');await assert.rejects(importer.analyzeAudioFile(song('broken')),/Could not read this audio/);
  decoded=audio(1801);await assert.rejects(importer.analyzeAudioFile(song('long')),/30 minutes/);
  await assert.rejects(importer.analyzeAudioFile(song('text','notes.txt')),/MP3, WAV, M4A, or OGG/);
  decoded=audio();respond=worker=>worker.onmessage({data:{error:'Analysis broke.'}});
  await assert.rejects(importer.analyzeAudioFile(song('worker')),/Analysis broke/);
  assert.equal(importer.isAudioAnalysisInProgress(),false);
});
