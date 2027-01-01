import { artworkLab, type CoverStatistics } from './ambientArtworkSource';

/** Six coefficients selected by nested LOO on 25 known fitting covers.
 * The user's hidden covers have not been used. See the refit report. */
export const COVER_STATISTICS_MODEL = {
  lightnessIntercept: .1629209001828015,
  lightnessSlope: .15718382690465293,
  meanLightnessSlope: .2590456117552842,
  chromaSlope: .4786447851787119,
  chromaShape: .6780915059582846,
  chromaModel: 'power',
  targetStd: .041982817031999284,
} as const;
export type CoverStatisticsModel = { lightnessIntercept: number; lightnessSlope: number; meanLightnessSlope: number;
  chromaSlope: number; chromaShape: number; chromaModel: 'origin' | 'power' | 'saturating' | 'geometric'; targetStd: number };

/** User-specified domain bounds, fixed before cross-validation, not fitted
 * coefficients. Pixel grading also enforces them through motion/Vibrance. */
// Leave .0015 chroma headroom below the neutral display bound for the final
// half-float/dither/RGB8 rounding. This is a fixed quantization allowance,
// not a coefficient learned from the fitting or hidden covers.
export function coverChromaLimit(meanChroma: number) { return meanChroma < .01 ? .0135 : .167; }
export function predictCoverChroma(cover: CoverStatistics, model: CoverStatisticsModel = COVER_STATISTICS_MODEL) {
  const x = cover.meanChroma;
  const value = model.chromaModel === 'power' ? model.chromaSlope * x ** model.chromaShape
    : model.chromaModel === 'saturating' ? model.chromaSlope * x / (1 + model.chromaShape * x)
    : model.chromaModel === 'geometric' ? model.chromaSlope * Math.sqrt(x * cover.chroma90) : model.chromaSlope * x;
  return Math.min(coverChromaLimit(x), value);
}

export type CanonicalFieldStatistics = { meanLightness: number; stdLightness: number; chroma90: number };
export function measureCanonicalField(rgb: Float32Array): CanonicalFieldStatistics {
  let sum = 0, squares = 0;
  const chroma: number[] = [];
  for (let i = 0; i < rgb.length; i += 3) {
    const lab = artworkLab(rgb[i], rgb[i + 1], rgb[i + 2]);
    sum += lab[0]; squares += lab[0] * lab[0];
    chroma.push(Math.hypot(lab[1], lab[2]));
  }
  const count = chroma.length, meanLightness = sum / Math.max(1, count);
  chroma.sort((a, b) => a - b);
  const index = (count - 1) * .9, lower = Math.max(0, Math.floor(index));
  return { meanLightness, stdLightness: Math.sqrt(Math.max(0, squares / Math.max(1, count) - meanLightness ** 2)),
    chroma90: count ? chroma[lower] + (chroma[Math.ceil(index)] - chroma[lower]) * (index - lower) : 0 };
}

export function resolveCoverStatisticsColor(cover: CoverStatistics, field: CanonicalFieldStatistics,
  model: CoverStatisticsModel = COVER_STATISTICS_MODEL) {
  const black = cover.maxLightness < 1e-8;
  return {
    targetLightness: black ? 0 : model.lightnessIntercept + model.lightnessSlope * cover.lightness25 + model.meanLightnessSlope * cover.meanLightness,
    lightnessGain: black || field.stdLightness < 1e-8 ? 0 : Math.min(3, model.targetStd / field.stdLightness),
    chromaGain: black || cover.meanChroma < 1e-6 || field.chroma90 < 1e-8 ? 0 : predictCoverChroma(cover, model) / field.chroma90,
  };
}

export function halfFloatValue(bits: number) {
  const sign = bits & 0x8000 ? -1 : 1, exponent = bits >>> 10 & 31, fraction = bits & 1023;
  return exponent === 0 ? sign * fraction * 2 ** -24 : exponent === 31 ? fraction ? NaN : sign * Infinity
    : sign * (1 + fraction / 1024) * 2 ** (exponent - 15);
}
