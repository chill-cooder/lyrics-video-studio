import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {scheduleBursts,DEFAULT_COMPOSITION as config} from '../src/lib/composition.ts';
const load=async name=>import('data:text/javascript;base64,'+Buffer.from(stripTypeScriptTypes(readFileSync(new URL(`../src/lib/${name}.ts`,import.meta.url),'utf8')).replace(/^import .*$/gm,'')).toString('base64'));
const {findInterludes,withInterludes,interludeFrame,ringHits}=await load('interludes');
const line=(text,timestamp,end)=>({id:text+timestamp,text,timestamp,...(end?{words:[{text,start:timestamp,end}]}:{})});
test('only real instrumental gaps are marked, before and between vocals',()=>{
 const lines=[line('One',12,13),line('Two',15,16),line('Three',30,31),line('Four',35,36)];
 assert.deepEqual(findInterludes(lines),[{start:0,end:12},{start:16.6,end:30}]);
 assert.deepEqual(findInterludes([line('One',2,3),line('Two',7,8)]),[],'a breath is not an instrumental');
 assert.deepEqual(findInterludes([]),[]);
 assert.deepEqual(findInterludes([{id:'x',text:'Untimed',timestamp:null}]),[]);
 // Overlapping vocals: the longer held line decides when the singing stops.
 assert.deepEqual(findInterludes([line('Held',1,9),line('Ad-lib',3,4),line('Next',20,21)]),[{start:9.6,end:20}]);
});
test('rows are added in order, note placeholders are replaced and nothing sung is lost',()=>{
 const lines=[line('One',2,3),line('\u266b',5),line('Two',20,21)],rows=withInterludes(lines);
 assert.deepEqual(rows.map(r=>r.interlude?'gap':r.text),['One','gap','Two']);
 const close=[line('One',2,3),line('Two',5,6)];assert.equal(withInterludes(close),close,'unchanged songs keep their own array');
});
test('the effect fades in, fills as the vocals approach and is gone when they start',()=>{
 const gap={start:10,end:22};
 assert.equal(interludeFrame(gap,10,0).opacity,0);assert.equal(interludeFrame(gap,16,0).opacity,1);assert.ok(interludeFrame(gap,22,0).opacity<1e-9);
 let previous=[0,0,0];for(let t=10;t<=21.1;t+=.1){const {dots,scale}=interludeFrame(gap,t,.5);dots.forEach((v,i)=>assert.ok(v>=previous[i]-1e-9&&v<=1));assert.ok(scale>.5&&scale<1.6);previous=dots;}
 assert.ok(previous.every(v=>v>.99));
 assert.deepEqual(ringHits([{time:1,strength:1},{time:1.2,strength:1},{time:2,strength:.1},{time:3}]),[1,3]);
});
test('particles pick up in instrumentals without doubling a chorus',()=>{
 const at=gaps=>scheduleBursts([{start:40,end:55}],90,4,config,gaps).filter(b=>!b.chorus);
 assert.deepEqual(at([{start:0,end:12},{start:20,end:30}]).map(b=>[b.start,b.end]),[[4,12],[20,30]]);
 assert.equal(at([{start:38,end:50}]).length,0);
 assert.deepEqual(at([{start:30,end:45},{start:53,end:70}]).map(b=>[b.start,b.end]),[[30,39],[55,70]],'a partly covered gap keeps its free part');
 assert.equal(at([{start:12,end:19},{start:20.5,end:30}]).length,2,'back-to-back instrumentals both get particles');
 // The fallback burst in a long gap gives way to a marked instrumental.
 assert.deepEqual(scheduleBursts([],64,4,config,[{start:12,end:25}]).map(b=>[b.start,b.end]),[[12,25]]);
});
