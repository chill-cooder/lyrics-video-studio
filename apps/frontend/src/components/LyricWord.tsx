import { memo, useLayoutEffect, useMemo, useRef } from "react";
import { motion, useTransform, type MotionValue } from "framer-motion";
import { createFloatAnimation } from "../lib/amll-word-motion/float";
import { createEmphasizeAnimation } from "../lib/amll-word-motion/emphasize";
import "./lyric-word.css";

export const WORD_MOTION = { defaultLift: true, defaultLiftPct: 5 };
export type LyricWordData = {
  text: string;
  start: number;
  end: number;
  effects?: { lift?: boolean; verticalFill?: boolean; liftHeight?: number; sparkle?: boolean };
};
export type LineState = "past" | "active" | "upcoming";

const graphemes = typeof Intl.Segmenter === "function"
  ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;

// AMLL LyricLineBase.shouldEmphasize and isCJK, with the editor's Manual/Auto switch.
// Words of 8-9 letters also qualify once they are held a little longer.
export function isAutoSustainWord(word: Pick<LyricWordData, "text" | "start" | "end">, mode: "manual" | "auto") {
  const held = Math.round(word.end * 1000) - Math.round(word.start * 1000);
  if (mode !== "auto" || held < 1000) return false;
  const text = word.text.trim();
  return /^[\p{Unified_Ideograph}\u0800-\u9FFC]+$/u.test(text) || (text.length > 1 && text.length <= (held >= 1200 ? 9 : 7));
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
// Smooth bell: 0 -> 1 -> 0 with zero velocity at start, peak and end (raised cosine)
const bell = (x: number) => 0.5 - 0.5 * Math.cos(2 * Math.PI * clamp01(x));

// Tiny deterministic random so sparkles look the same on every play and after every seek.
const rnd = (seed: number) => {
  let t = (seed + 0x6d2b79f5) | 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

type SparkSpec = {
  f: number; top: number; size: number; birthMs: number; lifeMs: number;
  driftX: number; driftY: number; spin: number;
};

function makeSparks(startMs: number, durMs: number, len: number): SparkSpec[] {
  const count = Math.max(8, Math.min(14, Math.round(len * 2.2)));
  const span = Math.max(durMs, 900) * 0.8;
  const base = Math.round(startMs) * 31 + len * 17;
  return Array.from({ length: count }, (_, k) => {
    const r = (n: number) => rnd(base + k * 97 + n * 13);
    // Every 3rd sparkle sits just outside the first/last letter (the sides);
    // the others sit on the letters themselves.
    const side = k % 3 === 0;
    const f = side
      ? (k / 3) % 2 === 0
        ? -0.04 - r(1) * 0.05
        : 1.04 + r(1) * 0.05
      : (k + 0.2 + r(1) * 0.6) / count;
    return {
      f,
      top: 1.15 + r(2) * 0.75, // stays within the height of the letters
      size: 0.1 + r(3) * 0.1,
      birthMs: startMs + clamp01(f) * span,
      lifeMs: 550 + r(4) * 450,
      driftX: (r(5) - 0.5) * 0.12, // tiny drift: they twinkle in place, they don't float away
      driftY: 0.06 + r(6) * 0.14,
      spin: 30 + r(7) * 50,
    };
  });
}

const Spark = memo(function Spark({ spec, time }: { spec: SparkSpec; time: MotionValue<number> }) {
  const prog = (t: number) => clamp01((t * 1000 - spec.birthMs) / spec.lifeMs);
  const opacity = useTransform(time, (t) => {
    const p = prog(t);
    return bell(p) * (0.6 + 0.4 * Math.sin(p * Math.PI * 6));
  });
  const transform = useTransform(time, (t) => {
    const p = prog(t);
    const rise = 1 - (1 - p) * (1 - p);
    return `translate(-50%, -50%) translate3d(${spec.driftX * rise}em, ${-spec.driftY * rise}em, 0) rotate(${spec.spin * p}deg) scale(${0.35 + 0.65 * bell(p)})`;
  });
  return (
    <motion.span
      className="lw-spark"
      aria-hidden
      style={{
        left: `calc(var(--lw-pad) + ${spec.f} * (100% - 2 * var(--lw-pad)))`,
        top: `${spec.top}em`,
        width: `${spec.size}em`,
        height: `${spec.size}em`,
        opacity,
        transform,
      }}
    />
  );
});

type Props = {
  word: LyricWordData;
  time: MotionValue<number>;
  lineState: LineState;
  nextLineStart: number | null;
  reduced: boolean;
  spaceAfter: boolean;
  isLastWord: boolean;
  sustainMode: "manual" | "auto";
};

export const LyricWord = memo(function LyricWord({
  word, time, lineState, nextLineStart, reduced, spaceAfter, isLastWord, sustainMode,
}: Props) {
  const span = useRef<HTMLSpanElement>(null);
  const sustain = word.effects?.verticalFill ?? isAutoSustainWord(word, sustainMode);
  const sparkle = word.effects?.sparkle ?? sustain;
  const text = word.text.trim();
  const split = sustain && !reduced;
  const showSparks = sparkle && !reduced && lineState === "active";
  const sparks = useMemo(() => showSparks
    ? makeSparks(word.start * 1000, Math.max(1, (word.end - word.start) * 1000), Array.from(text).length)
    : [], [showSparks, word.start, word.end, text]);
  const chars = useMemo(() => !split ? [] : graphemes
    ? Array.from(graphemes.segment(text), part => part.segment) : Array.from(text), [text, split]);

  useLayoutEffect(() => {
    const el = span.current;
    if (reduced || !el || typeof el.animate !== "function") return;
    const startTime = word.start * 1000;
    const endTime = word.end * 1000;
    const timed = { word: text, startTime, endTime };
    const liftHeightEm = word.effects?.liftHeight == null ? undefined : word.effects.liftHeight / 100;
    const animations: Animation[] = [];
    if (!sustain && (word.effects?.lift ?? WORD_MOTION.defaultLift)) {
      animations.push(createFloatAnimation(el, { word: timed, lineStartTime: startTime, isBG: false, liftHeightEm }));
    }
    if (sustain) {
      animations.push(...createEmphasizeAnimation({
        word: timed, characterElements: Array.from(el.querySelectorAll<HTMLElement>(".lw-char")),
        duration: endTime - startTime, delay: 0, rubyCharCount: 0, isBG: false, isLastWord, liftHeightEm,
      }));
    }
    if (!animations.length) return;
    const tracks = animations.map(animation => ({
      animation, end: Number(animation.effect!.getComputedTiming().endTime), last: -1,
    }));
    const exit = nextLineStart == null ? Infinity : nextLineStart * 1000 - startTime;
    function sample(seconds: number) {
      const elapsed = seconds * 1000 - startTime;
      if (!Number.isFinite(elapsed)) return;
      let changed = false;
      for (const track of tracks) {
        // AMLL reverses ordinary lifts on line exit. Project that reversal
        // onto media time so seeking and offline frame stepping agree.
        const position = track.animation.id === "float-word" && elapsed > exit
          ? Math.min(exit, track.end) - (elapsed - exit) : elapsed;
        const t = Math.max(0, Math.min(track.end, position));
        if (t === track.last) continue;
        track.animation.currentTime = track.last = t;
        changed = true;
      }
      // Export caches the serialized overlay. WAAPI can move after the mask has finished.
      if (changed) el!.dataset.motionTime = String(elapsed);
    }
    sample(time.get());
    const stop = time.on("change", sample);
    return () => {
      stop();
      animations.forEach(a => a.cancel());
      delete el.dataset.motionTime;
    };
  }, [word, text, time, nextLineStart, reduced, sustain, isLastWord]);

  return <><span ref={span} className="lw" data-line={lineState}
    data-fx={!reduced && (sustain || sparkle) ? "" : undefined}>
    {split ? chars.map((ch, i) => <span key={i} className="lw-char">{ch}</span>) : text}
    {sparks.map((spec, i) => <Spark key={i} spec={spec} time={time} />)}
  </span>{spaceAfter ? " " : null}</>;
});

/** Which words are followed by a space in the ORIGINAL line text. Use it to fill `spaceAfter`. */
export function computeSpaceAfter(lineText: string, words: { text: string }[]): boolean[] {
  let pos = 0;
  return words.map((w) => {
    const token = w.text.trim();
    const i = lineText.indexOf(token, pos);
    if (i < 0) return true; // can't match: keep the default
    const end = i + token.length;
    pos = end;
    return end >= lineText.length || /\s/.test(lineText[end]);
  });
}
