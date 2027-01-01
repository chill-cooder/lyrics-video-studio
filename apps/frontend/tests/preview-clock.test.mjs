import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';

function harness() {
  let wall = 1000;
  const source = stripTypeScriptTypes(readFileSync(new URL('../src/lib/sharedPreviewScheduler.ts', import.meta.url), 'utf8'))
    .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');
  const {readSmoothedPlayhead} = Function('performance', source + '\nreturn {readSmoothedPlayhead};')({now:()=>wall});
  const events = new Map();
  const audio = {currentTime:64.99, paused:false, ended:false, seeking:false, playbackRate:1, duration:230,
    addEventListener(name, fn) { const bucket=events.get(name)||[]; bucket.push(fn); events.set(name,bucket); }};
  return {audio, read:readSmoothedPlayhead, emit(name, at) {wall=at;for (const fn of events.get(name)||[]) fn();}};
}

test('an audio event newer than the rAF timestamp cannot reverse the lyric clock', () => {
  const h=harness();
  assert.equal(h.read(h.audio,1000),64.99);
  const before=h.read(h.audio,1030);
  assert.ok(before>65);
  h.audio.currentTime=65.03;h.emit('timeupdate',1040);
  const after=h.read(h.audio,1005); // callback from a delayed, older frame
  assert.ok(after>=before, `${before} reversed to ${after}`);
  assert.ok(after>=65.03);
});

test('coarse raw media samples cannot pull a running interpolated clock backwards', () => {
  const h=harness();h.read(h.audio,1000);
  const ahead=h.read(h.audio,1100);
  h.audio.currentTime=65; // fresh but coarse sample behind interpolation
  assert.ok(h.read(h.audio,1110)>=ahead);
});

test('explicit backward seeks bypass the monotonic playback guard immediately', () => {
  const h=harness();h.read(h.audio,1000);h.read(h.audio,1100);
  h.audio.currentTime=30.004;h.audio.seeking=true;h.emit('seeking',1120);
  assert.equal(h.read(h.audio,1120),30.004);
  h.audio.seeking=false;h.emit('seeked',1130);
  assert.equal(h.read(h.audio,1130),30.004);
  h.audio.paused=true;h.emit('pause',1140);
  assert.equal(h.read(h.audio,1200),30.004);
  h.audio.currentTime=10;h.audio.seeking=true;h.emit('seeking',1210);
  h.audio.seeking=false;h.emit('seeked',1220);
  assert.equal(h.read(h.audio,1500),10);
});

test('pause, resume and rate changes retain exact media positions', () => {
  const h=harness();h.read(h.audio,1000);
  h.audio.paused=true;h.audio.currentTime=65.004;h.emit('pause',1050);
  assert.equal(h.read(h.audio,2000),65.004);
  h.audio.paused=false;h.emit('play',2000);
  assert.ok(Math.abs(h.read(h.audio,2050)-65.054)<1e-10);
  h.audio.currentTime=65.054;h.audio.playbackRate=2;h.emit('ratechange',2050);
  assert.ok(Math.abs(h.read(h.audio,2100)-65.154)<1e-10);
});
