// Checks the finished MP4 itself: size, frame rate, every timestamp, colour tags
// and that the picture decodes at the start, middle and end.
import fs from 'node:fs/promises';
import {execFile, spawn} from 'node:child_process';
import {promisify} from 'node:util';
import readline from 'node:readline';
const run = promisify(execFile);

async function atoms(file) {
  const handle = await fs.open(file, 'r'), found = [];
  try {
    const {size: length} = await handle.stat();
    for (let at = 0; at < length;) {
      const head = Buffer.alloc(16); await handle.read(head, 0, 16, at);
      let size = head.readUInt32BE(0); if (size === 1) size = Number(head.readBigUInt64BE(8)); else if (size === 0) size = length - at;
      if (size < 8 || at + size > length) throw Error('The MP4 is damaged');
      found.push(head.toString('latin1', 4, 8)); at += size;
    }
  } finally { await handle.close(); }
  return found;
}
async function packets(file, frames, fps) {
  const child = spawn('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time,flags', '-of', 'csv=p=0', file], {stdio: ['ignore', 'pipe', 'inherit']});
  const seen = new Uint8Array(frames), keys = [];
  for await (const line of readline.createInterface({input: child.stdout})) {
    const [time, flags] = line.split(','), index = Math.round(Number(time) * fps);
    if (!line) continue;
    if (!(index >= 0 && index < frames) || seen[index] || Math.abs(Number(time) * fps - index) > .02) throw Error('The video has an irregular frame time near ' + time + 's');
    seen[index] = 1; if (flags?.includes('K')) keys.push(index);
  }
  const missing = seen.indexOf(0); if (missing >= 0) throw Error('The video is missing frame ' + missing);
  keys.sort((a, b) => a - b); if (keys[0] !== 0) throw Error('The video does not start with a key frame');
  return {frames, keyframes: keys.length};
}
async function decode(file, seconds, device) {
  const sample = async start => {
    const args = ['-nostdin', '-v', 'error', '-xerror', ...(device === undefined ? [] : ['-hwaccel', 'cuda', '-hwaccel_device', String(device)]), '-ss', String(start), '-t', '2', '-i', file, '-an', '-f', 'null', '-'];
    const {stderr} = await run('ffmpeg', args, {timeout: 180000, maxBuffer: 1 << 20}); if (stderr.trim()) throw Error('The video does not decode cleanly: ' + stderr.slice(0, 300));
    return start;
  };
  const starts = [...new Set([0, Math.max(0, seconds / 2 - 1), Math.max(0, seconds - 2)])];
  return Promise.all(starts.map(sample));
}

export async function verifyOutput(file, p, {video, device}) {
  const {stdout} = await run('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], {maxBuffer: 1 << 22});
  const probe = JSON.parse(stdout), v = probe.streams.find(s => s.codec_type === 'video'), a = probe.streams.find(s => s.codec_type === 'audio');
  const expected = {codec_name: 'hevc', codec_tag_string: 'hvc1', width: p.width, height: p.height, profile: p.depth === 10 ? 'Main 10' : 'Main', pix_fmt: p.depth === 10 ? 'yuv420p10le' : 'yuv420p',
    level: Math.round(Number(video.level) * 30), avg_frame_rate: p.fps + '/1', color_space: 'bt709', color_transfer: 'bt709', color_primaries: 'bt709', color_range: 'tv'};
  if (video.anyLevel) delete expected.level;
  for (const [key, want] of Object.entries(expected)) if (v?.[key] !== want) throw Error(`The finished video has the wrong ${key}: expected ${want}, got ${v?.[key]}`);
  if (a?.codec_name !== 'aac' || a.channels !== 2) throw Error('The finished video has no stereo sound');
  if (Math.abs(Number(probe.format.duration) - p.outputSeconds) > .1) throw Error('The finished video has the wrong length');
  const boxes = await atoms(file); if (boxes.indexOf('moov') > boxes.indexOf('mdat')) throw Error('The MP4 index is not at the start');
  const [timing, decodedAt] = await Promise.all([packets(file, p.frames, p.fps), decode(file, p.outputSeconds, device)]);
  return {passed: true, ...timing, decodedAt, bytes: Number(probe.format.size),
    format: {codec: v.codec_name, tag: v.codec_tag_string, profile: v.profile, level: v.level, tier: video.tier, pixelFormat: v.pix_fmt, width: v.width, height: v.height, fps: p.fps,
      bitrate: Number(v.bit_rate) || Number(probe.format.bit_rate), duration: Number(probe.format.duration)}};
}
