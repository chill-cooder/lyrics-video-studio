import { DEFAULT_BACKGROUND_COLORS } from "./ambientColors";

export const WASH_SIZE = 96;
export const BLUR_PX = 10;
export const STEP = 256;
export const EXPORT_SIZE = 1600;

const TARGET_LUMA = 0.3;
// Keep the poster's regional colors intact. The previous 30% mean pull plus
// rotated copies flattened the source into a palette wash before rendering.
const FIELD_MIX = 0.08;

export function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not decode image"));
    img.src = url;
  });
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

function makeCanvas(size: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  return canvas;
}

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearToSrgb(c: number): number {
  return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

function rgbToOklab(r: number, g: number, b: number): [number, number, number] & { a: number; b: number } {
  const lr = srgbToLinear(r);
  const lg = srgbToLinear(g);
  const lb = srgbToLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bVal = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const tuple = [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a,
    bVal,
  ] as [number, number, number] & { a: number; b: number };
  tuple.a = a;
  tuple.b = bVal;
  return tuple;
}

function oklabToRgb(L: number, a: number, b: number): [number, number, number] {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;
  return [
    linearToSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    linearToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    linearToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

function drawFullFrame(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  size: number
): void {
  // This is a deliberately blurred color field, so preserving every source
  // region is more valuable than preserving the poster's exact aspect ratio.
  // Stretching the low-resolution wash avoids the large center crop caused by
  // cover-fitting a square texture into a wide preview.
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, size, size);
}

function blurInto(
  ctx: CanvasRenderingContext2D,
  source: HTMLCanvasElement,
  size: number
): void {
  if (typeof ctx.filter === "string") {
    ctx.filter = `blur(${BLUR_PX}px)`;
    ctx.drawImage(source, 0, 0);
    ctx.filter = "none";
    return;
  }
  const mid = makeCanvas(48);
  mid.getContext("2d")!.drawImage(source, 0, 0, 48, 48);
  const tiny = makeCanvas(24);
  tiny.getContext("2d")!.drawImage(mid, 0, 0, 24, 24);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(tiny, 0, 0, 24, 24, 0, 0, size, size);
}

/**
 * Dev/measurement kill-switches for the wash grade. Both default to true —
 * the shipped pipeline — so omitting the object reproduces current behavior
 * exactly. The ambient-lab harness toggles them to attribute brightness and
 * chroma inflation to specific grade steps.
 */
export interface WashGradeOptions {
  exposure?: boolean;
  chromaBoost?: boolean;
}

function gradeWash(
  ctx: CanvasRenderingContext2D,
  size: number,
  gradeOptions?: WashGradeOptions
): void {
  const useExposure = gradeOptions?.exposure !== false;
  const useChromaBoost = gradeOptions?.chromaBoost !== false;
  const imageData = ctx.getImageData(0, 0, size, size);
  const data = imageData.data;
  const pixelCount = data.length / 4;

  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  for (let i = 0; i < data.length; i += 4) {
    sumR += data[i];
    sumG += data[i + 1];
    sumB += data[i + 2];
  }
  const meanR = sumR / pixelCount / 255;
  const meanG = sumG / pixelCount / 255;
  const meanB = sumB / pixelCount / 255;
  const meanLuma = 0.2126 * meanR + 0.7152 * meanG + 0.0722 * meanB;

  // Apple desaturates bright fields slightly and keeps dark fields
  // just chromatic enough to glow.
  const chromaGain = useChromaBoost
    ? meanLuma > 0.35
      ? 1.0
      : 0.9 + 0.3 * clamp01((0.35 - meanLuma) / 0.28)
    : 1.0;

  // Apple-style compressive luminance curve: bright fields get pulled
  // down hard (skies never stay neon), dark fields get only a gentle
  // lift (black posters stay charcoal), mid fields stay put.
  const ratio = Math.max(meanLuma, 0.01) / TARGET_LUMA;
  const exposure = useExposure
    ? Math.min(
        1.6,
        Math.max(0.55, ratio > 1 ? Math.pow(ratio, -0.55) : Math.pow(ratio, -0.25))
      )
    : 1;

  for (let i = 0; i < data.length; i += 4) {
    let r = data[i] / 255;
    let g = data[i + 1] / 255;
    let b = data[i + 2] / 255;

    r += (meanR - r) * FIELD_MIX;
    g += (meanG - g) * FIELD_MIX;
    b += (meanB - b) * FIELD_MIX;

    r = clamp01(r * exposure);
    g = clamp01(g * exposure);
    b = clamp01(b * exposure);

    const [L, A, B] = rgbToOklab(r, g, b);
    const [cr, cg, cb] = oklabToRgb(L, A * chromaGain, B * chromaGain);

    data[i] = clamp01(cr) * 255;
    data[i + 1] = clamp01(cg) * 255;
    data[i + 2] = clamp01(cb) * 255;
  }

  ctx.putImageData(imageData, 0, 0);
}

async function encodeWash(
  drawBase: (ctx: CanvasRenderingContext2D, size: number) => void,
  gradeOptions?: WashGradeOptions
): Promise<string> {
  const base = makeCanvas(WASH_SIZE);
  drawBase(base.getContext("2d")!, WASH_SIZE);

  const blurred = makeCanvas(WASH_SIZE);
  blurInto(blurred.getContext("2d")!, base, WASH_SIZE);

  gradeWash(blurred.getContext("2d")!, WASH_SIZE, gradeOptions);

  const step = makeCanvas(STEP);
  const stx = step.getContext("2d")!;
  stx.imageSmoothingEnabled = true;
  stx.imageSmoothingQuality = "high";
  stx.drawImage(blurred, 0, 0, WASH_SIZE, WASH_SIZE, 0, 0, STEP, STEP);

  const exportCanvas = makeCanvas(EXPORT_SIZE);
  const ctx = exportCanvas.getContext("2d")!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(step, 0, 0, STEP, STEP, 0, 0, EXPORT_SIZE, EXPORT_SIZE);

  const blob = await new Promise<Blob | null>((resolve) =>
    exportCanvas.toBlob(resolve, "image/png")
  );
  if (!blob) throw new Error("Could not encode background image");
  return URL.createObjectURL(blob);
}

export async function generateBlurredBackground(
  sourceUrl: string,
  gradeOptions?: WashGradeOptions
): Promise<string> {
  const img = await loadImage(sourceUrl);
  return encodeWash((ctx, size) => drawFullFrame(ctx, img, size), gradeOptions);
}

export async function generateDefaultBackground(): Promise<string> {
  return encodeWash((ctx, size) => {
    const gradient = ctx.createLinearGradient(0, 0, size, size);
    const stops = 1 / (DEFAULT_BACKGROUND_COLORS.length - 1);
    DEFAULT_BACKGROUND_COLORS.forEach((hex, i) =>
      gradient.addColorStop(i * stops, hex)
    );
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);
  });
}
