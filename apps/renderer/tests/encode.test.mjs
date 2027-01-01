import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareProject, ffmpegArgs} from '../worker/encode.mjs';
const project = extra => ({version: 1, name: 'Song', preset: '4k', fps: 60, depth: 10, seconds: 20, start: 12.5, duration: 109, trimStart: 3, analysis: {bands: {kick: {hits: []}}}, ambientSettings: {renderer: 'apple'}, imageClips: [], ...extra});
const video = {level: '5.1', tier: 'high', maxKbps: 160000, targetKbps: 120000, quality: 4, preset: 'p5'}, after = (args, key) => args[args.indexOf(key) + 1];

test('4K60 is drawn and encoded at 3840x2160 and 60 fps, never less', () => {
  const p = prepareProject(project()), args = ffmpegArgs(p, {audio: 'a', output: 'o', encoder: 'hevc_nvenc', video, device: 1});
  assert.deepEqual([p.width, p.height, p.frames, p.designWidth], [3840, 2160, 1200, 1920]);
  assert.deepEqual(['-video_size', '-framerate', '-pixel_format', '-gpu', '-maxrate', '-tier', '-level', '-profile:v', '-ss', '-tag:v'].map(key => after(args, key)), ['3840x2160', '60', 'p010le', '1', '160000k', 'high', '5.1', 'main10', '15.5', 'hvc1']);
  assert.equal(args.includes('-vf'), false, 'frames are already in the encoder format; no CPU scaling');
  assert.equal(after(args, '-color_trc'), 'bt709'); assert.equal(after(args, '-movflags'), '+faststart+write_colr');
});
test('8-bit and CPU exports keep the same size, rate and bitrate ceiling', () => {
  const p = prepareProject(project({depth: 8, preset: '2k'}));
  assert.equal(after(ffmpegArgs(p, {audio: 'a', output: 'o', encoder: 'hevc_nvenc', video}), '-pixel_format'), 'nv12');
  assert.match(after(ffmpegArgs(p, {audio: 'a', output: 'o', encoder: 'libx265', video}), '-x265-params'), /level-idc=5\.1:high-tier=1:vbv-maxrate=160000/);
  assert.throws(() => ffmpegArgs(p, {audio: 'a', output: 'o', encoder: 'h264', video}), /Unknown encoder/);
});
test('ranges stop at the end of the song and unsupported projects are refused', () => {
  const p = prepareProject(project({start: 12.5, duration: 13.01})); assert.equal(p.frames, 30); assert.equal(p.outputSeconds, .5);
  for (const extra of [{preset: '8k'}, {fps: 24}, {depth: 12}, {analysis: null}, {orientation: 'portrait'}, {imageClips: [{}]}, {start: 109}]) assert.throws(() => prepareProject(project(extra)));
});
