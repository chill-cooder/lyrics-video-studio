// ---------------------------------------------------------------------------
// Full-viewport video-surface registry.
//
// Several always-on canvas layers (AmbientBackground, SixLineVisualizer) are
// mounted more than once at a time: the page-level background, the bounded
// preview box, the fullscreen overlay's copy, the timeline editor's copy.
// Every mounted instance used to run its rAF render loop unconditionally,
// including instances fully covered by a higher-z surface (fullscreen overlay
// z-200, timeline editor z-100) — burning multiple copies of per-frame
// main-thread work for zero visible pixels.
//
// Surfaces that cover the whole viewport (and everything behind them)
// register here while mounted. Instances that are NOT part of the covering
// surface consult `isViewportCovered()` per frame and skip their entire body.
// Instances rendered INSIDE the covering surface declare themselves via the
// `exclusiveSurface` prop and keep rendering.
// ---------------------------------------------------------------------------

let coverDepth = 0;
const subscribers = new Set<() => void>();

function notify(): void {
  for (const fn of subscribers) {
    try {
      fn();
    } catch {
      /* a broken subscriber must never break the others */
    }
  }
}

/**
 * Register a full-viewport covering surface (fullscreen overlay, timeline
 * editor). Returns an unregister function for the effect cleanup.
 */
export function pushCoverSurface(): () => void {
  coverDepth += 1;
  notify();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    coverDepth = Math.max(0, coverDepth - 1);
    notify();
  };
}

/** True while any full-viewport covering surface is mounted. */
export function isViewportCovered(): boolean {
  return coverDepth > 0;
}
