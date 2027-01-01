/** Timeline-only flow: no accumulated motion, frame pacing or random state. */
export interface AmbientFlowOptions {
  flowSpeed?: number;
  massCount?: number;
  edgeEntryAmount?: number;
  breathingAmount?: number;
  maxMassWeight?: number;
}
export interface AmbientMass {
  center: [number, number];
  radius: [number, number];
  weight: number;
  colorIndex: number;
  nextColorIndex: number;
  colorMix: number;
  period: number;
}
const TAU = 2 * Math.PI;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const smooth = (v: number) => { const x = clamp(v, 0, 1); return x * x * (3 - 2 * x); };
// More entries at bottom/right, with independent phases and loop periods.
const PATHS = [
  [0.50, 0.52, 0.61, 0.59, 26, 0.30],
  [0.52, 0.50, 0.59, 0.61, 27, 1.56],
  [0.49, 0.51, 0.60, 0.60, 24, 2.82],
  [0.51, 0.49, 0.61, 0.58, 28, 4.08],
  [0.50, 0.50, 0.58, 0.61, 25, 5.34],
  [0.50, 0.52, 0.63, 0.60, 22, 1.20],
  [0.49, 0.51, 0.60, 0.63, 29, 4.80],
  [0.52, 0.49, 0.62, 0.59, 23, 2.70],
] as const;

export function sampleAmbientFlow(t: number, options: AmbientFlowOptions = {}): AmbientMass[] {
  const time = (Number.isFinite(t) ? t : 0) * clamp(options.flowSpeed ?? 0.52, 0, 3);
  const count = Math.round(clamp(options.massCount ?? 5, 3, 8));
  const edge = clamp(options.edgeEntryAmount ?? 1, 0, 1.5);
  const breathing = clamp(options.breathingAmount ?? 0.1, 0, 0.2);
  // 0.29 degrees/second at reference speed, independent of the kicks.
  const rotation = 0.005 * time;
  const c = Math.cos(rotation), s = Math.sin(rotation);
  return PATHS.slice(0, count).map(([ax, ay, rx, ry, period, phase], i) => {
    const a = TAU * time / period + phase;
    const x = ax + rx * edge * (Math.cos(a) + 0.12 * Math.sin(2 * a)) - 0.5;
    const y = ay + ry * edge * (Math.sin(a + 0.6) + 0.10 * Math.cos(2 * a)) - 0.5;
    const center: [number, number] = [0.5 + c * x - s * y, 0.5 + s * x + c * y];
    const outside = Math.max(0, -center[0], center[0] - 1, -center[1], center[1] - 1);
    const entry = 1 - smooth(outside / 0.25);
    const breath = 1 + breathing * Math.sin(TAU * time / (7 + i * 0.85) + phase);
    // Colors belong to masses. Their spatial overlap performs the handoff;
    // a second palette-cycling clock would change overall color strength.
    const colorIndex = i;
    return {
      center, radius: [(0.29 + (i % 3) * 0.02) * breath, (0.34 + (i % 2) * 0.025) * breath],
      weight: (0.35 + 0.65 * entry) * (0.65 + 0.35 * Math.sin(a - 0.4) ** 2),
      colorIndex, nextColorIndex: colorIndex, colorMix: 0, period: period / Math.max(.001,options.flowSpeed ?? .52),
    };
  });
}
