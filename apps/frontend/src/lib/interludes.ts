import type { LyricLine } from "./lyrics";

export interface Interlude { start: number; end: number }
export type DisplayLine = LyricLine & { interlude?: Interlude; outro?: boolean };

export const OUTRO_TEXT = "Subscribe for more";

/** Shortest instrumental worth marking; a breath between lines is not one. */
export const MIN_INTERLUDE_S = 5;
const NOTES_ONLY = /^[\s♪♫♬♩🎵🎶()[\].-]+$/u;

/** When the singing of a line stops: its authored word end, or a guess from its length. */
function vocalEnd(line: LyricLine): number {
  const start = line.timestamp!, last = line.words?.at(-1);
  if (last) return last.end;
  return start + Math.min(6, Math.max(2, Array.from(line.text).length * 0.09));
}

/** Instrumental stretches before and between timed vocals, in the lines' own clock. */
export function findInterludes(lines: readonly LyricLine[]): Interlude[] {
  const sung = lines.filter(line => line.timestamp !== null && Number.isFinite(line.timestamp) && !NOTES_ONLY.test(line.text))
    .sort((a, b) => a.timestamp! - b.timestamp!);
  const found: Interlude[] = [];
  let quiet = 0;
  for (const line of sung) {
    // Leave the last word a moment before the screen moves on.
    const start = quiet ? quiet + 0.6 : 0, end = line.timestamp!;
    if (end - start >= MIN_INTERLUDE_S) found.push({ start, end });
    quiet = Math.max(quiet, vocalEnd(line));
  }
  return found;
}

/** Close every video on a sign-off row, a moment after the last word is sung. */
export function withOutro(lines: DisplayLine[]): DisplayLine[] {
  const sung = lines.filter(line => !line.interlude && line.timestamp !== null && Number.isFinite(line.timestamp) && !NOTES_ONLY.test(line.text));
  if (!sung.length) return lines;
  const last = Math.max(...sung.map(vocalEnd));
  return [...lines, { id: "outro", text: OUTRO_TEXT, timestamp: last + 1.2, outro: true }];
}

/** Give each instrumental its own row, so the lyrics scroll to it and on from it.
 * A music-note placeholder line inside one is replaced by that row. */
export function withInterludes(lines: LyricLine[]): DisplayLine[] {
  const gaps = findInterludes(lines);
  if (!gaps.length) return lines;
  const inside = (time: number) => gaps.some(gap => time >= gap.start - 1 && time < gap.end);
  const rows: DisplayLine[] = lines.filter(line => line.timestamp === null || !NOTES_ONLY.test(line.text) || !inside(line.timestamp));
  for (const gap of gaps) rows.push({ id: `interlude-${gap.start.toFixed(3)}`, text: "", timestamp: gap.start, interlude: gap });
  return rows.sort((a, b) => (a.timestamp ?? Infinity) - (b.timestamp ?? Infinity));
}

type Hit={time:number;strength?:number};
/** 0..1 swell after each kick: quick rise, slow fall. A pure function of song time. */
export function kickPulse(hits:readonly Hit[]=[]){
  return (t:number)=>{
    let lo=0,hi=hits.length;
    while(lo<hi){const mid=(lo+hi)>>>1;if(hits[mid]!.time<=t)lo=mid+1;else hi=mid;}
    let level=0;
    // Two hits back is enough for the previous glow to have faded.
    for(const hit of hits.slice(Math.max(0,lo-2),lo)){const age=t-hit.time;level=Math.max(level,Math.min(1,age/.06)*Math.exp(-Math.max(0,age-.06)/.3)*Math.min(1,hit.strength??1));}
    return level;
  };
}

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const soft = (x: number) => { const v = clamp01(x); return v * v * (3 - 2 * v); };

/** Everything the interlude row draws, as a pure function of song time. */
export function interludeFrame(gap: Interlude, time: number, beat: number) {
  const into = time - gap.start, left = gap.end - time, filled = clamp01(into / Math.max(0.1, gap.end - gap.start - 0.9)) * 3;
  // Swell just before the vocals return, then give way to them.
  const gather = soft((1.1 - left) / 0.6), leave = soft((0.45 - left) / 0.45);
  return {
    opacity: soft(into / 0.7) * (1 - leave),
    scale: (1 + 0.05 * Math.sin(into * 1.7) + 0.16 * beat + 0.22 * gather) * (1 - 0.75 * leave),
    dots: [0, 1, 2].map(i => 0.28 + 0.72 * soft(filled - i)),
  };
}

/** Strong kicks far enough apart to each own a ring. */
export function ringHits(hits: readonly { time: number; strength?: number }[] = []): number[] {
  const times: number[] = [];
  for (const hit of hits) if ((hit.strength ?? 1) >= 0.35 && hit.time - (times.at(-1) ?? -9) >= 0.55) times.push(hit.time);
  return times;
}
