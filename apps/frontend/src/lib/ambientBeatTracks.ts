/** Deterministic kick-only color breathing, shared by playback and export. */
import type { BeatAnalysis } from "../hooks/useBeatSync";

// Dense enough that interpolating an onset does not add a 60Hz-frame delay.
export const AMBIENT_TRACK_FPS = 240;
export const KICK_ATTACK_S = 0.05;
export const KICK_RELEASE_S = 0.4;
export const KICK_REFRACTORY_S = 0.09;
// Kept for the legacy renderer's existing pulse lifetime.
export const KICK_SETTLE_S = 0.25 + 3 * 0.5;

/** Smooth attack from zero, exponential release; no overshoot, hue or chroma pulse. */
export function kickBreath(age: number, scale = 1, attackMs = 50, releaseMs = 400): number {
  if (!Number.isFinite(age) || age < 0) return 0;
  const attack = Math.max(0.01, attackMs / 1000) * Math.max(0.2, Math.min(2, scale));
  const release = Math.max(0.05, releaseMs / 1000) * Math.max(0.2, Math.min(2, scale));
  if (age <= attack) {
    const t = age / attack;
    return t * t * (3 - 2 * t);
  }
  // End at rest after the configured release instead of leaving a permanent
  // sub-byte tail in the high precision blend and final quantization.
  const elapsed = age - attack;
  if (age >= attack + release) return 0;
  return (Math.exp(-elapsed * Math.log(100) / release) - .01) / .99;
}

export interface AmbientBeatTracks {
  fps: number;
  length: number;
  duration: number;
  kickPhaseByOwner: Float32Array[];
  driftPhase: Float32Array;
  rms: Float32Array;
  hat: Float32Array;
  kickPulseByOwner: Float32Array[];
  sample(t: number): typeof EMPTY_BEAT_SAMPLE;
}

export const EMPTY_BEAT_SAMPLE = {
  kickPhaseByOwner: [0, 0, 0, 0] as [number, number, number, number],
  driftPhase: 0,
  rms: 0,
  hat: 0,
  kickPulseByOwner: [0, 0, 0, 0] as [number, number, number, number],
  kickTime: -1,
  kickStrength: 0,
};

export function buildAmbientBeatTracks(
  analysis: BeatAnalysis | null | undefined,
  smoothingScale = 1,
  attackMs = 50,
  releaseMs = 400
): AmbientBeatTracks | null {
  if (!analysis || !Number.isFinite(analysis.duration_seconds) || analysis.duration_seconds <= 0) return null;
  const fps = AMBIENT_TRACK_FPS;
  const duration = analysis.duration_seconds;
  const n = Math.max(2, Math.ceil(duration * fps) + 1);
  const kickPhaseByOwner = Array.from({ length: 4 }, () => new Float32Array(n));
  const kickPulseByOwner = Array.from({ length: 4 }, () => new Float32Array(n));
  const driftPhase = Float32Array.from({ length: n }, (_, i) => i / fps);
  const rms = new Float32Array(n);
  const hat = new Float32Array(n);
  // Ambient/pulse envelopes are independently normalized and are not evidence
  // of a kick. Only the analysis's gated, isolated kick HIT list may react.
  const candidates = (analysis.bands?.kick?.hits ?? [])
    .filter(h => Number.isFinite(h.time) && h.time >= 0 && Number.isFinite(h.strength) && h.strength > 0)
    .sort((a, b) => a.time - b.time);
  const hits: typeof candidates = [];
  for (const hit of candidates) if (!hits.length || hit.time - hits[hits.length - 1]!.time >= KICK_REFRACTORY_S) hits.push(hit);
  for (const hit of hits) {
    const end = Math.min(n - 1, Math.ceil((hit.time + Math.max(attackMs, 50) / 1000 + 3 * Math.max(releaseMs, 400) / 1000) * fps));
    for (let i = Math.ceil(hit.time * fps); i <= end; i++) {
      const value = Math.min(1, hit.strength) * kickBreath(i / fps - hit.time, Number.isFinite(smoothingScale) ? smoothingScale : 1, attackMs, releaseMs);
      // Max instead of addition: dense kicks never create a brightness spike.
      // Keep the existing track API, but breathe the composited field uniformly.
      kickPulseByOwner[0]![i] = Math.max(kickPulseByOwner[0]![i]!, value);
    }
  }
  const sample = (t: number) => {
    const time = Math.max(0, Math.min(duration, Number.isFinite(t) ? t : 0));

    let lo = 0, hi = hits.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (hits[mid]!.time <= time) lo = mid + 1; else hi = mid; }
    const hit = hits[lo - 1];
    // Direct evaluation prevents dense interpolation from leaking the attack
    // into a pre-kick frame. The stored table remains 240 Hz.
    let breath = 0;
    for (let h = lo - 1; h >= 0 && time - hits[h]!.time < 2; h--) {
      breath = Math.max(breath, Math.min(1, hits[h]!.strength) * kickBreath(time - hits[h]!.time, smoothingScale, attackMs, releaseMs));
    }
    return { ...EMPTY_BEAT_SAMPLE, driftPhase: time,
      kickPulseByOwner: [breath, 0, 0, 0] as [number, number, number, number],
      kickTime: hit?.time ?? -1, kickStrength: hit?.strength ?? 0 };
  };
  return { fps, length: n, duration, kickPhaseByOwner, driftPhase, rms, hat, kickPulseByOwner, sample };
}
