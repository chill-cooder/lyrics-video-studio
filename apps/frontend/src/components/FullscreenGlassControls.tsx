"use client";

import { motion, useReducedMotion } from "framer-motion";
import { formatLyricTime } from "../lib/lyrics";
import { Button } from "./ui/button";
import { GlassSurface, StudioScene } from "./ui/glass";

// Keeps white labels readable when the cover's main color is bright.
const SHADE = "rgb(20 17 26 / .55)";

/**
 * Fullscreen transport. The page passes this into CleanFullscreenOverlay instead of the overlay
 * importing it: that overlay is also the cloud exporter's renderer, which must not load a glass
 * engine. The glass takes the cover's color rather than sampling the video, so it adds no
 * per-frame readback to fullscreen playback.
 */
export default function FullscreenGlassControls({ visible, isPlaying, hasAudio, currentTime, duration, color, onTogglePlay, onClose }: {
  visible: boolean; isPlaying: boolean; hasAudio: boolean; currentTime: number; duration: number; color?: string;
  onTogglePlay: () => void; onClose: () => void;
}) {
  const spring = useReducedMotion() ? { duration: 0.15 } : { type: "spring" as const, stiffness: 320, damping: 26 };
  return <StudioScene backdrop={color ?? "#2b2433"} className="pointer-events-none fixed inset-0 z-[210] text-white" inert={!visible}>
    <motion.div className="absolute right-5 top-5" initial={false} animate={{ opacity: visible ? 1 : 0, y: visible ? 0 : -24 }} transition={spring}>
      <Button variant="secondary" tint={SHADE} onClick={onClose} title="Exit Fullscreen (Esc)" aria-label="Exit fullscreen" className="pointer-events-auto">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="h-4 w-4" aria-hidden><path d="M18 6 6 18M6 6l12 12" /></svg>
        <kbd className="font-mono text-[11px] text-white/75">Esc</kbd>
      </Button>
    </motion.div>
    <div className="absolute inset-x-0 bottom-6 flex justify-center">
      <motion.div initial={false} animate={{ opacity: visible ? 1 : 0, y: visible ? 0 : 32 }} transition={spring}>
        <GlassSurface radius="capsule" floating tint={SHADE} className="pointer-events-auto flex items-center gap-3 py-2 pl-2 pr-5">
          <Button size="icon" className="!h-11 !w-11" onClick={onTogglePlay} disabled={!hasAudio} aria-label={isPlaying ? "Pause" : "Play"} title={isPlaying ? "Pause (Space)" : "Play (Space)"}>
            <PlayIcon playing={isPlaying} />
          </Button>
          <span className="font-mono text-sm tabular-nums">{formatLyricTime(currentTime)}<span className="mx-1.5 text-white/50">/</span>{formatLyricTime(duration)}</span>
        </GlassSurface>
      </motion.div>
    </div>
  </StudioScene>;
}

export function PlayIcon({ playing }: { playing: boolean }) {
  return <svg viewBox="0 0 24 24" fill="currentColor" className="h-5 w-5" aria-hidden>
    {playing ? <path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" /> : <path d="M8 4.8v14.4c0 .8.9 1.3 1.5.8l10.2-7.2a1 1 0 0 0 0-1.6L9.5 4c-.6-.5-1.5 0-1.5.8Z" />}
  </svg>;
}
