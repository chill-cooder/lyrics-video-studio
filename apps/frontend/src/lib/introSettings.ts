import type { RippleFrame } from './artworkIntroGpu';
export const INTRO_DURATIONS = [2, 3, 4] as const;
export type IntroDuration = typeof INTRO_DURATIONS[number];
export const DEFAULT_INTRO_DURATION: IntroDuration = 3;
export const INTRO_DURATION_STORAGE_KEY = 'lyrics-video.intro-duration.v1';
export function normalizeIntroDuration(value: unknown): IntroDuration {
  return value === 2 || value === '2' ? 2 : value === 4 || value === '4' ? 4 : 3;
}
export function introEase(a: number, b: number, value: number): number {
  const x = Math.max(0, Math.min(1, (value - a) / (b - a)));
  return x*x*x*(x*(x*6-15)+10);
}
/** Sampled from one absolute intro playhead. The cover comes out of the dark,
 * holds still and sharp while the water moves over it, and hands over to the
 * living picture, which has the same size and place. */
export function artworkIntroFrame(elapsed: number, duration: IntroDuration, width: number, height: number): RippleFrame {
  const progress = Math.max(0, Math.min(1, elapsed / duration));
  const side = Math.min(height * .73, width * .76);
  return {
    width, height, progress, artWidth: side, artHeight: side,
    scale: 1.045 - .045 * introEase(-.12,.34,progress),
    blur: side * .03 * (1-introEase(0,.16,progress)),
    opacity: 1-introEase(.56,.68,progress),
    appear: introEase(-.06,.13,progress),
  };
}
