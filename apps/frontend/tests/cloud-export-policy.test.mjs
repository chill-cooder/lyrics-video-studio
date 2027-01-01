import test from 'node:test';
import assert from 'node:assert/strict';
import {CLOUD_PRESETS,cloudSnapshot,parseCloudProgress,cleanExportFilename} from '../src/lib/cloudExportPolicy.ts';
import {uploadCloudAsset} from '../src/lib/cloudAssetUpload.ts';
import {exportVideo,exportSizeLimitMB} from '../src/lib/exportVideo.ts';
const fixture=()=>({version:1,name:'ਪੰਜਾਬ test',preset:'1080p',fps:30,depth:8,quality:'high',seconds:10,start:12.5,duration:109,audioDuration:109,trimStart:0,orientation:'landscape',posterColors:['#123456'],analysis:{duration_seconds:109,bands:{kick:{hits:[{time:15.36,strength:1}]}}},lines:[{text:'Hello',timestamp:13}],ambientSettings:{renderer:'apple'},imageClips:[]});
test('all twelve export settings retain exact dimensions, frame rate and bit depth',()=>{
  for(const [preset,size] of Object.entries({'1080p':[1920,1080],'2k':[2560,1440],'4k':[3840,2160]}))for(const fps of [30,60])for(const depth of [8,10]){
    const p=cloudSnapshot({...fixture(),preset,fps,depth});assert.deepEqual([p.width,p.height,p.fps,p.depth,p.frames],[...size,fps,depth,10*fps]);
  }
});
test('every size starts at 60 fps, so choosing 4K never lowers the frame rate',()=>{
  for(const preset of Object.values(CLOUD_PRESETS))assert.equal(preset.defaultFps,60);
});
test('Max uses the highest bitrate each HEVC level allows',()=>{
  const max=(preset,fps)=>exportVideo({preset,fps,depth:10,quality:'max'});
  assert.deepEqual([max('2k',60).level,max('2k',60).tier,max('2k',60).maxKbps],['5.0','high',100000]);
  assert.deepEqual([max('4k',60).level,max('4k',60).tier,max('4k',60).maxKbps],['5.1','high',160000]);
  for(const preset of ['1080p','2k','4k'])for(const fps of [30,60]){
    const [standard,high,top]=['standard','high','max'].map(quality=>exportVideo({preset,fps,depth:8,quality}));
    assert.ok(standard.maxKbps<high.maxKbps&&high.maxKbps<top.maxKbps);assert.ok(top.targetKbps<top.maxKbps);assert.equal(standard.tier,'main');
  }
  assert.equal(exportSizeLimitMB({preset:'4k',fps:60,depth:10,quality:'max'},60),1202);
  assert.throws(()=>exportVideo({preset:'8k',fps:60,depth:10,quality:'max'}));
});
test('snapshots reject unsupported pictures, invalid analyses and prototype settings',()=>{
  for(const extra of [{preset:'toString'},{orientation:'portrait'},{analysis:null},{fps:24},{depth:12},{quality:'fake'},{start:110},{seconds:-1},{hiddenLayers:{audio:true}},{imageClips:[{}]}])assert.throws(()=>cloudSnapshot({...fixture(),...extra}));
  const src=fixture(),out=cloudSnapshot(src);src.analysis.bands.kick.hits[0].time=2;assert.equal(out.analysis.bands.kick.hits[0].time,15.36);assert.equal(out.filename,'ਪੰਜਾਬ test-1080p-30fps-hevc.mp4');
});
test('non-ASCII download names cannot inject headers or paths',()=>{
  const filename=cleanExportFilename('../ਪੰਜਾਬ\r\n.mp4','fallback.mp4');assert.equal(filename.includes('/'),false);assert.equal(/[\r\n]/.test(filename),false);assert.match(filename,/ਪੰਜਾਬ/);assert.equal(cleanExportFilename('hello','fallback.mp4'),'hello.mp4');
});
test('progress is nonce-bound, ignores unrelated output and handles coalesced SSE lines',()=>{
  const a={event:'lyric-export-progress',nonce:'ours',completed:4,frames:300,stage:'rendering',fps:2,eta:148};
  const b={...a,completed:5};
  const sse='data: '+JSON.stringify({data:JSON.stringify(a)+'\n'+JSON.stringify(b)+'\n'})+'\n\n';
  assert.equal(parseCloudProgress(sse,'ours').completed,5);assert.equal(parseCloudProgress(sse,'different'),null);
  assert.equal(parseCloudProgress(JSON.stringify({...a,completed:301}),'ours'),null);
});
test('private asset uploads stream in bounded six-MiB chunks and verify every offset',async()=>{
  const original=globalThis.fetch,requests=[];let offset=0,sourceChunks=0;
  const bytes=14*1024*1024;
  globalThis.fetch=async(url,init={})=>{
    if(String(url)==='blob:test')return new Response(new ReadableStream({pull(c){if(sourceChunks++<14)c.enqueue(new Uint8Array(1024*1024));else c.close();}}),{headers:{'Content-Length':String(bytes),'Content-Type':'audio/mp4'}});
    requests.push({url:String(url),method:init.method,bytes:init.body?.byteLength||0});
    if(init.method==='POST'){assert.equal(new URL(url).pathname,'/storage/v1/upload/resumable/sign');return new Response(null,{status:201,headers:{Location:'https://test.supabase.co/storage/v1/upload/resumable/sign/session'}});}
    assert.equal(Number(init.headers['Upload-Offset']),offset);offset+=init.body.byteLength;
    return new Response(null,{status:204,headers:{'Upload-Offset':String(offset)}});
  };
  try{
    const values=[];await uploadCloudAsset('blob:test',{signedUrl:'https://test.supabase.co/storage/v1/object/upload/sign/bucket/audio?token=limited',path:'id/audio',token:'scoped',maximumBytes:50*1024*1024},new AbortController().signal,p=>values.push(p));
    assert.equal(offset,bytes);assert.deepEqual(requests.filter(x=>x.method==='PATCH').map(x=>x.bytes),[6*1024*1024,6*1024*1024,2*1024*1024]);assert.equal(values.at(-1),100);
  }finally{globalThis.fetch=original;}
});
test('oversized assets never create a private upload',async()=>{
  const original=globalThis.fetch;let requests=0;
  globalThis.fetch=async()=>{requests++;return new Response(new Uint8Array([1]),{headers:{'Content-Length':'999'}});};
  try{await assert.rejects(uploadCloudAsset('blob:test',{maximumBytes:1},new AbortController().signal,()=>{}),/exceeds/);assert.equal(requests,1);}finally{globalThis.fetch=original;}
});
