/** First item whose value is at least target. Used for cached row bounds. */
export function lowerBound(values: readonly number[], target: number): number {
  let lo = 0, hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (values[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function activeTimedRow(starts: readonly { time: number; index: number }[], time: number): number {
  let lo = 0, hi = starts.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (starts[mid].time <= time) lo = mid + 1;
    else hi = mid;
  }
  return lo ? starts[lo - 1].index : -1;
}

// Measured reference response: omega≈11.8 rad/s with critical damping.
// Keep the responsiveness control centered on that response.
export const LYRIC_FOCUS_RATIO = 0.35;
export function lyricOmega(response = 0.5): number {
  return 11.8 * Math.pow(1.5, (Math.max(0.1, Math.min(1, response)) - 0.5) / 0.5);
}

/** Song tempo -> scroll speed multiplier. Every analysed song glides calmer than
 * the base spring: 144 BPM runs at 0.82x, slow songs slower, fast songs only a
 * little quicker. Missing or invalid BPM leaves the base motion unchanged. */
export function lyricTempoPace(bpm?: number | null): number {
  if (typeof bpm !== "number" || !Number.isFinite(bpm) || bpm <= 0) return 1;
  return Math.max(0.55, Math.min(0.95, 0.82 * Math.pow(bpm / 144, 0.6)));
}

/** A slower glide takes about 320ms x (1/pace - 1) longer to land. Start it that
 * much earlier, so lines still land with their words instead of lagging. */
export function lyricTempoLeadMs(baseMs: number, pace: number): number {
  return Math.min(400, baseMs + 320 * Math.max(0, 1 / pace - 1));
}

export function lyricSpring(response = 0.5) {
  const omega = lyricOmega(response);
  return { stiffness: omega * omega, damping: 2 * omega,
    mass: 1, restDelta: 0.05, restSpeed: 0.05 };
}

export interface RowSpring { from: number; to: number; t0: number; v0: number; omega: number; previous?: RowSpring; restTo?: number; finish?: { start: number; duration: number; y: number; velocity: number } }

/** Seconds are used throughout, including the injected clock and t0. */
export function evaluateRowSpring(s: RowSpring, now: number): { y: number; velocity: number } {
  if (now < s.t0) return s.previous ? evaluateRowSpring(s.previous, now) : { y: s.from, velocity: s.v0 };
  const tau = now - s.t0;
  const d0 = s.from - s.to;
  const B = s.v0 + s.omega * d0;
  const decay = Math.exp(-s.omega * tau);
  return { y: s.to + (d0 + B * tau) * decay,
    velocity: (B - s.omega * (d0 + B * tau)) * decay };
}

/** Follow the old trajectory during the stagger interval, then retarget continuously. */
export function retargetRowSpring(old: RowSpring, to: number, t0: number, omega: number, oldSettle = false): RowSpring {
  const { y, velocity } = evaluateDisplayedRowSpring(old, () => t0, oldSettle);
  return { from: y, to, t0, v0: velocity, omega, previous: old };
}

export function rowSpringMetrics(s: RowSpring): { msTo90Percent: number; msTo99Percent: number; maxOvershootPercent: number } {
  const distance = Math.abs(s.to - s.from);
  if (distance < 0.05) return { msTo90Percent: 0, msTo99Percent: 0, maxOvershootPercent: 0 };
  let msTo90Percent = 0, msTo99Percent = 0, maxOvershootPercent = 0;
  for (let ms = 0; ms <= 2000; ms++) {
    const { y } = evaluateRowSpring(s, s.t0 + ms / 1000);
    const remaining = Math.abs(y - s.to) / distance;
    if (!msTo90Percent && remaining <= 0.1) msTo90Percent = ms;
    if (!msTo99Percent && remaining <= 0.01) msTo99Percent = ms;
    const overshoot = (s.to - s.from) * (y - s.to) > 0 ? Math.abs(y - s.to) / distance * 100 : 0;
    maxOvershootPercent = Math.max(maxOvershootPercent, overshoot);
  }
  return { msTo90Percent, msTo99Percent, maxOvershootPercent: Math.round(maxOvershootPercent * 100) / 100 };
}

/** Secondary depth only: no clock, phase, velocity or independent animation. */
export function cylinderStyle(distance: number, reduced: boolean) {
  const d = Math.min(1.6, Math.abs(distance));
  const edge = Math.min(1, d * d);
  return {
    rotation: reduced ? 0 : -Math.sign(distance) * edge * 6,
    scale: reduced ? 1 : 1 - edge * 0.04,
    depth: reduced ? 0 : -edge * 6,
    opacity: Math.max(0.2, Math.exp(-2.4 * d)),
    blur: reduced ? 0 : Math.min(1, d * 1.8),
  };
}

/** Original display completion retained solely for the opt-in A/B control. */
export function evaluateOldDisplayedRowSpring(s: RowSpring, getNow: () => number) {
  const now = getNow(), state = evaluateRowSpring(s, now);
  const settled = now >= s.t0 + .6 && Math.abs(state.y - s.to) < 2;
  return settled ? { y: s.to, velocity: 0, settled } : { ...state, settled };
}

/** Preserve the analytical response until about 3px remains (3.5px threshold, and at least 80%
 * of travel is complete), then a C1 quintic finish: fixed time, zero terminal
 * velocity. No rounding in flight, no completion snap. */
export function evaluateDisplayedRowSpring(s: RowSpring, getNow: () => number, oldSettle = false): { y: number; velocity: number; settled: boolean } {
  if (oldSettle) return evaluateOldDisplayedRowSpring(s, getNow);
  const now = getNow();
  if (now < s.t0) {
    const prior = s.previous ? evaluateDisplayedRowSpring(s.previous, getNow) : { y: s.from, velocity: s.v0 };
    return { y: prior.y, velocity: prior.velocity, settled: false };
  }
  if (!s.finish) {
    const distance = Math.abs(s.from - s.to);
    const threshold = Math.min(3.5, distance * .2);
    let lo = 0, hi = 6;
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      if (Math.abs(evaluateRowSpring(s, s.t0 + mid).y - s.to) > threshold) lo = mid; else hi = mid;
    }
    const start = distance < 1e-9 && Math.abs(s.v0) < 1e-9 ? 0 : hi;
    const state = evaluateRowSpring(s, s.t0 + start);
    s.finish = { start: s.t0 + start, duration: .11, ...state };
  }
  const f = s.finish, to = s.restTo ?? s.to;
  if (now < f.start) return { ...evaluateRowSpring(s, now), settled: false };
  const u = Math.min(1, (now - f.start) / f.duration);
  if (u >= 1) return { y: to, velocity: 0, settled: true };
  const remaining = f.y - to, tangent = f.velocity * f.duration;
  return { y: to + remaining * (1 - 10*u**3 + 15*u**4 - 6*u**5) + tangent * (u - 6*u**3 + 8*u**4 - 3*u**5),
    velocity: (remaining * (-30*u**2 + 60*u**3 - 30*u**4) + tangent * (1 - 18*u**2 + 32*u**3 - 15*u**4)) / f.duration, settled: false };
}
