import type { VisualizerAudioEngine } from "./visualizerAudio";

export interface LiveKickState {
  /** Slow rolling mean of bass energy (0..1). The onset reference level. */
  avg: number;
  /** Smoothed pulse (0..~1.2). Follows `target` with asymmetric
   *  attack/release rates — never snaps. Drives internal field modulation
   *  (swell / chroma punch / blur thump) each frame. */
  pulse: number;
  /** Hit target (0..1.4). Set on accepted hits, decays exponentially;
   *  the pulse chases it instead of snapping to it. */
  target: number;
  /** Previous frame's band energy. Rise-time gate reference. */
  prevRaw: number;
  /** Slow rolling mean of mid-band energy. Vocal/instrument veto reference. */
  midAvg: number;
  /** performance.now() of the last accepted hit (cooldown gate). */
  lastHit: number;
}

export interface LiveKickResult {
  /** Current normalized bass energy (0..1). */
  energy: number;
  /** True only on the frame a hit is accepted. */
  hit: boolean;
  /** Hit strength (0..1) for scaling the pulse snap. */
  strength: number;
  /** Current normalized mid-band energy (0..1). For ?kickdebug=1. */
  midRaw: number;
  /** Current low-band onset above the rolling average. For ?kickdebug=1. */
  lowOnset: number;
  /** Current mid-band onset above its average. For ?kickdebug=1. */
  midOnset: number;
}

export const LIVE_KICK_OPTS = {
  // Kick-thump band. loHz stays at 40 (below virtually all vocal
  // fundamentals); hiHz re-admits the kick's upper edge to 120 so real
  // kicks stop failing the band — vocals live higher and are rejected by
  // the rise/veto/dominance gates below, never by this band edge.
  loHz: 40,
  hiHz: 120,
  /** Ignore anything below this absolute energy (silence/noise floor). */
  thresholdAbs: 0.18,
  /** Hit must exceed avg * ratio. Loosened so single-frame kick transients
   *  always pass; sustained vocal swells still fail via rise + veto gates. */
  ratio: 1.4,
  /** AND exceed avg + delta (absolute lift, guards loud sustained bass). */
  delta: 0.12,
  /** Minimum time between accepted hits. */
  cooldownMs: 210,
  /** Exp decay per second for the hit target (~2x longer tail than the old
   *  6.5 snap decay: ~600-800ms graceful settle). */
  RELEASE_RATE: 3.0,
  /** How fast the pulse rises toward a new target (~35ms rise constant:
   *  perceptually immediate bloom, still not a single-frame step). */
  ATTACK_RATE: 28,
  /** How fast the pulse falls toward a decaying target. */
  FALL_RATE: 7,
  /** Minimum single-frame energy jump for a hit. A kick lands within one
   *  ~16ms frame; loosened so soft-but-real kicks pass, while vocal entries
   *  (swelling over 100ms+) still fail this gate. */
  RISE_MIN: 0.04,
  /** Veto a hit only when the mid-band onset CLEARLY dominates the low-band
   *  onset: a voice/instrument entry carries the mid band with it, a drum
   *  never does. Must never veto a kick with incidental mid-band content. */
  VETO_MID_RATIO: 0.65,
  /** Mid-band energy floor: ignore mid onsets in near-silence. */
  MID_FLOOR: 0.12,
  /** Kick-dominance gate: the low-band onset must exceed the mid-band onset
   *  by this factor. Loosened so kicks with harmonic spill still pass;
   *  voices (mid-led by nature) still fail. */
  KICK_DOMINANCE: 1.15,
  /** How fast the rolling average follows energy (per second). */
  avgFollow: 2.2,
  floorDb: -78,
  rangeDb: 58,
} as const;

export function createLiveKickState(): LiveKickState {
  return { avg: 0.25, pulse: 0, target: 0, prevRaw: 0, midAvg: 0.15, lastHit: -1e9 };
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function bandEnergyDb(
  data: Float32Array,
  sampleRate: number,
  lowHz: number,
  highHz: number,
): number {
  const binHz = sampleRate / (data.length * 2);
  const first = Math.max(1, Math.floor(lowHz / binHz));
  const last = Math.min(data.length - 1, Math.ceil(highHz / binHz));
  if (last < first) return LIVE_KICK_OPTS.floorDb;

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
  if (count === 0) return LIVE_KICK_OPTS.floorDb;

  // Same RMS + small peak blend as the visualizer engine so kick transients
  // survive inside the band without letting sustained bass dominate.
  const rmsAmplitude = Math.sqrt(totalPower / count);
  const levelAmplitude = rmsAmplitude * 0.72 + peakAmplitude * 0.28;
  return 20 * Math.log10(Math.max(levelAmplitude, 1e-6));
}

/**
 * Step the live kick/bass onset detector. Reads the 40-120Hz band from the
 * shared engine's analyser — never creates audio nodes, no extra analyser
 * calls (the mid-band veto reuses the same frequencyData snapshot).
 *
 * A hit fires only on a sudden rise (energy vs rolling average, ratio AND
 * delta) above the absolute floor, with a fast enough single-frame rise,
 * outside the cooldown window, WITHOUT a clearly mid-dominant onset (vocal
 * veto) and WITH low-band dominance over the mid band (kick-dominance
 * gate). Gates are tuned to reject vocal swells/entries while never
 * rejecting real kick transients. Nothing snaps: accepted hits set a
 * decaying target and the pulse chases it with asymmetric attack/release
 * rates every frame.
 */
export function stepLiveKick(
  engine: VisualizerAudioEngine,
  state: LiveKickState,
  deltaSeconds: number,
  now: number,
): LiveKickResult {
  engine.analyser.getFloatFrequencyData(engine.frequencyData);

  const dt = Math.min(0.05, Math.max(0.001, deltaSeconds));
  const db = bandEnergyDb(
    engine.frequencyData,
    engine.context.sampleRate,
    LIVE_KICK_OPTS.loHz,
    Math.min(LIVE_KICK_OPTS.hiHz, engine.context.sampleRate / 2),
  );
  const raw = clamp01((db - LIVE_KICK_OPTS.floorDb) / LIVE_KICK_OPTS.rangeDb);

  // Rolling average follows falls at full rate but rises slowly, so transient
  // peaks stand out instead of dragging the reference up with them.
  const k = 1 - Math.exp(-LIVE_KICK_OPTS.avgFollow * dt);
  state.avg += (raw - state.avg) * (raw > state.avg ? k * 0.6 : k);

  const overRatio = raw > state.avg * LIVE_KICK_OPTS.ratio;
  const overDelta = raw - state.avg > LIVE_KICK_OPTS.delta;
  const overFloor = raw > LIVE_KICK_OPTS.thresholdAbs;
  const cooledDown = now - state.lastHit > LIVE_KICK_OPTS.cooldownMs;
  // Rise-time gate: the jump since the previous frame must be abrupt.
  const riseOk = raw - state.prevRaw > LIVE_KICK_OPTS.RISE_MIN;

  // Mid-band veto, from the same analyser snapshot: a low-band jump
  // accompanied by an equally strong mid-band jump is a voice/instrument
  // entry, not a drum.
  const midDb = bandEnergyDb(
    engine.frequencyData,
    engine.context.sampleRate,
    300,
    Math.min(2000, engine.context.sampleRate / 2),
  );
  const midRaw = clamp01((midDb - LIVE_KICK_OPTS.floorDb) / LIVE_KICK_OPTS.rangeDb);
  const lowOnset = Math.max(0, raw - state.avg);
  const midOnset = Math.max(0, midRaw - state.midAvg);
  const vetoed =
    midRaw > LIVE_KICK_OPTS.MID_FLOOR &&
    midOnset > lowOnset * LIVE_KICK_OPTS.VETO_MID_RATIO;

  let hit = false;
  let strength = 0;
  if (
    overRatio &&
    overDelta &&
    overFloor &&
    cooledDown &&
    riseOk &&
    !vetoed &&
    lowOnset > midOnset * LIVE_KICK_OPTS.KICK_DOMINANCE
  ) {
    hit = true;
    state.lastHit = now;
    strength = clamp01((raw - state.avg) * 3.0 + 0.35);
    state.target = Math.min(1.4, 0.55 + strength * 0.65);
  }

  // Target decays exponentially; the pulse chases it asymmetrically —
  // fast rise on new hits, gentle fall on the tail. No instant snap.
  state.target *= Math.exp(-LIVE_KICK_OPTS.RELEASE_RATE * dt);
  if (state.target < 0.001) state.target = 0;
  const followRate =
    state.target > state.pulse
      ? LIVE_KICK_OPTS.ATTACK_RATE
      : LIVE_KICK_OPTS.FALL_RATE;
  state.pulse +=
    (state.target - state.pulse) * (1 - Math.exp(-followRate * dt));
  if (state.pulse < 0.001) state.pulse = 0;

  // Per-frame references update unconditionally at the end of every step,
  // so the rise gate and veto never compare against a stale frame.
  state.prevRaw = raw;
  const mk = 1 - Math.exp(-LIVE_KICK_OPTS.avgFollow * dt);
  state.midAvg += (midRaw - state.midAvg) * (midRaw > state.midAvg ? mk * 0.6 : mk);

  return { energy: raw, hit, strength, midRaw, lowOnset, midOnset };
}
