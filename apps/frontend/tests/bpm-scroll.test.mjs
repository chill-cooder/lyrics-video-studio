import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
const load = async name => import('data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(readFileSync(new URL(`../src/lib/${name}.ts`,import.meta.url),'utf8'))).toString('base64'));
const {lyricOmega,lyricTempoPace,lyricTempoLeadMs} = await load('lyricMotion');
const {createPolishedRowSpring,advancePolishedRowSpring,retargetPolishedRowSpring,POLISHED_SCROLL} = await load('polishedLyricMotion');

// Milliseconds for a 300px move to cover 90%, asserting it never reverses or overshoots.
const travel = bpm => {
 const omega=lyricOmega()*lyricTempoPace(bpm);
 const s=retargetPolishedRowSpring(createPolishedRowSpring(0,0,omega),-300,0,0,omega,-300,1);
 let last=0,ms90=0;
 for(let ms=1;ms<=3000;ms++){
  const {y}=advancePolishedRowSpring(s,ms/1000);
  assert.ok(y<=last+1e-8&&y>=-300,`${bpm} BPM reversed or overshot`);last=y;
  if(!ms90&&y<=-270)ms90=ms;
 }
 assert.equal(last,-300);return ms90;
};

test('missing or invalid BPM keeps the tuned scroll',()=>{
 for(const bpm of [undefined,null,0,-90,NaN,Infinity,'120'])assert.equal(lyricTempoPace(bpm),1);
});
test('pace rises with BPM and stays within calm limits',()=>{
 let last=0;
 for(let bpm=1;bpm<=400;bpm++){const p=lyricTempoPace(bpm);assert.ok(p>=last&&p>=.55&&p<=.95);last=p;}
});
test('a calmer glide starts earlier, so lines do not land late',()=>{
 const lead=bpm=>lyricTempoLeadMs(POLISHED_SCROLL.scrollLeadMs,lyricTempoPace(bpm));
 assert.equal(lead(undefined),POLISHED_SCROLL.scrollLeadMs);
 const normal=travel(undefined)-lead(undefined);
 for(const bpm of [110,125,144,160,180])assert.ok(Math.abs(travel(bpm)-lead(bpm)-normal)<=20,`${bpm} BPM lands ${travel(bpm)-lead(bpm)-normal}ms off`);
 for(let bpm=1;bpm<=400;bpm++)assert.ok(lead(bpm)<=400);
});
test('slow songs glide, fast songs move a bit quicker, all stay calm',()=>{
 const [base,slow,mid,fast]=[undefined,70,144,180].map(travel);
 assert.ok(slow>mid*1.2,`${slow} vs ${mid}`);assert.ok(fast<mid*.95,`${fast} vs ${mid}`);
 assert.ok(fast>base,`${fast} vs base ${base}`);
 console.log({base,slow,mid,fast});
});
test('the speed slider scales the pace, stays in range and never bounces',async()=>{
 const {normalizeLyricScrollSpeed}=await load('lyricSettings');
 for(const bad of [undefined,null,NaN,'1.2'])assert.equal(normalizeLyricScrollSpeed(bad),1);
 assert.equal(normalizeLyricScrollSpeed(9),1.5);assert.equal(normalizeLyricScrollSpeed(0),.5);
 const at=speed=>{const omega=lyricOmega()*lyricTempoPace(144)*normalizeLyricScrollSpeed(speed),s=retargetPolishedRowSpring(createPolishedRowSpring(0,0,omega),-300,0,0,omega,-300,1);
  let last=0,ms90=0;for(let ms=1;ms<=4000;ms++){const {y}=advancePolishedRowSpring(s,ms/1000);assert.ok(y<=last+1e-8&&y>=-300);last=y;if(!ms90&&y<=-270)ms90=ms;}return ms90;};
 assert.ok(at(.5)>at(1)&&at(1)>at(1.5));
});
