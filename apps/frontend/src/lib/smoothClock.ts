import type { MotionValue } from "framer-motion";

type ClockEvent = "pause" | "resume" | "seek";
const clocks = new WeakMap<MotionValue<number>, {
  paused: boolean;
  listeners: Set<(event: ClockEvent) => void>;
}>();

function clockState(time: MotionValue<number>) {
  let state = clocks.get(time);
  if (!state) {
    state = { paused: false, listeners: new Set() };
    clocks.set(time, state);
  }
  return state;
}

export function smoothClockPaused(time: MotionValue<number>): boolean {
  return clockState(time).paused;
}

/** Lifecycle only; frame updates stay on the existing MotionValue. */
export function subscribeSmoothClock(time: MotionValue<number>, listener: (event: ClockEvent) => void): () => void {
  const state = clockState(time);
  state.listeners.add(listener);
  return () => { state.listeners.delete(listener); };
}

/** A projection of the existing clock, with no independent timer or integration.
 * Motion queues transforms for preRender; publishing here also makes seeks and
 * line activation see the new value in the source notification itself. */
export function bindSmoothClockProjection(source: MotionValue<number>, target: MotionValue<number>, project: (time: number) => number): () => void {
  const state = clockState(source);
  clocks.set(target, state);
  const update = (value: number) => target.set(project(value));
  update(source.get());
  const unsubscribe = source.on("change", update);
  return () => {
    unsubscribe();
    if (clocks.get(target) === state) clocks.delete(target);
  };
}

export function driveSmoothClock(media: HTMLMediaElement, time: MotionValue<number>, offsetSec = 0,
  subscribeFrame?: (tick: (now: number) => void) => () => void): () => void {
  let raf = 0;
  let anchorMedia = media.currentTime;
  let anchorPerf = performance.now();
  let last = anchorPerf;
  const state = clockState(time);
  const publish = () => time.set(Math.max(0, anchorMedia - offsetSec));

  const resync = (event?: Event) => {
    anchorMedia = media.currentTime;
    anchorPerf = performance.now();
    last = anchorPerf; // Resume and seeks must not integrate time spent paused.
    state.paused = media.paused || media.ended || media.seeking;
    publish();
    const kind: ClockEvent = !event || ["seeking", "seeked", "loadedmetadata", "emptied"].includes(event.type)
      ? "seek" : state.paused ? "pause" : "resume";
    state.listeners.forEach(listener => listener(kind));
  };

  const tick = (now: number) => {
    if (!subscribeFrame) raf = requestAnimationFrame(tick);
    // The shared loop must account for a delayed frame in full. Discarding
    // elapsed time leaves masks behind audio after a main-thread stall.
    // Retain the original stepping for the Classic renderer.
    const elapsed = Math.max(0, (now - last) / 1000);
    const dt = subscribeFrame ? elapsed : Math.min(0.1, elapsed);
    last = now;
    if (media.paused || media.ended || media.seeking) {
      anchorMedia = media.currentTime;
      anchorPerf = now;
      if (time.get() !== Math.max(0, anchorMedia - offsetSec)) publish();
      return;
    }
    anchorMedia += dt * media.playbackRate;
    const err = media.currentTime - anchorMedia;
    if (Math.abs(err) > 0.25) {
      anchorMedia = media.currentTime; // seek, stall or big jump: snap
    } else {
      anchorMedia += err * 0.08; // small disagreement: absorb slowly so nothing jumps
    }
    publish();
  };

  const events = ["seeking", "seeked", "play", "playing", "pause", "ended", "ratechange", "loadedmetadata", "emptied"];
  events.forEach(event => media.addEventListener(event, resync));
  resync();
  const unsubscribe = subscribeFrame ? subscribeFrame(tick) : undefined;
  if (!subscribeFrame) raf = requestAnimationFrame(tick);

  return () => {
    cancelAnimationFrame(raf);
    unsubscribe?.();
    events.forEach(event => media.removeEventListener(event, resync));
  };
}
