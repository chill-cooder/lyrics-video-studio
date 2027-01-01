import { markPreviewFrame } from "./previewPerf";

type Stage = "beat" | "lyrics" | "ambient";
type Frame = (now: number) => void;
const stages: Stage[] = ["beat", "lyrics", "ambient"];
const listeners: Record<Stage, Set<Frame>> = {
  beat: new Set(), lyrics: new Set(), ambient: new Set(),
};
let raf = 0;
let audioSource: HTMLAudioElement | null = null;

interface ClockAnchor {
  lastAudioTime: number;
  lastPerfNow: number;
  lastObservedRaw: number;
  rate: number;
  paused: boolean;
  lastReturned: number;
}
const anchors = new WeakMap<HTMLAudioElement, ClockAnchor>();

/** Shared interpolated audio clock; every stage receives the same frame time. */
export function readSmoothedPlayhead(audio: HTMLAudioElement, now = performance.now()): number {
  const raw = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
  const paused = audio.paused || audio.ended || audio.seeking;
  const rate = audio.playbackRate || 1;
  let anchor = anchors.get(audio);
  if (!anchor) {
    anchor = { lastAudioTime: raw, lastPerfNow: now, lastObservedRaw: raw, rate, paused, lastReturned: raw };
    anchors.set(audio, anchor);
    for (const event of ["timeupdate", "seeked", "seeking", "play", "pause", "ratechange", "loadedmetadata"]) {
      audio.addEventListener(event, () => {
        const current = anchors.get(audio);
        if (!current) return;
        current.lastAudioTime = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
        current.lastObservedRaw = current.lastAudioTime;
        current.lastPerfNow = performance.now();
        current.rate = audio.playbackRate || 1;
        current.paused = audio.paused || audio.ended || audio.seeking;
        // Discontinuities are authoritative, including very small backwards
        // seeks. Ordinary timeupdate samples must not reverse playback.
        if (event !== "timeupdate") current.lastReturned = current.lastAudioTime;
      });
    }
  }
  // An audio event may run after a frame's timestamp but before its callback.
  // Negative elapsed time used to bounce the highlight into the previous line.
  let predicted = anchor.lastAudioTime + (anchor.paused ? 0 : Math.max(0, now - anchor.lastPerfNow) / 1000 * anchor.rate);
  const freshAudioSample = raw !== anchor.lastObservedRaw;
  anchor.lastObservedRaw = raw;
  if (anchor.paused !== paused || anchor.rate !== rate || (freshAudioSample && Math.abs(raw - predicted) > 0.05)) {
    if (anchor.paused !== paused || anchor.rate !== rate) anchor.lastReturned = raw;
    anchor.lastAudioTime = raw;
    anchor.lastPerfNow = now;
    anchor.rate = rate;
    anchor.paused = paused;
    predicted = raw;
  }
  const duration = audio.duration;
  if (!paused && rate > 0) predicted = Math.max(anchor.lastReturned, predicted);
  const result = Math.max(0, Number.isFinite(duration) ? Math.min(duration, predicted) : predicted);
  anchor.lastReturned = result;
  return result;
}

export function setPreviewClockAudio(audio: HTMLAudioElement | null) {
  audioSource = audio;
}

function tick(now: number) {
  raf = 0;
  if (document.hidden) return;
  markPreviewFrame(now);
  if (audioSource) readSmoothedPlayhead(audioSource, now);
  for (const stage of stages) {
    for (const fn of listeners[stage]) fn(now);
  }
  wakePreviewScheduler();
}

type HeavyLayer = "background" | "artwork";
const heavy: Record<HeavyLayer, { painted: number; asked: number }> = {
  background: { painted: -Infinity, asked: -Infinity }, artwork: { painted: -Infinity, asked: -Infinity },
};
let heavyFrame = -1;
const FULL_PACE: Record<HeavyLayer, number> = { background: 26, artwork: 26 };
// Small graphics cards: the beat pulse still reads at 24 fps and the drifting artwork at 15.
const EASY_PACE: Record<HeavyLayer, number> = { background: 40, artwork: 64 };
let pace = FULL_PACE;
export function setEasyPreviewPace(easy: boolean) { pace = easy ? EASY_PACE : FULL_PACE; }

/** The living background and artwork drift slowly but cost most of the GPU.
 * Let them take turns, each at about 30-37 fps and never both in one frame, so
 * every frame leaves room for the lyric scroll. */
export function claimHeavyPaint(layer: HeavyLayer, now: number): boolean {
  const mine = heavy[layer], other = heavy[layer === "background" ? "artwork" : "background"];
  // A new page clock (tests, navigation) must not leave a layer waiting.
  if (now < mine.painted) mine.painted = -Infinity;
  mine.asked = now;
  if (now === heavyFrame || now - mine.painted < pace[layer]) return false;
  // On slow displays both are due every frame: the one that waited longer goes first.
  if (now - other.asked < 250 && other.painted < mine.painted) return false;
  heavyFrame = mine.painted = now;
  return true;
}

export function wakePreviewScheduler() {
  if (raf || document.hidden || !stages.some(stage => listeners[stage].size)) return;
  raf = requestAnimationFrame(tick);
}

export function subscribePreviewFrame(stage: Stage, fn: Frame): () => void {
  listeners[stage].add(fn);
  wakePreviewScheduler();
  return () => {
    listeners[stage].delete(fn);
    if (!stages.some(s => listeners[s].size) && raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
  };
}

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", wakePreviewScheduler);
}
