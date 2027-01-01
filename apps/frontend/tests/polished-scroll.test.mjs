import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
const load = async name => import('data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(readFileSync(new URL(`../src/lib/${name}.ts`,import.meta.url),'utf8'))).toString('base64'));
const {createPolishedRowSpring,advancePolishedRowSpring,retargetPolishedRowSpring,POLISHED_SCROLL} = await load('polishedLyricMotion');
const {lyricOmega,evaluateDisplayedRowSpring,retargetRowSpring} = await load('lyricMotion');
const {normalizeLyricScrollStyle,DEFAULT_LYRIC_SETTINGS} = await load('lyricSettings');
const moving = (omega=lyricOmega(.1),delay=.1,to=-300) => retargetPolishedRowSpring(createPolishedRowSpring(0,0,omega),to,0,delay,omega,to,1);

test('Polished is default; Classic and invalid saved preferences normalize safely',()=>{
 assert.equal(DEFAULT_LYRIC_SETTINGS.scrollStyle,'polished');
 for(const v of [undefined,null,'','bad','polished'])assert.equal(normalizeLyricScrollStyle(v),'polished');
 assert.equal(normalizeLyricScrollStyle('classic'),'classic');
});
test('low-pass spring agrees at 30/60/120fps, including filter resonance and slow frames',()=>{
 for(const omega of [lyricOmega(.1),lyricOmega(),lyricOmega(1),1/.06,1/.06+1e-5]){
  const states=[30,60,120].map(fps=>{const s=moving(omega,0);for(let i=1;i<=fps/2;i++)advancePolishedRowSpring(s,i/fps);return s;});
  const single=moving(omega,0);advancePolishedRowSpring(single,.5);
  for(const s of states){assert.ok(Math.abs(s.y-single.y)<1e-7);assert.ok(Math.abs(s.velocity-single.velocity)<1e-7);}
 }
});
test('soft start reduces first-three-frame acceleration without changing omega; no overshoot',()=>{
 const omega=lyricOmega(.1),s=moving(omega,0),classic=retargetRowSpring({from:0,to:0,t0:0,v0:0,omega},-300,0,omega);
 let last=0,soft=[],old=[];
 for(let f=0;f<=180;f++){
  const p=advancePolishedRowSpring(s,f/60);assert.ok(p.y<=last+1e-8);assert.ok(p.y>=-300);last=p.y;
  if(f<=3){soft.push(p.y);old.push(evaluateDisplayedRowSpring(classic,()=>f/60).y);}
 }
 const acceleration=a=>Math.max(...a.slice(2).map((v,i)=>Math.abs(v-2*a[i+1]+a[i])*3600));
 assert.ok(acceleration(soft)<acceleration(old)*.6);
 assert.equal(s.y,-300);assert.equal(s.velocity,0);assert.equal(s.omega,omega);
});
test('stagger, continuous mid-motion retarget and device-pixel rest are finite and continuous',()=>{
 const s=moving();assert.equal(advancePolishedRowSpring(s,.099).y,0);
 assert.ok(advancePolishedRowSpring(s,.25).y<0);const y=s.y,v=s.velocity;
 retargetPolishedRowSpring(s,-600,.25,.1,s.omega,-600,1.25);
 assert.equal(s.y,y);assert.equal(s.velocity,v);
 for(let f=1;f<=240;f++)advancePolishedRowSpring(s,.25+f/60);
 assert.equal(s.y,-600);assert.equal(s.settled,true);
 const seek=createPolishedRowSpring(-123.5,10,s.omega);
 assert.deepEqual(advancePolishedRowSpring(seek,10),{y:-123.5,velocity:0,settled:true});
});
test('reduced motion moves in 100ms with no spring delay, and a hidden-tab gap remains finite',()=>{
 const s=createPolishedRowSpring(0,0,lyricOmega());
 retargetPolishedRowSpring(s,-300,0,0,s.omega,-300,1,true);
 assert.equal(advancePolishedRowSpring(s,.05).y,-150);
 assert.equal(advancePolishedRowSpring(s,POLISHED_SCROLL.reducedSeconds).y,-300);
 assert.equal(s.settled,true);
 const long=moving(lyricOmega(1));assert.equal(advancePolishedRowSpring(long,3600).y,-300);
});
