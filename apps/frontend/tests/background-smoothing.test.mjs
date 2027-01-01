import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const source = readFileSync(new URL('../src/lib/backgroundSmoothing.ts', import.meta.url), 'utf8');
const smoothing = await import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(source)).toString('base64')}`);

test('soft stops fade monotonically to zero with flat ends', () => {
  const stops = smoothing.softStops([120, 80, 20], .08).split(', ');
  assert.equal(stops.length, 13);
  assert.equal(stops[0], 'rgba(120,80,20,0.0800) 0.0%');
  assert.equal(stops.at(-1), 'rgba(120,80,20,0.0000) 100.0%');
  const alpha = stops.map(s => Number(s.match(/,([\d.]+)\)/)[1]));
  assert.ok(alpha.every((a, i) => i === 0 || a <= alpha[i - 1]));
  assert.ok(alpha[0] - alpha[1] < alpha[4] - alpha[5]);
  assert.ok(alpha.at(-2) < .0001);
});

test('vignette reverses the eased fade outside the clear center', () => {
  const stops = smoothing.softVignetteStops(.4, 35).split(', ');
  assert.equal(stops[0], 'rgba(0,0,0,0.0000) 35.0%');
  assert.equal(stops.at(-1), 'rgba(0,0,0,0.4000) 100.0%');
  assert.equal(stops.length, 13);
});

test('grain is cached, opaque grayscale and reproducible across independent renderer processes', async () => {
  const pixels = smoothing.backgroundGrainPixels();
  assert.equal(pixels.length, 256 * 256 * 4);
  assert.equal(pixels, smoothing.backgroundGrainPixels());
  let sum = 0, sumSq = 0;
  const levels = new Set();
  for (let i = 0; i < pixels.length; i += 4) {
    assert.equal(pixels[i], pixels[i + 1]);
    assert.equal(pixels[i], pixels[i + 2]);
    assert.equal(pixels[i + 3], 255);
    sum += pixels[i]; sumSq += pixels[i] ** 2; levels.add(pixels[i]);
  }
  const mean = sum / 65536, deviation = Math.sqrt(sumSq / 65536 - mean ** 2);
  assert.ok(levels.size > 70 && levels.size < 110);
  assert.ok(Math.abs(mean - 128) < .2);
  assert.ok(deviation > 13.7 && deviation < 14.3);
  assert.ok(Math.min(...levels) >= 79 && Math.max(...levels) <= 177);
  assert.equal(smoothing.BACKGROUND_GRAIN_OPACITY, .10);
  const fresh = await import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(source) + '\n// independent process').toString('base64')}`);
  assert.deepEqual(fresh.backgroundGrainPixels(), pixels);
});

test('preview and export share the static grain shader, applied before text and visualizer', () => {
  const ambient = readFileSync(new URL('../src/lib/appleAmbient.ts', import.meta.url), 'utf8');
  const compositor = readFileSync(new URL('../../renderer/page/engine.js', import.meta.url), 'utf8');
  assert.match(ambient, /pool\.D = makeRt\(bw, bh\)/);
  assert.match(ambient, /BACKGROUND_GRAIN_GLSL \+ '\\nvoid main/);
  const rgb = compositor.slice(compositor.indexOf('const compose ='), compositor.indexOf('const pack ='));
  assert.ok(rgb.includes('backgroundGrain(c,'));
  assert.ok(rgb.indexOf('backgroundGrain(c,') < rgb.indexOf('texture(viz,'));
  assert.ok(rgb.indexOf('backgroundGrain(c,') < rgb.indexOf('texture(overlay,'));
  assert.match(smoothing.BACKGROUND_GRAIN_GLSL, /texelFetch/);
  assert.doesNotMatch(smoothing.BACKGROUND_GRAIN_GLSL, /time|sin|cos|random/);
});
