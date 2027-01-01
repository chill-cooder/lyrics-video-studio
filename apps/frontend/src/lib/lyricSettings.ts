export interface LyricSettings {
  highlightMode?: "line" | "word";
  sustainMode?: "manual" | "auto";
  wipeMode?: "fast" | "exact";
  scrollStyle?: "polished" | "classic";
  syncOffsetMs?: number; // -300 to +300; positive advances word-mode lyrics.
  scrollSpring: number; // 0.1 (soft/slow) to 1.0 (snappy/stiff), default 0.2
  interludeEffect?: boolean; // Dots and rings during instrumentals, default on.
  scrollSpeed?: number; // 0.5 (calmer) to 1.5 (faster), multiplies the BPM pace; default 1.
  scrollWithBpm?: boolean; // Scale scroll pace by the analysed song BPM, default on.
  scrollBounce: number; // Legacy saved value; row scrolling is always critically damped.
  lineStaggerMs?: number; // 0 to 120ms between successive rows, default 100
  debugLyricSpring?: boolean; // Development-only motion log
  activeLinePosition?: number; // Percent of the video frame, 30-60.
  debugLayout?: boolean; // Development-only row box and symmetry proof.
  fontSize: number;     // 20px to 100px, default 65
  displayScale: number; // 0.7 (compact) to 1.5 (large), default 1.0 — zoom for the whole lyric body
}

export const DEFAULT_LYRIC_SETTINGS: LyricSettings = {
  highlightMode: "line",
  sustainMode: "manual",
  wipeMode: "exact",
  scrollStyle: "polished",
  syncOffsetMs: 60,
  scrollSpring: 0.2,
  interludeEffect: true,
  scrollSpeed: 1,
  scrollWithBpm: true,
  scrollBounce: 0.5,
  lineStaggerMs: 100,
  debugLyricSpring: false,
  activeLinePosition: 50,
  debugLayout: false,
  fontSize: 65,
  displayScale: 1.0,
};

export const LYRIC_HIGHLIGHT_MODE_STORAGE_KEY = "lyrics-video.highlight-mode.v1";
export const LYRIC_WIPE_MODE_STORAGE_KEY = "lyrics-video.wipe-mode.v1";
export const LYRIC_SCROLL_STYLE_STORAGE_KEY = "lyrics-video.scroll-style.v1";

export const LYRIC_SCROLL_WITH_BPM_STORAGE_KEY = "lyrics-video.scroll-with-bpm.v1";

export const LYRIC_INTERLUDE_STORAGE_KEY = "lyrics-video.interlude-effect.v1";
export const LYRIC_SCROLL_SPEED_STORAGE_KEY = "lyrics-video.scroll-speed.v1";

export function normalizeLyricScrollSpeed(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0.5, Math.min(1.5, value)) : 1;
}

export function normalizeLyricScrollStyle(value: unknown): "polished" | "classic" {
  return value === "classic" ? "classic" : "polished";
}

export function normalizeLyricWipeMode(value: unknown): "fast" | "exact" {
  return value === "fast" ? "fast" : "exact";
}

/** Optional preferences added later must not reset the original line/word mode. */
export function readLyricHighlightMode(storage: Pick<Storage, "getItem">): "line" | "word" | undefined {
  const value = storage.getItem(LYRIC_HIGHLIGHT_MODE_STORAGE_KEY);
  return value === "line" || value === "word" ? value : undefined;
}

export function normalizeLyricSyncOffset(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(-300, Math.min(300, value)) : 60;
}
