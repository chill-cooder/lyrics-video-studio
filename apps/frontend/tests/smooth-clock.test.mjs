import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

function harness(offset = 0) {
  let now = 1000, nextId = 0, value = 10 - offset;
  const frames = new Map(), listeners = new Map(), samples = [];
  const media = { currentTime: 10, paused: false, ended: false, seeking: false, playbackRate: 1,
    addEventListener(name, fn) { const set = listeners.get(name) ?? new Set(); set.add(fn); listeners.set(name, set); },
    removeEventListener(name, fn) { listeners.get(name)?.delete(fn); } };
  const changes = new Set();
  const time = { get: () => value, set: t => { value = t; samples.push(t); changes.forEach(fn => fn(t)); },
    on: (_event, fn) => { changes.add(fn); return () => changes.delete(fn); } };
  const source = stripTypeScriptTypes(readFileSync(new URL('../src/lib/smoothClock.ts', import.meta.url), 'utf8'))
    .replace(/^export /gm, '');
  const api = Function('performance', 'requestAnimationFrame', 'cancelAnimationFrame', source + '\nreturn {driveSmoothClock, subscribeSmoothClock, bindSmoothClockProjection, smoothClockPaused};')(
    { now: () => now }, fn => { frames.set(++nextId, fn); return nextId; }, id => frames.delete(id));
  const cleanup = api.driveSmoothClock(media, time, offset);
  return { media, time, samples, cleanup, frames, listeners, api,
    emit(type) { for (const fn of listeners.get(type) ?? []) fn({ type }); },
    frame(ms = 1000 / 60) { now += ms; const pending = [...frames.values()]; frames.clear(); for (const fn of pending) fn(now); },
  };
}

test('coarse 100ms media samples still produce a smoothly advancing value on every frame', () => {
  const h = harness();
  for (let frame = 1; frame <= 60; frame++) {
    h.media.currentTime = 10 + Math.floor(frame / 6) / 10;
    h.frame();
  }
  const increments = h.samples.slice(1).map((t, i) => t - h.samples[i]);
  assert.equal(increments.length, 60);
  assert.ok(increments.every(dt => dt > 0 && dt < .03));
  assert.ok(Math.abs(h.time.get() - 11) < .1);
});

test('Polished clock uses the supplied shared frame loop without allocating a second rAF', () => {
  const h = harness(2); h.cleanup();
  let tick, detached = false;
  const stop = h.api.driveSmoothClock(h.media, h.time, 2, fn => { tick = fn; return () => { detached = true; }; });
  assert.equal(h.frames.size, 0);
  h.media.currentTime = 10.016; h.frame(16); tick(1016);
  assert.ok(Math.abs(h.time.get() - 8.016) < 1e-9);
  assert.equal(h.frames.size, 0);
  h.media.currentTime = 10.216; h.frame(200); tick(1216);
  assert.ok(Math.abs(h.time.get() - 8.216) < 1e-9, 'a delayed shared frame must not discard audio time');
  h.media.currentTime = 3; h.emit('seeked'); assert.equal(h.time.get(), 1);
  stop(); assert.equal(detached, true);
  assert.ok([...h.listeners.values()].every(set => !set.size));
});

test('lyric sync projects the one smooth clock synchronously, retaining pause/seek lifecycle', () => {
  const h = harness(2);
  let value = 0;
  const target = { get: () => value, set: t => { value = t; } };
  const off = h.api.bindSmoothClockProjection(h.time, target, t => t + .06);
  const events = [];
  const stopEvents = h.api.subscribeSmoothClock(target, e => events.push({ e, time: target.get() }));
  assert.equal(target.get(), 8.06);
  for (let n = 0; n < 10; n++) {
    h.frame(); assert.equal(target.get(), h.time.get() + .06);
    assert.equal(h.frames.size, 1, 'projection must not start another frame loop');
  }
  h.media.paused = true; h.emit('pause');
  assert.equal(h.api.smoothClockPaused(target), true);
  const paused = target.get(); h.frame(500); assert.equal(target.get(), paused);
  for (const t of [32.123, 4.167]) {
    h.media.currentTime = t; h.emit('seeked');
    assert.equal(target.get(), t - 2 + .06);
    assert.deepEqual(events.at(-1), { e: 'seek', time: target.get() });
  }
  h.media.paused = false; h.emit('play');
  assert.equal(h.api.smoothClockPaused(target), false);
  stopEvents(); off(); const final = target.get(); h.time.set(100); assert.equal(target.get(), final);
});

test('pause freezes exactly and resume excludes all paused wall time', () => {
  const h = harness();h.frame();
  h.media.paused = true;h.media.currentTime = 10.02;h.emit('pause');
  const paused = h.time.get();
  for (let frame = 0; frame < 10; frame++) h.frame(500);
  assert.equal(h.time.get(), paused);
  h.media.paused = false;h.emit('play');h.media.currentTime += .016;h.frame(16);
  assert.ok(h.time.get() > paused && h.time.get() - paused < .02);
});

test('forward and backward seeks snap immediately, including a seek smaller than one frame', () => {
  const h = harness();h.frame();
  for (const target of [70, 3, 2.999]) {
    h.media.currentTime = target;h.media.seeking = true;h.emit('seeking');
    assert.equal(h.time.get(), target);
    h.frame(16);assert.equal(h.time.get(), target);
    h.media.seeking = false;h.emit('seeked');assert.equal(h.time.get(), target);
  }
});

test('rate changes and a new song reanchor the same MotionValue and preserve trim offsets', () => {
  const h = harness(2);
  h.media.playbackRate = 2;h.emit('ratechange');h.media.currentTime = 10.032;h.frame(16);
  assert.ok(Math.abs(h.time.get() - 8.032) < 1e-10);
  h.media.currentTime = 0;h.media.paused = true;h.emit('emptied');assert.equal(h.time.get(), 0);
  h.media.currentTime = 5;h.emit('loadedmetadata');assert.equal(h.time.get(), 3);
});

test('lifecycle notifications distinguish pause from seek and cleanup removes every listener and frame', () => {
  const h = harness(), events = [];
  const off = h.api.subscribeSmoothClock(h.time, event => events.push(event));
  h.media.paused = true;h.emit('pause');h.emit('seeked');h.media.paused = false;h.emit('play');
  assert.deepEqual(events, ['pause', 'seek', 'resume']);off();
  h.cleanup();assert.equal(h.frames.size, 0);
  assert.ok([...h.listeners.values()].every(set => set.size === 0));
});
