import { registerAudioOutputClock } from "./audioOutputClock";
import type { VisualizerSignals } from "./visualizerTypes";

const BAND_RANGES: ReadonlyArray<readonly [number, number]> = [
  [24, 58],
  [58, 145],
  [120, 360],
  [280, 2_000],
  [1_800, 6_500],
  [5_500, 16_000],
];

const LEVEL_FLOOR_DB = -78;
const LEVEL_RANGE_DB = 58;

export interface VisualizerAudioEngine {
  context: AudioContext;
  analyser: AnalyserNode;
  source: MediaElementAudioSourceNode;
  frequencyData: Float32Array<ArrayBuffer>;
  bandFloor: Float32Array;
  bandPeak: Float32Array;
  bandValues: Float32Array;
  previousRaw: Float32Array;
  previousOverall: number;
}

// React Strict Mode and hot reload can recreate the visualizer while keeping
// the same <audio> element alive. MediaElementAudioSourceNode may only be
// created once for that element, so reuse the analyser graph instead of
// silently falling back to identical beat-envelope motion.
const engineCache = new WeakMap<HTMLAudioElement, VisualizerAudioEngine>();

export function getOrCreateVisualizerAudioEngine(
  audio: HTMLAudioElement,
): VisualizerAudioEngine | null {
  const cached = engineCache.get(audio);
  if (cached && cached.context.state !== "closed") return cached;

  const engine = createVisualizerAudioEngine(audio);
  if (engine) engineCache.set(audio, engine);
  return engine;
}

export function createVisualizerAudioEngine(
  audio: HTMLAudioElement,
): VisualizerAudioEngine | null {
  if (typeof window === "undefined" || !window.AudioContext) return null;

  try {
    const context = new window.AudioContext();
    const analyser = context.createAnalyser();
    // A 1024-point window keeps the analyser's look-ahead around half of the
    // previous value while still separating sub, kick and low-mid energy.
    analyser.fftSize = 1_024;
    analyser.minDecibels = -90;
    analyser.maxDecibels = -8;
    // Keep analyser latency low. The spring layer provides the visual
    // smoothing, so the FFT should preserve the timing of short transients.
    analyser.smoothingTimeConstant = 0.06;

    const source = context.createMediaElementSource(audio);
    source.connect(analyser);
    analyser.connect(context.destination);
    registerAudioOutputClock(audio, context);

    return {
      context,
      analyser,
      source,
      frequencyData: new Float32Array(analyser.frequencyBinCount) as Float32Array<ArrayBuffer>,
      bandFloor: new Float32Array(BAND_RANGES.length).fill(0.035),
      bandPeak: new Float32Array(BAND_RANGES.length).fill(0.52),
      bandValues: new Float32Array(BAND_RANGES.length),
      previousRaw: new Float32Array(BAND_RANGES.length),
      previousOverall: 0,
    };
  } catch {
    // A MediaElementSource can only be created once per audio element. If a
    // host browser rejects the graph, the visualizer still renders its
    // restrained idle motion and beat-analysis fallback.
    return null;
  }
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function smoothTowards(current: number, target: number, amount: number): number {
  return current + (target - current) * amount;
}

function readBandLevelDb(
  data: Float32Array,
  sampleRate: number,
  lowHz: number,
  highHz: number,
): number {
  const binHz = sampleRate / (data.length * 2);
  const first = Math.max(1, Math.floor(lowHz / binHz));
  const last = Math.min(data.length - 1, Math.ceil(highHz / binHz));
  if (last < first) return LEVEL_FLOOR_DB;

  let totalPower = 0;
  let peakAmplitude = 0;
  let count = 0;
  for (let index = first; index <= last; index += 1) {
    const value = data[index];
    if (Number.isFinite(value)) {
      const amplitude = Math.pow(10, value / 20);
      totalPower += amplitude * amplitude;
      peakAmplitude = Math.max(peakAmplitude, amplitude);
      count += 1;
    }
  }
  if (count === 0) return LEVEL_FLOOR_DB;

  // RMS captures sustained musical energy. A small peak contribution keeps
  // sparse kick and hat transients from disappearing inside a wide band.
  const rmsAmplitude = Math.sqrt(totalPower / count);
  const levelAmplitude = rmsAmplitude * 0.72 + peakAmplitude * 0.28;
  return 20 * Math.log10(Math.max(levelAmplitude, 1e-6));
}

export function readVisualizerSignals(
  engine: VisualizerAudioEngine,
  deltaSeconds: number,
): VisualizerSignals {
  engine.analyser.getFloatFrequencyData(engine.frequencyData);

  const dt = Math.min(0.05, Math.max(0.001, deltaSeconds));
  const bands = [0, 0, 0, 0, 0, 0] as [number, number, number, number, number, number];
  const transients = [0, 0, 0, 0, 0, 0] as [number, number, number, number, number, number];
  let rawOverall = 0;

  for (let index = 0; index < BAND_RANGES.length; index += 1) {
    const [lowHz, highHz] = BAND_RANGES[index];
    const db = readBandLevelDb(
      engine.frequencyData,
      engine.context.sampleRate,
      lowHz,
      Math.min(highHz, engine.context.sampleRate / 2),
    );
    const raw = clamp01((db - LEVEL_FLOOR_DB) / LEVEL_RANGE_DB);
    rawOverall += raw;

    const floorFollow = raw < engine.bandFloor[index] ? 0.8 : 0.08;
    engine.bandFloor[index] = smoothTowards(
      engine.bandFloor[index],
      raw,
      1 - Math.exp(-floorFollow * dt * 60),
    );
    engine.bandPeak[index] = Math.max(
      raw,
      engine.bandPeak[index] * Math.exp(-0.48 * dt),
    );

    const headroom = Math.max(0.22, engine.bandPeak[index] - engine.bandFloor[index]);
    const normalized = Math.pow(
      clamp01((raw - engine.bandFloor[index]) / headroom),
      0.78,
    );
    // This is deliberately lighter than the spring smoothing. A slower
    // pre-filter plus a spring creates a visibly late double-smoothed beat.
    const attack = normalized > engine.bandValues[index] ? 0.82 : 0.16;
    engine.bandValues[index] = smoothTowards(
      engine.bandValues[index],
      normalized,
      1 - Math.exp(-attack * dt * 60),
    );
    bands[index] = engine.bandValues[index];

    const rising = Math.max(0, raw - engine.previousRaw[index]);
    transients[index] = clamp01(rising * 3.8);
    engine.previousRaw[index] = raw;
  }

  const overallEnergy = rawOverall / BAND_RANGES.length;
  const transient = clamp01(Math.max(0, overallEnergy - engine.previousOverall) * 3.2);
  engine.previousOverall = overallEnergy;

  return { bands, transients, overallEnergy, transient };
}

export function resumeVisualizerAudio(engine: VisualizerAudioEngine | null): void {
  if (!engine) return;
  // Only attempt resume if suspended; never attempt on closed or running contexts
  if (engine.context.state === "suspended") {
    engine.context.resume().catch((err) => {
      console.warn("AudioContext.resume() failed:", err);
    });
  }
}

export function disposeVisualizerAudio(engine: VisualizerAudioEngine | null): void {
  // CRITICAL FIX:
  // Do NOT close the AudioContext or disconnect the MediaElementAudioSourceNode.
  // In Web Audio API, once createMediaElementSource(audio) is called on an <audio> element,
  // that element is permanently routed through that source node.
  // If the AudioContext is closed or source disconnected, all sound from the <audio> element
  // is permanently silenced and cannot be recovered in Web Audio API.
  // The engine is stored in engineCache (WeakMap<HTMLAudioElement, VisualizerAudioEngine>)
  // and will be naturally garbage-collected if the <audio> element is removed from the DOM.
  if (!engine) return;
}

