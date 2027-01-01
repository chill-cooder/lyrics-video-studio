import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {PRESETS,DEFAULT_COMPOSITION,scheduleBursts} from '../src/lib/composition.ts';
// The painter runs unchanged against a recording canvas.
const noop=()=>{},context=()=>new Proxy({},{get:(o,k)=>k in o?o[k]:/Gradient/.test(String(k))?()=>({addColorStop:noop}):noop,set:(o,k,v)=>{o[k]=v;return true;}});
globalThis.document={createElement:()=>({getContext:context})};
const source=stripTypeScriptTypes(readFileSync(new URL('../src/lib/compositionParticles.ts',import.meta.url),'utf8'))
 .replace("'./composition'",JSON.stringify(new URL('../src/lib/composition.ts',import.meta.url).href));
const {prepareParticles}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
const make=preset=>{
 const config=structuredClone(DEFAULT_COMPOSITION);config.elements.preset=preset;
 const scene={songId:'song',config,art:{accents:['#c03020','#e0b060'],suggestion:'embers'},sections:[]};
 const paint=prepareParticles(scene,scheduleBursts([{start:10,end:40}],90,3,config));
 return t=>{const calls=[];let at=[0,0];const g={globalAlpha:1,save:noop,restore(){at=[0,0];},translate(x,y){at=[x,y];},rotate:noop,scale:noop,beginPath:noop,moveTo:noop,lineTo:noop,stroke:noop,
  createLinearGradient:()=>({addColorStop:noop}),drawImage(_i,x,y,w,h){calls.push([at[0]+x+w/2,at[1]+y+h/2,w,this.globalAlpha]);}};return {count:paint(g,t),calls};};
};
const visible=PRESETS.filter(p=>p!=='none');
test('every particle type draws in a chorus, within the limit, and stops outside it',()=>{
 for(const preset of visible){const at=make(preset),mid=at(25);
  assert.ok(mid.count>0&&mid.count<=151,preset+' '+mid.count);assert.equal(at(5).count,0,preset);assert.equal(at(70).count,0,preset);
  for(const c of mid.calls)assert.ok(c.every(Number.isFinite)&&c[3]>0&&c[3]<=1,preset+' '+c);}
 assert.equal(make('none')(25).count,0);
});
test('particles depend only on song time, so seeking matches playback',()=>{
 for(const preset of visible){const times=[11,18.4,25,33.3,41],a=make(preset),b=make(preset);
  const forward=times.map(t=>a(t));assert.deepEqual([...times].reverse().map(t=>b(t)).reverse(),forward,preset);}
});
test('export accepts every particle type',()=>{
 const policy=readFileSync(new URL('../src/lib/cloudExportPolicy.ts',import.meta.url),'utf8');
 for(const preset of PRESETS)assert.ok(policy.includes(`'${preset}'`),preset);
});
