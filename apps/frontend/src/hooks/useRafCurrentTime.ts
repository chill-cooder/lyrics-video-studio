"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Frame-accurate audio current-time hook.
 *
 * Reads `audioRef.current.currentTime` on every requestAnimationFrame tick,
 * bypassing the throttled (~150 ms) state update in useBeatSync.
 *
 * Returns a ref whose `.current` is updated every frame (for use inside
 * motion-value setters, transforms, etc.) AND a React state that updates at
 * a configurable throttle (default 32 ms ≈ 30 Hz) for components that need
 * re-renders (e.g. active-line calculation).
 */
export function useRafCurrentTime(
  audioRef: React.RefObject<HTMLAudioElement | null>,
  /** How often (ms) to push into React state. Lower = tighter sync but more
   *  re-renders.  32 ms ≈ 30 Hz is a good balance. */
  stateThrottleMs = 32
) {
  const [currentTime, setCurrentTime] = useState(0);
  const rafRef = useRef<number | null>(null);
  const timeRef = useRef(0); // latest frame-accurate time (no re-render)
  const lastStateUpdate = useRef(0);

  const tick = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) {
      rafRef.current = null;
      return;
    }

    const ct = audio.currentTime;
    timeRef.current = ct;

    const now = performance.now();
    if (now - lastStateUpdate.current >= stateThrottleMs) {
      setCurrentTime(ct);
      lastStateUpdate.current = now;
    }

    if (!audio.paused && !audio.ended) {
      rafRef.current = requestAnimationFrame(tick);
    } else {
      rafRef.current = null;
    }
  }, [audioRef, stateThrottleMs]);

  const startLoop = useCallback(() => {
    if (rafRef.current === null) {
      timeRef.current = audioRef.current?.currentTime ?? 0;
      rafRef.current = requestAnimationFrame(tick);
    }
  }, [audioRef, tick]);

  const stopLoop = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const onPlay = () => startLoop();
    const onPause = () => stopLoop();
    const onSeeked = () => {
      const ct = audio.currentTime;
      timeRef.current = ct;
      setCurrentTime(ct);
    };

    audio.addEventListener("play", onPlay);
    audio.addEventListener("pause", onPause);
    audio.addEventListener("seeked", onSeeked);

    // If already playing when this hook mounts (e.g. hot-reload), start loop
    if (!audio.paused && !audio.ended) {
      startLoop();
    }

    return () => {
      audio.removeEventListener("play", onPlay);
      audio.removeEventListener("pause", onPause);
      audio.removeEventListener("seeked", onSeeked);
      stopLoop();
    };
  }, [audioRef, startLoop, stopLoop]);

  // Cleanup on unmount
  useEffect(() => () => stopLoop(), [stopLoop]);

  return { currentTime, timeRef };
}
