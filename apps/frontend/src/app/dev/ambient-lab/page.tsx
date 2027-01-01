"use client";

/**
 * DEV-ONLY measurement harness for the ambient background.
 *
 * Renders the real AmbientBackground (or isolated layers of it) over a
 * synthesized stand-in poster, then exposes in-page measurement hooks the
 * CDP driver script (scripts/measure-ambient.mjs) screenshots and reads:
 *
 *   window.__labReady      — true once palette + wash + field have settled
 *   window.__labMeasure(b64) — OKLab stats of a base64 PNG (the screenshot)
 *   window.__labRawStats() — stats of the raw poster downscaled (honest blur)
 *   window.__labInfo()     — palette hexes + active config
 *   window.__beatTracks    — { sample(t), kickHits, duration } — present only
 *                           with ?beats=<same-origin JSON from
 *                           scripts/analyze-song.mjs; used by the kick-luminance
 *                           check harness to drive render() along a real
 *                           song's precomputed beat tracks.
 *
 * Query params: ?poster=1|2|3&layers=all|wash|field&exposure=1|0&chroma=1|0
 *   &renderer=apple|legacy&sat=<n>&dark=<n>&twistA=<rad>&twistR=<f>&res=<px>
 *   &iters=<n>&paused=1&posterFile=<same-origin image URL, e.g.
 *   /dev-posters/poster1.jpg — real artwork instead of the synthesized poster>
 *   &beats=<same-origin JSON URL, e.g. /dev-beats/song.json>
 * Motion is forced to reduced (framer MotionConfig) so every layer is frozen
 * at t=0 and screenshots are deterministic.
 */

import { useEffect, useMemo, useState } from "react";
import { MotionConfig } from "framer-motion";
import AmbientBackground from "../../../components/AmbientBackground";
import AmbientControls from "../../../components/AmbientControls";
import AmbientProofPanel from "../../../components/AmbientProofPanel";
import { DEFAULT_AMBIENT_SETTINGS } from "../../../lib/ambientSettings";
import { buildAmbientBeatTracks } from "../../../lib/ambientBeatTracks";
import { generateBlurredBackground } from "../../../lib/blurImage";
import { extractPosterPalette } from "../../../lib/extractPosterColors";
import type { BeatAnalysis } from "../../../hooks/useBeatSync";

// ---------------------------------------------------------------------------
// Deterministic poster synthesis. These stand in for the three real posters
// described in the investigation brief (no real assets exist in the repo).
// ---------------------------------------------------------------------------

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const POSTER_W = 900;
const POSTER_H = 1350;

function noiseTile(size: number, alpha: number, seed: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  const ctx = c.getContext("2d")!;
  const img = ctx.createImageData(size, size);
  const rnd = mulberry32(seed);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = 128 + (rnd() * 2 - 1) * 128;
    img.data[i] = v;
    img.data[i + 1] = v;
    img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const out = document.createElement("canvas");
  out.width = size;
  out.height = size;
  const octx = out.getContext("2d")!;
  octx.globalAlpha = alpha;
  octx.drawImage(c, 0, 0);
  return out;
}

function grainOverlay(ctx: CanvasRenderingContext2D, w: number, h: number, seed: number, alpha: number): void {
  const tile = noiseTile(160, 1, seed);
  const pattern = ctx.createPattern(tile, "repeat")!;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.globalCompositeOperation = "overlay";
  ctx.fillStyle = pattern;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();
}

/** Poster 1: near-black night scene, black jacket/car/panthers, tiny orange/red accents. */
function drawPoster1(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  ctx.fillStyle = "#171310";
  ctx.fillRect(0, 0, w, h);

  // Car body: slightly lighter warm band across the lower third.
  const carGrad = ctx.createLinearGradient(0, h * 0.62, 0, h);
  carGrad.addColorStop(0, "#1d1713");
  carGrad.addColorStop(1, "#0f0c0a");
  ctx.fillStyle = carGrad;
  ctx.fillRect(0, h * 0.62, w, h * 0.38);

  // Man in black jacket: mid-charcoal silhouette, center.
  ctx.fillStyle = "#231c17";
  ctx.beginPath();
  ctx.ellipse(w * 0.5, h * 0.42, w * 0.16, h * 0.17, 0, 0, Math.PI * 2);
  ctx.fill();
  // Head/face hint — small warm skin region.
  ctx.fillStyle = "#5c4032";
  ctx.beginPath();
  ctx.ellipse(w * 0.5, h * 0.26, w * 0.05, h * 0.05, 0, 0, Math.PI * 2);
  ctx.fill();

  // Black panthers flanking (a touch lighter than the base so they exist).
  ctx.fillStyle = "#1c1714";
  ctx.beginPath();
  ctx.ellipse(w * 0.18, h * 0.55, w * 0.13, h * 0.07, -0.15, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(w * 0.83, h * 0.58, w * 0.12, h * 0.065, 0.12, 0, Math.PI * 2);
  ctx.fill();

  // Small orange/red accents: glow spot + tail lights + rim light.
  const glow = ctx.createRadialGradient(w * 0.62, h * 0.5, 2, w * 0.62, h * 0.5, w * 0.1);
  glow.addColorStop(0, "rgba(214,106,26,0.85)");
  glow.addColorStop(0.4, "rgba(160,66,16,0.4)");
  glow.addColorStop(1, "rgba(120,45,10,0)");
  ctx.fillStyle = glow;
  ctx.fillRect(w * 0.5, h * 0.38, w * 0.26, h * 0.24);

  ctx.fillStyle = "rgba(196,52,24,0.95)";
  ctx.beginPath();
  ctx.arc(w * 0.78, h * 0.66, w * 0.012, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(w * 0.70, h * 0.665, w * 0.009, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = "rgba(214,120,30,0.55)";
  ctx.lineWidth = w * 0.004;
  ctx.beginPath();
  ctx.moveTo(w * 0.36, h * 0.34);
  ctx.quadraticCurveTo(w * 0.42, h * 0.3, w * 0.47, h * 0.33);
  ctx.stroke();

  grainOverlay(ctx, w, h, 101, 0.05);
}

/** Poster 2: vivid orange sunset sky above a dark rocky mountain. */
function drawPoster2(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const sky = ctx.createLinearGradient(0, 0, 0, h * 0.58);
  sky.addColorStop(0, "#e8760c");
  sky.addColorStop(0.6, "#cf650d");
  sky.addColorStop(1, "#b0540d");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);

  // Sun glow upper-center.
  const sun = ctx.createRadialGradient(w * 0.5, h * 0.16, 4, w * 0.5, h * 0.16, w * 0.3);
  sun.addColorStop(0, "rgba(255,170,50,0.5)");
  sun.addColorStop(1, "rgba(255,170,50,0)");
  ctx.fillStyle = sun;
  ctx.fillRect(0, 0, w, h * 0.5);

  // Far ridge.
  ctx.fillStyle = "#241a12";
  ctx.beginPath();
  ctx.moveTo(0, h * 0.55);
  ctx.lineTo(w * 0.12, h * 0.47);
  ctx.lineTo(w * 0.3, h * 0.53);
  ctx.lineTo(w * 0.52, h * 0.44);
  ctx.lineTo(w * 0.74, h * 0.52);
  ctx.lineTo(w * 0.9, h * 0.46);
  ctx.lineTo(w, h * 0.53);
  ctx.lineTo(w, h);
  ctx.lineTo(0, h);
  ctx.closePath();
  ctx.fill();

  // Near mountain (darker, jagged).
  ctx.fillStyle = "#171009";
  ctx.beginPath();
  ctx.moveTo(0, h * 0.64);
  ctx.lineTo(w * 0.18, h * 0.56);
  ctx.lineTo(w * 0.38, h * 0.66);
  ctx.lineTo(w * 0.6, h * 0.55);
  ctx.lineTo(w * 0.82, h * 0.65);
  ctx.lineTo(w, h * 0.58);
  ctx.lineTo(w, h);
  ctx.lineTo(0, h);
  ctx.closePath();
  ctx.fill();

  // Foreground floor, near-black.
  const floor = ctx.createLinearGradient(0, h * 0.8, 0, h);
  floor.addColorStop(0, "#100b07");
  floor.addColorStop(1, "#0b0806");
  ctx.fillStyle = floor;
  ctx.fillRect(0, h * 0.8, w, h * 0.2);

  grainOverlay(ctx, w, h, 202, 0.04);
}

/** Poster 3: red field, dripping yellow-orange letters, dark-haired face, black border. */
function drawPoster3(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  ctx.fillStyle = "#0a0808";
  ctx.fillRect(0, 0, w, h);
  // Deep muted crimson field, NOT brick red — Apple keeps this dark.
  ctx.fillStyle = "#571310";
  ctx.fillRect(w * 0.13, h * 0.08, w * 0.74, h * 0.84);

  const rnd = mulberry32(303);
  // Blocky letter bars with drips across the upper half.
  const rows = [
    { y: 0.2, barH: 0.07, color: "#c26d10" },
    { y: 0.3, barH: 0.07, color: "#d67d12" },
    { y: 0.4, barH: 0.07, color: "#c86f0e" },
  ];
  for (const row of rows) {
    let x = w * 0.16;
    while (x < w * 0.84) {
      const bw = w * (0.04 + rnd() * 0.09);
      ctx.fillStyle = row.color;
      ctx.fillRect(x, h * row.y, bw * 0.82, h * row.barH);
      // Drip
      if (rnd() < 0.5) {
        ctx.fillRect(x + bw * 0.2, h * row.y + h * row.barH, bw * 0.14, h * (0.02 + rnd() * 0.06));
      }
      x += bw + w * 0.015;
    }
  }

  // Face: skin oval, black hair cap, black beard.
  const cx = w * 0.5;
  const cy = h * 0.7;
  ctx.fillStyle = "#6e4028";
  ctx.beginPath();
  ctx.ellipse(cx, cy, w * 0.15, h * 0.13, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#0f0c0b";
  ctx.beginPath();
  ctx.ellipse(cx, cy - h * 0.055, w * 0.155, h * 0.065, 0, Math.PI, 0);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(cx, cy + h * 0.085, w * 0.13, h * 0.05, 0, 0, Math.PI * 2);
  ctx.fill();

  grainOverlay(ctx, w, h, 303, 0.04);
}

const POSTER_DRAWERS: Record<string, (ctx: CanvasRenderingContext2D, w: number, h: number) => void> = {
  "1": drawPoster1,
  "2": drawPoster2,
  "3": drawPoster3,
};

function makePosterCanvas(id: string): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = POSTER_W;
  c.height = POSTER_H;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  (POSTER_DRAWERS[id] ?? drawPoster1)(ctx, POSTER_W, POSTER_H);
  return c;
}

// ---------------------------------------------------------------------------
// OKLab statistics.
// ---------------------------------------------------------------------------

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function computeStats(data: Uint8ClampedArray, w: number, h: number) {
  let sumL = 0;
  let sumA = 0;
  let sumB = 0;
  let sumC = 0;
  let sumR = 0;
  let sumG = 0;
  let sumB8 = 0;
  const n = w * h;
  const grid = Array.from({ length: 9 }, () => ({ L: 0, C: 0, n: 0 }));

  for (let y = 0; y < h; y++) {
    const gy = Math.min(2, Math.floor((y / h) * 3));
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const r = data[i] / 255;
      const g = data[i + 1] / 255;
      const b = data[i + 2] / 255;
      sumR += data[i];
      sumG += data[i + 1];
      sumB8 += data[i + 2];

      const lr = srgbToLinear(r);
      const lg = srgbToLinear(g);
      const lb = srgbToLinear(b);
      const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
      const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
      const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
      const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
      const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
      const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
      const C = Math.hypot(A, B);

      sumL += L;
      sumA += A;
      sumB += B;
      sumC += C;
      const gx = Math.min(2, Math.floor((x / w) * 3));
      const cell = grid[gy * 3 + gx]!;
      cell.L += L;
      cell.C += C;
      cell.n += 1;
    }
  }

  const meanA = sumA / n;
  const meanB = sumB / n;
  const hex = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
  return {
    meanL: sumL / n,
    meanChroma: sumC / n,
    meanHueDeg: ((Math.atan2(meanB, meanA) * 180) / Math.PI + 360) % 360,
    meanHex: `#${hex(sumR / n)}${hex(sumG / n)}${hex(sumB8 / n)}`,
    gridL: grid.map((c) => c.L / c.n),
    gridC: grid.map((c) => c.C / c.n),
    w,
    h,
  };
}

// ---------------------------------------------------------------------------
// Harness component.
// ---------------------------------------------------------------------------

type LabState = {
  posterId: string;
  layers: string;
  washUrl: string | null;
  posterUrl: string | null;
  colors: string[];
};

export default function AmbientLabPage() {
  const [state, setState] = useState<LabState | null>(null);
  const [bump, setBump] = useState(0);
  const [config, setConfig] = useState({
    layers: "all",
    exposure: true,
    chromaBoost: true,
    renderer: "legacy" as "legacy" | "apple",
    sat: DEFAULT_AMBIENT_SETTINGS.appleSaturation,
    dark: DEFAULT_AMBIENT_SETTINGS.appleDarkness,
    hue: DEFAULT_AMBIENT_SETTINGS.appleHueShift,
    blob: DEFAULT_AMBIENT_SETTINGS.appleBlobScale,
    speed: DEFAULT_AMBIENT_SETTINGS.appleMotionSpeed,
    flowMode: "flow" as "flow" | "drift",
    colorPipeline: 'current' as 'current' | 'cover-statistics',
    appearance: 0,
    smoothness: .9,
    vibrance: 1,
    controls: false,
    proof: false,
    twistA: DEFAULT_AMBIENT_SETTINGS.appleTwistAngle,
    twistR: DEFAULT_AMBIENT_SETTINGS.appleTwistRadius,
    res: DEFAULT_AMBIENT_SETTINGS.appleResolution,
    iters: undefined as number | undefined,
    paused: false,
  });
  const posterCanvasRef = useMemo(
    () => ({ current: null as HTMLCanvasElement | null }),
    []
  );

  useEffect(() => {
    let alive = true;
    const params = new URLSearchParams(window.location.search);
    const posterId = params.get("poster") ?? "1";
    const posterFile = params.get("posterFile");
    const layers = params.get("layers") ?? "all";
    const exposure = params.get("exposure") !== "0";
    const chromaBoost = params.get("chroma") !== "0";
    const renderer = params.get("renderer") === "apple" ? "apple" : "legacy";
    const num = (key: string, fallback: number) => {
      const v = params.get(key);
      return v !== null && isFinite(Number(v)) ? Number(v) : fallback;
    };
    setConfig({
      layers,
      exposure,
      chromaBoost,
      renderer,
      sat: num("sat", DEFAULT_AMBIENT_SETTINGS.appleSaturation),
      dark: num("dark", DEFAULT_AMBIENT_SETTINGS.appleDarkness),
      hue: num("hue", (params.get('colorSource') === 'cover-statistics' || num("appearance", 0)>=1) && params.get("flow") !== "drift" ? 0 : DEFAULT_AMBIENT_SETTINGS.appleHueShift),
      blob: num("blob", DEFAULT_AMBIENT_SETTINGS.appleBlobScale),
      speed: num("speed", DEFAULT_AMBIENT_SETTINGS.appleMotionSpeed),
      flowMode: params.get("flow") === "drift" ? "drift" : "flow",
      colorPipeline: params.get('colorSource') === 'cover-statistics' ? 'cover-statistics' : 'current',
      appearance: num("appearance", 0),
      smoothness: num("smoothness", .9),
      vibrance: num("vibrance", 1),
      controls: params.get("controls") === "1",
      proof: params.get("proof") === "1",
      twistA: num("twistA", DEFAULT_AMBIENT_SETTINGS.appleTwistAngle),
      twistR: num("twistR", DEFAULT_AMBIENT_SETTINGS.appleTwistRadius),
      res: num("res", DEFAULT_AMBIENT_SETTINGS.appleResolution),
      iters: params.get("iters") !== null && isFinite(Number(params.get("iters")))
        ? Math.max(1, Math.round(Number(params.get("iters"))))
        : undefined,
      paused: params.get("paused") === "1",
    });

    // Beats mode: load a saved beat analysis and expose the
    // same precomputed tracks the live app builds, so the CDP harness can
    // drive __appleRenderer.render() along a real song's beat timeline
    // (see scripts/check-kick-luminance.mjs). Dev harness only.
    const beatsUrl = params.get("beats");
    if (beatsUrl) {
      fetch(beatsUrl)
        .then((r) => r.json())
        .then((analysis: BeatAnalysis) => {
          if (!alive) return;
          const tracks = buildAmbientBeatTracks(
            analysis,
            DEFAULT_AMBIENT_SETTINGS.appleSmoothing
          );
          if (!tracks) return;
          (window as unknown as Record<string, unknown>).__beatTracks = {
            sample: tracks.sample,
            kickHits: analysis.bands?.kick?.hits ?? [],
            duration: analysis.duration_seconds,
          };
        })
        .catch((err) => console.error("[ambient-lab] beats fixture failed:", err));
    }

    const runPipeline = (poster: HTMLCanvasElement, posterUrl: string) => {
      posterCanvasRef.current = poster;
      Promise.all([
        extractPosterPalette(posterUrl),
        generateBlurredBackground(posterUrl, { exposure, chromaBoost }),
      ]).then(([palette, washUrl]) => {
        if (!alive) return;
        setState({ posterId, layers, washUrl, posterUrl, colors: palette.backgroundColors });
        // AmbientBackground measures washLuma/washSat asynchronously off the
        // wash image; under reduced motion the field only re-renders when the
        // settings identity changes, so bump it once that has settled.
        window.setTimeout(() => setBump((b) => b + 1), 900);
        window.setTimeout(() => {
          (window as unknown as { __labReady?: boolean }).__labReady = true;
        }, 1400);
      });
    };

    if (posterFile) {
      // Real-artwork mode: load the file (same-origin, e.g. /dev-posters/*),
      // mirror it into a canvas for the raw-stat probes.
      const img = new Image();
      img.onload = () => {
        if (!alive) return;
        const c = document.createElement("canvas");
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        c.getContext("2d", { willReadFrequently: true })!.drawImage(img, 0, 0);
        runPipeline(c, posterFile);
      };
      img.onerror = () => {
        if (!alive) return;
        const poster = makePosterCanvas(posterId);
        runPipeline(poster, poster.toDataURL("image/png"));
      };
      img.src = posterFile;
    } else {
      const poster = makePosterCanvas(posterId);
      runPipeline(poster, poster.toDataURL("image/png"));
    }

    return () => {
      alive = false;
    };
  }, [posterCanvasRef]);

  const [controlOverrides, setControlOverrides] = useState<Partial<typeof DEFAULT_AMBIENT_SETTINGS>>({});
  const settings = useMemo(
    () => ({
      ...DEFAULT_AMBIENT_SETTINGS,
      renderer: config.renderer,
      appleSaturation: config.sat,
      appleDarkness: config.dark,
      appleHueShift: (config.appearance >= 1 || config.colorPipeline === 'cover-statistics') && config.flowMode !== "drift"
        ? DEFAULT_AMBIENT_SETTINGS.appleHueShift : config.hue,
      appleFlowHueShift: config.appearance >= 1 || config.colorPipeline === 'cover-statistics' ? config.hue : 0,
      appleBlobScale: config.blob,
      appleMotionSpeed: config.speed,
      appleFlowMode: config.flowMode,
      appleColorPipeline: config.colorPipeline,
      appleFlowAppearance: config.appearance,
      appleSmoothness: config.smoothness,
      appleVibrance: config.vibrance,
      appleTwistAngle: config.twistA,
      appleTwistRadius: config.twistR,
      appleResolution: config.res,
      appleBlurIterations: config.iters ?? DEFAULT_AMBIENT_SETTINGS.appleBlurIterations,
      ...controlOverrides,
    }),
    [bump, config, controlOverrides]
  );

  useEffect(() => {
    const w = window as unknown as Record<string, unknown>;
    w.__labMeasure = async (b64: string) => {
      const blob = await (await fetch(`data:image/png;base64,${b64}`)).blob();
      const bmp = await createImageBitmap(blob);
      const c = document.createElement("canvas");
      c.width = bmp.width;
      c.height = bmp.height;
      const ctx = c.getContext("2d", { willReadFrequently: true })!;
      ctx.drawImage(bmp, 0, 0);
      return computeStats(ctx.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
    };
    w.__labRawStats = () => {
      const poster = posterCanvasRef.current;
      if (!poster) return null;
      // As briefed: raw poster downscaled to 32x18 (anamorphic, like the wash
      // pipeline's square draw), plus an aspect-preserving long-side-32 copy.
      const squash = document.createElement("canvas");
      squash.width = 32;
      squash.height = 18;
      const sctx = squash.getContext("2d", { willReadFrequently: true })!;
      sctx.drawImage(poster, 0, 0, 32, 18);
      const kept = document.createElement("canvas");
      kept.width = 32;
      kept.height = 48;
      const kctx = kept.getContext("2d", { willReadFrequently: true })!;
      kctx.drawImage(poster, 0, 0, 32, 48);
      // Issue-1 oracle: honest 64-long-edge box blurs. box64square matches
      // the pipeline's anamorphic square draw (drawSquareTexture); box64 keeps
      // aspect. A contamination-free pipeline at sat=1 should land near these
      // mean L / hue numbers (slightly darker from the uncovered corners).
      const sq64 = document.createElement("canvas");
      sq64.width = 64;
      sq64.height = 64;
      const qctx = sq64.getContext("2d", { willReadFrequently: true })!;
      qctx.imageSmoothingEnabled = true;
      qctx.imageSmoothingQuality = "high";
      qctx.drawImage(poster, 0, 0, 64, 64);
      const portrait = poster.height > poster.width;
      const bw = portrait
        ? Math.max(1, Math.round((64 * poster.width) / poster.height))
        : 64;
      const bh = portrait
        ? 64
        : Math.max(1, Math.round((64 * poster.height) / poster.width));
      const box = document.createElement("canvas");
      box.width = bw;
      box.height = bh;
      const bctx = box.getContext("2d", { willReadFrequently: true })!;
      bctx.imageSmoothingEnabled = true;
      bctx.imageSmoothingQuality = "high";
      bctx.drawImage(poster, 0, 0, bw, bh);
      return {
        squash32x18: computeStats(sctx.getImageData(0, 0, 32, 18).data, 32, 18),
        aspect32x48: computeStats(kctx.getImageData(0, 0, 32, 48).data, 32, 48),
        box64square: computeStats(qctx.getImageData(0, 0, 64, 64).data, 64, 64),
        box64: computeStats(bctx.getImageData(0, 0, bw, bh).data, bw, bh),
      };
    };
    w.__labInfo = () => {
      return {
        posterId: state?.posterId ?? null,
        layers: config.layers,
        exposure: config.exposure,
        chromaBoost: config.chromaBoost,
        renderer: config.renderer,
        sat: config.sat,
        dark: config.dark,
        hue: config.hue,
        blob: config.blob,
        speed: config.speed,
        twistA: config.twistA,
        twistR: config.twistR,
        res: config.res,
        iters: config.iters ?? null,
        // Reaction settings come from the settings memo (shipped defaults
        // unless overridden by query params) so harness scripts build render
        // params from the same source of truth as the app.
        reaction: settings.appleReaction,
        kickPulseAmount: settings.appleKickPulseAmount,
        smoothing: settings.appleSmoothing,
        lookaheadMs: settings.appleLookaheadMs,
        colors: state?.colors ?? [],
        settings,
        hasBeats: !!((window as unknown as Record<string, unknown>).__beatTracks),
      };
    };
  }, [state, config, posterCanvasRef, settings]);

  return (
    <MotionConfig reducedMotion="always">
      {state && (
        <AmbientBackground
          imageUrl={state.washUrl}
          sourceUrl={state.posterUrl}
          beatAnalysis={null}
          colors={state.colors}
          settings={settings}
          devLayerMode={config.layers === "wash" ? "wash" : config.layers === "field" ? "field" : "all"}
          paused={config.paused}
        />
      )}
      {config.controls && <div className="relative z-10 ml-auto w-full max-w-md p-4"><AmbientControls settings={settings} onChange={setControlOverrides} /></div>}
      {config.proof && <AmbientProofPanel />}
    </MotionConfig>
  );
}
