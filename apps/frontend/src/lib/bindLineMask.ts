import { createLineMaskAnimator, type LineMaskAnimator, type MaskTargetWord } from "./amll-mask/index.ts";

type TimedElement = Pick<MaskTargetWord, "word" | "mainElement" | "startTime" | "endTime">;
type MediaClock = {
  get(): number;
  on(event: "change", callback: (seconds: number) => void): () => void;
};

// The upstream mask files are from amll-dev/applemusic-like-lyrics, commit
// f3297962e138038c8f14ec83580bc21b1e2f9beb, packages/core/src/lyric-player/dom/animation/mask.
// See public/licenses/AMLL-AGPL-3.0.txt.
export function bindLineMask(row: HTMLElement, words: TimedElement[], clock: MediaClock) {
  const lineStartTime = words[0].startTime;
  const lineEndTime = words[words.length - 1].endTime;
  const supportMaskImage = typeof row.animate === "function" && CSS.supports("mask-image", "none");
  let animator: LineMaskAnimator | undefined;
  let previousTime: number | undefined;
  let measured: MaskTargetWord[] = [];

  function sample(seconds: number) {
    if (!animator || !Number.isFinite(seconds)) return;
    const ms = Math.min(lineEndTime, Math.max(lineStartTime, seconds * 1000));
    if (ms === previousTime) return;
    previousTime = ms;
    // Also invalidates export's serialized-DOM overlay cache as WAAPI advances.
    row.style.setProperty("--amll-player-time", String(ms));
    // Keep animations paused. Both live audio and offline frame stepping supply
    // their own time, including after a seek or playback-rate change.
    animator.setCurrentTime(ms - lineStartTime, false);
  }

  function measure() {
    const targets = words.map(word => {
      const el = word.mainElement;
      const padding = parseFloat(getComputedStyle(el).paddingLeft) || 0;
      return { ...word, padding, width: el.clientWidth - 2 * padding,
        height: el.clientHeight - 2 * padding };
    });
    if (targets.some(word => word.width <= 0 || word.height <= 0)) return;
    if (targets.every((w, i) => w.width === measured[i]?.width &&
      w.height === measured[i]?.height && w.padding === measured[i]?.padding)) return;
    measured = targets;
    animator?.dispose();
    animator = createLineMaskAnimator(targets, {
      lineStartTime, lineEndTime, wordFadeWidth: 0.5, supportMaskImage,
    });
    animator.apply();
    previousTime = undefined;
    sample(clock.get());
  }

  measure();
  const stop = clock.on("change", sample);
  const resize = new ResizeObserver(measure);
  for (const word of words) resize.observe(word.mainElement, { box: "border-box" });
  return () => {
    stop();
    resize.disconnect();
    animator?.dispose();
    row.style.removeProperty("--amll-player-time");
  };
}
