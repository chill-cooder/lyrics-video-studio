"use client";

import { useEffect, useRef } from "react";
import type { BeatAnalysis } from "../../hooks/useBeatSync";
import {
  disposeVisualizerAudio,
  getOrCreateVisualizerAudioEngine,
  readVisualizerSignals,
  resumeVisualizerAudio,
  type VisualizerAudioEngine,
} from "../../lib/visualizerAudio";
import {
  createSpringState,
  stepSpring,
  VISUALIZER_LINE_SPRINGS,
  type SpringState,
} from "../../lib/visualizerSpring";
import type {
  VisualizerPaletteColor,
  VisualizerSettings,
} from "../../lib/visualizerTypes";
import {
  DEFAULT_PREVIEW_QUALITY,
  visualizerScaleForTier,
  type PreviewQualityTier,
} from "../../lib/previewQuality";
import { canvasPerfEnabled, CanvasPerfTimer } from "../../lib/perfProbe";
import { isViewportCovered } from "../../lib/videoSurface";

const LINE_COUNT = 6;

// TEMP PERF: per-instance id for [perf] canvas-body attribution.
let visualizerInstanceCounter = 0;
interface SixLineVisualizerProps {
  audioRef: React.RefObject<HTMLAudioElement | null>;
  beatAnalysis: BeatAnalysis | null;
  colors: string[];
  settings: VisualizerSettings;
  /**
   * When true, the layer fills its positioned parent (absolute inset-0)
   * instead of the viewport (fixed inset-0). Required for bounded preview
   * boxes. Defaults to false to preserve the global background behavior.
   * Sizing follows the parent automatically via ResizeObserver.
   */
  fillParent?: boolean;
  showFrame?: boolean;
  /**
   * Preview resolution tier. Raises the canvas backing-store scale (target
   * tier height / CSS height, with DPR applied on top) while the CSS display
   * size stays untouched, so higher tiers render more real pixels into the
   * same on-screen area.
   */
  qualityTier?: PreviewQualityTier;
  /**
   * Marks this instance as part of a full-viewport covering surface
   * (fullscreen overlay, timeline editor). Exclusive instances keep
   * rendering while a cover is active; every other instance skips its
   * per-frame work entirely for as long as it owns zero visible pixels.
   * Exclusive surfaces also opt into quality-tier backing-store upscaling
   * (bounded previews stay at Math.min(2, dpr) — see previewQuality lib).
   */
  exclusiveSurface?: boolean;
  /**
   * Fully cancels the rAF render loop while true (covered / hidden parent),
   * and resumes it — with all animation state intact, so no visual jump —
   * when it flips back to false.
   */
  paused?: boolean;
}

interface BeatImpulses {
  kick: number;
  mid: number;
  hats: number;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

function boxGeometry(settings: VisualizerSettings, width: number, height: number) {
  const boxWidth = width * clamp(settings.width, 0.2, 0.95);
  const boxHeight = height * clamp(settings.height, 0.16, 0.8);
  const left = clamp(width * settings.positionX - boxWidth * 0.5, 0, width - boxWidth);
  const top = clamp(height * settings.positionY - boxHeight * 0.5, 0, height - boxHeight);
  return { left, top, width: boxWidth, height: boxHeight };
}

function sampleEnvelope(
  envelope: { fps: number; values: number[] } | undefined,
  currentTime: number,
): number {
  if (!envelope?.values?.length) return 0;
  if (envelope.values.length === 1) return envelope.values[0];
  const position = currentTime * envelope.fps;
  const first = Math.floor(position);
  if (first < 0) return envelope.values[0];
  if (first >= envelope.values.length - 1) {
    return envelope.values[envelope.values.length - 1];
  }
  const fraction = position - first;
  return envelope.values[first] +
    (envelope.values[first + 1] - envelope.values[first]) * fraction;
}

function findNextHitIndex(
  hits: Array<{ time: number }>,
  currentTime: number,
): number {
  let left = 0;
  let right = hits.length;
  while (left < right) {
    const middle = (left + right) >> 1;
    if (hits[middle].time <= currentTime) left = middle + 1;
    else right = middle;
  }
  return left;
}

function parseHexColor(value: string): VisualizerPaletteColor {
  const normalized = value.replace("#", "").trim();
  const hex = normalized.length === 3
    ? normalized.split("").map((part) => part + part).join("")
    : normalized;
  const parsed = Number.parseInt(hex, 16);
  if (!Number.isFinite(parsed) || hex.length !== 6) {
    return { r: 238, g: 242, b: 255 };
  }
  return {
    r: (parsed >> 16) & 255,
    g: (parsed >> 8) & 255,
    b: parsed & 255,
  };
}

function paletteFromColors(colors: string[]): VisualizerPaletteColor[] {
  if (colors.length === 0) {
    return [{ r: 232, g: 238, b: 255 }];
  }
  return colors.slice(0, LINE_COUNT).map(parseHexColor);
}

function rgba(color: VisualizerPaletteColor, alpha: number): string {
  return `rgba(${Math.round(color.r)}, ${Math.round(color.g)}, ${Math.round(color.b)}, ${alpha.toFixed(3)})`;
}

function colorForLine(
  palette: VisualizerPaletteColor[],
  index: number,
): VisualizerPaletteColor {
  const source = palette[index % palette.length];
  const lift = 0.08 + index * 0.018;
  return {
    r: source.r + (255 - source.r) * lift,
    g: source.g + (255 - source.g) * lift,
    b: source.b + (255 - source.b) * lift,
  };
}

function drawRoundedColumn(
  context: CanvasRenderingContext2D,
  centerX: number,
  centerY: number,
  width: number,
  height: number,
  color: VisualizerPaletteColor,
  alpha: number,
  glow: number,
): void {
  const left = centerX - width * 0.5;
  const top = centerY - height * 0.5;
  const radius = width * 0.5;

  context.beginPath();
  context.roundRect(left, top, width, height, radius);
  context.shadowColor = rgba(color, alpha * 0.72);
  context.shadowBlur = glow;
  context.fillStyle = rgba(color, alpha * 0.2);
  context.fill();
  context.shadowBlur = 0;

  context.beginPath();
  context.roundRect(left, top, width, height, radius);
  context.fillStyle = rgba(color, alpha);
  context.fill();
}

export default function SixLineVisualizer({
  audioRef,
  beatAnalysis,
  colors,
  settings,
  fillParent = false,
  showFrame = true,
  qualityTier = DEFAULT_PREVIEW_QUALITY,
  exclusiveSurface = false,
  paused = false,
}: SixLineVisualizerProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const qualityTierRef = useRef(qualityTier);
  const resizeRef = useRef<(() => void) | null>(null);
  const settingsRef = useRef(settings);
  const analysisRef = useRef<BeatAnalysis | null>(beatAnalysis);
  const paletteRef = useRef<VisualizerPaletteColor[]>(paletteFromColors(colors));
  const audioEngineRef = useRef<VisualizerAudioEngine | null>(null);
  const effectTokenRef = useRef<object | null>(null);
  const springsRef = useRef<SpringState[]>(
    Array.from({ length: LINE_COUNT }, () => createSpringState(0.045)),
  );
  const impulsesRef = useRef<BeatImpulses>({ kick: 0, mid: 0, hats: 0 });
  const hitIndexesRef = useRef({ kick: 0, mid: 0, hats: 0 });
  const previousAudioTimeRef = useRef(0);

  // TEMP PERF: per-instance timers. viz#N:fixed = viewport/global layer;
  // viz#N:fill = bounded preview / fullscreen overlay box.
  const perfIdRef = useRef<string | null>(null);
  if (!perfIdRef.current) {
    visualizerInstanceCounter += 1;
    perfIdRef.current = `viz#${visualizerInstanceCounter}:${fillParent ? "fill" : "fixed"}`;
  }
  const perfTimersRef = useRef<{
    signals?: CanvasPerfTimer;
    draw?: CanvasPerfTimer;
    total?: CanvasPerfTimer;
  }>({});
  if (!perfTimersRef.current.total) {
    const id = perfIdRef.current!;
    perfTimersRef.current = {
      signals: new CanvasPerfTimer(`${id} signals-fft`),
      draw: new CanvasPerfTimer(`${id} draw`),
      total: new CanvasPerfTimer(`${id} total`),
    };
  }

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  const exclusiveSurfaceRef = useRef(exclusiveSurface);
  useEffect(() => { exclusiveSurfaceRef.current = exclusiveSurface; }, [exclusiveSurface]);

  // External pause control (e.g. global page background while an overlay
  // covers it): cancels the rAF loop outright instead of spinning no-op
  // frames. Resume keeps every spring/impulse ref, so playback picks up
  // exactly where it left off.
  const pausedRef = useRef(paused);
  const loopControlRef = useRef<{ stop: () => void; start: () => void } | null>(null);
  useEffect(() => {
    pausedRef.current = paused;
    const ctl = loopControlRef.current;
    if (!ctl) return;
    if (paused) ctl.stop();
    else ctl.start();
  }, [paused]);

  useEffect(() => {
    analysisRef.current = beatAnalysis;
    hitIndexesRef.current = { kick: 0, mid: 0, hats: 0 };
    previousAudioTimeRef.current = 0;
  }, [beatAnalysis]);

  useEffect(() => {
    paletteRef.current = paletteFromColors(colors);
  }, [colors]);

  // Tier changes re-size the backing store only — deliberately NOT a dep of
  // the audio effect below, so switching quality never rebuilds the
  // MediaElementSource wiring or restarts the render loop.
  useEffect(() => {
    qualityTierRef.current = qualityTier;
    resizeRef.current?.();
  }, [qualityTier, exclusiveSurface]);

  useEffect(() => {
    const audio = audioRef.current;
    const canvas = canvasRef.current;
    const root = rootRef.current;
    if (!audio || !canvas || !root) return;

    const context = canvas.getContext("2d");
    if (!context) return;

    if (!audioEngineRef.current) {
      audioEngineRef.current = getOrCreateVisualizerAudioEngine(audio);
    }
    const audioEngine = audioEngineRef.current;

    const playAudio = () => resumeVisualizerAudio(audioEngineRef.current);
    audio.addEventListener("play", playAudio);

    const size = { width: 1, height: 1, pixelRatio: 1 };
    const resize = () => {
      const rect = root.getBoundingClientRect();
      size.width = Math.max(1, rect.width);
      size.height = Math.max(1, rect.height);
      // Backing-store scale: DPR floor always; quality-tier upscale only for
      // exclusive (full-viewport) surfaces — bounded previews keep the
      // historical Math.min(2, dpr) cost (see previewQuality lib).
      size.pixelRatio = visualizerScaleForTier(
        qualityTierRef.current,
        size.height,
        window.devicePixelRatio || 1,
        exclusiveSurfaceRef.current,
      );
      canvas.width = Math.round(size.width * size.pixelRatio);
      canvas.height = Math.round(size.height * size.pixelRatio);
      canvas.style.width = `${size.width}px`;
      canvas.style.height = `${size.height}px`;
      context.setTransform(size.pixelRatio, 0, 0, size.pixelRatio, 0, 0);
    };
    resizeRef.current = resize;

    resize();
    const resizeObserver = typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(resize)
      : null;
    resizeObserver?.observe(root);
    if (!resizeObserver) window.addEventListener("resize", resize);

    const beatImpulses = impulsesRef.current;
    const perfTimers = perfTimersRef.current;
    const render = (now: number) => {
      // Self-terminate when this instance's canvas left the DOM: a loop whose
      // host unmounted must never keep consuming frames into a detached node.
      if (!canvasRef.current || !canvasRef.current.isConnected) {
        rafId = requestAnimationFrame(render);
        return;
      }
      // Covered by a full-viewport surface (fullscreen overlay / timeline
      // editor): this instance owns zero visible pixels — skip the entire
      // per-frame body until the cover goes away.
      if (!exclusiveSurfaceRef.current && isViewportCovered()) {
        rafId = requestAnimationFrame(render);
        return;
      }
      // TEMP PERF: whole-frame cost split into signals-fft / draw / total.
      const perfOn = canvasPerfEnabled();
      const totalStart = perfOn ? performance.now() : 0;
      const deltaSeconds = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
      lastNow = now;
      const currentSettings = settingsRef.current;
      const currentAudio = audioRef.current;
      const isPlaying = Boolean(currentAudio && !currentAudio.paused && !currentAudio.ended);
      const currentTime = currentAudio?.currentTime ?? 0;
      const analysis = analysisRef.current;

      beatImpulses.kick *= Math.exp(-13 * deltaSeconds);
      beatImpulses.mid *= Math.exp(-17 * deltaSeconds);
      beatImpulses.hats *= Math.exp(-22 * deltaSeconds);

      if (analysis && isPlaying) {
        const previousTime = previousAudioTimeRef.current;
        // Optional-chained like useBeatSync: an older saved analysis
        // (pre-snare, partial bands) must degrade to "no reactivity" for the
        // missing band instead of throwing on .hits of undefined.
        const kickHits = analysis.bands.kick?.hits ?? [];
        const midHits = analysis.bands.mid?.hits ?? [];
        const hatHits = analysis.bands.hats?.hits ?? [];
        if (Math.abs(currentTime - previousTime) > 0.35) {
          hitIndexesRef.current = {
            kick: findNextHitIndex(kickHits, currentTime),
            mid: findNextHitIndex(midHits, currentTime),
            hats: findNextHitIndex(hatHits, currentTime),
          };
        } else {
          while (hitIndexesRef.current.kick < kickHits.length && kickHits[hitIndexesRef.current.kick].time <= currentTime) {
            if (kickHits[hitIndexesRef.current.kick].time > previousTime) {
              beatImpulses.kick = Math.min(1, beatImpulses.kick + kickHits[hitIndexesRef.current.kick].strength * 0.85);
            }
            hitIndexesRef.current.kick += 1;
          }

          while (hitIndexesRef.current.mid < midHits.length && midHits[hitIndexesRef.current.mid].time <= currentTime) {
            if (midHits[hitIndexesRef.current.mid].time > previousTime) {
              beatImpulses.mid = Math.min(1, beatImpulses.mid + midHits[hitIndexesRef.current.mid].strength * 0.7);
            }
            hitIndexesRef.current.mid += 1;
          }

          while (hitIndexesRef.current.hats < hatHits.length && hatHits[hitIndexesRef.current.hats].time <= currentTime) {
            if (hatHits[hitIndexesRef.current.hats].time > previousTime) {
              beatImpulses.hats = Math.min(1, beatImpulses.hats + hatHits[hitIndexesRef.current.hats].strength * 0.42);
            }
            hitIndexesRef.current.hats += 1;
          }
        }
      }
      previousAudioTimeRef.current = currentTime;

      const signalsStart = perfOn ? performance.now() : 0;
      const signals = audioEngine && isPlaying
        ? readVisualizerSignals(audioEngine, deltaSeconds)
        : {
            bands: [0, 0, 0, 0, 0, 0] as [number, number, number, number, number, number],
            transients: [0, 0, 0, 0, 0, 0] as [number, number, number, number, number, number],
            overallEnergy: 0,
            transient: 0,
          };
      if (perfOn) perfTimers.signals?.sample(performance.now() - signalsStart);

      const kickEnvelope = analysis
        ? sampleEnvelope(analysis.bands.kick?.ambient_envelope, currentTime)
        : 0;
      const midEnvelope = analysis
        ? sampleEnvelope(analysis.bands.mid?.ambient_envelope, currentTime)
        : 0;
      const hatsEnvelope = analysis
        ? sampleEnvelope(analysis.bands.hats?.ambient_envelope, currentTime)
        : 0;

      const drawStart = perfOn ? performance.now() : 0;
      context.clearRect(0, 0, size.width, size.height);
      if (currentSettings.enabled) {
        const intensity = clamp(currentSettings.intensity, 0, 1.5);
        const overall = Math.max(signals.overallEnergy, kickEnvelope * 0.55, midEnvelope * 0.45, hatsEnvelope * 0.35);
        // Use one shared musical envelope for cohesion, but let each role own
        // most of its height. The previous version made the shared envelope
        // dominant, which forced every column to move at the same level and
        // speed even when the spectrum changed.
        const sharedPulse = clamp01(
          beatImpulses.kick * 0.72
          + beatImpulses.mid * 0.28
          + beatImpulses.hats * 0.2
          + signals.transient * 0.16,
        );
        const sharedEnergy = clamp01(overall * 0.76 + sharedPulse * 0.7 + signals.transient * 0.12);
        const groupTarget = clamp01(0.035 + sharedEnergy * 0.32);
        // These are musical roles, not copies of the same kick meter. The
        // first column is sub/body and the second is kick/low-mid; the later
        // columns move from low-mid through presence and air.
        const lineBalance = [0.84, 1.14, 0.98, 1.02, 1.05, 0.95];
        const roleActivity = [
          signals.bands[0] * 0.72 + signals.transients[0] * 0.2,
          signals.bands[1] * 0.68 + signals.transients[1] * 0.18,
          signals.bands[2] * 0.52 + midEnvelope * 0.12 + signals.transients[2] * 0.14,
          signals.bands[3] * 0.6 + midEnvelope * 0.16 + signals.transients[3] * 0.16,
          signals.bands[4] * 0.56 + hatsEnvelope * 0.13 + signals.transients[4] * 0.2,
          signals.bands[5] * 0.68 + hatsEnvelope * 0.18 + signals.transients[5] * 0.22,
        ];
        const targetValues = roleActivity.map((activity, lineIndex) => clamp01(
          groupTarget * lineBalance[lineIndex] * 0.18 + activity * 0.82,
        ));

        const box = boxGeometry(currentSettings, size.width, size.height);
        const centerX = box.left + box.width * 0.5;
        const centerY = box.top + box.height * 0.5;
        const groupEnergy = sharedEnergy;
        const rolePulse = [
          beatImpulses.kick * 0.26,
          beatImpulses.kick * 0.68,
          beatImpulses.mid * 0.34,
          beatImpulses.mid * 0.5,
          beatImpulses.hats * 0.28,
          beatImpulses.hats * 0.62,
        ];
        const maxColumnHeight = box.height * 0.78;
        const columnWidth = clamp(Math.min(box.width * 0.09, 72), 18, 72);
        const preferredGap = Math.min(box.width * 0.11, 150);
        const preferredTotal = columnWidth * LINE_COUNT + preferredGap * (LINE_COUNT - 1);
        const columnGap = preferredTotal <= box.width * 0.9
          ? preferredGap
          : Math.max(10, (box.width * 0.9 - columnWidth * LINE_COUNT) / (LINE_COUNT - 1));
        const columnTotal = columnWidth * LINE_COUNT + columnGap * (LINE_COUNT - 1);
        const firstColumnX = centerX - columnTotal * 0.5 + columnWidth * 0.5;
        const palette = paletteRef.current;

        for (let lineIndex = 0; lineIndex < LINE_COUNT; lineIndex += 1) {
          const springValue = stepSpring(
            springsRef.current[lineIndex],
            targetValues[lineIndex] as number,
            deltaSeconds,
            VISUALIZER_LINE_SPRINGS[lineIndex],
          );
          const lineEnergy = clamp01(springValue);
          const attackEnergy = targetValues[lineIndex] > lineEnergy
            ? targetValues[lineIndex]
            : lineEnergy;
          const transient = clamp01(signals.transients[lineIndex] + signals.transient * 0.12);
          // Keep a shared floor, but preserve role-specific levels and attack
          // speeds so the bars do not become a synchronized block.
          const coherentEnergy = clamp01(groupEnergy * 0.16 + attackEnergy * 0.84);
          const audibleMotion = clamp01(coherentEnergy + transient * 0.06);
          const columnHeight = Math.min(
            maxColumnHeight * 1.08,
            maxColumnHeight * ((0.12 + audibleMotion * 0.86) * intensity + (sharedPulse * 0.035 + rolePulse[lineIndex] * 0.2)),
          );
          const centerX = firstColumnX + lineIndex * (columnWidth + columnGap);
          const lineColor = colorForLine(palette, lineIndex);
          const alpha = clamp01(currentSettings.opacity) * (0.76 + lineIndex * 0.028);

          drawRoundedColumn(
            context,
            centerX,
            centerY,
            columnWidth,
            Math.max(16, columnHeight),
            lineColor,
            alpha,
            14 + lineEnergy * 16,
          );
        }
      } else {
        for (let lineIndex = 0; lineIndex < springsRef.current.length; lineIndex += 1) {
          stepSpring(
            springsRef.current[lineIndex],
            0,
            deltaSeconds,
            VISUALIZER_LINE_SPRINGS[lineIndex],
          );
        }
      }
      if (perfOn) {
        perfTimers.draw?.sample(performance.now() - drawStart);
        perfTimers.total?.sample(performance.now() - totalStart);
      }

      rafId = requestAnimationFrame(render);
    };

    let lastNow = performance.now();
    let rafId = requestAnimationFrame(render);
    let running = true;
    const stopLoop = () => {
      if (!running) return;
      running = false;
      cancelAnimationFrame(rafId);
    };
    const startLoop = () => {
      if (running || pausedRef.current || document.hidden) return;
      running = true;
      lastNow = performance.now();
      rafId = requestAnimationFrame(render);
    };
    loopControlRef.current = { stop: stopLoop, start: startLoop };
    if (pausedRef.current) stopLoop();
    const onVisibilityChange = () => {
      if (document.hidden) stopLoop();
      else startLoop();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    const effectToken = {};
    effectTokenRef.current = effectToken;
    return () => {
      running = false;
      cancelAnimationFrame(rafId);
      loopControlRef.current = null;
      audio.removeEventListener("play", playAudio);
      if (resizeRef.current === resize) resizeRef.current = null;
      resizeObserver?.disconnect();
      if (!resizeObserver) window.removeEventListener("resize", resize);
      document.removeEventListener("visibilitychange", onVisibilityChange);

      // React Strict Mode replays effects in development. Delaying disposal
      // lets the replay reuse the one MediaElementSource instead of creating a
      // second source for the same <audio> element.
      window.setTimeout(() => {
        if (effectTokenRef.current === effectToken) {
          disposeVisualizerAudio(audioEngineRef.current);
          audioEngineRef.current = null;
        }
      }, 0);
    };
  }, [audioRef]);

  return (
    <div ref={rootRef} aria-hidden className={fillParent ? "pointer-events-none absolute inset-0 z-[5] overflow-hidden" : "pointer-events-none fixed inset-0 z-[5] overflow-hidden"}>
      <canvas ref={canvasRef} className="absolute inset-0" />
      {/* The frame would run straight through the side layout's title block. */}
      {showFrame && <div
        className="absolute rounded-[28px] border border-white/25 shadow-[0_0_40px_rgba(255,255,255,0.08)]"
        style={(() => {
          const geometry = boxGeometry(settings, 100, 100);
          return {
            left: `${geometry.left}%`,
            top: `${geometry.top}%`,
            width: `${geometry.width}%`,
            height: `${geometry.height}%`,
            opacity: settings.enabled ? 0.72 : 0,
          };
        })()}
      />}
    </div>
  );
}
