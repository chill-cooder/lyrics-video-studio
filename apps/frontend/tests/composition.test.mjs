import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire,stripTypeScriptTypes} from 'node:module';
import {readFileSync} from 'node:fs';
import {livingState,findSparks,encodeDepth,readDepth,fallbackDepth,DEPTH_SIZE} from '../src/lib/compositionLiving.ts';
import {analyzePixels,suggestPreset,detectSections,projectSections,scheduleBursts,burstEnvelope,DEFAULT_COMPOSITION as config,randomStream} from '../src/lib/composition.ts';
import {cloudSnapshot,validateComposition} from '../src/lib/cloudExportPolicy.ts';
const require=createRequire(import.meta.url);
const combined=['wordTiming','ttml','lyrics'].map(name=>stripTypeScriptTypes(readFileSync(new URL('../src/lib/'+name+'.ts',import.meta.url),'utf8')).replace(/^import .*;\r?\n/gm,'')).join('\n');
const {parseLRC,createLyricLines,loadLyricsFile}=await import('data:text/javascript;base64,'+Buffer.from(combined).toString('base64'));

test('standalone, timestamped and inline chorus markers preserve authored words and end times',()=>{
  const rows=parseLRC('[chorus]\n[00:03]<00:03>One <00:04>two<00:05>\n[00:05.5][/chorus]\n[00:06]Verse\n[00:10][chorus] Again\n\n[00:12]Outside');
  assert.deepEqual(rows.map(r=>r.text),['One two','Verse','Again','Outside']);
  assert.deepEqual(rows[0].words.map(w=>[w.start,w.end]),[[3,4],[4,5]]);
  assert.deepEqual(detectSections(rows,[],14),[{start:3,end:5.5,source:'tag'},{start:10,end:12,source:'tag'}]);
  assert.deepEqual(createLyricLines('[chorus]\nFirst\n\nLast').map(r=>[r.text,r.chorusGroup]),[['First',1],['Last',undefined]]);
  assert.deepEqual(loadLyricsFile('c.json',JSON.stringify(rows)),rows);
});
test('repeat detection respects Unicode, punctuation, separate occurrences and trim',()=>{
  const rows=['Écho!','Come home','middle','écho','COME HOME.','end'].map((text,i)=>({id:String(i),text,timestamp:i*3}));
  const sections=detectSections(rows,Array(10).fill(.9),18);
  assert.deepEqual(sections,[{start:0,end:6,source:'repeat'},{start:9,end:15,source:'repeat'}]);
  assert.deepEqual(projectSections(sections,4,8).map(r=>[r.start,r.end]),[[0,2],[5,8]]);
});
test('repeated blocks outrank a lone ad-lib and long instrumentals end a section',()=>{
  const line=(text,timestamp)=>({id:text+timestamp,text,timestamp});
  const song=[line('Oh',1),line('Verse a',4),line('Hook one',10),line('Hook two',13),line('Oh',20),line('Verse b',24),line('Hook one',30),line('Hook two',33)];
  assert.deepEqual(detectSections(song,[],90),[{start:10,end:20,source:'repeat'},{start:30,end:41,source:'repeat'}]);
  const apart=[line('Hook one',10),line('Hook two',13),line('Hook one',60),line('Hook two',63)];
  assert.deepEqual(detectSections(apart,[],90).map(s=>[s.start,s.end]),[[10,21],[60,71]]);
  // A single repeated line still counts when the song repeats nothing longer.
  assert.equal(detectSections([line('Hook',3),line('a',6),line('Hook',9),line('b',12)],[],20).length,2);
});
test('audio fallback uses the upper quartile and at least eight complete seconds',()=>{
  const samples=Array.from({length:80},(_,i)=>i>=12&&i<20||i>=42&&i<49?.9:.1);
  assert.deepEqual(detectSections([],samples,80),[{start:12,end:20,source:'energy'}]);
  assert.deepEqual(detectSections([],Array(100).fill(0),100),[]);
});
test('long silent spans schedule one midpoint burst, verse intervals have zero intensity',()=>{
  const rows=[{start:12,end:19,source:'edit'},{start:84,end:97,source:'edit'}];
  const bursts=scheduleBursts(rows,110,4,config),[first,last,backup]=bursts;
  assert.equal(last.gain,1.4);assert.deepEqual([backup.start,backup.end,backup.gain],[46.5,56.5,.6]);
  for(const [t,expected] of [[10,0],[11,0],[12.25,.5],[14,1],[20.5,.5],[23,0]])assert.equal(burstEnvelope(t,first,config),expected);
  assert.equal(scheduleBursts([],50,4,config).length,0);
  assert.equal(scheduleBursts([],60,4,config).length,1);
  const a=randomStream('same'),b=randomStream('same');for(let i=0;i<100;i++)assert.equal(a(),b());
});
test('all three independent cover files select the intended presets',async()=>{
  const sharp=require('sharp');
  for(const [name,want] of [['palace','gold_dust'],['print','grain_specks'],['ember','embers']]){
    const file=new URL('../../../docs/composition-verification/fixtures/'+name+'.png',import.meta.url);
    const pixels=await sharp(readFileSync(file)).resize(128,128).ensureAlpha().raw().toBuffer();
    const first=analyzePixels(pixels,128,128);
    assert.equal(first.suggestion,want);assert.deepEqual(analyzePixels(pixels,128,128),first);
    assert.ok(first.accents.length<=3&&first.brightSpots.length<=24);
  }
  assert.equal(suggestPreset(.6,.8,320,0),'petals');assert.equal(suggestPreset(.3,.8,220,0),'stars');assert.equal(suggestPreset(.6,.8,220,0),'snow');
  assert.equal(analyzePixels(new Uint8Array(4*128*128),128,128).suggestion,'bokeh');
});
test('server preserves per-song choices and rejects configurations that cannot advance',()=>{
  const scene={config:structuredClone(config),songId:'fixed',title:'A title',artist:'Singer',sections:[],art:analyzePixels(Uint8Array.from([220,48,40,255]),1,1)};
  scene.config.elements.preset='rain';assert.equal(validateComposition(scene).config.elements.preset,'rain');
  const p=JSON.parse(readFileSync(new URL('../../../docs/composition-verification/runs/profile-before/project.json',import.meta.url),'utf8'));
  assert.equal(cloudSnapshot({...p,composition:scene}).composition.config.elements.preset,'rain');
  scene.config.streak.intervalMin=0;assert.throws(()=>validateComposition(scene));
});

test('the artwork spring starts and ends at rest with one small overshoot',async()=>{
  const code=stripTypeScriptTypes(readFileSync(new URL('../src/lib/compositionPaint.ts',import.meta.url),'utf8'),{mode:'transform'}).replace(/^import .*;\r?\n/gm,'');
  const {springMove}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
  const {move,spring}=config.layout,at=t=>springMove(t,move,spring),path=Array.from({length:Math.round(move*60)+1},(_,i)=>at(i/60));
  assert.equal(at(-1),0);assert.equal(at(0),0);assert.equal(at(move),1);assert.equal(at(99),1);
  assert.ok(path[1]<.02,'starts gently');
  const peak=Math.max(...path);assert.ok(peak>1.003&&peak<1.03,'a soft arrival, not a bounce: '+peak);
  for(let i=1;i<path.length;i++)assert.ok(Math.abs(path[i]-path[i-1])<.09,'no jump at frame '+i);
  assert.ok(Math.abs(path.at(-2)-1)<.001,'no visible snap when it settles');
});

const livingScene=(sparks=[],change={})=>{
  const value={...structuredClone(config),style:'living'};Object.assign(value.living,change);
  return {config:value,songId:'loop',title:'Title',artist:'Singer',sections:[],art:{...analyzePixels(Uint8Array.from([220,48,40,255]),1,1),sparks}};
};
const grid=Array.from({length:30},(_,i)=>[(i%6+.5)/6,(Math.floor(i/6)+.5)/5,.5]);
test('living artwork leaves the intro at rest and closes its loop',()=>{
  const scene=livingScene(),loop=scene.config.living.loop,start=livingState(scene,0);
  assert.ok(start.offset.every(v=>Math.abs(v)<1e-12));assert.equal(start.zoom,0);assert.equal(start.effect,0);
  const a=livingState(scene,loop),b=livingState(scene,loop*2);
  for(const key of ['offset','wander','flow'])a[key].forEach((v,i)=>assert.ok(Math.abs(v-b[key][i])<1e-6,key));
  assert.ok(Math.hypot(...a.offset)<1e-9,'returns to the original picture');
  assert.ok(Math.abs(livingState(scene,loop/2).offset[1])>1.9*scene.config.living.depth,'moves clearly in between');
  let largest=0;for(let i=1;i<=loop*60;i++){const p=livingState(scene,(i-1)/60).offset,q=livingState(scene,i/60).offset;largest=Math.max(largest,Math.hypot(q[0]-p[0],q[1]-p[1]));}
  assert.ok(largest<.0004,'no visible step between frames: '+largest);
});
test('living motion depends only on time and song, and stops when motion is zero',()=>{
  const times=[.3,4,9.7,31.2,120],scene=livingScene(grid),first=times.map(t=>livingState(scene,t));
  assert.deepEqual([...times].reverse().map(t=>livingState(scene,t)).reverse(),first);
  assert.notDeepEqual(livingState({...scene,songId:'other'},9.7).sparks,first[2].sparks);
  const still=livingState(livingScene(grid,{motion:0}),9.7);
  assert.equal(Math.hypot(...still.offset)+Math.abs(still.zoom)+still.effect+still.sparks.length,0);
});
test('sparkles are capped, fade at both ends of their life and need several highlights',()=>{
  const scene=livingScene(grid);let previous=livingState(scene,10).sparks,lit=0;
  for(let i=1;i<1800;i++){
    const next=livingState(scene,10+i/60).sparks;assert.ok(next.length<=32);
    for(let k=0;k<next.length;k+=4){
      assert.ok(Math.abs(next[k+3]-previous[k+3])<.12,'brightness changes smoothly');lit+=next[k+3]>.3;
      if(next[k]!==previous[k]||next[k+1]!==previous[k+1])assert.ok(next[k+3]<.01&&previous[k+3]<.01,'moves only while dark');
    }
    previous=next;
  }
  assert.ok(lit>0);assert.equal(livingState(livingScene(grid.slice(0,5)),12).sparks.length,0);
});
test('highlight detection accepts points and ignores lines and flat light',()=>{
  const n=96,data=new Uint8Array(n*n*4).fill(20),set=(x,y)=>data.fill(255,4*(y*n+x),4*(y*n+x)+3);
  for(let x=10;x<86;x++)set(x,60);
  assert.equal(findSparks(data,n,n).filter(p=>p[0]>.2&&p[0]<.8).length,0);
  set(30,20);set(70,30);assert.equal(findSparks(data,n,n).filter(p=>p[1]<.5).length,2);
  assert.equal(findSparks(new Uint8Array(n*n*4).fill(250),n,n).length,0);
  const grain=new Uint8Array(n*n*4).fill(20);for(let y=8;y<88;y+=6)for(let x=8;x<88;x+=6)grain.fill(255,4*(y*n+x),4*(y*n+x)+3);
  assert.equal(findSparks(grain,n,n).length,0);
});
test('depth survives the frozen project and malformed living data is rejected',()=>{
  const map=fallbackDepth(),text=encodeDepth(map);assert.deepEqual(readDepth(text),map);assert.equal(readDepth().length,DEPTH_SIZE**2);
  const accept=change=>{const s=livingScene(grid);change(s);return validateComposition(s);};
  assert.equal(accept(s=>{s.art.depth=text;}).art.depth,text);
  assert.equal(accept(s=>{delete s.config.style;delete s.config.living;}).config.style,undefined);
  for(const bad of [s=>{s.art.depth=text.slice(4);},s=>{s.art.depth='!'.repeat(text.length);},s=>{s.config.style='video';},s=>{delete s.config.living;},
    s=>{s.config.living.loop=0;},s=>{s.config.living.motion=NaN;},s=>{s.config.living.haze='1';},s=>{s.art.sparks=[[.5,.5,9]];},s=>{s.art.sparks=Array(49).fill([.5,.5,.5]);}])
    assert.throws(()=>accept(bad));
});
test('depth output is normalised and keeps nearer areas brighter',async()=>{
  const code=stripTypeScriptTypes(readFileSync(new URL('../src/lib/artworkDepth.ts',import.meta.url),'utf8'),{mode:'transform'}).replace(/^import .*;\r?\n/gm,'const DEPTH_SIZE=256;\n');
  const {depthBytes}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
  const values=Float32Array.from({length:37*37},(_,i)=>3+(i%37>18?5:0)),map=depthBytes(values,37,37);
  assert.equal(map.length,DEPTH_SIZE**2);assert.equal(map[128*256+10],0);assert.equal(map[128*256+245],255);
  // Ground below, a thin figure standing on it, and an isolated letter stroke in the sky.
  const scene=new Float32Array(256*256),box=(x0,x1,y0,y1)=>{for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++)scene[y*256+x]=1;};
  box(0,256,170,256);box(60,68,150,170);box(180,188,60,100);const layered=depthBytes(scene,256,256);
  assert.ok(layered[155*256+64]>230,'the figure moves with its ground');assert.equal(layered[80*256+184],0,'lettering stays rigid');
  assert.equal(new Set(depthBytes(new Float32Array(37*37),37,37)).size,1);
  assert.throws(()=>depthBytes(new Float32Array(37*37).fill(NaN),37,37));
});
