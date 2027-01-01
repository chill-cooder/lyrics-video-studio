"use client";

import { memo, useLayoutEffect, useRef } from "react";
import type { MotionValue } from "framer-motion";
import { interludeFrame, kickPulse, type Interlude } from "../lib/interludes";

const BARS = 7;
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const soft = (x: number) => { const v = clamp01(x); return v * v * (3 - 2 * v); };

/** A small level meter that dances to the kick and lights up from left to right
 * as the vocals get closer. Written straight to the DOM from the lyric clock. */
export default memo(function InterludeRow({ gap, time, hits, hitOffset, fontSize, reduced, active }: {
  gap: Interlude; time: MotionValue<number>; hits?: readonly { time: number; strength?: number }[]; hitOffset: number;
  fontSize: number; reduced: boolean; active: boolean;
}) {
  const root = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const bars = Array.from(element.firstElementChild!.children) as HTMLElement[], pulse = kickPulse(hits);
    const draw = (now: number) => {
      const song = now + hitOffset, beat = reduced ? 0 : pulse(song), frame = interludeFrame(gap, now, beat);
      const into = now - gap.start, filled = clamp01(into / Math.max(0.1, gap.end - gap.start - 0.9)) * BARS;
      element.style.opacity = frame.opacity.toFixed(3);
      bars.forEach((bar, i) => {
        const centre = 1 - Math.abs(i - (BARS - 1) / 2) / ((BARS - 1) / 2);
        const idle = 0.5 + 0.5 * Math.sin(into * (2.1 + i * 0.37) + i * 1.9);
        const height = reduced ? 0.45 : 0.22 + 0.2 * idle + 0.58 * beat * (0.45 + 0.55 * centre);
        bar.style.transform = `scaleY(${(height * (frame.scale / (1 + 0.16 * beat))).toFixed(4)})`;
        bar.style.opacity = (0.3 + 0.7 * soft(filled - i)).toFixed(3);
      });
    };
    draw(time.get());
    return active ? time.on("change", draw) : undefined;
  }, [gap, time, hits, hitOffset, reduced, active]);
  const width = Math.max(3, fontSize * 0.13), tall = fontSize * 0.95;
  return <span ref={root} role="img" aria-label="Instrumental" style={{ display: "inline-block", opacity: 0, verticalAlign: "top" }}>
    <span style={{ display: "flex", alignItems: "center", gap: width * 0.9, height: tall, padding: `${fontSize * 0.1}px 0` }}>
      {Array.from({ length: BARS }, (_, i) => <span key={i} style={{ width, height: tall, borderRadius: width, background: "#fff",
        transform: "scaleY(.3)", transformOrigin: "center", boxShadow: `0 0 ${width * 2.4}px rgba(255,255,255,.35)` }} />)}
    </span>
  </span>;
});
