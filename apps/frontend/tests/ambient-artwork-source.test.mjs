import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
const code=stripTypeScriptTypes(readFileSync(new URL('../src/lib/ambientArtworkSource.ts',import.meta.url),'utf8'));
const {prepareArtworkPixels,artworkTargetLightness,artworkHueMapping}=await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
const pixels=(size,color)=>Uint8ClampedArray.from(Array.from({length:size*size},()=>[...color,255]).flat());

test('equal-area dominant blue and green survive stronger tiny red accents',()=>{
  for(const color of [[55,85,150],[55,135,70]]) {
    const input=pixels(32,color),reference=prepareArtworkPixels(input,32);
    for(let i=0;i<32*32*.03;i++)input.set([255,0,0,255],i*4);
    const measured=prepareArtworkPixels(input,32);
    const angle=Math.atan2(Math.sin(measured.huePrior-reference.huePrior),Math.cos(measured.huePrior-reference.huePrior));
    assert.ok(Math.abs(angle)<.08,'tiny saturated red details must not win the area vote');
  }
});

test('a black artwork stays black and neutral without invented colors',()=>{
  const source=prepareArtworkPixels(pixels(16,[0,0,0]),16);
  for(let i=0;i<source.lab.length;i+=4)assert.deepEqual([...source.lab.slice(i,i+3)],[0,0,0]);
  assert.equal(source.priorStrength,0);
});

test('uniform pale and vivid cool/green artwork keeps its hue family',()=>{
 for(const rgb of [[80,85,95],[100,110,105],[55,85,150],[55,135,70],[12,18,40]]) {
  const source=prepareArtworkPixels(pixels(16,rgb),16);
  const [prior,center,spread]=artworkHueMapping(source);
  const angle=Math.atan2(source.lab[2],source.lab[1]);
  const mapped=center+spread*Math.atan2(Math.sin(angle-prior),Math.cos(angle-prior));
  const error=Math.abs(Math.atan2(Math.sin(mapped-angle),Math.cos(mapped-angle)));
  assert.ok(error<15*Math.PI/180,'source normalization must not turn pale blue or green into a warm hue');
 }
});

test('tone rule generalizes to neutral, dim, bright and saturated synthetic covers',()=>{
  assert.equal(artworkTargetLightness(0,0),0);
  for(const L of [.02,.1,.3,.6,.9,1]) {
    let previous=.36;
    for(const C of [0,.02,.05,.1,.2,.3]) {
      const target=artworkTargetLightness(L,C);
      assert.ok(Number.isFinite(target)&&target>=0&&target<=.36);
      assert.ok(target<=previous+1e-12,'more chromatic energy cannot brighten the field');
      previous=target;
    }
  }
  for(const rgb of [[12,18,40],[190,210,255],[30,110,50],[240,240,240]]) {
    const source=prepareArtworkPixels(pixels(16,rgb),16);
    assert.ok(source.targetLightness>0&&source.targetLightness<=.36);
  }
});

test('broad source filter reduces small-detail contrast without shifting uniform artwork',()=>{
  const input=pixels(32,[90,65,30]);
  const uniform=prepareArtworkPixels(input,32),first=uniform.lab.slice(0,3);
  for(let i=0;i<uniform.lab.length;i+=4)for(let c=0;c<3;c++)assert.ok(Math.abs(uniform.lab[i+c]-first[c])<1e-6);
  input.set([255,255,255,255],(16*32+16)*4);
  const filtered=prepareArtworkPixels(input,32);
  assert.ok(filtered.lab[(16*32+16)*4]-first[0] < .25*(1-first[0]),'a one-pixel white detail loses at least 75% of its lightness contrast');
});
