/** Polished-only motion. The Classic analytical spring lives in lyricMotion.ts. */
export const POLISHED_SCROLL = { targetFilterSeconds: 0.06, scrollLeadMs: 180, reducedSeconds: 0.1 };

export interface PolishedRowSpring {
  y: number; velocity: number; filteredTarget: number; target: number; now: number;
  omega: number; restTo: number; screenScale: number; settled: boolean;
  pending?: { target: number; at: number };
  reduced?: { from: number; start: number };
}

export function createPolishedRowSpring(y: number, now: number, omega: number): PolishedRowSpring {
  return { y, velocity: 0, filteredTarget: y, target: y, now, omega, restTo: y, screenScale: 1, settled: true };
}

/** Exact integration of a critically damped spring driven by a 60ms low-pass.
 * The filter equals f += (target-f) * (1-exp(-dt/.06)); integrating the spring
 * against that continuous target avoids Euler instability and frame-rate drift. */
function integrate(s: PolishedRowSpring, now: number) {
  const dt = Math.max(0, now - s.now);
  if (!dt) return;
  if (dt > 5) {
    s.y = s.target; s.velocity = 0; s.filteredTarget = s.target; s.now = now;
    return;
  }
  const lambda = 1 / POLISHED_SCROLL.targetFilterSeconds, w = s.omega, k = w - lambda;
  const d = s.y - s.target, b = s.velocity + w * d, f = s.filteredTarget - s.target;
  // Stable exponential divided differences, including omega == lambda.
  const z = k * dt;
  const h = Math.abs(z) < .001
    ? dt * dt * (.5 + z / 6 + z * z / 24 + z * z * z / 120)
    : (Math.expm1(z) - z) / (k * k);
  const hp = Math.abs(z) < .001
    ? dt * (1 + z / 2 + z * z / 6 + z * z * z / 24)
    : Math.expm1(z) / k;
  const decay = Math.exp(-w * dt);
  s.y = s.target + (d + b * dt + w * w * f * h) * decay;
  s.velocity = (s.velocity - w * b * dt + w * w * f * (hp - w * h)) * decay;
  s.filteredTarget = s.target + f * Math.exp(-lambda * dt);
  s.now = now;
}

export function advancePolishedRowSpring(s: PolishedRowSpring, now: number) {
  if (s.settled) return { y: s.restTo, velocity: 0, settled: true };
  if (s.reduced) {
    const p = Math.min(1, Math.max(0, (now - s.reduced.start) / POLISHED_SCROLL.reducedSeconds));
    s.y = s.reduced.from + (s.restTo - s.reduced.from) * p;
    s.now = now; s.velocity = 0; s.settled = p === 1;
    return { y: s.y, velocity: 0, settled: s.settled };
  }
  if (s.pending && now >= s.pending.at) {
    integrate(s, s.pending.at);
    s.target = s.pending.target;
    s.pending = undefined;
  }
  integrate(s, now);
  // Snap only at the end, in screen pixels. Never round an in-flight position.
  if (!s.pending && Math.abs(s.y - s.restTo) * s.screenScale < .25
    && Math.abs(s.velocity) * s.screenScale < 4) {
    s.y = s.restTo; s.velocity = 0; s.filteredTarget = s.target; s.settled = true;
  }
  return { y: s.y, velocity: s.velocity, settled: s.settled };
}

export function retargetPolishedRowSpring(s: PolishedRowSpring, target: number, now: number,
  delay: number, omega: number, restTo: number, screenScale: number, reduced = false) {
  advancePolishedRowSpring(s, now);
  s.omega = omega; s.restTo = restTo; s.screenScale = screenScale; s.settled = false;
  s.pending = { target, at: now + delay };
  s.reduced = reduced ? { from: s.y, start: now } : undefined;
  return s;
}
