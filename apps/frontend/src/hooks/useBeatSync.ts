"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AudioTrim } from "../lib/imageAssets";
import { markPreviewPhase, previewPerfEnabled } from "../lib/previewPerf";
import { readSmoothedPlayhead, setPreviewClockAudio, subscribePreviewFrame } from "../lib/sharedPreviewScheduler";

export interface BeatHit {
  time: number;
  strength: number;
}

export interface BeatBand {
  hits: BeatHit[];
  pulse_envelope: { fps: number; values: number[] };
  ambient_envelope: { fps: number; values: number[] };
}

export interface BeatAnalysis {
  duration_seconds: number;
  bpm: number;
  bands: {
    kick: BeatBand;
    mid: BeatBand;
    snare: BeatBand;
    hats: BeatBand;
  };
}

export interface UseBeatSyncOptions {
  onKick: (strength: number) => void;
  onSnare: (strength: number) => void;
  // Ambient consumers receive kick only; the second argument stays zero
  // for compatibility with existing callback signatures.
  onAmbient?: (kick: number, snare: number) => void;
}

export interface UseBeatSyncReturn {
  isPlaying: boolean;
  /** Project time = absolute audio time − trim.start (what the timeline shows). */
  currentTime: number;
  /** Trimmed project duration (trim.end − trim.start), or full length. */
  duration: number;
  /** Full media length regardless of trim (for trim-handle limits). */
  absoluteDuration: number;
  toggle: () => void;
  /** Seeks in PROJECT time; mapped onto [trim.start, trim.end] internally. */
  seek: (time: number) => void;
}

const SEEK_THRESHOLD = 0.25;
const TIME_UPDATE_THROTTLE = 150;

function sampleEnvelope(
  env: BeatBand["ambient_envelope"],
  ct: number
): number {
  const values = env.values;
  if (!values || values.length === 0) return 0;
  if (values.length === 1) return values[0];
  const i = ct * env.fps;
  const i0 = Math.floor(i);
  if (i0 >= values.length - 1) return values[values.length - 1];
  if (i0 < 0) return values[0];
  const frac = i - i0;
  const v0 = values[i0];
  const v1 = values[i0 + 1];
  return v0 + (v1 - v0) * frac;
}

function findNextHitIndex(hits: BeatHit[], currentTime: number): number {
  let left = 0;
  let right = hits.length;
  while (left < right) {
    const mid = (left + right) >> 1;
    if (hits[mid].time <= currentTime) {
      left = mid + 1;
    } else {
      right = mid;
    }
  }
  return left;
}

export function useBeatSync(
  audioRef: React.RefObject<HTMLAudioElement | null>,
  beatAnalysis: BeatAnalysis | null,
  options: UseBeatSyncOptions,
  trim?: AudioTrim | null
): UseBeatSyncReturn {
  const { onKick, onSnare, onAmbient } = options;

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [absoluteDuration, setAbsoluteDuration] = useState(0);

  const unsubscribeRef = useRef<(() => void) | null>(null);
  const kickIdxRef = useRef(0);
  const snareIdxRef = useRef(0);
  const prevTimeRef = useRef(0);
  const lastTimeUpdateRef = useRef(0);

  const kickHitsRef = useRef<BeatHit[]>([]);
  const snareHitsRef = useRef<BeatHit[]>([]);

  const kickEnvRef = useRef<BeatBand["ambient_envelope"]>({ fps: 60, values: [] });
  const snareEnvRef = useRef<BeatBand["ambient_envelope"]>({ fps: 60, values: [] });

  // Trim is read through a ref so the rAF loop and audio listeners keep
  // stable identities when the user drags trim handles (re-subscribing
  // mid-playback would cancel the loop via cleanup's stopRaf()).
  const trimRef = useRef<AudioTrim | null>(trim ?? null);
  useEffect(() => {
    trimRef.current = trim ?? null;
  }, [trim?.start, trim?.end]);

  /** Project duration for a given absolute media length. */
  const projectDurationOf = useCallback((absoluteDuration: number): number => {
    const t = trimRef.current;
    if (!t || !isFinite(absoluteDuration) || absoluteDuration <= 0) {
      return isFinite(absoluteDuration) && absoluteDuration > 0 ? absoluteDuration : 0;
    }
    const start = Math.max(0, Math.min(t.start, absoluteDuration));
    const end = Math.max(start, Math.min(t.end, absoluteDuration));
    return Math.max(0, end - start);
  }, []);

  /** Absolute audio time → project time. */
  const toProjectTime = useCallback((absoluteTime: number): number => {
    const t = trimRef.current;
    return Math.max(0, absoluteTime - (t?.start ?? 0));
  }, []);

  // Mutable state is read through refs so the rAF loop and its event-listener
  // effect have stable identities and never re-subscribe (which would run the
  // cleanup's stopRaf() mid-playback and cancel the loop). See onKick/onSnare
  // being recreated every render in page.tsx as the original trigger.
  const onKickRef = useRef(onKick);
  const onSnareRef = useRef(onSnare);
  const onAmbientRef = useRef(onAmbient);
  const beatAnalysisRef = useRef<BeatAnalysis | null>(beatAnalysis);

  useEffect(() => {
    onKickRef.current = onKick;
    onSnareRef.current = onSnare;
    onAmbientRef.current = onAmbient;
  });

  useEffect(() => {
    beatAnalysisRef.current = beatAnalysis;
    if (beatAnalysis) {
      // Optional-chained: an older saved analysis (pre-snare) must degrade
      // to "no reactivity" instead of throwing on .hits of undefined.
      kickHitsRef.current = beatAnalysis.bands.kick?.hits ?? [];
      snareHitsRef.current = beatAnalysis.bands.snare?.hits ?? [];
      kickEnvRef.current = beatAnalysis.bands.kick?.ambient_envelope ?? {
        fps: 60,
        values: [],
      };
      snareEnvRef.current = beatAnalysis.bands.snare?.ambient_envelope ?? {
        fps: 60,
        values: [],
      };
      kickIdxRef.current = 0;
      snareIdxRef.current = 0;
    } else {
      kickHitsRef.current = [];
      snareHitsRef.current = [];
      kickEnvRef.current = { fps: 60, values: [] };
      snareEnvRef.current = { fps: 60, values: [] };
      kickIdxRef.current = 0;
      snareIdxRef.current = 0;
    }
  }, [beatAnalysis]);

  const resetSyncState = useCallback(() => {
    kickIdxRef.current = 0;
    snareIdxRef.current = 0;
    prevTimeRef.current = 0;
    lastTimeUpdateRef.current = 0;
  }, []);

  const tick = useCallback(
    (now: number) => {
      const perfStart = previewPerfEnabled() ? performance.now() : 0;
      const audio = audioRef.current;
      if (!audio || !beatAnalysisRef.current) {
        return;
      }

      const ct = readSmoothedPlayhead(audio, now);
      const dt = ct - prevTimeRef.current;

      if (dt > SEEK_THRESHOLD || dt < -SEEK_THRESHOLD) {
        kickIdxRef.current = findNextHitIndex(kickHitsRef.current, ct);
        snareIdxRef.current = findNextHitIndex(snareHitsRef.current, ct);
      }

      const kickHits = kickHitsRef.current;
      while (
        kickIdxRef.current < kickHits.length &&
        kickHits[kickIdxRef.current].time <= ct
      ) {
        if (kickHits[kickIdxRef.current].time > prevTimeRef.current) {
          onKickRef.current(kickHits[kickIdxRef.current].strength);
        }
        kickIdxRef.current++;
      }

      const snareHits = snareHitsRef.current;
      while (
        snareIdxRef.current < snareHits.length &&
        snareHits[snareIdxRef.current].time <= ct
      ) {
        if (snareHits[snareIdxRef.current].time > prevTimeRef.current) {
          onSnareRef.current(snareHits[snareIdxRef.current].strength);
        }
        snareIdxRef.current++;
      }

      prevTimeRef.current = ct;

      onAmbientRef.current?.(
        sampleEnvelope(kickEnvRef.current, ct),
        0
      );

      if (now - lastTimeUpdateRef.current >= TIME_UPDATE_THROTTLE) {
        setCurrentTime(toProjectTime(ct));
        lastTimeUpdateRef.current = now;
      }
      if (perfStart) markPreviewPhase("beat sync", perfStart);

      // Trim end: pause (don't loop) and park the playhead exactly at the
      // end of the trimmed range. Default per Chunk 2 spec.
      const trimRange = trimRef.current;
      if (trimRange && ct >= trimRange.end) {
        audio.pause();
        audio.currentTime = trimRange.end;
        prevTimeRef.current = trimRange.end;
        setCurrentTime(Math.max(0, trimRange.end - trimRange.start));
        setIsPlaying(false);
        unsubscribeRef.current?.();
        unsubscribeRef.current = null;
        return;
      }

      if (audio.paused || audio.ended) {
        unsubscribeRef.current?.();
        unsubscribeRef.current = null;
        setIsPlaying(false);
        if (audio.ended) {
          audio.currentTime = trimRef.current?.start ?? 0;
          resetSyncState();
          setCurrentTime(0);
        }
      }
    },
    [audioRef, resetSyncState, toProjectTime]
  );

  const startRaf = useCallback(() => {
    if (unsubscribeRef.current === null) {
      prevTimeRef.current = audioRef.current ? readSmoothedPlayhead(audioRef.current) : 0;
      unsubscribeRef.current = subscribePreviewFrame("beat", tick);
    }
  }, [tick]);

  const stopRaf = useCallback(() => {
    unsubscribeRef.current?.();
    unsubscribeRef.current = null;
  }, []);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    setPreviewClockAudio(audio);

    const handleLoadedMetadata = () => {
      setAbsoluteDuration(isFinite(audio.duration) ? audio.duration : 0);
      setDuration(projectDurationOf(audio.duration));
    };

    const handlePlay = () => {
      setIsPlaying(true);
      startRaf();
    };

    const handlePause = () => {
      setIsPlaying(false);
      stopRaf();
      setPreviewClockAudio(null);
    };

    const handleEnded = () => {
      setIsPlaying(false);
      stopRaf();
      audio.currentTime = trimRef.current?.start ?? 0;
      resetSyncState();
      setCurrentTime(0);
    };

    audio.addEventListener("loadedmetadata", handleLoadedMetadata);
    audio.addEventListener("play", handlePlay);
    audio.addEventListener("pause", handlePause);
    audio.addEventListener("ended", handleEnded);

    if (audio.readyState >= 1) {
      if (isFinite(audio.duration)) setAbsoluteDuration(audio.duration);
      setDuration(projectDurationOf(audio.duration));
    }

    return () => {
      audio.removeEventListener("loadedmetadata", handleLoadedMetadata);
      audio.removeEventListener("play", handlePlay);
      audio.removeEventListener("pause", handlePause);
      audio.removeEventListener("ended", handleEnded);
      stopRaf();
    };
  }, [audioRef, startRaf, stopRaf, resetSyncState, projectDurationOf]);

  // When the trim range itself changes (user drags A1 edges, or new audio
  // resets it): refresh the reported project duration and keep the playhead
  // inside the range. If playback had run past the new end, park + pause.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (isFinite(audio.duration) && audio.duration > 0) {
      setAbsoluteDuration(audio.duration);
      setDuration(projectDurationOf(audio.duration));
    }
    const t = trimRef.current;
    if (!t) return;
    if (audio.currentTime < t.start || audio.currentTime > t.end) {
      const wasPlaying = !audio.paused && !audio.ended;
      audio.currentTime = Math.max(t.start, Math.min(audio.currentTime, t.end));
      prevTimeRef.current = audio.currentTime;
      setCurrentTime(toProjectTime(audio.currentTime));
      if (wasPlaying && audio.currentTime >= t.end) {
        audio.pause();
      }
    }
    // Intentionally keyed on trim endpoints only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trim?.start, trim?.end]);

  useEffect(() => {
    return () => {
      stopRaf();
    };
  }, [stopRaf]);

  useEffect(() => {
    if (!beatAnalysis) {
      stopRaf();
      const audio = audioRef.current;
      if (audio) {
        audio.pause();
        audio.currentTime = 0;
      }
      resetSyncState();
      setCurrentTime(0);
      setDuration(0);
      setAbsoluteDuration(0);
      setIsPlaying(false);
    }
  }, [beatAnalysis, audioRef, stopRaf, resetSyncState]);

  const toggle = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) {
      // Restart from the trim start when parked outside the range
      // (e.g. right after trimming the head, or at the trimmed end).
      const t = trimRef.current;
      if (t && (audio.currentTime < t.start - 0.05 || audio.currentTime >= t.end - 0.05)) {
        audio.currentTime = t.start;
        prevTimeRef.current = t.start;
        setCurrentTime(0);
      }
      audio.play().catch(() => {});
    } else {
      audio.pause();
    }
  }, [audioRef]);

  const seek = useCallback(
    (time: number) => {
      const audio = audioRef.current;
      if (!audio) return;
      const t = trimRef.current;
      const start = t?.start ?? 0;
      const end = t ? t.end : audio.duration;
      const span = Math.max(0, end - start);
      const clamped = start + Math.max(0, Math.min(time, span));
      audio.currentTime = clamped;
      prevTimeRef.current = clamped;
      setCurrentTime(toProjectTime(clamped));
    },
    [audioRef, toProjectTime]
  );

  return {
    isPlaying,
    currentTime,
    duration,
    absoluteDuration,
    toggle,
    seek,
  };
}
