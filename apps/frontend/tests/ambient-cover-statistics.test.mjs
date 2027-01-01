import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const moduleUrl = code => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
const sourceUrl = moduleUrl(stripTypeScriptTypes(readFileSync(new URL('../src/lib/ambientArtworkSource.ts', import.meta.url), 'utf8')));
const source = await import(sourceUrl);
const code = stripTypeScriptTypes(readFileSync(new URL('../src/lib/ambientCoverStatistics.ts', import.meta.url), 'utf8'))
  .replace("'./ambientArtworkSource'", JSON.stringify(sourceUrl));
const { measureCanonicalField, resolveCoverStatisticsColor, halfFloatValue, predictCoverChroma } = await import(moduleUrl(code));
const pixels = color => Uint8ClampedArray.from(Array.from({ length: 16 * 16 }, () => color).flat());

test('plain source keeps exact black, transparent pixels and neutrals neutral', () => {
  for (const rgba of [[0,0,0,255],[255,0,0,0],[90,90,90,255]]) {
    const prepared = source.prepareCoverStatisticsPixels(pixels(rgba), 16);
    for (let i = 0; i < prepared.lab.length; i += 4) {
      assert.equal(prepared.lab[i+1], 0); assert.equal(prepared.lab[i+2], 0);
      if (rgba[0] === 0 || rgba[3] === 0) assert.equal(prepared.lab[i], 0);
    }
  }
});

test('native equal-area statistics use interpolated L25 and unweighted mean chroma', () => {
  const input = Uint8ClampedArray.from([0,0,0,255,255,255,255,255,255,0,0,255,0,0,255,255]);
  const labs = [[0,0,0],[1,1,1],[1,0,0],[0,0,1]].map(c => source.artworkLab(...c));
  const sorted = labs.map(l => l[0]).sort((a,b) => a-b);
  const measured = source.measureCoverStatistics(input);
  assert.ok(Math.abs(measured.lightness25 - (sorted[0]*.25+sorted[1]*.75)) < 1e-12);
  assert.ok(Math.abs(measured.meanChroma - labs.reduce((sum,l) => sum+Math.hypot(l[1],l[2]),0)/4) < 1e-12);
  assert.ok(Math.abs(measured.meanLightness - labs.reduce((sum,l) => sum+l[0],0)/4) < 1e-12);
});

test('std amplification is capped at three, and uniform/black fields acquire no variation', () => {
  const cover = {lightness25:.5,meanLightness:.6,meanChroma:.05,chroma90:.1,maxLightness:.8};
  assert.equal(resolveCoverStatisticsColor(cover,{meanLightness:.5,stdLightness:.00001,chroma90:.02}).lightnessGain,3);
  assert.equal(resolveCoverStatisticsColor(cover,{meanLightness:.5,stdLightness:0,chroma90:.02}).lightnessGain,0);
  const black = resolveCoverStatisticsColor({lightness25:0,meanLightness:0,meanChroma:0,chroma90:0,maxLightness:0},{meanLightness:0,stdLightness:0,chroma90:0});
  assert.deepEqual(black,{targetLightness:0,lightnessGain:0,chromaGain:0});
  const neutral = resolveCoverStatisticsColor({...cover,meanChroma:0},{meanLightness:.5,stdLightness:.02,chroma90:.02});
  assert.equal(neutral.chromaGain,0);
});

test('selected chroma model obeys neutral and vivid domain limits', () => {
  const cover = {lightness25:.5,meanLightness:.6,meanChroma:0,chroma90:.2,maxLightness:.8};
  assert.equal(predictCoverChroma(cover),0);
  for (const meanChroma of [.0001,.005,.00999]) assert.ok(predictCoverChroma({...cover,meanChroma}) <= .015);
  assert.ok(predictCoverChroma({...cover,meanChroma:.2}) <= .167);
});

test('canonical statistics are measured in Lab before display quantization', () => {
  const uniform = Float32Array.from(Array.from({length:16},()=>[.5,.5,.5]).flat());
  const measured=measureCanonicalField(uniform);
  assert.ok(measured.stdLightness<2e-8);
  assert.ok(Math.abs(measured.meanLightness-source.artworkLab(.5,.5,.5)[0])<1e-12);
  assert.equal(halfFloatValue(0),0);assert.equal(halfFloatValue(0x3c00),1);
  assert.equal(halfFloatValue(0x8000),-0);assert.equal(halfFloatValue(0x0001),2**-24);
});
