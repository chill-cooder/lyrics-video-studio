"use client";
import { useEffect, useRef, useState } from 'react';
import { useReducedMotion } from 'framer-motion';
import { createRippleRenderer, type RippleRenderer } from '../lib/artworkIntroGpu';
import { paintUnfinished, sampleArtwork } from '../lib/artworkIntroVisuals';
import { artworkIntroFrame, DEFAULT_INTRO_DURATION, introEase, normalizeIntroDuration, type IntroDuration } from '../lib/introSettings';
export type IntroPhase = 'artwork' | 'merge' | 'lyrics' | 'done';
export interface IntroSequenceProps {
  posterUrl: string | null | undefined;
  duration?: IntroDuration;
  isPlaying: boolean;
  projectTime?: () => number;
  onDone: () => void;
  onPhaseChange?: (phase: IntroPhase) => void;
}
/** Approved GPU prototype, composited over this surface's live background. */
export default function IntroSequence({ posterUrl, duration = DEFAULT_INTRO_DURATION, isPlaying, projectTime, onDone, onPhaseChange }: IntroSequenceProps) {
  const rootRef = useRef<HTMLDivElement>(null), outputRef = useRef<HTMLCanvasElement>(null);
  const playingRef = useRef(isPlaying), callbacks = useRef({ onDone, onPhaseChange });
  const clock = useRef(projectTime); clock.current = projectTime;
  playingRef.current = isPlaying; callbacks.current = { onDone, onPhaseChange };
  const reduceMotion = useReducedMotion();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false, raf = 0, renderer: RippleRenderer | null = null;
    let elapsed = 0, previous = 0, lastPhase: IntroPhase | null = null;
    let renderedElapsed = -1, renderedWidth = -1, renderedHeight = -1;
    const seconds = normalizeIntroDuration(duration), root = rootRef.current;
    const phase = (next: IntroPhase) => {
      if (!cancelled && next !== lastPhase) { lastPhase = next; callbacks.current.onPhaseChange?.(next); }
    };
    const finish = () => { phase('lyrics'); phase('done'); if (!cancelled) callbacks.current.onDone(); };
    if (!root || !posterUrl || reduceMotion) { finish(); return; }
    const image = new Image(); image.crossOrigin = 'anonymous';
    const field = document.createElement('canvas'), fallback = document.createElement('canvas');
    const size = { width: root.clientWidth, height: root.clientHeight };
    const observer = new ResizeObserver(entries => {
      const rect = entries[0]?.contentRect;
      if (rect) { size.width = rect.width; size.height = rect.height; }
    });
    observer.observe(root);
    const load = async () => {
      try {
        image.src = posterUrl; await image.decode();
        if (cancelled) return;
        const colors = sampleArtwork(image);
        renderer = createRippleRenderer(outputRef.current!); renderer.setArtwork(image);
        // Scope the background lookup to this frame, never a global/covered preview.
        const background = root.parentElement?.querySelector<HTMLCanvasElement>('[data-intro-background] canvas');
        fallback.width = fallback.height = 180;
        const context = fallback.getContext('2d')!;
        context.filter = 'blur(24px)'; context.drawImage(image,-30,-30,240,240);
        phase('artwork');
        const tick = (now: number) => {
          if (cancelled) return;
          if (clock.current) elapsed = clock.current();
          else if (previous && playingRef.current && !document.hidden) elapsed += Math.max(0,(now-previous)/1000);
          previous = now;
          const { width, height } = size;
          if (width > 0 && height > 0 && (elapsed !== renderedElapsed || width !== renderedWidth || height !== renderedHeight)) {
            const frame = artworkIntroFrame(elapsed,seconds,width,height);
            paintUnfinished(field,width,height,elapsed,frame.progress,colors);
            renderer!.render(background && background.width > 0 && background.height > 0 ? background : fallback,field,frame);
            renderedElapsed = elapsed; renderedWidth = width; renderedHeight = height;
            // Reveal already-running layers before the existing lyric staging begins.
            root.style.opacity = String(1-introEase(.70,.75,frame.progress));
            root.dataset.progress = frame.progress.toFixed(4);
            if (frame.progress >= .75) phase('lyrics'); else if (frame.progress >= .2) phase('merge');
            if (frame.progress >= 1) { finish(); return; }
          }
          raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
      } catch (error) {
        if (!cancelled) { console.warn('Artwork intro unavailable',error); setFailed(true); finish(); }
      }
    };
    void load();
    const resetClock = () => { previous = 0; };
    document.addEventListener('visibilitychange',resetClock);
    return () => {
      cancelled = true; cancelAnimationFrame(raf); observer.disconnect();
      document.removeEventListener('visibilitychange',resetClock); renderer?.dispose();
    };
    // Duration is captured per run; selector changes apply on the next replay.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[posterUrl,reduceMotion]);
  if (failed) return null;
  return <div ref={rootRef} data-artwork-intro style={{ opacity: 0 }} className="pointer-events-none absolute inset-0 z-[60] overflow-hidden" aria-hidden>
    <canvas ref={outputRef} className="absolute inset-0 h-full w-full" />
  </div>;
}
