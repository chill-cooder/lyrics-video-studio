/** What each export size and quality is encoded with. HEVC's High tier is what
 * allows real bitrates: the Main tier stops at 25 Mbps for 2K60 and 40 for 4K60. */
export type ExportVideo = {level:string; tier:'main'|'high'; maxKbps:number; targetKbps:number; quality:number; preset:string};
export type ExportQuality = 'standard'|'high'|'max';
type Preset = '1080p'|'2k'|'4k';

const LEVEL = {'1080p-30':'4.0','1080p-60':'4.1','2k-30':'5.0','2k-60':'5.0','4k-30':'5.0','4k-60':'5.1'} as const;
const MAIN = {'4.0':12,'4.1':20,'5.0':25,'5.1':40}, HIGH = {'4.0':30,'4.1':50,'5.0':100,'5.1':160};

export function exportVideo(p:{preset:string;fps:number;depth:number;quality:string}, gpu=true):ExportVideo {
  const level=LEVEL[`${p.preset as Preset}-${p.fps as 30|60}`];
  if(!level)throw Error('Choose a valid resolution and frame rate.');
  const tier=p.quality==='standard'?'main':'high', cap=(tier==='main'?MAIN:HIGH)[level];
  const maxMbps=p.quality==='high'?cap*.6:cap;
  return {level,tier,maxKbps:Math.round(maxMbps*1000),targetKbps:Math.round(maxMbps*(tier==='main'?800:750)),
    quality:gpu?({standard:16,high:10,max:4}[p.quality]??10):({standard:20,high:17,max:14}[p.quality]??17),preset:gpu?'p5':'veryfast'};
}
/** Upper bound in megabytes, including 320 kbps sound. */
export function exportSizeLimitMB(p:{preset:string;fps:number;depth:number;quality:string}, seconds:number) {
  return Math.round((exportVideo(p).maxKbps+320)*seconds/8000);
}
