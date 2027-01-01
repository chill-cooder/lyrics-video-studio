import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import test from 'node:test';

// Load the actual upstream TypeScript, including constructor parameter properties.
const loader = registerHooks({ load(url, context, next) {
  if (!url.endsWith('.ts')) return next(url, context);
  return { format: 'module', shortCircuit: true,
    source: stripTypeScriptTypes(readFileSync(new URL(url), 'utf8'), { mode: 'transform' }) };
} });
const { bindLineMask } = await import('../src/lib/bindLineMask.ts');
loader.deregister();

function element(width) {
  return {
    clientWidth: width + 12, clientHeight: 36,
    style: {
      setProperty(name, value) { this[name] = value; },
      removeProperty(name) { delete this[name]; },
    },
    animations: [],
    animate(frames, options) {
      const animation = { frames, options, pause() {}, cancel() { this.cancelled = true; } };
      this.animations.push(animation);
      return animation;
    },
  };
}

test('AMLL uses a measured line timeline across a 2ms syllable, a pause, resize and backward seeks', t => {
  let remeasure;
  const observed = [];
  const dom = {
    getComputedStyle: () => ({ paddingLeft: '6px' }),
    CSS: { supports: () => true },
    ResizeObserver: class {
      constructor(callback) { remeasure = callback; }
      observe(el) { observed.push(el); }
      disconnect() { observed.length = 0; }
    },
  };
  for (const [name, value] of Object.entries(dom)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => original ? Object.defineProperty(globalThis, name, original) : delete globalThis[name]);
  }
  const words = [
    { word: 'a', startTime: 1000, endTime: 1002, mainElement: element(16) },
    { word: 'held', startTime: 1500, endTime: 2700, mainElement: element(90) },
  ];
  const row = element(0);
  let sample;
  let now = 1.001;
  const stop = bindLineMask(row, words, {
    get: () => now,
    on(_, callback) { sample = seconds => { now = seconds; callback(seconds); }; return () => { sample = null; }; },
  });
  const animation = words[1].mainElement.animations[0];
  assert.equal(observed.length, 2);
  assert.equal(animation.options.duration, 1700);
  assert.ok(Math.abs(animation.currentTime - 1) < 1e-9);
  assert.ok(animation.frames.every((frame, i, frames) => !i || frame.offset >= frames[i - 1].offset));
  const beforeGap = animation.frames.find(frame => Math.abs(frame.offset * 1700 - 2) < 1e-9);
  const afterGap = animation.frames.find(frame => Math.abs(frame.offset * 1700 - 500) < 1e-9);
  assert.equal(beforeGap.maskPosition, afterGap.maskPosition);
  sample(2.1);
  assert.equal(animation.currentTime, 1100);
  assert.equal(row.style['--amll-player-time'], '2100');
  words[1].mainElement.clientWidth += 32;
  remeasure();
  const resized = words[1].mainElement.animations.at(-1);
  assert.ok(animation.cancelled);
  assert.notDeepEqual(resized.frames, animation.frames);
  assert.equal(resized.currentTime, 1100);
  sample(9);
  assert.equal(resized.currentTime, 1700);
  sample(0);
  assert.equal(resized.currentTime, 0);
  stop();
  assert.equal(sample, null);
  assert.ok(resized.cancelled);
  assert.equal(observed.length, 0);

  dom.CSS.supports = () => false;
  const fallback = bindLineMask(row, words, { get: () => 2.1, on: () => () => {} });
  assert.match(words[1].mainElement.style.maskPosition, /var\(--amll-player-time\)/);
  assert.equal(row.style['--amll-player-time'], '2100');
  fallback();
});
