export interface SpringState {
  value: number;
  velocity: number;
}

export interface SpringConfig {
  attackStiffness: number;
  releaseStiffness: number;
  damping: number;
  maxVelocity: number;
}

export const DEFAULT_VISUALIZER_SPRING: SpringConfig = {
  attackStiffness: 92,
  releaseStiffness: 54,
  damping: 14.5,
  maxVelocity: 4.8,
};

// Lower bands carry more physical weight; the upper bands need a quicker
// attack so short hat and treble transients remain visible.
export const VISUALIZER_LINE_SPRINGS: ReadonlyArray<SpringConfig> = [
  { attackStiffness: 240, releaseStiffness: 92, damping: 22, maxVelocity: 8.5 },
  { attackStiffness: 252, releaseStiffness: 98, damping: 22.5, maxVelocity: 8.7 },
  { attackStiffness: 264, releaseStiffness: 104, damping: 23, maxVelocity: 8.9 },
  { attackStiffness: 276, releaseStiffness: 110, damping: 23.5, maxVelocity: 9.1 },
  { attackStiffness: 288, releaseStiffness: 116, damping: 24, maxVelocity: 9.3 },
  { attackStiffness: 300, releaseStiffness: 122, damping: 24.5, maxVelocity: 9.5 },
];

export function createSpringState(value = 0): SpringState {
  return { value, velocity: 0 };
}

/** Integrates a light damped spring with a bounded frame step. */
export function stepSpring(
  spring: SpringState,
  target: number,
  deltaSeconds: number,
  config: SpringConfig = DEFAULT_VISUALIZER_SPRING,
): number {
  const dt = Math.min(0.05, Math.max(0, deltaSeconds));
  if (dt === 0) return spring.value;

  // Sub-stepping keeps the response stable when a tab misses a frame, while
  // retaining a quick attack and a softer release for musical transients.
  const stepCount = Math.max(1, Math.ceil(dt / 0.012));
  const step = dt / stepCount;
  const stiffness = target > spring.value
    ? config.attackStiffness
    : config.releaseStiffness;
  for (let index = 0; index < stepCount; index += 1) {
    const acceleration = (target - spring.value) * stiffness - spring.velocity * config.damping;
    spring.velocity += acceleration * step;
    spring.velocity = Math.max(-config.maxVelocity, Math.min(config.maxVelocity, spring.velocity));
    spring.value += spring.velocity * step;
  }

  if (Math.abs(spring.value) < 0.0005 && Math.abs(target) < 0.0005) {
    spring.value = 0;
    spring.velocity = 0;
  }

  return spring.value;
}
