export type PosterTone = "auto" | "dark" | "light";
export type AmbientRenderer = "legacy" | "apple";
export type AmbientColorPipeline = "current" | "cover-statistics";

export interface AmbientSettings {
  /** Local diagnostic overlay; off unless explicitly enabled. */
  debugPerf?: boolean;
  vignetteEnabled: boolean;
  vignetteCenterX: number;
  vignetteCenterY: number;
  vignetteStartRadius: number;
  vignetteStrength: number;
  vignetteRadiusX: number;
  vignetteRadiusY: number;
  siteSigma: number;
  siteDriftSpeed: number;
  siteSpread: number;
  /** Poster tone for beat-reaction polarity. "auto" measures the poster's
   *  own luma; "dark"/"light" force the bloom character. Dark posters get a
   *  light bloom, light posters a dark bloom — switchable at any time. */
  posterTone: PosterTone;
  /** Background renderer. "apple" = WebGL2 artwork-copy renderer (twist +
   *  heavy blur + luma-preserving saturation; a pure function of time).
   *  "legacy" = poster wash + palette IDW field stack. */
  renderer: AmbientRenderer;
  /** Opt-in full OKLab mixing. Missing values retain the current appearance. */
  appleColorPipeline?: AmbientColorPipeline;
  // --- Apple-style renderer constants (see lib/appleAmbient.ts) ---
  /** OKLab chroma multiplier (a/b axes only, lightness untouched). 1.0 is
   *  the poster's own color character. */
  appleSaturation: number;
  /** OKLab lightness multiplier (1-darkness, L axis only, chroma untouched).
   *  Darkens only, never brightens; decoupled from saturation. */
  appleDarkness: number;
  /** Twist angle at frame center in radians (Apple: -3.25). */
  appleTwistAngle: number;
  /** Twist radius as a fraction of the frame's longer side. */
  appleTwistRadius: number;
  /** Long edge of the low-res pipeline target before bilinear upscale. */
  appleResolution: number;
  /** Manual ceiling for adaptive background resolution: 0-3. */
  ambientQuality?: number;
  /** Dual-Kawase blur depth: each added pass roughly doubles the effective
   *  blur diameter (relative blur ~= 2^passes / resolutionLongEdge).
   *  User-facing via the "Blur passes" slider; the main lever for killing
   *  twist-edge artifacts that saturation/resolution/twist-radius can't. */
  appleBlurIterations: number;
  /** OKLab hue rotation in radians (a/b plane). Positive rotates toward
   *  red (newHue = oldHue - hueShift); 0 keeps the poster's own hue.
   *  Preserves L and C exactly — never fights saturation/darkness. */
  appleHueShift: number;
  /** Separate manual hue rotation for the prepared flow appearance. */
  appleFlowHueShift?: number;
  /** Artwork-copy size multiplier (× COPY_SCALES). 1.0 = authored sizes. */
  appleBlobScale: number;
  /** Base rotation-speed multiplier (independent of kick breathing). */
  appleMotionSpeed: number;
  appleFlowMode?: "flow" | "drift";
  /** Staged appearance proof; 0 retains the accepted flow for comparison. */
  appleFlowAppearance?: number;
  /** Prepared appearance controls. Inactive on the original flow/drift. */
  appleSmoothness?: number;
  appleVibrance?: number;
  appleFlowSpeed?: number;
  appleMassCount?: number;
  appleEdgeEntryAmount?: number;
  appleBreathingAmount?: number;
  appleMaxMassWeight?: number;
  /** Master beat-reaction amount (0 = no beat-driven color change). */
  appleReaction: number;
  /** Kick lightness-breath depth multiplier (0 = off). */
  appleKickPulseAmount: number;
  /** Attack/release time scale; default attack 50ms, release 400ms. */
  appleSmoothing: number;
  /** Preview-only display lookahead; default one nominal 60Hz frame. */
  appleLookaheadMs: number;
  appleReactionDarkness?: number;
  appleExpansionAmount?: number;
  /** Dither amplitude in 8-bit output levels, applied at device resolution. */
  appleDitherStrength?: number;
  appleDitherOff?: boolean;
  appleAttackMs?: number;
  appleReleaseMs?: number;
  debugBeatExaggerate?: boolean;
  debugBeatDiagnostics?: boolean;
  debugReactionDifference?: boolean;
}

/** Keep historical flow/drift hue independent of the prepared appearance. */
export function getAmbientHueShift(settings: Pick<AmbientSettings,
  "appleHueShift" | "appleFlowHueShift" | "appleFlowMode" | "appleFlowAppearance" | "appleColorPipeline">): number {
  if (settings.appleFlowMode !== 'drift' && settings.appleColorPipeline === 'cover-statistics') return 0;
  return settings.appleFlowMode !== "drift" && (settings.appleFlowAppearance ?? DEFAULT_AMBIENT_SETTINGS.appleFlowAppearance ?? 0) >= 1
    ? settings.appleFlowHueShift ?? 0
    : settings.appleHueShift;
}

// Apple-style defaults: the poster-derived blurred wash carries the visual
// structure, while the IDW field remains available as a gentle color tint.
// The asymmetric ellipse keeps the lower-left lyric area readable without
// imposing the same symmetric dark-corners shape on every poster.
export const DEFAULT_AMBIENT_SETTINGS: AmbientSettings = {
  debugPerf: false,
  vignetteEnabled: true,
  vignetteCenterX: 0.72,
  vignetteCenterY: 0.28,
  vignetteStartRadius: 0.45,
  vignetteStrength: 0.28,
  vignetteRadiusX: 0.85,
  vignetteRadiusY: 0.8,
  siteSigma: 0.2,
  siteDriftSpeed: 1,
  siteSpread: 0.72,
  posterTone: "auto",
  renderer: "apple",
  appleColorPipeline: "current",
  // Tuned by eye and by measurement against real covers.
  appleSaturation: 1.4,
  appleDarkness: 0.18,
  appleHueShift: 0.18,
  appleFlowHueShift: 0,
  appleBlobScale: 1.05,
  appleMotionSpeed: 1.0,
  appleFlowMode: "drift",
  appleFlowAppearance: 4,
  appleSmoothness: 1,
  appleVibrance: 1,
  appleFlowSpeed: 0.52,
  appleMaxMassWeight: 0.4,
  appleMassCount: 5,
  appleEdgeEntryAmount: 1,
  appleBreathingAmount: 0.1,
  // Twist/blur/resolution values proven to kill the swirl-edge artifact
  // (confirmed fixed at these exact settings; see ambient investigation).
  appleTwistAngle: -2.5,
  appleTwistRadius: 0.6,
  appleResolution: 768,
  ambientQuality: 3,
  appleBlurIterations: 5,
  appleReaction: 1,
  appleKickPulseAmount: 1.0,
  appleSmoothing: 1,
  appleLookaheadMs: 1000 / 60,
  appleReactionDarkness: 0.07,
  appleExpansionAmount: 0.085,
  appleDitherStrength: 0.6,
  appleDitherOff: false,
  appleAttackMs: 50,
  appleReleaseMs: 400,
  debugBeatExaggerate: false,
  debugBeatDiagnostics: false,
};
