// ---------------------------------------------------------------------------
// TEMP canvas perf probe (Phase 1 diagnosis — remove after fix lands).
// Shares the same runtime flag as the lyric instrumentation:
//   window.__LYRIC_PERF__ = true   (devtools console, then play the song)
// Each component instance creates its own timers; every ~2s wall-clock a
// [perf] canvas-body line is logged per timer with avg/max ms/frame, so the
// cost of every mounted AmbientBackground / SixLineVisualizer instance is
// individually attributable (global vs preview vs fullscreen overlay).
// ---------------------------------------------------------------------------

export function canvasPerfEnabled(): boolean {
  try {
    return (
      typeof window !== "undefined" &&
      (window as unknown as { __LYRIC_PERF__?: boolean }).__LYRIC_PERF__ === true
    );
  } catch {
    return false;
  }
}

export class CanvasPerfTimer {
  private acc = 0;
  private frames = 0;
  private max = 0;
  private lastLogWall = 0;

  constructor(private readonly label: string) {}

  /** Record one measured duration (ms). No-op-ish when the flag is off. */
  sample(ms: number): void {
    if (!canvasPerfEnabled()) return;
    try {
      this.acc += ms;
      this.frames += 1;
      if (ms > this.max) this.max = ms;
      const now = performance.now();
      if (this.lastLogWall === 0) this.lastLogWall = now;
      if (now - this.lastLogWall >= 2000 && this.frames > 0) {
        // eslint-disable-next-line no-console
        console.log("[perf] canvas-body", {
          instance: this.label,
          avgMs: Math.round((this.acc / this.frames) * 100) / 100,
          maxMs: Math.round(this.max * 100) / 100,
          frames: this.frames,
        });
        this.acc = 0;
        this.frames = 0;
        this.max = 0;
        this.lastLogWall = now;
      }
    } catch {
      /* never let instrumentation break rendering */
    }
  }
}
