"use client";

/**
 * React host for the Apple-style ambient renderer (lib/appleAmbient.ts).
 *
 * The component owns NO animation state: every frame it reads the current
 * timeline time (audio currentTime when available, else wall clock), samples
 * the precomputed beat tracks at t + lookahead through refs, and calls
 * renderer.render(params). No React state updates per frame.
 *
 * Loop lifecycle mirrors AmbientBackground's legacy canvas: rAF cancelled
 * while `paused`, on tab hidden, or under prefers-reduced-motion (a single
 * static frame is rendered instead).
 */

import { useEffect, useRef, useState } from "react";
import { useReducedMotion } from "framer-motion";
import {
  createAppleAmbientRenderer,
  DEFAULT_BLUR_ITERATIONS,
  type AppleAmbientFrameParams,
  type AppleAmbientRenderer,
} from "../lib/appleAmbient";
import {
  buildAmbientBeatTracks,
  EMPTY_BEAT_SAMPLE,
  type AmbientBeatTracks,
} from "../lib/ambientBeatTracks";
import { reactionFrameProof } from "../lib/reactionProof";
import { downloadBlob, saveBackgroundStill } from "../lib/ambientProofExport";
import { audioOutputClockInfo, readHeardPlayhead, readPreviewCalibration } from "../lib/audioOutputClock";
import { DEFAULT_AMBIENT_SETTINGS, getAmbientHueShift, type AmbientSettings } from "../lib/ambientSettings";
import type { BeatAnalysis } from "../hooks/useBeatSync";
import { markPreviewPhase, previewPerfEnabled, previewPerfSnapshot } from "../lib/previewPerf";
import { isViewportCovered } from "../lib/videoSurface";
import { claimHeavyPaint, readSmoothedPlayhead, subscribePreviewFrame } from "../lib/sharedPreviewScheduler";

interface AppleAmbientCanvasProps {
  imageUrl: string;
  colors: string[];
  settings: AmbientSettings;
  beatAnalysis: BeatAnalysis | null;
  audioRef?: React.RefObject<HTMLAudioElement | null>;
  /** Fully cancels the rAF loop while true (covered/hidden parent). */
  paused?: boolean;
  /** True for the surface currently covering the viewport. */
  exclusiveSurface?: boolean;
}

const QUALITY_FACTORS = [0.5, 0.65, 0.8, 1] as const;
const qualityTier = (value: number | undefined) => Math.max(0, Math.min(3, Math.round(value ?? 3)));
const localDebug = () => process.env.NODE_ENV !== "production" || ["localhost", "127.0.0.1", "::1"].includes(window.location.hostname);

function paintReactionDifference(canvas: HTMLCanvasElement | null, baseline: Uint8ClampedArray, reacted: Uint8ClampedArray, width: number, height: number) {
  if (!canvas) return;
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const pixels = ctx.createImageData(width, height);
  for (let i = 0; i < pixels.data.length; i++) pixels.data[i] = i % 4 === 3 ? 255 : 128 + 8 * (reacted[i]! - baseline[i]!);
  ctx.putImageData(pixels, 0, 0);
}

export default function AppleAmbientCanvas({
  imageUrl,
  colors,
  settings,
  beatAnalysis,
  audioRef,
  paused = false,
  exclusiveSurface = false,
}: AppleAmbientCanvasProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const differenceRef = useRef<HTMLCanvasElement>(null);
  const settingsRef = useRef(settings);
  const [coverStatisticsSupported, setCoverStatisticsSupported] = useState(true);
  const colorsRef = useRef(colors);
  colorsRef.current = colors;
  const tracksRef = useRef<AmbientBeatTracks | null>(null);
  const analysisRef = useRef(beatAnalysis);
  analysisRef.current = beatAnalysis;
  const rendererRef = useRef<AppleAmbientRenderer | null>(null);
  const pausedRef = useRef(paused);
  const exclusiveRef = useRef(exclusiveSurface);
  exclusiveRef.current = exclusiveSurface;
  const qualityRef = useRef(qualityTier(settings.ambientQuality));
  const slowSinceRef = useRef(0);
  const qualityCheckRef = useRef(0);
  const priorFrameRef = useRef(0);
  const differenceBaselineRef = useRef<Uint8ClampedArray | null>(null);
  const differencePriorRef = useRef<Uint8ClampedArray | null>(null);
  const differenceKickRef = useRef(-1);
  const latencyRef = useRef<{ kick: number; at10?: number; at50?: number; samples: { delay10Ms: number; delay50Ms: number }[] }>({ kick: -1, samples: [] });
  const lastBreathRef = useRef(0);
  const debugKickCountRef = useRef(0);
  const sampleCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const reduceMotion = useReducedMotion();
  const reduceMotionRef = useRef(reduceMotion);
  const failedRef = useRef(false);
  const pausedRedrawRef = useRef<(() => void) | null>(null);
  const resizeRef = useRef<(() => void) | null>(null);
  const loopControlRef = useRef<{ stop: () => void; start: () => void } | null>(null);

  useEffect(() => {
    settingsRef.current = settings;
    // Refresh the proof/control parameters even when playback is paused.
    if (pausedRef.current || reduceMotionRef.current) {
      const id = requestAnimationFrame(() => pausedRedrawRef.current?.());
      return () => cancelAnimationFrame(id);
    }
  }, [settings]);
  useEffect(() => {
    qualityRef.current = qualityTier(settings.ambientQuality);
    slowSinceRef.current = 0;
  }, [settings.ambientQuality]);
  useEffect(() => { resizeRef.current?.(); }, [settings.appleResolution]);
  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);
  useEffect(() => {
    reduceMotionRef.current = reduceMotion;
  }, [reduceMotion]);
  useEffect(() => {
    tracksRef.current = buildAmbientBeatTracks(
      beatAnalysis,
      settings.appleSmoothing,
      settings.appleAttackMs ?? 50,
      settings.appleReleaseMs ?? 400
    );
  }, [beatAnalysis, settings.appleSmoothing, settings.appleAttackMs, settings.appleReleaseMs]);
  useEffect(() => { debugKickCountRef.current = 0; lastBreathRef.current = 0; }, [settings.debugBeatDiagnostics]);
  useEffect(() => {
    if (localDebug()) console.info('[ambient-beat-path]', JSON.stringify({ renderer: settings.appleFlowMode === 'drift' ? 'all four artwork regions' : 'all flowing masses', shader: 'constant-hue gamut map -> normalized weights -> blur -> grade/dither', exaggerate: Boolean(settings.debugBeatExaggerate), reactionDepth: settings.appleReactionDarkness, expansion: settings.appleExpansionAmount, profile: 'saturated midtones; brightest/darkest steady' }));
  }, [settings.debugBeatExaggerate, settings.appleReactionDarkness, settings.appleExpansionAmount, settings.appleFlowMode]);

  // Permanent mount-time proof of the ACTUAL Apple pipeline values in use.
  // Dev-only (plus ?ambientDebug=1 in production). Logs once per mount and
  // whenever the look-defining settings change — never per frame.
  useEffect(() => {
    const debugForced =
      typeof window !== "undefined" &&
      new URLSearchParams(window.location.search).has("ambientDebug");
    if (process.env.NODE_ENV !== "production" || debugForced) {
      // eslint-disable-next-line no-console
      console.log("[apple-ambient] mount", {
        renderer: "apple",
        iters: settings.appleBlurIterations ?? DEFAULT_BLUR_ITERATIONS,
        saturation: settings.appleSaturation,
        resolutionLongEdge: settings.appleResolution,
        darkness: settings.appleDarkness,
        hueShiftRad: getAmbientHueShift(settings),
        blobScale: settings.appleBlobScale,
        motionSpeed: settings.appleMotionSpeed,
        flowMode: settings.appleFlowMode ?? "flow",
        flowSpeed: settings.appleFlowSpeed ?? .52,
        maxMassWeight: settings.appleMaxMassWeight ?? .4,
        massCount: settings.appleMassCount ?? 5,
        edgeEntryAmount: settings.appleEdgeEntryAmount ?? 1,
        breathingAmount: settings.appleBreathingAmount ?? 0.1,
        twistAngle: settings.appleTwistAngle,
        twistRadius: settings.appleTwistRadius,
        reaction: settings.appleReaction,
        kickPulseAmount: settings.appleKickPulseAmount,
        ditherStrength: settings.appleDitherStrength ?? 0.6,
        ditherOff: settings.appleDitherOff ?? false,
        finalOutput: "device pixels",
        hasBeatAnalysis: !!beatAnalysis,
        imageUrlPresent: !!imageUrl,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    imageUrl,
    settings.appleBlurIterations,
    settings.appleSaturation,
    settings.appleResolution,
    settings.appleDarkness,
    settings.appleHueShift,
    settings.appleFlowHueShift,
    settings.appleFlowAppearance,
    settings.appleBlobScale,
    settings.appleMotionSpeed,
    settings.appleFlowMode,
    settings.appleFlowSpeed,
    settings.appleMaxMassWeight,
    settings.appleMassCount,
    settings.appleEdgeEntryAmount,
    settings.appleBreathingAmount,
    settings.appleTwistAngle,
    settings.appleTwistRadius,
    settings.appleReaction,
    settings.appleKickPulseAmount,
    settings.appleDitherStrength,
    settings.appleDitherOff,
  ]);

  // External pause control: cancel the loop entirely while covered, resume
  // (same renderer, no visual jump) when uncovered.
  useEffect(() => {
    const ctl = loopControlRef.current;
    if (!ctl) return;
    if (paused) ctl.stop();
    else ctl.start();
  }, [paused]);

  // Renderer lifecycle follows the poster URL: create → render loop → dispose.
  useEffect(() => {
    const canvas = canvasRef.current;
    const root = rootRef.current;
    if (!canvas || !root || !imageUrl) return;

    let alive = true;
    let unsubscribe: (() => void) | null = null;
    let running = false;
    let cleanupObservers: (() => void) | null = null;
    const startWall = performance.now();

    const resize = () => {
      const renderer = rendererRef.current;
      if (!renderer) return;
      const width = root.clientWidth || 1280;
      const height = root.clientHeight || 720;
      // The blur targets remain small, but final grading, 8-bit quantization,
      // and static dither run once for every actual device pixel. CSS must not
      // upscale dither texels into visible multi-pixel clumps.
      const dpr = window.devicePixelRatio || 1;
      renderer.setSize(width, height, dpr);
    };
    resizeRef.current = resize;

    const frame = (frameNow: number) => {
      const renderer = rendererRef.current;
      if (!renderer || (!exclusiveRef.current && isViewportCovered())) return;
      const perfStart = previewPerfEnabled() ? performance.now() : 0;
      const audio = audioRef?.current ?? null;
      const s = settingsRef.current;
      if (audio && !audio.paused && frameNow - qualityCheckRef.current >= 500) {
        qualityCheckRef.current = frameNow;
        const perf = previewPerfSnapshot(1000);
        // rAF deltas include the display's own vsync period (13.33ms at 75Hz,
        // 16.67ms at 60Hz). Count sustained missed-frame time, not that normal
        // period, or a smooth 75Hz/60Hz display would be degraded needlessly.
        if (perf.frames >= 20 && perf.p95Ms > Math.max(13.3, perf.medianMs + 1)) {
          if (!slowSinceRef.current) slowSinceRef.current = frameNow;
          if (frameNow - slowSinceRef.current >= 2000 && qualityRef.current > 0) {
            qualityRef.current--;
            slowSinceRef.current = frameNow;
            console.info("[ambient-quality] step down", { tier: qualityRef.current, p95Ms: perf.p95Ms });
          }
        } else slowSinceRef.current = 0;
      }
      // Canonical time: the audio clock when it exists (so beat phase and
      // scrubbing stay locked to the song), wall clock otherwise.
      const frameGapMs = priorFrameRef.current ? frameNow - priorFrameRef.current : 0; priorFrameRef.current = frameNow;
      const t = audio ? readSmoothedPlayhead(audio, frameNow) : (frameNow - startWall) / 1000;
      const heard = audio ? readHeardPlayhead(audio, t, frameNow) : t;
      const sample = tracksRef.current?.sample(heard + (s.appleLookaheadMs + readPreviewCalibration()) / 1000) ?? EMPTY_BEAT_SAMPLE;
      // Read and observe the envelope in the same shared tick as rendering.
      if (localDebug() && s.debugBeatDiagnostics && audio && !audio.paused && sample.kickTime >= 0) {
        const probe = latencyRef.current;
        if (probe.kick !== sample.kickTime) { probe.kick = sample.kickTime; probe.at10 = undefined; probe.at50 = undefined; }
        const normalized = sample.kickPulseByOwner[0] / Math.max(.001, Math.min(1, sample.kickStrength));
        if (normalized >= .1 && probe.at10 === undefined) probe.at10 = heard;
        if (normalized >= .5 && probe.at50 === undefined) {
          probe.at50 = heard;
          const delay10Ms = 1000 * ((probe.at10 ?? heard) - sample.kickTime);
          const delay50Ms = 1000 * (heard - sample.kickTime);
          probe.samples.push({ delay10Ms, delay50Ms });
          if (probe.samples.length > 20) probe.samples.shift();
          const median = (values: number[]) => { const sorted = [...values].sort((a,b)=>a-b); const n=sorted.length; return n%2 ? sorted[n>>1]! : (sorted[n/2-1]!+sorted[n/2]!)/2; };
          const ten = probe.samples.map(p=>p.delay10Ms), fifty = probe.samples.map(p=>p.delay50Ms);
          const record = { analysisTimestamp: sample.kickTime, audioClockAt10: probe.at10, audioClockAt50: probe.at50,
            delay10Ms, delay50Ms, frames10: delay10Ms / (1000/60), frames50: delay50Ms / (1000/60),
            count: probe.samples.length, median10Ms: median(ten), worst10Ms: Math.max(...ten), median50Ms: median(fifty), worst50Ms: Math.max(...fifty),
            ...audioOutputClockInfo(audio, frameNow), lookaheadMs: s.appleLookaheadMs, calibrationMs: readPreviewCalibration(), frameGapMs };
          (window as unknown as Record<string, unknown>).__beatLatency = record;
          console.info('[ambient-latency-probe]', JSON.stringify(record));
        }
      }
      // Preserve the baseline downsample count across quality tiers. Deriving
      // it from the reduced resolution would add blur passes as quality drops,
      // making the low tiers more expensive than the high tier.
      const blurLevels = s.appleBlurIterations ?? DEFAULT_BLUR_ITERATIONS;
      const effectiveResolution = s.appleResolution * QUALITY_FACTORS[qualityRef.current]!;
      const reduction = Math.min(Math.max(0, blurLevels - 1), Math.max(0, Math.ceil(Math.log2(s.appleResolution / 512))));
      const renderParams: AppleAmbientFrameParams = {
        t,
        kickPhaseByOwner: sample.kickPhaseByOwner,
        driftPhase: t,
        rms: sample.rms,
        hat: sample.hat,
        kickPulseByOwner: sample.kickPulseByOwner,
        kickPulseAmount: reduceMotionRef.current ? 0 : s.appleKickPulseAmount,
        reaction: reduceMotionRef.current ? 0 : s.appleReaction,
        reactionDarkness: s.appleReactionDarkness ?? 0.07,
        expansionAmount: s.appleExpansionAmount ?? 0.085,
        showReactionDifference: s.debugReactionDifference,
        ditherStrength: s.appleDitherStrength ?? 0.6,
        ditherOff: s.appleDitherOff ?? false,
        exaggerateBeat: localDebug() && s.debugBeatExaggerate,
        saturation: s.appleSaturation,
        darkness: s.appleDarkness,
        hueShift: getAmbientHueShift(s),
        twistAngle: s.appleTwistAngle,
        twistRadius: s.appleTwistRadius,
        resolutionLongEdge: effectiveResolution / 2 ** reduction,
        blurIterations: blurLevels - reduction,
        blobScale: s.appleBlobScale,
        motionSpeed: s.appleMotionSpeed,
        flowMode: s.appleFlowMode ?? "flow",
        colorPipeline: s.appleColorPipeline ?? 'current',
        appearanceStage: s.appleFlowAppearance ?? DEFAULT_AMBIENT_SETTINGS.appleFlowAppearance,
        smoothness: s.appleSmoothness ?? DEFAULT_AMBIENT_SETTINGS.appleSmoothness,
        vibrance: s.appleVibrance ?? DEFAULT_AMBIENT_SETTINGS.appleVibrance,
        flowSpeed: s.appleFlowSpeed ?? .52,
        maxMassWeight: s.appleMaxMassWeight ?? .4,
        massCount: s.appleMassCount ?? 5,
        edgeEntryAmount: s.appleEdgeEntryAmount ?? 1,
        breathingAmount: s.appleBreathingAmount ?? 0.1,
        palette: colorsRef.current,
      };
      if (localDebug()) {
        // Proofs call this exact production renderer, using the current live
        // params. Sampling time explicitly excludes browser frame pacing.
        (window as unknown as Record<string, unknown>).__ambientProof = {
          params: renderParams,
          canvas,
          sourceUrl: imageUrl,
          palette: renderer.debugPalette?.(renderParams),
          gpu: renderer.debugGpu?.(),
          coverStatistics: () => renderer.debugCoverStatistics?.(),
          pollGpuTimers: () => renderer.debugPollGpuTimers?.(),
          internalReaction: () => {
            if (!renderer.debugRegionReaction) throw new Error('Internal reaction GPU proof is unavailable');
            return renderer.debugRegionReaction(renderParams.reactionDarkness ?? 0.07);
          },
          sample: (time:number) => tracksRef.current?.sample(time) ?? EMPTY_BEAT_SAMPLE,
          analysis: () => analysisRef.current,
          saveStill: () => saveBackgroundStill(canvas),
          saveAnalysis: () => {
            if (!analysisRef.current) throw new Error('Load the song analysis first');
            downloadBlob(new Blob([JSON.stringify(analysisRef.current)], {type:'application/json'}), 'ambient-song-analysis.json');
          },
          render: (time: number, overrides: Partial<AppleAmbientFrameParams> = {}, readGeometry = true) => {
            const p = { ...renderParams, t: time, driftPhase: time, ...overrides };
            if (settingsRef.current.debugReactionDifference && differenceRef.current) {
              const small = sampleCanvasRef.current ?? document.createElement("canvas");
              const width = 64, height = Math.max(1, Math.round(width * canvas.height / Math.max(1, canvas.width)));
              small.width = width; small.height = height; sampleCanvasRef.current = small;
              const ctx = small.getContext("2d", { willReadFrequently: true });
              let baseline: Uint8ClampedArray | undefined;
              try {
                renderer.render({ ...p, kickPulseByOwner: [0, 0, 0, 0] });
                ctx?.drawImage(canvas, 0, 0, width, height);
                baseline = ctx?.getImageData(0, 0, width, height).data;
              } finally {
                // The primary canvas and uploaded geometry always end on the
                // requested exact-time frame, including a failed readback.
                renderer.render(p);
              }
              if (ctx && baseline) {
                ctx.drawImage(canvas, 0, 0, width, height);
                paintReactionDifference(differenceRef.current, baseline, ctx.getImageData(0, 0, width, height).data, width, height);
              }
            } else renderer.render(p);
            return readGeometry ? renderer.debugFlow?.(p) : undefined;
          },
        };
      }
      const breath = sample.kickPulseByOwner[0];
      const proofFrame = localDebug() && s.debugBeatDiagnostics &&
        !s.debugBeatExaggerate && debugKickCountRef.current < 4 &&
        lastBreathRef.current < 0.9 && breath >= 0.9 && sample.kickTime >= 0;
      if (proofFrame || (localDebug() && s.debugReactionDifference)) {
        const small = sampleCanvasRef.current ?? document.createElement("canvas");
        small.width = 64; small.height = 36; sampleCanvasRef.current = small;
        const ctx = small.getContext("2d", { willReadFrequently: true });
        const capture = () => { ctx?.drawImage(canvas, 0, 0, 64, 36); return ctx?.getImageData(0, 0, 64, 36).data; };
        renderer.render({ ...renderParams, kickPulseByOwner: [0, 0, 0, 0] });
        const baseline = capture();
        renderer.render(renderParams);
        const reacted = capture();
        if (s.debugReactionDifference && reacted && differenceKickRef.current !== sample.kickTime) {
          differenceKickRef.current = sample.kickTime;
          differenceBaselineRef.current = differencePriorRef.current ? new Uint8ClampedArray(differencePriorRef.current) : baseline ? new Uint8ClampedArray(baseline) : null;
        }
        const differenceBase = differenceBaselineRef.current ?? baseline;
        if (differenceBase && reacted && s.debugReactionDifference && differenceRef.current) {
          paintReactionDifference(differenceRef.current, differenceBase, reacted, 64, 36);
        }
        if (reacted) differencePriorRef.current = new Uint8ClampedArray(reacted);
        if (proofFrame && baseline && reacted) {
          let baseMean = 0, reactedMean = 0, bestDelta = 0, bestPoint = 0;
          const luma = (p: Uint8ClampedArray, i: number) => (0.2126 * p[i]! + 0.7152 * p[i + 1]! + 0.0722 * p[i + 2]!) / 255;
          const chroma = (p: Uint8ClampedArray, i: number) => Math.max(p[i]!, p[i + 1]!, p[i + 2]!) - Math.min(p[i]!, p[i + 1]!, p[i + 2]!);
          let maxChroma = 0;
          for (let pixel = 0; pixel < 64 * 36; pixel++) maxChroma = Math.max(maxChroma, chroma(baseline, pixel * 4));
          for (let pixel = 0; pixel < 64 * 36; pixel++) {
            const before = luma(baseline, pixel * 4), after = luma(reacted, pixel * 4);
            baseMean += before; reactedMean += after;
            const delta = (after - before) / Math.max(0.05, before);
            if (chroma(baseline, pixel * 4) >= maxChroma * 0.5 && delta < bestDelta) { bestDelta = delta; bestPoint = pixel; }
          }
          debugKickCountRef.current++;
          console.info('[ambient-beat-proof]', JSON.stringify({ kick: debugKickCountRef.current,
            ...reactionFrameProof(baseline, reacted), analysisKickTime: sample.kickTime, frameTime: t,
            delayMs: Math.round((t - sample.kickTime) * 1000), lookaheadMs: s.appleLookaheadMs,
            frameAverageLumaChangePct: Math.round((reactedMean - baseMean) / Math.max(0.01, baseMean) * 10000) / 100,
            regionPoint: [bestPoint % 64, Math.floor(bestPoint / 64)],
            regionLumaChangePct: Math.round(bestDelta * 10000) / 100 }));
        }
      } else renderer.render(renderParams);
      lastBreathRef.current = breath;
      if (perfStart) markPreviewPhase("ambient render", perfStart);
    };

    pausedRedrawRef.current = () => frame(performance.now());

    const tick = (now: number) => {
      if (!running) return;
      if (!canvasRef.current || !canvasRef.current.isConnected) {
        running = false;
        return;
      }
      // Exports render every frame; a live, playing preview shares the GPU.
      const live = audioRef?.current && !audioRef.current.paused && !(window as unknown as { __freezeAmbientQuality?: boolean }).__freezeAmbientQuality;
      if (live && !claimHeavyPaint("background", now)) return;
      frame(now);
    };

    const stopLoop = () => {
      if (!running) return;
      running = false;
      unsubscribe?.();
      unsubscribe = null;
    };
    const startLoop = () => {
      if (running || pausedRef.current || document.hidden) return;
      running = true;
      unsubscribe = subscribePreviewFrame("ambient", tick);
    };
    loopControlRef.current = { stop: stopLoop, start: startLoop };

    const onVisibility = () => {
      if (document.hidden) stopLoop();
      else startLoop();
    };

    createAppleAmbientRenderer(canvas, imageUrl).then((renderer) => {
      if (!alive) {
        renderer?.dispose();
        return;
      }
      if (!renderer) {
        // WebGL2 unavailable or image failed: render nothing; AmbientBackground
        // falls back to the legacy stack.
        failedRef.current = true;
        return;
      }
      rendererRef.current = renderer;
      setCoverStatisticsSupported(renderer.debugCoverStatistics?.().supported !== false);
      // Dev-lab inspection hook (ambient-lab harness).
      (window as unknown as Record<string, unknown>).__appleRenderer = renderer;
      resize();
      if (reduceMotionRef.current) {
        frame(performance.now()); // single static frame, no loop
        return;
      }
      const ro = new ResizeObserver(() => {
        resize();
        frame(performance.now());
      });
      ro.observe(root);
      document.addEventListener("visibilitychange", onVisibility);
      cleanupObservers = () => {
        ro.disconnect();
        document.removeEventListener("visibilitychange", onVisibility);
      };
      startLoop();
    });

    return () => {
      alive = false;
      stopLoop();
      cleanupObservers?.();
      loopControlRef.current = null;
      resizeRef.current = null;
      pausedRedrawRef.current = null;
      rendererRef.current?.dispose();
      rendererRef.current = null;
    };
  }, [imageUrl, audioRef]);

  if (failedRef.current) return null;

  return (
    <div ref={rootRef} className="absolute inset-0 overflow-hidden">
      {!coverStatisticsSupported && settings.appleColorPipeline === 'cover-statistics' && settings.appleFlowMode !== 'drift' &&
        <p role="status" className="absolute bottom-2 left-2 z-10 rounded bg-black/70 px-2 py-1 text-xs text-white">Cover statistics is unavailable in this browser. Current is being used.</p>}
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" aria-hidden />
      <canvas ref={differenceRef} className="absolute inset-0 h-full w-full" style={{ display: settings.debugReactionDifference ? "block" : "none" }} aria-label="Signed reaction difference, amplified eight times; neutral grey means no change" />
    </div>
  );
}
