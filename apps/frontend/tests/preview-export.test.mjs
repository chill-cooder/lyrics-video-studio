import assert from 'node:assert/strict';
import test from 'node:test';
import {sampleRange,snapshotPreviewExport} from '../src/lib/previewExport.ts';
import {cloudSnapshot} from '../src/lib/cloudExportPolicy.ts';

const analysis={duration_seconds:109,bpm:120,bands:{kick:{hits:[{time:15.36,strength:1}],pulse_envelope:{fps:60,values:[]},ambient_envelope:{fps:60,values:[]}}},diagnosticField:{doNotDiscard:42}};
const project=()=>({version:1,name:'ਪੰਜਾਬੀ name with spaces',preset:'1080p',fps:30,depth:10,quality:'max',orientation:'landscape',seconds:20,start:12.5,duration:109,audioDuration:109,trimStart:0,posterColors:['#123456'],analysis:structuredClone(analysis),lines:[{id:'1',text:'Test line',timestamp:13.16}],ambientSettings:{renderer:'apple'},lyricSettings:{},visualizerSettings:{enabled:true},imageClips:[]});

test('fractional ranges stay inside the project on a constant clock',()=>{
  assert.deepEqual(sampleRange(12.5,13.01,20,30),{start:12.5,frames:15,seconds:.5});
  assert.throws(()=>sampleRange(13,13.01,20,30),/less than one frame/);
});
test('browser snapshot keeps exact analysis fields and excludes live object URLs',()=>{
  const source={...project(),audioUrl:'blob:audio',posterUrl:'blob:poster',currentTime:12.5,hiddenLayers:{},imageClips:[],name:'Song'};
  const p=snapshotPreviewExport(source,{preset:'1080p',fps:30,depth:10,seconds:30,start:12.5});
  assert.deepEqual(p.analysis,analysis);assert.equal('audioUrl' in p,false);assert.equal('posterUrl' in p,false);
});
test('word timing, Auto mode and independent explicit effect overrides survive the export snapshot',()=>{
  const words=[{text:'Held ',start:1,end:3},{text:'off ',start:3,end:5,effects:{verticalFill:false,sparkle:false}},{text:'on',start:5,end:7,effects:{verticalFill:true,sparkle:true,liftHeightEm:.12}}];
  const source={...project(),audioUrl:'blob:audio',posterUrl:'blob:poster',currentTime:0,hiddenLayers:{},imageClips:[],lyricSettings:{highlightMode:'word',sustainMode:'auto'},lines:[{id:'word-effects',text:'Held off on',timestamp:1,words}]};
  const snapshot=snapshotPreviewExport(source,{preset:'1080p',fps:60,depth:10,seconds:20,start:0});
  assert.deepEqual(snapshot.lines[0].words,words);assert.equal(snapshot.lyricSettings.sustainMode,'auto');assert.equal(snapshot.lyricSettings.highlightMode,'word');
  assert.equal(snapshot.lines[0].words[0].effects,undefined);
  source.lines[0].words[2].effects.sparkle=false;
  assert.equal(snapshot.lines[0].words[2].effects.sparkle,true,'The export is frozen independently of later editor changes');
});
test('intro duration survives the frozen snapshot',()=>{
  for(const introDuration of [2,3,4]){
    const source={...project(),introDuration,audioUrl:'blob:audio',posterUrl:'blob:poster',hiddenLayers:{},imageClips:[]};
    const snapshot=snapshotPreviewExport(source,{preset:'1080p',fps:30,depth:10,seconds:5,start:0});
    source.introDuration=1;assert.equal(cloudSnapshot({...snapshot,quality:'high'}).introDuration,introDuration);
  }
  for(const introDuration of [0,1,5,'3',null])assert.throws(()=>cloudSnapshot({...project(),introDuration}),/intro/);
});
