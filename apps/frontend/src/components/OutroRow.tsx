"use client";

import { memo, useLayoutEffect, useRef } from "react";
import type { MotionValue } from "framer-motion";

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const SIZE = 0.8, REGULAR = 400, SEMIBOLD = 600;
/** Seconds for the emphasis to cross the word, and how many letters it spans. */
const CROSS = 2.4, SPREAD = 2.2;

/** The sign-off under the last lyric, in the lyrics' own font. It fades in, then a
 * wave of emphasis passes left to right for good: each letter eases from regular to
 * semibold and back. Every letter sits in a cell as wide as its semibold self, so
 * nothing moves while the weight changes. A pure function of the clock. */
export default memo(function OutroRow({ text, start, time, fontSize, reduced }: {
  text: string; start: number; time: MotionValue<number>; fontSize: number; reduced: boolean;
}) {
  const root = useRef<HTMLSpanElement>(null);
  const letters = Array.from(text);
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const glyphs = Array.from(element.children).map(cell => cell.lastElementChild as HTMLElement);
    // The wave enters before the first letter and leaves after the last, so the loop never jumps.
    const span = letters.length + SPREAD * 4;
    const draw = (now: number) => {
      const into = now - start, shown = clamp01(into / 0.8);
      element.style.visibility = into < -0.05 ? "hidden" : "visible";
      element.style.opacity = (shown * shown * (3 - 2 * shown)).toFixed(3);
      if (reduced) return;
      const at = into < 0.6 ? -99 : (((into - 0.6) / CROSS) % 1) * span - SPREAD * 2;
      glyphs.forEach((glyph, i) => {
        const d = (i - at) / SPREAD, emphasis = Math.exp(-d * d);
        glyph.style.fontWeight = (REGULAR + (SEMIBOLD - REGULAR) * emphasis).toFixed(1);
      });
    };
    draw(time.get());
    return time.on("change", draw);
  }, [start, time, reduced, letters.length]);
  return <span ref={root} aria-label={text} style={{ display: "inline-block", whiteSpace: "pre", visibility: "hidden", opacity: 0,
    fontSize: fontSize * SIZE, fontWeight: REGULAR, color: "rgba(255,255,255,.5)" }}>
    {letters.map((ch, i) => <span key={i} aria-hidden style={{ position: "relative", display: "inline-block", whiteSpace: "pre" }}>
      <span style={{ visibility: "hidden", fontWeight: SEMIBOLD }}>{ch}</span>
      <span style={{ position: "absolute", left: "50%", top: 0, transform: "translateX(-50%)", fontWeight: REGULAR }}>{ch}</span>
    </span>)}
  </span>;
});
