"use client";
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { motion, useReducedMotion } from "framer-motion";
import { DEFAULT_BACKGROUND_COLORS } from "../lib/ambientColors";
import { getAmbientHueShift, type AmbientSettings } from "../lib/ambientSettings";
import { loadImage } from "../lib/blurImage";
import { chromaOf, hexToOklab, darkenOklabToRgb, type Oklab } from "../lib/oklab";
import { buildAmbientBeatTracks, kickBreath, KICK_SETTLE_S } from "../lib/ambientBeatTracks";
import AppleAmbientCanvas from "./AppleAmbientCanvas";
import type { BeatAnalysis } from "../hooks/useBeatSync";
import {
  ambientFieldLongEdge,
  DEFAULT_PREVIEW_QUALITY,
  type PreviewQualityTier,
} from "../lib/previewQuality";
import { canvasPerfEnabled, CanvasPerfTimer } from "../lib/perfProbe";
import { isViewportCovered } from "../lib/videoSurface";
import { makeGrainDataUrl, softVignetteStops } from "../lib/backgroundSmoothing";
import "./background-grain.css";

// TEMP PERF: per-instance id for [perf] canvas-body attribution.
let ambientInstanceCounter = 0;

export interface AmbientBackgroundHandle {
  triggerPulse: (intensity?: number) => void;
  setAmbientLevels: (kick: number, snare: number) => void;
}

export interface AmbientBackgroundProps {
  imageUrl?: string | null;
  colors: string[];
  settings: AmbientSettings;
  audioRef?: React.RefObject<HTMLAudioElement | null>;
  /**
   * Dev/measurement isolation (ambient-lab harness): render only the wash
   * layer, only the IDW field canvas, or everything. Defaults to "all" —
   * the shipped composite — so the prop is a no-op in the app.
   */
  devLayerMode?: "all" | "wash" | "field";
  /**
   * The RAW uploaded poster. The Apple-style renderer samples the actual
   * artwork (dark art stays dark); legacy ignores it and keeps using the
   * graded wash from `imageUrl`.
   */
  sourceUrl?: string | null;
  /** Precomputed beat analysis for kick-only color breathing. Absent → constant-speed motion (no reaction). */
  beatAnalysis?: BeatAnalysis | null;
  /**
   * When true, the layer fills its positioned parent (absolute inset-0)
   * instead of the viewport (fixed inset-0). Required for bounded preview
   * boxes (e.g. Timeline editor preview, fullscreen letterbox). Defaults to
   * false to preserve the global fullscreen background behavior.
   */
  fillParent?: boolean;
  /**
   * Preview resolution tier. Scales the CPU-rendered field's long edge
   * (128/176/256 px — capped because every pixel runs 5 Gaussian site
   * evaluations in JS, and the field is crushed under a 28px blur anyway),
   * while the canvas CSS display size stays unchanged.
   */
  qualityTier?: PreviewQualityTier;
  /**
   * Marks this instance as part of a full-viewport covering surface
   * (fullscreen overlay, timeline editor). Exclusive instances keep
   * rendering while a cover is active; every other instance skips its
   * per-frame work entirely for as long as it owns zero visible pixels.
   */
  exclusiveSurface?: boolean;
  /**
   * Fully cancels the rAF render loop while true (covered / hidden parent),
   * and resumes it — with all field/crossfade/pulse state intact, so no
   * visual jump — when it flips back to false.
   */
  paused?: boolean;
}

type AmbientSettingsWithTint = AmbientSettings & { vignetteTint?: string };

// ---------------------------------------------------------------------------
// AMBIENT LIGHTING SYSTEM.
// LAYER 1 — artwork base: the poster wash, dominant visual layer.
// LAYER 2 — IDW color field: side/corner light sources anchored to fixed
//   role positions, each slowly drifting around its anchor ("Color movement
//   speed" setting) via the per-role Lissajous profile in SITE_LAYOUT.
//   Compositing: heavy CSS blur (28px) + moderate opacity + saturate boost
//   creates a "small color core -> very soft large diffusion" effect. The
//   colors melt into the poster wash like ambient light rather than sitting
//   on top as separate patches. A tiny mathematical base weight for each
//   role creates a faint atmospheric halo for gradual transitions.
//   Kick reaction: exponential OKLab lightness breathing of the blended
//   field, with no reactive geometry or hue/chroma boost.
// LAYER 3 — hue-family vignette.
// ---------------------------------------------------------------------------

const POSTER_WASH_SIZE = "150% 150%";
const POSTER_WASH_OPACITY = 0.88;
const DRIFT = {
  x: ["-0.25vw", "0.25vw", "-0.25vw"],
  y: ["-0.25vh", "0.25vh", "-0.25vh"],
  scale: [1.005, 1.015, 1.005],
};

function posterWashPosition(colors: string[]): string {
  const dominant = colors[0] ? hexToOklab(colors[0]) : null;
  const secondary = colors[1] ? hexToOklab(colors[1]) : null;
  const hasWarmDominant = Boolean(dominant && dominant.b > 0.02);
  const hasCoolSecondary = Boolean(secondary && secondary.b < -0.02);
  return hasWarmDominant && hasCoolSecondary ? "0% 75%" : "100% 75%";
}

const CROSSFADE_MS = 700;
const FIELD_T_LOW = 0.05;
const FIELD_T_HIGH = 0.2;
const SAT_T_LOW = 0.28;
const SAT_T_HIGH = 0.5;
const TAME_MAX = 0.2;

const BASE_WEIGHT_MIN = 0.05;
const BASE_WEIGHT_RANGE = 0.45;
const BASE_WEIGHT_CHROMA_REF = 0.28;
const VIVIDNESS_FLOOR_MAX = 0.04;
const VIVIDNESS_CHROMA_REF = 0.15;

// Richer resting chroma so the diffused light retains its color identity.
// (~1.0 — colors should read vivid like Apple Music, not pastel.)
const RESTING_CHROMA_SCALE_MIN = 0.9;
const RESTING_CHROMA_SCALE_MAX = 1.05;

const APPLE_LUMINANCE_SCALE_MIN = 0.88;
const APPLE_LUMINANCE_SCALE_MAX = 0.98;
const L_CAP = 0.78;

// Ambient light diffusion: moderate opacity + massive CSS blur melts the
// Gaussian cores into the poster wash.
const IDW_FIELD_OPACITY = 0.5;

// Fixed positions (normalized). Assigned once per palette, stable all song.
// Anchors sit near the frame edges so the light feels external.
const FIXED_ROLE_POS: [number, number][] = [
  [0.55, 0.45], // dominant environment anchor
  [0.06, 0.16], // secondary: top-left
  [0.94, 0.5],  // accent: mid-right
  [0.08, 0.84], // shadow: bottom-left
  [0.92, 0.86], // pop: bottom-right
];

// Organic irregularity: static per-role aspect + tilt.
const ROLE_ASPECT = [1, 1.15, 0.9, 1.1, 0.95];
const ROLE_PHI = [0, 0.3, -0.2, 0.5, -0.4];

// Vertical grade (Apple Music reference): the frame reads brighter and more
// saturated toward the top and naturally darker toward the bottom. This is
// expressed through the roles themselves (offsets applied to each site's
// color + size), so it drifts/moves with the field instead of sitting on
// top as a flat gradient overlay.
const ROLE_L_OFFSET = [0, 0.06, 0, -0.05, -0.05];
const ROLE_SIGMA_SCALE = [1, 1.15, 1, 1, 1];
const ROLE_BOTTOM_CHROMA = [1, 1, 1, 1, 0.85];

const PULSE_DURATION_MS = KICK_SETTLE_S * 1000;
// Field render cadence. The field tracks beat reactions and a glacial
// Lissajous drift; 30fps is plenty for the reactive parts and ~4fps covers
// pure drift when nothing is changing. This bounds the per-pixel JS cost to
// at most one render every other frame instead of one per vsync.
const FIELD_INTERVAL_ACTIVE_MS = 1000 / 30;
const FIELD_INTERVAL_IDLE_MS = 240;

const DOMINANT_L_DARK_THRESHOLD = 0.35;
const RESIZE_DEBOUNCE_MS = 175;
const GRAIN_AMPLITUDE = 0;

type SiteLayout = {
  ampX: number; ampX2: number; ampY: number; ampY2: number;
  periodX: number; periodX2: number; periodY: number; periodY2: number;
  phase: number; phase2: number;
};

const SITE_LAYOUT: SiteLayout[] = [
  { ampX: 0.09, ampX2: 0.045, ampY: 0.08, ampY2: 0.04, periodX: 67, periodX2: 23.7, periodY: 83, periodY2: 31.3, phase: 0, phase2: 1.9 },
  { ampX: 0.08, ampX2: 0.05, ampY: 0.09, ampY2: 0.04, periodX: 79, periodX2: 27.1, periodY: 61, periodY2: 19.9, phase: 2.1, phase2: 0.7 },
  { ampX: 0.09, ampX2: 0.04, ampY: 0.07, ampY2: 0.05, periodX: 59, periodX2: 21.3, periodY: 91, periodY2: 33.7, phase: 4.4, phase2: 2.8 },
  { ampX: 0.1, ampX2: 0.04, ampY: 0.09, ampY2: 0.04, periodX: 73, periodX2: 25.9, periodY: 69, periodY2: 22.7, phase: 1.3, phase2: 4.1 },
  { ampX: 0.06, ampX2: 0.03, ampY: 0.06, ampY2: 0.03, periodX: 89, periodX2: 29.3, periodY: 97, periodY2: 37.1, phase: 3.2, phase2: 5.3 },
];

type Site = {
  layout: SiteLayout;
  L: number;
  a: number;
  b: number;
  baseWeight: number;
};

type Crossfade = { from: Site[]; to: Site[]; start: number; begun: boolean };
type Field = { w: number; h: number; imageData: ImageData; data: Uint8ClampedArray; grain: Float32Array };

function clamp(v: number, min: number, max: number): number { return Math.min(max, Math.max(min, v)); }
function clamp01(v: number): number { return clamp(v, 0, 1); }
function easeInOutCubic(t: number): number { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }

function computeTargetSites(colors: string[], fieldT: number): Site[] {
  const picked = colors.map((c) => c.trim()).filter((c) => c.length > 0);
  let hexes = picked.length > 0 ? picked : [...DEFAULT_BACKGROUND_COLORS];
  while (hexes.length < 3) {
    const fallback = DEFAULT_BACKGROUND_COLORS[hexes.length % DEFAULT_BACKGROUND_COLORS.length];
    if (fallback) hexes.push(fallback);
  }
  hexes = hexes.slice(0, 5);
  const oklabs = hexes.map((h) => hexToOklab(h));
  const chromas = oklabs.map((o) => chromaOf(o));
  const cMax = Math.max(0, ...chromas);
  const shadowHex = picked[3] ?? null;
  const shadow: Oklab = shadowHex
    ? (() => { const raw = hexToOklab(shadowHex); return { L: raw.L, a: raw.a * 0.2, b: raw.b * 0.2 }; })()
    : { L: oklabs[0].L * 0.18, a: oklabs[0].a * 0.6, b: oklabs[0].b * 0.6 };
  if (oklabs.length < 4) oklabs.push({ ...shadow });

  const tame = TAME_MAX * (1 - fieldT);
  const vividnessFloor = VIVIDNESS_FLOOR_MAX * clamp01(cMax / VIVIDNESS_CHROMA_REF);
  const shadowChroma = Math.max(chromaOf(shadow), vividnessFloor);
  const baseWeight = BASE_WEIGHT_MIN + BASE_WEIGHT_RANGE * clamp01(1 - cMax / BASE_WEIGHT_CHROMA_REF);
  const vividness = clamp01(cMax / BASE_WEIGHT_CHROMA_REF);
  const appleLuminanceScale = APPLE_LUMINANCE_SCALE_MAX - (APPLE_LUMINANCE_SCALE_MAX - APPLE_LUMINANCE_SCALE_MIN) * vividness;
  const restingChromaScale = RESTING_CHROMA_SCALE_MIN + (RESTING_CHROMA_SCALE_MAX - RESTING_CHROMA_SCALE_MIN) * vividness;
  const shadowBaseWeight = 0.01 + 0.24 * vividness;

  const sites: Site[] = oklabs.map((o, i) => {
    const c = chromaOf(o);
    const compressedL = o.L * appleLuminanceScale + shadow.L * (1 - appleLuminanceScale);
    // Vertical grade: top roles lifted, bottom roles deepened.
    const tL = clamp(compressedL + (shadow.L - compressedL) * tame + (ROLE_L_OFFSET[i] ?? 0), 0, L_CAP);
    const tC = (c + (shadowChroma - c) * tame) * restingChromaScale;
    const scale = c < 1e-4 ? 0 : tC / c;
    const roleChromaScale = (i === 3 ? 0.2 : 1) * (ROLE_BOTTOM_CHROMA[i] ?? 1);
    const a = c < 1e-4 ? tC : o.a * scale * roleChromaScale;
    const b = c < 1e-4 ? 0 : o.b * scale * roleChromaScale;
    
    // Tiny base weight for non-dominant roles creates a faint atmospheric
    // halo, helping the color gradually merge into the background rather
    // than looking like an isolated patch.
    const bw = i === 0
      ? baseWeight * 0.1
      : i === 1
      ? 0.05
      : i === 2
      ? 0.04
      : i === 3
      ? Math.min(0.26, shadowBaseWeight)
      : 0.03;

    return {
      layout: SITE_LAYOUT[i],
      L: tL, a, b,
      baseWeight: bw,
    };
  });
  return sites;
}

function lerpSite(from: Site, to: Site, t: number): Site {
  return {
    layout: to.layout,
    L: from.L + (to.L - from.L) * t,
    a: from.a + (to.a - from.a) * t,
    b: from.b + (to.b - from.b) * t,
    baseWeight: from.baseWeight + (to.baseWeight - from.baseWeight) * t,
  };
}

function padSitesToMatch(from: Site[], to: Site[]): { from: Site[]; to: Site[] } {
  if (from.length === 0 || to.length === 0 || from.length === to.length) return { from, to };
  if (from.length < to.length) {
    const last = from[from.length - 1];
    return { from: [...from, ...Array(to.length - from.length).fill(last)], to };
  }
  const last = to[to.length - 1];
  return { from, to: [...to, ...Array(from.length - to.length).fill(last)] };
}

const AmbientBackground = forwardRef<AmbientBackgroundHandle, AmbientBackgroundProps>(
  function AmbientBackground({ imageUrl, colors, settings, audioRef, fillParent = false, qualityTier = DEFAULT_PREVIEW_QUALITY, exclusiveSurface = false, paused = false, devLayerMode = "all", sourceUrl, beatAnalysis }, ref) {
    const reduceMotion = useReducedMotion();
    const beatTracks = useMemo(() => buildAmbientBeatTracks(beatAnalysis), [beatAnalysis]);
    const beatTracksRef = useRef(beatTracks);
    beatTracksRef.current = beatTracks;
    const appleActive = settings.renderer === "apple" && !!sourceUrl;
    // Permanent mount-time proof of which render path is live. Dev-only
    // (stripped from production builds); also available in production via
    // ?ambientDebug=1. This log has saved multiple "pixel-identical screenshot"
    // rounds caused by screenshotting the wrong path (Legacy vs Apple-style).
    useEffect(() => {
      const debugForced =
        typeof window !== "undefined" &&
        new URLSearchParams(window.location.search).has("ambientDebug");
      if (process.env.NODE_ENV !== "production" || debugForced) {
        // eslint-disable-next-line no-console
        console.log("[ambient] mount", {
          renderer: settings.renderer,
          sourceUrlPresent: !!sourceUrl,
          appleActive,
          devLayerMode,
          fillParent,
          apple: appleActive
            ? {
                iters: settings.appleBlurIterations,
                saturation: settings.appleSaturation,
                resolutionLongEdge: settings.appleResolution,
                darkness: settings.appleDarkness,
                hueShiftRad: getAmbientHueShift(settings),
                blobScale: settings.appleBlobScale,
                motionSpeed: settings.appleMotionSpeed,
                twistAngle: settings.appleTwistAngle,
                twistRadius: settings.appleTwistRadius,
                kickPulseAmount: settings.appleKickPulseAmount,
              }
            : null,
        });
      }
      // Log once per mount + whenever the path-defining inputs change.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [settings.renderer, appleActive, devLayerMode]);
    const reduceMotionRef = useRef(reduceMotion);
    const rootRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const washRef = useRef<HTMLDivElement>(null);
    const ctxRef = useRef<CanvasRenderingContext2D | null>(null);
    const fieldRef = useRef<Field | null>(null);
    const sitesRef = useRef<Site[]>([]);
    const crossfadeRef = useRef<Crossfade | null>(null);
    const settingsRef = useRef(settings);
    const fieldTRef = useRef(1);
    const pulseRef = useRef<{ start: number; duration: number; intensity: number } | null>(null);
    const washLumaRef = useRef(0.16);

    // TEMP PERF: per-instance timers. Labels distinguish mounts by order +
    // layout mode: ambient#N:fixed = viewport/global layer, ambient#N:fill =
    // bounded preview / fullscreen overlay box. StrictMode double-mount may
    // inflate counter numbering — that's fine, ids only need to be unique.
    const perfIdRef = useRef<string | null>(null);
    if (!perfIdRef.current) {
      ambientInstanceCounter += 1;
      perfIdRef.current = `ambient#${ambientInstanceCounter}:${fillParent ? "fill" : "fixed"}`;
    }
    const perfTimersRef = useRef<{
      field?: CanvasPerfTimer;
      put?: CanvasPerfTimer;
    }>({});
    if (!perfTimersRef.current.field) {
      const id = perfIdRef.current!;
      perfTimersRef.current = {
        field: new CanvasPerfTimer(`${id} field-js`),
        put: new CanvasPerfTimer(`${id} put-image`),
      };
    }

    const src = imageUrl;
    const washPosition = useMemo(() => posterWashPosition(colors), [colors]);

    const [washLuma, setWashLuma] = useState(0.16);
    const [grainUrl, setGrainUrl] = useState("");
    useEffect(() => { setGrainUrl(makeGrainDataUrl()); }, []);
    const [washSat, setWashSat] = useState(0.5);

    useEffect(() => { washLumaRef.current = washLuma; }, [washLuma]);

    useEffect(() => {
      let alive = true;
      if (!src) { setWashLuma(0.16); return; }
      loadImage(src).then((img) => {
        const canvas = document.createElement("canvas");
        canvas.width = 16; canvas.height = 16;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, 16, 16);
        const d = ctx.getImageData(0, 0, 16, 16).data;
        let sr = 0, sg = 0, sb = 0;
        for (let i = 0; i < d.length; i += 4) { sr += d[i]; sg += d[i + 1]; sb += d[i + 2]; }
        const n = d.length / 4;
        const mr = sr / n / 255, mg = sg / n / 255, mb = sb / n / 255;
        const computedLuma = 0.2126 * mr + 0.7152 * mg + 0.0722 * mb;
        const mx = Math.max(mr, mg, mb), mn = Math.min(mr, mg, mb);
        const computedSat = mx > 0 ? (mx - mn) / mx : 0;
        if (alive) { setWashLuma(computedLuma); setWashSat(computedSat); }
      }).catch(() => {});
      return () => { alive = false; };
    }, [src]);

    const fieldT = useMemo(() => {
      const lumaFactor = clamp01((washLuma - FIELD_T_LOW) / (FIELD_T_HIGH - FIELD_T_LOW));
      const satFactor = clamp01((washSat - SAT_T_LOW) / (SAT_T_HIGH - SAT_T_LOW));
      return lumaFactor * satFactor;
    }, [washLuma, washSat]);

    useEffect(() => { fieldTRef.current = fieldT; }, [fieldT]);
    useEffect(() => { settingsRef.current = settings; }, [settings]);
    useEffect(() => { reduceMotionRef.current = reduceMotion; }, [reduceMotion]);
    const exclusiveSurfaceRef = useRef(exclusiveSurface);
    useEffect(() => { exclusiveSurfaceRef.current = exclusiveSurface; }, [exclusiveSurface]);

    // External pause control (e.g. global page background while an overlay
    // covers it): cancels the rAF loop outright instead of spinning no-op
    // frames. Resume keeps every field/crossfade/pulse ref, so the field
    // picks up exactly where it left off.
    const pausedRef = useRef(paused);
    const loopControlRef = useRef<{ stop: () => void; start: () => void } | null>(null);
    useEffect(() => {
      pausedRef.current = paused;
      const ctl = loopControlRef.current;
      if (!ctl) return;
      if (paused) ctl.stop();
      else ctl.start();
    }, [paused]);

    const resize = useCallback(() => {
      const root = rootRef.current; const canvas = canvasRef.current; const ctx = ctxRef.current;
      if (!root || !canvas || !ctx) return;
      // Field long edge follows the preview quality tier (see previewQuality
      // lib); the canvas CSS size is untouched, so higher tiers render more
      // backing pixels into the same box.
      const longEdge = ambientFieldLongEdge(qualityTier);
      const vw = root.clientWidth || window.innerWidth || 1;
      const vh = root.clientHeight || window.innerHeight || 1;
      const portrait = vh > vw;
      const w = Math.max(8, portrait ? Math.round((longEdge * vw) / vh) : longEdge);
      const h = Math.max(8, portrait ? longEdge : Math.round((longEdge * vh) / vw));
      canvas.width = w; canvas.height = h;
      const imageData = ctx.createImageData(w, h);
      const grain = new Float32Array(w * h);
      for (let i = 0; i < grain.length; i++) grain[i] = Math.random() * 2 - 1;
      fieldRef.current = { w, h, imageData, data: imageData.data, grain };
    }, [qualityTier]);

    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d", { alpha: false });
      if (!ctx) return;
      ctxRef.current = ctx;
      resize();
      let timer = 0;
      const onResize = () => { if (timer) clearTimeout(timer); timer = window.setTimeout(resize, RESIZE_DEBOUNCE_MS); };
      window.addEventListener("resize", onResize);
      return () => { if (timer) clearTimeout(timer); window.removeEventListener("resize", onResize); };
    }, [resize]);

    useEffect(() => {
      const target = computeTargetSites(colors, fieldT);
      if (reduceMotion || sitesRef.current.length === 0) {
        sitesRef.current = target; crossfadeRef.current = null;
      } else {
        const { from, to } = padSitesToMatch(sitesRef.current, target);
        crossfadeRef.current = { from, to, start: 0, begun: false };
      }
    }, [colors, fieldT, reduceMotion]);

    const pulseEnergy = useCallback((now: number): number => {
      const p = pulseRef.current;
      if (!p || p.start === 0) return 0;
      const t = (now - p.start) / p.duration;
      if (t >= 1) { pulseRef.current = null; return 0; }
      return Math.min(1, p.intensity) * kickBreath((now - p.start) / 1000, 1, 250, 500);
    }, []);

    const handleCrossfade = useCallback((now: number) => {
      const cf = crossfadeRef.current;
      if (!cf) return;
      if (!cf.begun) { cf.begun = true; cf.start = now; }
      const t = Math.min(1, (now - cf.start) / CROSSFADE_MS);
      const eased = easeInOutCubic(t);
      sitesRef.current = cf.from.map((f, i) => lerpSite(f, cf.to[i] ?? f, eased));
      if (t >= 1) { sitesRef.current = cf.to; crossfadeRef.current = null; }
    }, []);

    const renderField = useCallback((now: number) => {
      const field = fieldRef.current; const ctx = ctxRef.current;
      if (!field || !ctx) return;
      const sites = sitesRef.current; const N = sites.length;
      if (N === 0) return;
      // TEMP PERF: time the JS field compute and the putImageData upload
      // separately — putImageData can sync-stall on GPU in some drivers.
      const perfOn = canvasPerfEnabled();
      const perfStart = perfOn ? performance.now() : 0;
      const { w, h, data, grain } = field;
      const renderSettings = settingsRef.current;
      const pulse = pulseEnergy(now);
      
      const sL = new Float64Array(N); const sA = new Float64Array(N); const sB = new Float64Array(N);
      const sX = new Float64Array(N); const sY = new Float64Array(N);
      const baseW = new Float64Array(N); const pk = new Float64Array(N);
      const cosA = new Float64Array(N); const sinA = new Float64Array(N);
      const invSu2 = new Float64Array(N); const invSv2 = new Float64Array(N);
      const shiftU = new Float64Array(N);
      
      const sigma = clamp(renderSettings.siteSigma, 0.05, 0.5);

      // Slow organic drift ("Color movement speed"): each site traces a
      // Lissajous path around its fixed role anchor, so the drift restores
      // visible color motion while preserving the anchoring (and vertical
      // grade) of the role layout. Speed 0 freezes the field.
      const driftSpeed = clamp(renderSettings.siteDriftSpeed ?? 1, 0, 3);
      const driftT = (now / 1000) * driftSpeed;
      const twoPi = Math.PI * 2;

      const audioTime = audioRef?.current?.currentTime ?? 0;
      const sampled = beatTracksRef.current?.sample(audioTime);
      const hitMix = reduceMotionRef.current ? 0 : sampled
        ? Math.max(...sampled.kickPulseByOwner)
        : pulse;

      for (let i = 0; i < N; i++) {
        const s = sites[i];
        const pos = FIXED_ROLE_POS[i] ?? [0.5, 0.5];
        const lay = s.layout;
        const driftX = lay
          ? lay.ampX * Math.sin((twoPi * driftT) / lay.periodX + lay.phase) +
            lay.ampX2 * Math.sin((twoPi * driftT) / lay.periodX2 + lay.phase2)
          : 0;
        const driftY = lay
          ? lay.ampY * Math.sin((twoPi * driftT) / lay.periodY + lay.phase2) +
            lay.ampY2 * Math.sin((twoPi * driftT) / lay.periodY2 + lay.phase)
          : 0;
        const siteX = clamp(pos[0] + driftX, 0.03, 0.97);
        const siteY = clamp(pos[1] + driftY, 0.03, 0.97);

        // Blend the baseline first; kick lightness is applied per pixel below.
        sL[i] = clamp(s.L, 0, L_CAP);
        sA[i] = s.a;
        sB[i] = s.b;
        baseW[i] = s.baseWeight;
        pk[i] = 1;

        const baseSigma = sigma * (i === 0 ? 1.35 : i === 1 ? 0.42 : i === 2 ? 0.38 : i === 3 ? 0.42 : 0.36) * (ROLE_SIGMA_SCALE[i] ?? 1);
        const aspect = ROLE_ASPECT[i] ?? 1;
        let su = baseSigma * aspect;
        let sv = baseSigma / aspect;
        let ang = ROLE_PHI[i] ?? 0;
        let shift = 0;

        cosA[i] = Math.cos(ang); sinA[i] = Math.sin(ang);
        invSu2[i] = 1 / (su * su); invSv2[i] = 1 / (sv * sv);
        shiftU[i] = shift;
        sX[i] = siteX; sY[i] = siteY;
      }

      const invW = w > 1 ? 1 / (w - 1) : 1; const invH = h > 1 ? 1 / (h - 1) : 1;
      let p = 0;
      for (let y = 0; y < h; y++) {
        const ny = y * invH;
        for (let x = 0; x < w; x++) {
          const nx = x * invW;
          let L = 0, A = 0, B = 0, denom = 0;
          for (let i = 0; i < N; i++) {
            const dx = nx - sX[i]; const dy = ny - sY[i];
            const u = dx * cosA[i] + dy * sinA[i] - shiftU[i];
            const v = -dx * sinA[i] + dy * cosA[i];
            const d2 = u * u * invSu2[i] + v * v * invSv2[i];
            const w = pk[i] * Math.exp(-d2 / 2) + baseW[i];
            L += w * sL[i]; A += w * sA[i]; B += w * sB[i]; denom += w;
          }
          L /= denom; A /= denom; B /= denom;
          const [rr, gg, bb] = darkenOklabToRgb(L, A, B, hitMix);
          const gi = grain[p >> 2];
          data[p] = rr * 255 + gi * GRAIN_AMPLITUDE;
          data[p + 1] = gg * 255 + gi * GRAIN_AMPLITUDE;
          data[p + 2] = bb * 255 + gi * GRAIN_AMPLITUDE;
          data[p + 3] = 255;
          p += 4;
        }
      }
      if (perfOn) {
        perfTimersRef.current.field?.sample(performance.now() - perfStart);
      }
      const putStart = perfOn ? performance.now() : 0;
      ctx.putImageData(field.imageData, 0, 0);
      if (perfOn) {
        perfTimersRef.current.put?.sample(performance.now() - putStart);
      }
    }, [pulseEnergy, audioRef]);

    useEffect(() => { if (reduceMotion) renderField(0); }, [settings, reduceMotion, renderField]);

    useEffect(() => {
      // Apple-style mode: the WebGL canvas owns all pixels; the legacy CPU
      // field loop (and its per-frame cost) is fully disabled.
      if (appleActive) return;
      if (reduceMotion) { renderField(0); return; }
      let raf = 0; let running = true;
      let lastFieldRender = 0;
      const tick = (now: number) => {
        if (!running) return;
        // Self-terminate when this instance's canvas left the DOM: a loop
        // whose host unmounted (dev fast-refresh remnants) must never keep
        // paying the per-frame field cost into a detached node.
        if (!canvasRef.current || !canvasRef.current.isConnected) {
          running = false;
          return;
        }
        // Covered by a full-viewport surface (fullscreen overlay / timeline
        // editor): this instance owns zero visible pixels, so skip its entire
        // per-frame body until the cover goes away.
        if (!exclusiveSurfaceRef.current && isViewportCovered()) {
          raf = requestAnimationFrame(tick);
          return;
        }
        const audioEl = audioRef?.current;
        const playing = !!(audioEl && !audioEl.paused && !audioEl.ended);
        handleCrossfade(now);
        // Adaptive cadence: reactive while the field is visibly changing
        // (playback, pulse, palette crossfade), ~4fps for pure drift.
        const active =
          playing ||
          crossfadeRef.current !== null ||
          pulseRef.current !== null;
        if (now - lastFieldRender >= (active ? FIELD_INTERVAL_ACTIVE_MS : FIELD_INTERVAL_IDLE_MS)) {
          lastFieldRender = now;
          renderField(now);
        }
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
      const stopLoop = () => {
        if (!running) return;
        running = false;
        cancelAnimationFrame(raf);
      };
      const startLoop = () => {
        if (running || pausedRef.current || document.hidden) return;
        running = true;
        raf = requestAnimationFrame(tick);
      };
      loopControlRef.current = { stop: stopLoop, start: startLoop };
      if (pausedRef.current) stopLoop();
      const onVisibility = () => {
        if (document.hidden) stopLoop();
        else startLoop();
      };
        document.addEventListener("visibilitychange", onVisibility);
        return () => {
          running = false;
          cancelAnimationFrame(raf);
          loopControlRef.current = null;
          document.removeEventListener("visibilitychange", onVisibility);
        };
      }, [reduceMotion, handleCrossfade, renderField, audioRef, appleActive]);

    useImperativeHandle(ref, () => ({
      triggerPulse: (intensity = 1) => {
        pulseRef.current = { start: performance.now(), duration: PULSE_DURATION_MS, intensity: clamp(intensity, 0, 2) };
      },
      setAmbientLevels: () => { /* Continuous RMS is not an accepted kick hit. */ },
    }), []);

    return (
      <div
        ref={rootRef}
        aria-hidden
        data-ambient-renderer={appleActive ? "apple" : "legacy"}
        data-ambient-source={sourceUrl ? "poster" : "none"}
        className={fillParent ? "absolute inset-0 z-0 overflow-hidden bg-[#05060f]" : "fixed inset-0 z-0 overflow-hidden bg-[#05060f]"}>
        {appleActive && sourceUrl ? (
          <AppleAmbientCanvas
            imageUrl={sourceUrl}
            colors={colors}
            settings={settings}
            beatAnalysis={beatAnalysis ?? null}
            audioRef={audioRef}
            paused={paused}
            exclusiveSurface={exclusiveSurface}
          />
        ) : (
          <>
        {src && devLayerMode !== "field" && (
          <div ref={washRef} className="absolute inset-0" style={{ willChange: "transform" }}>
            <motion.div
              key={src}
              className="absolute inset-0"
              style={{
                backgroundImage: `url(${src})`,
                backgroundSize: POSTER_WASH_SIZE,
                backgroundPosition: washPosition,
                opacity: POSTER_WASH_OPACITY,
                willChange: "transform",
              }}
              animate={reduceMotion ? undefined : { x: DRIFT.x, y: DRIFT.y, scale: DRIFT.scale }}
              transition={reduceMotion ? undefined : { repeat: Infinity, repeatType: "loop", ease: "linear", duration: 90 }}
            />
          </div>
        )}
        <canvas
          ref={canvasRef}
          className="absolute inset-0 h-full w-full"
          style={{
            imageRendering: "auto",
            display: devLayerMode === "wash" ? "none" : undefined,
            // Massive blur + saturate boost creates the "small core -> very soft large diffusion"
            // ambient lighting effect, melting the colors into the poster wash.
            // Fixed overscan leaves room for diffusion before the frame crops it.
            left: -96, top: -96, right: "auto", bottom: "auto",
            width: "calc(100% + 192px)", height: "calc(100% + 192px)",
            filter: "blur(64px) saturate(1.3)",
            transform: "scale(1)",
            transformOrigin: "center",
            opacity: src ? IDW_FIELD_OPACITY : 0.8,
          }}
        />
        {settings.vignetteEnabled && devLayerMode === "all" && (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0"
            style={{
              background: `radial-gradient(ellipse ${Math.max(5, clamp01(settings.vignetteRadiusX) * 100)}% ${Math.max(5, clamp01(settings.vignetteRadiusY) * 100)}% at ${clamp01(settings.vignetteCenterX) * 100}% ${clamp01(settings.vignetteCenterY) * 100}%, ${softVignetteStops(clamp01(settings.vignetteStrength), clamp01(settings.vignetteStartRadius) * 100)})`,
            }}
          />
        )}
        {devLayerMode === "all" && (
          <div
            aria-hidden
            className="bg-grain"
            style={{
              backgroundImage: grainUrl ? `url(${grainUrl})` : undefined,
            }}
          />
        )}
          </>
        )}
      </div>
    );
  }
);

export default AmbientBackground;
