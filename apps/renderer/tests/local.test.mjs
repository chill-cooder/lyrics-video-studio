import test from 'node:test';
import assert from 'node:assert/strict';
import {findChrome, pickEncoder} from '../worker/local.mjs';
import {browserArgs} from '../worker/browser.mjs';
import {ffmpegArgs} from '../worker/encode.mjs';
const p = {width: 1920, height: 1080, fps: 60, depth: 10}, kind = {level: '4.1', tier: 'high', maxKbps: 50000, targetKbps: 37500, quality: 4, preset: 'p5'};
const video = {gpu: kind, cpu: {...kind, preset: 'veryfast', quality: 14}};

test('the fastest encoder that works is used, and the processor is the last resort', async () => {
  const using = async (...names) => (await pickEncoder(p, video, async args => names.includes(args[args.indexOf('-c:v') + 1])));
  assert.equal((await using('hevc_nvenc', 'libx265')).encoder, 'hevc_nvenc');
  const amd = await using('hevc_amf', 'libx265'); assert.equal(amd.encoder, 'hevc_amf'); assert.equal(amd.video.anyLevel, true);
  const cpu = await using('libx265'); assert.equal(cpu.encoder, 'libx265'); assert.equal(cpu.video.preset, 'veryfast');
  await assert.rejects(using(), /full build of FFmpeg/);
  // Older NVIDIA cards refuse HEVC B-frames but encode well without them.
  const old = await pickEncoder(p, video, async args => args.includes('hevc_nvenc') && args[args.indexOf('-bf') + 1] === '0');
  assert.equal(old.encoder, 'hevc_nvenc'); assert.equal(old.bframes, false);
});
test('commands for this computer avoid options that newer FFmpeg versions removed', () => {
  const job = {...p, name: 'Song', trimStart: 0, start: 0, outputSeconds: 1}, args = local => ffmpegArgs(job, {audio: 'a', output: 'o', encoder: 'libx265', video: kind, local});
  assert.equal(args(true).includes('-thread_queue_size'), false); assert.equal(args(false).includes('-thread_queue_size'), true);
});
test('Chrome is found on each system and a missing one is explained', () => {
  assert.equal(findChrome({PROGRAMFILES: 'C:/Program Files'}, 'win32', file => file.endsWith('chrome.exe')), 'C:/Program Files/Google/Chrome/Application/chrome.exe');
  assert.equal(findChrome({CHROMIUM_PATH: '/my/chrome'}, 'linux', () => true), '/my/chrome');
  assert.match(findChrome({}, 'darwin', () => true), /Google Chrome$/);
  assert.throws(() => findChrome({}, 'linux', () => false), /Install the latest version/);
});
test('a personal computer keeps the sandbox and the list of crashing drivers', () => {
  const mine = browserArgs({profile: 'p', width: 1, height: 1, local: true}), cloud = browserArgs({profile: 'p', width: 1, height: 1});
  for (const flag of ['--no-sandbox', '--ignore-gpu-blocklist', '--use-angle=gl-egl']) { assert.equal(mine.includes(flag), false, flag); assert.equal(cloud.includes(flag), true, flag); }
  assert.ok(mine.includes('--disable-accelerated-2d-canvas'), 'blurred lyrics stay clean'); assert.equal(cloud.includes('--disable-accelerated-2d-canvas'), false);
});
