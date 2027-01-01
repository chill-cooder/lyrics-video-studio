import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
const source=stripTypeScriptTypes(readFileSync(new URL('../src/lib/sharedPreviewScheduler.ts',import.meta.url),'utf8')).replace(/^import .*$/m,'const markPreviewFrame=()=>{};');
let copy=0;const load=()=>import('data:text/javascript;base64,'+Buffer.from(source+'\n//'+copy++).toString('base64'));
const run=async(fps,seconds=4)=>{
 const {claimHeavyPaint}=await load(),count={background:0,artwork:0};
 for(let i=0;i<fps*seconds;i++){const now=1000+i*1000/fps,b=claimHeavyPaint('background',now),a=claimHeavyPaint('artwork',now);
  assert.ok(!(a&&b),`${fps} Hz painted both in one frame`);count.background+=b;count.artwork+=a;}
 return {background:count.background/seconds,artwork:count.artwork/seconds};
};
test('heavy layers never share a frame and both keep a smooth rate',async()=>{
 for(const fps of [60,75,120,144]){const rate=await run(fps);for(const v of Object.values(rate))assert.ok(v>=28&&v<=39,`${fps} Hz: ${JSON.stringify(rate)}`);}
});
test('neither layer starves when frames are slow',async()=>{
 for(const fps of [20,30,40]){const rate=await run(fps);assert.ok(Math.abs(rate.background-rate.artwork)<=.5&&rate.artwork>=fps/2-1,`${fps} Hz: ${JSON.stringify(rate)}`);}
});
test('a layer alone is not held back by one that stopped asking',async()=>{
 const {claimHeavyPaint}=await load();claimHeavyPaint('artwork',0);let n=0;
 for(let i=0;i<150;i++)n+=claimHeavyPaint('background',1000+i*1000/75);
 assert.ok(n>=70);
});
test('the easy pace slows the background and artwork but keeps both moving',async()=>{
 const {claimHeavyPaint,setEasyPreviewPace}=await load();setEasyPreviewPace(true);
 const count={background:0,artwork:0};
 for(let i=0;i<600;i++){const now=1000+i*1000/60;if(claimHeavyPaint('background',now))count.background++;if(claimHeavyPaint('artwork',now))count.artwork++;}
 assert.ok(count.background>=150&&count.background<=250,String(count.background));
 assert.ok(count.artwork>=90&&count.artwork<=160,String(count.artwork));
});
