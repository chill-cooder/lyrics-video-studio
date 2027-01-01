// The project's derived sizes and the one FFmpeg command.
export const SIZES = {'1080p': [1920, 1080], '2k': [2560, 1440], '4k': [3840, 2160]};

export function prepareProject(input) {
  const p = structuredClone(input), size = SIZES[p?.preset];
  if (p?.version !== 1 || !size || ![30, 60].includes(p.fps) || ![8, 10].includes(p.depth)) throw Error('Unsupported export settings');
  if (p.ambientSettings?.renderer !== 'apple' || p.imageClips?.length || (p.orientation && p.orientation !== 'landscape')) throw Error('This project uses a layout the exporter does not support');
  if (!Array.isArray(p.analysis?.bands?.kick?.hits)) throw Error('Beat analysis is missing');
  p.frames = Math.min(Math.floor(p.seconds * p.fps + 1e-7), Math.floor((p.duration - p.start) * p.fps + 1e-7));
  if (!(p.frames >= 1)) throw Error('Less than one frame remains in the selected range');
  p.outputSeconds = p.frames / p.fps; [p.width, p.height] = size;
  [p.designWidth, p.designHeight] = [1920, 1080];
  return p;
}

const BT709 = ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv'];
export function encoderArgs(p, {encoder, video, device = 0, card = '', bframes = !/P100/.test(card)}) {
  const {level, tier, maxKbps, targetKbps, quality, preset} = video, gop = p.fps * 2, main10 = p.depth === 10;
  if (encoder === 'libx265') return ['-c:v', 'libx265', '-preset', preset, '-crf', String(quality), '-profile:v', main10 ? 'main10' : 'main', '-pix_fmt', main10 ? 'yuv420p10le' : 'yuv420p',
    '-x265-params', `level-idc=${level}:high-tier=${tier === 'high' ? 1 : 0}:vbv-maxrate=${maxKbps}:vbv-bufsize=${maxKbps}:keyint=${gop}:min-keyint=${gop}:open-gop=0:info=0`];
  // Intel, AMD and Apple encoders on a personal computer choose their own level.
  if (['hevc_qsv', 'hevc_amf', 'hevc_videotoolbox'].includes(encoder)) return ['-c:v', encoder, '-b:v', targetKbps + 'k', '-maxrate', maxKbps + 'k', '-bufsize', maxKbps + 'k', '-profile:v', main10 ? 'main10' : 'main', '-g', String(gop)];
  if (encoder !== 'hevc_nvenc') throw Error('Unknown encoder');
  return ['-c:v', 'hevc_nvenc', '-gpu', String(device), '-preset', preset, '-tune', 'hq', '-rc', 'vbr', '-cq', String(quality), '-b:v', targetKbps + 'k', '-maxrate', maxKbps + 'k', '-bufsize', maxKbps + 'k',
    '-spatial_aq', '1', '-temporal_aq', '1', '-aq-strength', '8', // The older P100 has no B-frames in HEVC.
    '-rc-lookahead', '16', '-bf', bframes ? '2' : '0', '-profile:v', main10 ? 'main10' : 'main', '-tier', tier, '-level', level,
    '-g', String(gop), '-flags', '+cgop', '-forced-idr', '1'];
}
export function ffmpegArgs(p, {audio, output, local = false, ...encode}) {
  return ['-hide_banner', '-nostdin', '-y', '-f', 'rawvideo', '-pixel_format', p.depth === 10 ? 'p010le' : 'nv12', '-video_size', `${p.width}x${p.height}`, '-framerate', String(p.fps),
    ...BT709, // FFmpeg 9 refuses this option here, and a personal computer may have any version.
    ...(local ? [] : ['-thread_queue_size', '4']), '-i', 'pipe:0', '-ss', String(p.trimStart + p.start), '-i', audio, '-map', '0:v', '-map', '1:a:0',
    ...encoderArgs(p, encode), '-tag:v', 'hvc1', ...BT709, '-sar', '1:1',
    '-c:a', 'aac', '-b:a', '320k', '-ar', '48000', '-ac', '2', '-af', 'apad', '-t', String(p.outputSeconds),
    '-metadata', `title=${p.name}`, '-movflags', '+faststart+write_colr', output];
}
