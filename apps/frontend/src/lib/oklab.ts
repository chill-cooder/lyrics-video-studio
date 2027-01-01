// src/lib/oklab.ts
//
// sRGB <-> OKLab conversion using Bjorn Ottosson's published constants.
// The exact matrices match the implementations already present (and verified)
// in extractPosterColors.ts and blurImage.ts; they are re-declared here so the
// ambient field can convert palette hexes to OKLab without importing from a
// module that is intentionally left untouched.
//
// Reference values (Bjorn Ottosson, "A perceptual color space for image
// processing"): white #ffffff -> { L: 1.0, a: 0.0, b: 0.0 }, black #000000 ->
// { L: 0.0, a: 0.0, b: 0.0 }, mid gray #808080 -> L ~= 0.598.

export interface Oklab {
  L: number;
  a: number;
  b: number;
}

function srgbToLinear(channel: number): number {
  const c = clamp(channel, 0, 1);
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearToSrgb(channel: number): number {
  const c = clamp(channel, 0, 1);
  return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function rgbToOklab(r: number, g: number, b: number): Oklab {
  const lr = srgbToLinear(r);
  const lg = srgbToLinear(g);
  const lb = srgbToLinear(b);

  const l = 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb;
  const m = 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb;
  const s = 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb;

  const l_ = Math.cbrt(l);
  const m_ = Math.cbrt(m);
  const s_ = Math.cbrt(s);

  return {
    L: 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_,
    a: 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_,
    b: 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_,
  };
}

function oklabToLinearRgb(L: number, a: number, b: number): [number, number, number] {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  return [
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

export function oklabToRgb(L: number, a: number, b: number): [number, number, number] {
  return oklabToLinearRgb(L, a, b).map(linearToSrgb) as [number, number, number];
}

/** Darken the displayed base color without rotating hue or increasing chroma. */
export function darkenOklabToRgb(L: number, a: number, b: number, breath: number): [number, number, number] {
  const base = oklabToRgb(L, a, b);
  if (breath <= 0) return base;
  const lab = rgbToOklab(...base);
  const darkL = lab.L * (1 - 0.12 * clamp(breath, 0, 1));
  const inGamut = (rgb: number[]) => rgb.every(c => c >= 0 && c <= 1);
  let scale = 1;
  if (!inGamut(oklabToLinearRgb(darkL, lab.a, lab.b))) {
    let low = 0, high = 1;
    for (let i = 0; i < 12; i++) {
      const mid = (low + high) / 2;
      if (inGamut(oklabToLinearRgb(darkL, lab.a * mid, lab.b * mid))) low = mid;
      else high = mid;
    }
    scale = low;
  }
  return oklabToRgb(darkL, lab.a * scale, lab.b * scale);
}

function hexToRgb01(hex: string): [number, number, number] {
  const value = hex.trim().replace("#", "");
  const full =
    value.length === 3
      ? value
          .split("")
          .map((d) => d + d)
          .join("")
      : value;
  const int = Number.parseInt(full, 16);
  if (Number.isNaN(int)) return [1, 1, 1];
  const r = full.length === 6 ? (int >> 16) & 255 : (int >>> 24) & 255;
  const g = full.length === 6 ? (int >> 8) & 255 : (int >>> 16) & 255;
  const b = full.length === 6 ? int & 255 : (int >>> 8) & 255;
  return [r / 255, g / 255, b / 255];
}

export function hexToOklab(hex: string): Oklab {
  const [r, g, b] = hexToRgb01(hex);
  return rgbToOklab(r, g, b);
}

function channelToHex(channel: number): string {
  const value = Math.round(clamp(channel, 0, 1) * 255);
  return value.toString(16).padStart(2, "0");
}

export function oklabToHex(L: number, a: number, b: number): string {
  const [r, g, bl] = oklabToRgb(L, a, b);
  return `#${channelToHex(r)}${channelToHex(g)}${channelToHex(bl)}`;
}

export function chromaOf({ a, b }: Oklab): number {
  return Math.hypot(a, b);
}

/**
 * The most-saturated color of a hex palette — the shared "hero" tint used by
 * hook-line emphasis effects (trace/bloom code keeps its own private copy to
 * stay untouched by this chunk; the two are intentionally identical).
 */
export function pickMostVivid(colors: string[]): string {
  let best = colors[0] ?? "#ec4899";
  let bestChroma = -1;
  for (const c of colors) {
    try {
      const chroma = chromaOf(hexToOklab(c));
      if (chroma > bestChroma) {
        bestChroma = chroma;
        best = c;
      }
    } catch {
      // Unparseable color entry — skip it.
    }
  }
  return best;
}

export function setChroma({ L, a, b }: Oklab, target: number): Oklab {
  const c = Math.hypot(a, b);
  if (c < 1e-6) {
    const angle = 0;
    return { L, a: target * Math.cos(angle), b: target * Math.sin(angle) };
  }
  const scale = target / c;
  return { L, a: a * scale, b: b * scale };
}