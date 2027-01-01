// src/lib/extractPosterColors.ts

import { DEFAULT_BACKGROUND_COLORS } from "./ambientColors";
import { loadImage } from "./blurImage";

export interface PosterSwatch {
  label: string;
  hex: string;
  titleTextColor: string;
}

export interface PosterPalette {
  swatches: PosterSwatch[];
  backgroundColors: string[];
}

type OklabColor = {
  L: number;
  a: number;
  b: number;
};

type OklabSample = OklabColor & {
  weight: number;
};

type Cluster = OklabColor & {
  weight: number;
  score: number;
};

const MAX_DIM = 176;
const CLUSTER_COUNT = 10;
const OUTPUT_COLOR_COUNT = 3;

// The poster's dark/black region must cover at least this fraction of the
// image before we report it as a "Shadow" color.
const SHADOW_MIN_COVERAGE = 0.1;

// THE ANTI-DULL RULE. Grays/neutrals must never drive the ambience — a gray
// wash soft-lit over a green poster is literally a desaturation operation,
// which is exactly why the old build looked washed out (Accent was #807777,
// the silver sign frame). Clusters below this chroma are skipped for the
// main 3 slots unless the poster genuinely has nothing more colorful.
const MIN_PALETTE_CHROMA = 0.05;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function smoothstep(t: number): number {
  return t * t * (3 - 2 * t);
}

function srgbToLinear(channel: number): number {
  return channel <= 0.04045
    ? channel / 12.92
    : Math.pow((channel + 0.055) / 1.055, 2.4);
}

function linearToSrgb(channel: number): number {
  return channel <= 0.0031308
    ? channel * 12.92
    : 1.055 * Math.pow(channel, 1 / 2.4) - 0.055;
}

function rgbToOklab(r: number, g: number, b: number): OklabColor {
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

function oklabToRgb(L: number, a: number, b: number): [number, number, number] {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  const r = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const blue = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;

  return [linearToSrgb(r), linearToSrgb(g), linearToSrgb(blue)];
}

function rgbChannelToHex(channel: number): string {
  const value = Math.round(clamp(channel, 0, 1) * 255);
  return value.toString(16).padStart(2, "0");
}

function rgbToHex([r, g, b]: [number, number, number]): string {
  return `#${rgbChannelToHex(r)}${rgbChannelToHex(g)}${rgbChannelToHex(b)}`;
}

function toLch(color: OklabColor): { L: number; C: number; h: number } {
  const C = Math.hypot(color.a, color.b);
  const h = (Math.atan2(color.b, color.a) * 180) / Math.PI;
  return {
    L: color.L,
    C,
    h: (h + 360) % 360,
  };
}

function lchToOklab({ L, C, h }: { L: number; C: number; h: number }): OklabColor {
  const rad = (h * Math.PI) / 180;
  return {
    L,
    a: C * Math.cos(rad),
    b: C * Math.sin(rad),
  };
}

function oklchToHex(L: number, C: number, hDeg: number): string {
  const rad = (hDeg * Math.PI) / 180;

  const inGamut = (chroma: number): boolean => {
    const a = chroma * Math.cos(rad);
    const b = chroma * Math.sin(rad);
    const [r, g, blue] = oklabToRgb(L, a, b);
    const tolerance = 0.004;
    return [r, g, blue].every(
      (channel) => channel >= -tolerance && channel <= 1 + tolerance
    );
  };

  let chroma = C;

  if (!inGamut(chroma)) {
    let low = 0;
    let high = chroma;

    for (let i = 0; i < 14; i++) {
      const mid = (low + high) / 2;
      if (inGamut(mid)) {
        low = mid;
      } else {
        high = mid;
      }
    }

    chroma = low;
  }

  const a = chroma * Math.cos(rad);
  const b = chroma * Math.sin(rad);
  const [r, g, blue] = oklabToRgb(L, a, b);

  return rgbToHex([r, g, blue]);
}

function spatialWeight(x: number, y: number, width: number, height: number): number {
  if (width <= 1 || height <= 1) return 1;

  const nx = (x / (width - 1)) * 2 - 1;
  const ny = (y / (height - 1)) * 2 - 1;
  const distance = Math.hypot(nx, ny);

  const t = clamp((distance - 0.42) / 0.52, 0, 1);
  return 0.18 + 0.82 * smoothstep(t);
}

async function sampleImage(url: string): Promise<OklabSample[]> {
  const img = await loadImage(url);

  const scale = Math.min(1, MAX_DIM / Math.max(img.width, img.height));
  const width = Math.max(24, Math.round(img.width * scale));
  const height = Math.max(24, Math.round(img.height * scale));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context is not available");

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, width, height);

  const imageData = ctx.getImageData(0, 0, width, height);
  const data = imageData.data;

  const preferredSamples: OklabSample[] = [];
  const fallbackSamples: OklabSample[] = [];

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = (y * width + x) * 4;
      const alpha = data[index + 3];

      if (alpha < 220) continue;

      const r = data[index] / 255;
      const g = data[index + 1] / 255;
      const b = data[index + 2] / 255;

      const lab = rgbToOklab(r, g, b);
      const weight = spatialWeight(x, y, width, height);
      const sample: OklabSample = {
        L: lab.L,
        a: lab.a,
        b: lab.b,
        weight,
      };

      fallbackSamples.push(sample);

      const chroma = Math.hypot(lab.a, lab.b);
      const isDark = lab.L < 0.45;

      if (lab.L > 0.96 || lab.L < 0.015) continue;

      // Muddy MID/HIGH-lightness grays get dropped; DARK near-neutrals are
      // kept (that's the poster's black: clothing, mountains, plastic).
      if (!isDark && chroma < 0.014) continue;

      preferredSamples.push(sample);
    }
  }

  if (preferredSamples.length >= 80) {
    return preferredSamples;
  }

  return fallbackSamples;
}

function dist2(a: OklabColor, b: OklabColor): number {
  const dL = a.L - b.L;
  const da = a.a - b.a;
  const db = a.b - b.b;
  return dL * dL + da * da + db * db;
}

function initializeCentroids(samples: OklabSample[], k: number): OklabColor[] {
  const centroids: OklabColor[] = [];

  let first = samples[0];
  let bestScore = -Infinity;

  for (const sample of samples) {
    const chroma = Math.hypot(sample.a, sample.b);
    const score = sample.weight * (chroma + 0.03);

    if (score > bestScore) {
      bestScore = score;
      first = sample;
    }
  }

  centroids.push({ L: first.L, a: first.a, b: first.b });

  while (centroids.length < k) {
    let candidate = samples[0];
    let candidateScore = -Infinity;

    for (const sample of samples) {
      let minDistance = Infinity;

      for (const centroid of centroids) {
        const d = dist2(sample, centroid);
        if (d < minDistance) minDistance = d;
      }

      const chroma = Math.hypot(sample.a, sample.b);
      const score =
        Math.sqrt(minDistance) * (sample.weight + 0.02) * (chroma + 0.02);

      if (score > candidateScore) {
        candidateScore = score;
        candidate = sample;
      }
    }

    centroids.push({ L: candidate.L, a: candidate.a, b: candidate.b });
  }

  return centroids;
}

function kmeans(samples: OklabSample[], k: number): Cluster[] {
  if (samples.length === 0) return [];

  k = Math.min(k, samples.length);

  let centroids = initializeCentroids(samples, k);
  const assignments = new Array<number>(samples.length).fill(0);

  for (let iteration = 0; iteration < 16; iteration++) {
    const sums = Array.from({ length: k }, () => ({ L: 0, a: 0, b: 0, w: 0 }));

    let moved = 0;

    for (let i = 0; i < samples.length; i++) {
      const sample = samples[i];

      let bestCluster = 0;
      let bestDistance = Infinity;

      for (let j = 0; j < k; j++) {
        const d = dist2(sample, centroids[j]);
        if (d < bestDistance) {
          bestDistance = d;
          bestCluster = j;
        }
      }

      if (assignments[i] !== bestCluster) {
        assignments[i] = bestCluster;
        moved++;
      }

      const sum = sums[bestCluster];
      sum.L += sample.L * sample.weight;
      sum.a += sample.a * sample.weight;
      sum.b += sample.b * sample.weight;
      sum.w += sample.weight;
    }

    let maxShift = 0;

    for (let j = 0; j < k; j++) {
      const sum = sums[j];

      if (sum.w > 1e-6) {
        const nextCentroid: OklabColor = {
          L: sum.L / sum.w,
          a: sum.a / sum.w,
          b: sum.b / sum.w,
        };

        const shift = Math.sqrt(dist2(nextCentroid, centroids[j]));
        if (shift > maxShift) maxShift = shift;

        centroids[j] = nextCentroid;
      } else {
        let candidate = samples[0];
        let bestScore = -Infinity;

        for (const sample of samples) {
          let minDistance = Infinity;

          for (const centroid of centroids) {
            const d = dist2(sample, centroid);
            if (d < minDistance) minDistance = d;
          }

          if (minDistance > bestScore) {
            bestScore = minDistance;
            candidate = sample;
          }
        }

        centroids[j] = { L: candidate.L, a: candidate.a, b: candidate.b };
      }
    }

    if (maxShift < 0.0008 || moved === 0) break;
  }

  const finalSums = Array.from({ length: k }, () => ({ L: 0, a: 0, b: 0, w: 0 }));

  for (let i = 0; i < samples.length; i++) {
    const clusterIndex = assignments[i] ?? 0;
    const sample = samples[i];
    const sum = finalSums[clusterIndex];

    sum.L += sample.L * sample.weight;
    sum.a += sample.a * sample.weight;
    sum.b += sample.b * sample.weight;
    sum.w += sample.weight;
  }

  const clusters: Cluster[] = [];

  for (let j = 0; j < k; j++) {
    const sum = finalSums[j];
    if (sum.w <= 1e-6) continue;

    const L = sum.L / sum.w;
    const a = sum.a / sum.w;
    const b = sum.b / sum.w;
    const chroma = Math.hypot(a, b);
    const weight = sum.w;

    const score = weight * (0.05 + chroma);

    clusters.push({ L, a, b, weight, score });
  }

  return clusters.sort((a, b) => b.score - a.score);
}

function hueDistance(h1: number, h2: number): number {
  const d = Math.abs(h1 - h2) % 360;
  return d > 180 ? 360 - d : d;
}

function selectLabs(clusters: Cluster[], count: number): OklabColor[] {
  if (clusters.length === 0) return [];

  // Prefer clusters that are both light enough AND colorful enough to carry
  // the ambience. Grays (silver frames, concrete, fog) are excluded here —
  // they only ever desaturate the result.
  const colorful = clusters.filter((c) => {
    const lch = toLch(c);
    return c.L >= 0.4 && lch.C >= MIN_PALETTE_CHROMA;
  });

  let pool: Cluster[] = colorful;
  if (pool.length < count) pool = clusters.filter((c) => c.L >= 0.4);
  if (pool.length < count) pool = clusters;

  const chosen: Cluster[] = [];

  for (const cluster of pool) {
    if (chosen.length === 0) {
      chosen.push(cluster);
      continue;
    }

    const clusterHue = toLch(cluster).h;

    const isDistinct = chosen.every((existing) => {
      const existingHue = toLch(existing).h;
      const labDistance = Math.sqrt(dist2(cluster, existing));
      const hDistance = hueDistance(clusterHue, existingHue);

      return labDistance > 0.08 || hDistance > 34;
    });

    if (isDistinct) chosen.push(cluster);
    if (chosen.length >= count) break;
  }

  const labs: OklabColor[] = chosen.map(({ L, a, b }) => ({ L, a, b }));
  if (labs.length === 0) return [];

  const base = toLch(labs[0]);
  const isGray = base.C < 0.02;

  const shifts = [34, -34, 62, -62, 98, -98, 140];
  let shiftIndex = 0;

  while (labs.length < count && shiftIndex < shifts.length) {
    const shift = shifts[shiftIndex++]!;

    const lightnessOffset =
      labs.length === 1 ? 0.05 : labs.length === 2 ? -0.05 : 0.09;

    const nextL = clamp(base.L + lightnessOffset, 0.3, 0.84);
    const nextC = isGray ? base.C : clamp(base.C * 0.92, 0.03, 0.19);

    labs.push(lchToOklab({ L: nextL, C: nextC, h: base.h + shift }));
  }

  return labs.slice(0, count);
}

function fitColor(color: OklabColor): string {
  const { L, C, h } = toLch(color);

  let nextL = L;

  if (nextL < 0.38) nextL = 0.4;
  else if (nextL > 0.8) nextL = 0.78;

  nextL = clamp(nextL, 0.3, 0.84);

  const isMuted = C < 0.02;

  const boostedC = C * (isMuted ? 1.1 : 1.32);
  const nextC = clamp(boostedC, isMuted ? 0 : 0.045, 0.22);

  return oklchToHex(nextL, nextC, h);
}

function selectShadow(clusters: Cluster[]): Cluster | null {
  const totalWeight = clusters.reduce((sum, c) => sum + c.weight, 0);
  const candidates = clusters.filter(
    (c) => c.weight >= totalWeight * SHADOW_MIN_COVERAGE && c.L < 0.45
  );
  if (candidates.length === 0) return null;
  return candidates.sort((a, b) => a.L - b.L)[0] ?? null;
}

function fitShadow(color: OklabColor): string {
  const { L, C, h } = toLch(color);
  return oklchToHex(clamp(L, 0.08, 0.26), clamp(C * 0.7, 0, 0.08), h);
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const value = hex.replace("#", "");
  const int = Number.parseInt(value, 16);

  return {
    r: (int >> 16) & 255,
    g: (int >> 8) & 255,
    b: int & 255,
  };
}

function channelToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function relativeLuminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);

  return (
    0.2126 * channelToLinear(r) +
    0.7152 * channelToLinear(g) +
    0.0722 * channelToLinear(b)
  );
}

function titleTextColorForHex(hex: string): string {
  return relativeLuminance(hex) > 0.52 ? "#111111" : "#ffffff";
}

function selectPop(clusters: Cluster[], selected: OklabColor[]): Cluster | null {
  const totalWeight = clusters.reduce((sum, c) => sum + c.weight, 0);
  const candidates = clusters
    .filter((c) => c.weight >= totalWeight * 0.02)
    .filter((c) => toLch(c).C >= 0.1)
    .sort((a, b) => toLch(b).C - toLch(a).C);
  for (const candidate of candidates) {
    const hue = toLch(candidate).h;
    const already = selected.some(
      (s) =>
        hueDistance(hue, toLch(s).h) < 20 &&
        Math.sqrt(dist2(candidate, s)) < 0.06
    );
    if (!already) return candidate;
  }
  return null;
}

export async function extractPosterPalette(
  imageUrl: string
): Promise<PosterPalette> {
  try {
    const samples = await sampleImage(imageUrl);
    const clusters = kmeans(samples, CLUSTER_COUNT);
    const selected = selectLabs(clusters, OUTPUT_COLOR_COUNT);

    let backgroundColors = selected.map((lab) => fitColor(lab));

    if (backgroundColors.length === 0) {
      backgroundColors = [...DEFAULT_BACKGROUND_COLORS];
    }

    while (backgroundColors.length < OUTPUT_COLOR_COUNT) {
      const fallback =
        DEFAULT_BACKGROUND_COLORS[
          backgroundColors.length % DEFAULT_BACKGROUND_COLORS.length
        ] ?? "#7c3aed";

      backgroundColors.push(fallback);
    }

    backgroundColors = backgroundColors.slice(0, OUTPUT_COLOR_COUNT);

    const shadow = selectShadow(clusters);
    if (shadow) {
      backgroundColors.push(fitShadow(shadow));
    }

    const pop = selectPop(clusters, selected);
    if (pop) {
      backgroundColors.push(fitColor(pop));
    }

    const labels = ["Dominant", "Secondary", "Accent", "Shadow"];

    const swatches: PosterSwatch[] = backgroundColors.slice(0, 4).map((hex, index) => ({
      label: labels[index] ?? `Color ${index + 1}`,
      hex,
      titleTextColor: titleTextColorForHex(hex),
    }));

    return { swatches, backgroundColors };
  } catch (error) {
    console.error("Poster palette extraction failed:", error);

    const backgroundColors = DEFAULT_BACKGROUND_COLORS.slice(
      0,
      OUTPUT_COLOR_COUNT
    );

    const labels = ["Default 1", "Default 2", "Default 3"];

    return {
      swatches: backgroundColors.map((hex, index) => ({
        label: labels[index] ?? `Default ${index + 1}`,
        hex,
        titleTextColor: titleTextColorForHex(hex),
      })),
      backgroundColors,
    };
  }
}