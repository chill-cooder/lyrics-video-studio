"use client";

import React, { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { motion, useMotionValue, useReducedMotion, useTransform, type MotionValue } from "framer-motion";
import localFont from "next/font/local";
import type { LyricLine } from "../lib/lyrics";
import { hasValidWordTiming, holdLastWord } from "../lib/wordTiming";
import InterludeRow from "./InterludeRow";
import OutroRow from "./OutroRow";
import { withInterludes, withOutro, type DisplayLine } from "../lib/interludes";
import WordSyncedText, { prepareWordData } from "./WordSyncedText";
import { computeSpaceAfter, type LineState, type LyricWordData } from "./LyricWord";
import { DEFAULT_LYRIC_SETTINGS, normalizeLyricScrollSpeed, normalizeLyricScrollStyle, normalizeLyricSyncOffset, normalizeLyricWipeMode, type LyricSettings } from "../lib/lyricSettings";
import { activeTimedRow, cylinderStyle, evaluateRowSpring, evaluateDisplayedRowSpring, lyricOmega, lyricTempoLeadMs, lyricTempoPace, retargetRowSpring, rowSpringMetrics, type RowSpring } from "../lib/lyricMotion";
import { markLineChange, markPreviewCount, markPreviewPhase, previewPerfEnabled } from "../lib/previewPerf";
import { subscribePreviewFrame, wakePreviewScheduler } from "../lib/sharedPreviewScheduler";
import { bindSmoothClockProjection, driveSmoothClock } from "../lib/smoothClock";
import { advancePolishedRowSpring, createPolishedRowSpring, POLISHED_SCROLL, retargetPolishedRowSpring, type PolishedRowSpring } from "../lib/polishedLyricMotion";

import { createLyricDomRecorder, lyricDebugEnabled, type LyricDomRecorder } from "../lib/lyricDomRecorder";

// Keep Geist self-hosted without the Google-font build-time resolver.
const geist = localFont({
  src: "../fonts/geist/Geist-Variable.woff2",
  weight: "100 900",
  style: "normal",
  display: "swap",
});
const instances = new Set<symbol>();
let liveInstance: symbol | undefined;
const FOLLOW_DELAY = 2500;
const defaultGetNow = () => performance.now() / 1000;
const subscribeLyricClockFrame = (tick: (now: number) => void) => subscribePreviewFrame("lyrics", tick);
interface AscendLyricDisplayProps {
  lines: LyricLine[]; currentTime: number; settings?: LyricSettings;
  audioRef?: React.RefObject<HTMLAudioElement | null>;
  timeOffsetSec?: number; posterColors?: string[];
  getNow?: () => number;
  bpm?: number | null; // Analysed song tempo; paces the auto-scroll.
  kicks?: readonly { time: number; strength?: number }[]; // Absolute song times; drive the instrumental rings.
}
interface WordTiming { word: string; start: number; end: number }
function hookWords(line: LyricLine, next: number | null): WordTiming[] {
  const words = line.text.split(/\s+/).filter(Boolean);
  const start = line.timestamp ?? 0;
  const duration = Math.max(0.2, Math.min(next ?? start + 6, start + 6) - start) * 0.9;
  const total = words.reduce((sum, word) => sum + word.length + 1, 0);
  let cursor = start;
  return words.map(word => { const begin = cursor; cursor += duration * (word.length + 1) / total; return { word, start: begin, end: cursor }; });
}
function HookWord({ timing, time }: { timing: WordTiming; time: MotionValue<number> }) {
  const progress = useTransform(time, t => Math.max(0, Math.min(1, (t - timing.start) / Math.max(0.01, timing.end - timing.start))));
  const edge = useTransform(progress, p => `${-15 + 115 * p}%`);
  const y = useTransform(progress, p => `${-0.08 * Math.sin(p * Math.PI)}em`);
  const mask = "linear-gradient(90deg, #000 var(--p), transparent calc(var(--p) + 15%))";
  return <motion.span className="relative inline-block" style={{ y }}>
    <span style={{ color: "rgba(255,255,255,.35)" }}>{timing.word}</span>
    <motion.span aria-hidden className="absolute inset-0" style={{ "--p": edge, maskImage: mask, WebkitMaskImage: mask } as unknown as React.CSSProperties}>{timing.word}</motion.span>
  </motion.span>;
}

interface LyricRowData {
  line: DisplayLine; index: number; next: number | null;
  wordTimed: boolean; words: LyricWordData[]; spaces: boolean[];
}
interface LyricRowSettings {
  fontSize: number; reduced: boolean;
  debugLayout: boolean; disableHighlightScale: boolean;
  wordMode: boolean; time: MotionValue<number>;
  sustainMode: "manual" | "auto";
  wipeMode: "fast" | "exact";
  kicks?: readonly { time: number; strength?: number }[]; kickOffset: number;
  register: (index: number, element: HTMLDivElement | null) => void; seek: (index: number) => void;
}
const LyricRowContext = createContext<LyricRowSettings | null>(null);

const LyricRow = memo(function LyricRow({ data, lineState }: {
  data: LyricRowData; lineState: LineState | "static";
}) {
  const { line, index, next, wordTimed, words, spaces } = data;
  const { fontSize, reduced, debugLayout, disableHighlightScale, wordMode, time, register, seek, sustainMode, wipeMode, kicks, kickOffset } = useContext(LyricRowContext)!;
  const active = lineState === "active";
  const effect = line.isHook ? (line.effectId === "outline" ? "glow" : line.effectId) : null;
  const timings = useMemo(() => effect === "glow" ? hookWords(line, next) : [], [line, next, effect]);
  const rowRef = useCallback((element: HTMLDivElement | null) => register(index, element), [index, register]);
  return <div ref={rowRef} data-lyric-row={index} data-lyric-id={line.id} style={{ visibility: "hidden", perspective: reduced ? undefined : 1200, willChange: "transform", outline: debugLayout ? "1px solid rgba(125,211,252,.7)" : undefined,
    // An instrumental's row closes up most of its own space between two lyrics.
    marginBlock: line.interlude ? -fontSize * 0.45 : undefined }}>
    <div data-lyric-visual style={{ transformOrigin: "left center", backfaceVisibility: wordMode ? undefined : "hidden", willChange: wordMode ? undefined : "transform, opacity" }}>
      <motion.div animate={{ scale: !disableHighlightScale && active && effect === "spotlight" ? 1.35 : 1 }}
        transition={reduced ? { duration: 0 } : { type: "spring", stiffness: 300, damping: 32 }}
        style={{ position: 'relative', transformOrigin: "left center", width: effect === "spotlight" ? `${100 / 1.35}%` : "100%" }}>
        {effect === "spotlight" && active && <div aria-hidden className="pointer-events-none absolute -inset-x-10 -inset-y-4" style={{ background: "radial-gradient(ellipse 65% 70% at 30% 50%,rgba(255,255,255,.2),transparent 70%)" }} />}
        <button type="button" onClick={() => seek(index)} aria-current={active ? "true" : undefined} disabled={line.timestamp == null}
          className={`relative block w-full text-left select-none ${geist.className}`}
          style={{ fontSize, fontWeight: 700, fontFamily: geist.style.fontFamily, lineHeight: 1.2, whiteSpace: "pre-line", overflowWrap: "anywhere", color: "white", cursor: line.timestamp == null ? "default" : "pointer" }}>
          <span data-lyric-sharp style={{ display: "block", opacity: 1,
            // A seek may focus a static row before React commits its words.
            // Every timed fallback stays dim, including previously sung rows.
            color: wordMode && wordTimed && lineState === "static"
              ? "rgba(255,255,255,0.4)" : undefined }}>
            {line.outro ? <OutroRow text={line.text} start={line.timestamp!} time={time} fontSize={fontSize} reduced={reduced} /> : line.interlude ? <InterludeRow gap={line.interlude} time={time} hits={kicks} hitOffset={kickOffset} fontSize={fontSize} reduced={reduced} active={active} /> : lineState !== "static" && wordMode && wordTimed ? <WordSyncedText nextLineStart={next} reduced={reduced} words={words} spaces={spaces} time={time} lineId={line.id} lineState={lineState} sustainMode={sustainMode} wipeMode={wipeMode} /> : active && effect === "glow" && !reduced ? <span style={{ filter: "drop-shadow(0 0 8px #ffffff88) drop-shadow(0 0 24px #ffffff44)" }}>
              {timings.map((timing, i) => <React.Fragment key={i}>{i > 0 ? " " : null}<HookWord timing={timing} time={time} /></React.Fragment>)}
            </span> : line.text}
          </span>
          {/* Keep the cache anchor, but remove its text in word mode: one renderer owns the line. */}
          <span data-lyric-blur aria-hidden className="absolute inset-0 pointer-events-none" style={{ filter: "blur(2px)", opacity: 0, willChange: wordMode ? undefined : "opacity" }}>{wordMode ? null : line.text}</span>
        </button>
      </motion.div>
    </div>
  </div>;
});
interface RowCache { element: HTMLDivElement; visual: HTMLElement; sharp: HTMLElement; blur: HTMLElement; values: Record<string, string>; settled: boolean; baseTop: number; screenScale: number }
interface Geometry { centers: number[]; tops: number[]; bottoms: number[]; height: number }

function LyricSurface({ lines: sungLines, currentTime, audioRef, settings = DEFAULT_LYRIC_SETTINGS, timeOffsetSec = 0, getNow = defaultGetNow, bpm, kicks }: AscendLyricDisplayProps) {
  const interludes = settings.interludeEffect !== false;
  const lines = useMemo<DisplayLine[]>(() => withOutro(interludes ? withInterludes(sungLines) : sungLines), [sungLines, interludes]);
  const root = useRef<HTMLDivElement>(null);
  const recorder = useRef<LyricDomRecorder | null>(null);
  const [disableHighlightScale, setDisableHighlightScale] = useState(false);
  useLayoutEffect(() => {
    if (!root.current || !lyricDebugEnabled()) return;
    setDisableHighlightScale(false);
    const probe = createLyricDomRecorder(root.current, ab => setDisableHighlightScale(ab.disableHighlightScale)); recorder.current = probe;
    return () => { probe.dispose(); recorder.current = null; };
  }, [Boolean(lines.length)]);
  const elements = useRef<Array<HTMLDivElement | null>>([]);
  const cache = useRef<RowCache[]>([]);
  const geometry = useRef<Geometry>({ centers: [], tops: [], bottoms: [], height: 0 });
  const instance = useRef(Symbol("lyrics"));
  const manualUntil = useRef(0);
  const pointer = useRef<{ id: number; start: number; last: number; moved: boolean } | null>(null);
  const lastPointerMoved = useRef(false);
  const springs = useRef<RowSpring[]>([]);
  const polishedSprings = useRef<PolishedRowSpring[]>([]);
  const scrollActive = useRef(-1);
  const suppressLead = useRef(false);
  const springFrameNow = useRef(0);
  const clockRef = useRef(currentTime);
  const clockSampleAt = useRef(getNow());
  const forceSnap = useRef(false);
  const manualY = useRef<number | null>(null);
  const getNowRef = useRef(getNow); getNowRef.current = getNow;
  const initialized = useRef(false);
  const latest = useRef({ lines, audioRef, currentTime, timeOffsetSec });
  latest.current = { lines, audioRef, currentTime, timeOffsetSec };
  const classicReduced = useReducedMotion() ?? false;
  const [polishedReduced, setPolishedReduced] = useState(classicReduced);
  const fontSize = settings.fontSize ?? DEFAULT_LYRIC_SETTINGS.fontSize;
  const displayScale = settings.displayScale ?? 1;
  const focusRatio = Math.max(0.3, Math.min(0.6, (settings.activeLinePosition ?? 50) / 100));
  const debugLayout = process.env.NODE_ENV !== "production" && Boolean(settings.debugLayout);
  const lastLayoutDebug = useRef(-999);
  const starts = useMemo(() => lines.map((line, index) => ({ time: line.timestamp, index }))
    .filter((entry): entry is { time: number; index: number } => entry.time != null && Number.isFinite(entry.time))
    .sort((a, b) => a.time - b.time || a.index - b.index), [lines]);
  const startsRef = useRef(starts); startsRef.current = starts;
  const wordMode = settings.highlightMode === "word";
  // Line-by-Line always follows the restored Classic path.
  const polished = wordMode && normalizeLyricScrollStyle(settings.scrollStyle) === "polished";
  const reduced = polished ? polishedReduced : classicReduced;
  useEffect(() => {
    if (!polished) return;
    // Motion's hook captures the initial preference. Polished also responds to
    // OS preference changes while the editor is open, without frame state.
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setPolishedReduced(preference.matches);
    update();
    preference.addEventListener("change", update);
    return () => preference.removeEventListener("change", update);
  }, [polished]);
  const previousStyle = useRef(polished);
  const sustainMode = settings.sustainMode ?? "manual";
  const wipeMode = normalizeLyricWipeMode(settings.wipeMode);
  const hasTimedWords = useMemo(() => lines.some(hasValidWordTiming), [lines]);
  // Word-mode sync only: line highlighting and untimed fallback keep their clock.
  const syncOffsetMs = wordMode && hasTimedWords ? normalizeLyricSyncOffset(settings.syncOffsetMs) : 0;
  const projectLyricTime = useCallback((t: number) => t + syncOffsetMs / 1000, [syncOffsetMs]);
  const [active, setActive] = useState(() => activeTimedRow(starts, projectLyricTime(currentTime)));
  const rowData = useMemo<LyricRowData[]>(() => lines.map((line, index) => {
    const wordTimed = hasValidWordTiming(line);
    // The next vocal, not an instrumental's row, bounds this line's last word.
    const next = lines.slice(index + 1).find(later => !later.interlude && !later.outro)?.timestamp ?? null;
    return { line, index, next, wordTimed,
      words: wordTimed ? prepareWordData(sustainMode === "auto" ? holdLastWord(line.words!, next) : line.words!) : [],
      spaces: wordTimed ? computeSpaceAfter(line.text, line.words!) : [] };
  }), [lines, sustainMode]);
  const activeRef = useRef(active);
  const time = useMotionValue(currentTime);
  const lyricTime = useTransform(time, projectLyricTime);
  // Publish the projection in the source notification, before a focus paint;
  // preserve pause/seek lifecycle for letter springs on this derived value.
  useLayoutEffect(() => bindSmoothClockProjection(time, lyricTime, projectLyricTime), [time, lyricTime, projectLyricTime]);
  // Tempo changes the glide only. The row cascade keeps its own setting, and a
  // slower glide starts earlier so it never lands late behind the singing.
  const pace = (settings.scrollWithBpm === false ? 1 : lyricTempoPace(bpm)) * normalizeLyricScrollSpeed(settings.scrollSpeed);
  const omega = lyricOmega(settings.scrollSpring) * pace;
  const staggerMs = settings.lineStaggerMs ?? 50;
  const scrollLeadSec = lyricTempoLeadMs(POLISHED_SCROLL.scrollLeadMs, omega / lyricOmega()) / 1000;
  const stats = useRef({ renders: 0, frames: 0, measurements: 0, layoutReads: 0, rowsUpdated: 0, targetChanges: 0, maxWorkMs: 0, y: 0, target: 0, active: -1 });
  if (process.env.NODE_ENV !== "production") stats.current.renders++;
  const register = useCallback((index: number, element: HTMLDivElement | null) => {
    if (elements.current[index] !== element && elements.current[index]) markPreviewCount("DOM mount/unmount", 1);
    elements.current[index] = element;
  }, []);
  const follow = useCallback((previous = activeRef.current, snap = false, frameNowSec?: number, scrollIndex = activeRef.current) => {
    const centers = geometry.current.centers;
    if (!centers.length) return;
    const index = Math.max(0, Math.min(scrollIndex, centers.length - 1));
    scrollActive.current = scrollIndex;
    const y = -(centers[index] ?? 0), now = frameNowSec ?? getNowRef.current();
    const instant = snap || (!polished && reduced) || !initialized.current || Math.abs(index - previous) > 2;
    const delayFor = (i: number) => instant || (polished && reduced) || i < index ? 0 : Math.min(6, i - index + 1) * staggerMs;
    const old = springs.current;
    springs.current = centers.map((_, i) => {
      const prior = old[i] ?? { from: y, to: y, t0: now, v0: 0, omega };
      const delay = delayFor(i);
      const next: RowSpring = instant ? { from: y, to: y, t0: now, v0: 0, omega }
        : retargetRowSpring(prior, y, now + delay / 1000, omega, recorder.current?.ab.oldSettle);
      const row = cache.current[i];
      if (row) {
        const screen = row.baseTop + y * row.screenScale, dpr = window.devicePixelRatio || 1;
        next.restTo = y + (Math.round(screen * dpr) / dpr - screen) / row.screenScale;
        if (instant && !recorder.current?.ab.oldSettle) next.from = next.to = next.restTo;
      }
      if (polished) {
        const rest = next.restTo ?? y;
        const p = polishedSprings.current[i] ?? createPolishedRowSpring(prior.from, now, omega);
        polishedSprings.current[i] = instant ? createPolishedRowSpring(rest, now, omega)
          : retargetPolishedRowSpring(p, rest, now, delay / 1000, omega, rest, row?.screenScale ?? 1, reduced);
      }
      return next;
    });
    recorder.current?.records.push({ type: "retarget", previous, active: index, timestamp: now * 1000, snap: instant, starts: springs.current.map(s => s.t0 * 1000) });
    for (const row of cache.current) row.settled = false;
    if (previous !== index) recorder.current?.change(index, springs.current, now * 1000);
    if (process.env.NODE_ENV !== "production") {
      stats.current.targetChanges++;
      if (settings.debugLyricSpring && previous !== index) {
        const lo = Math.max(0, index - 3), hi = Math.min(centers.length, index + 7);
        console.log('[lyric-spring]', JSON.stringify({ from: previous, to: index, snap: instant, rows: springs.current.slice(lo, hi).map((s, j) => ({
          row: lo + j, startDelayMs: delayFor(lo + j), ...rowSpringMetrics(s),
        })) }));
      }
    }
    scheduleFrame.current?.();
  }, [omega, reduced, settings.debugLyricSpring, staggerMs, polished]);
  const scheduleFrame = useRef<(() => void) | null>(null);
  // The smooth driver is the sole writer for audio-backed surfaces.
  const sync = useCallback((nowMs = performance.now()) => {
    const state = latest.current;
    const audio = state.audioRef?.current;
    if (!audio) time.set(state.currentTime); // Timeline-only previews have no media clock.
    const clock = lyricTime.get();
    if (!Number.isFinite(clock)) return;
    const index = activeTimedRow(startsRef.current, clock);
    const elapsed = Math.max(0, nowMs / 1000 - clockSampleAt.current);
    const jumped = forceSnap.current || Boolean(audio?.seeking) || (!audio && Math.abs(clock - clockRef.current) > Math.max(0.5, elapsed * 1.5));
    if (polished && jumped) suppressLead.current = true;
    if (index !== activeRef.current) {
      const previous = activeRef.current;
      activeRef.current = index;
      markLineChange(index, nowMs);
      setActive(index); // One React update per active-line change, never per frame.
      if (!polished && !manualUntil.current) follow(previous, jumped, springFrameNow.current || nowMs / 1000);
    }
    if (polished) {
      // Seeking into a lead window must land on the lyric at the sought time.
      // Resume anticipation only after crossing that next authored boundary.
      const ahead = activeTimedRow(startsRef.current, clock + scrollLeadSec);
      if (ahead === index) suppressLead.current = false;
      const anticipate = audio && !audio.paused && !audio.seeking && !jumped && !suppressLead.current;
      const scrollIndex = anticipate ? ahead : index;
      if (!manualUntil.current && (jumped || scrollIndex !== scrollActive.current)) {
        follow(scrollActive.current, jumped, springFrameNow.current || nowMs / 1000, scrollIndex);
      }
    }
    clockRef.current = clock;
    clockSampleAt.current = nowMs / 1000;
    forceSnap.current = false;
  }, [follow, time, lyricTime, polished, scrollLeadSec]);
  useLayoutEffect(() => {
    const viewport = root.current;
    if (!viewport) return;
    let disposed = false;
    const measure = (reason: unknown = "initial") => {
      recorder.current?.measure(typeof reason === "string" ? reason : "resize/font event");
      if (disposed) return;
      const centers: number[] = [], tops: number[] = [], bottoms: number[] = [];
      const rows: RowCache[] = [];
      // Read phase on layout invalidation only. No geometry reads or queries
      // in the animation callback; native wrapping is the source of truth.
      for (let i = 0; i < lines.length; i++) {
        const element = elements.current[i]; if (!element) continue;
        const top = element.offsetTop, height = element.offsetHeight;
        tops.push(top); bottoms.push(top + height); centers.push(top + height / 2);
        const screenScale = viewport.getBoundingClientRect().height / Math.max(1, viewport.clientHeight);
        const writtenY = new DOMMatrixReadOnly(element.style.transform || undefined).m42;
        rows.push({ element, baseTop: element.getBoundingClientRect().top - writtenY * screenScale, screenScale, visual: element.querySelector('[data-lyric-visual]')!, sharp: element.querySelector('[data-lyric-sharp]')!, blur: element.querySelector('[data-lyric-blur]')!, values: {}, settled: false });
      }
      // Font-ready/ResizeObserver notifications with unchanged boxes must not
      // restart a finished move. Only actual geometry invalidation retargets.
      const prior = geometry.current;
      const nodesChanged = rows.some((row, i) => row.element !== cache.current[i]?.element
        || row.visual !== cache.current[i]?.visual || row.sharp !== cache.current[i]?.sharp || row.blur !== cache.current[i]?.blur);
      if (initialized.current && !nodesChanged && prior.height === viewport.clientHeight && prior.centers.length === centers.length
        && centers.every((v, i) => v === prior.centers[i]) && tops.every((v, i) => v === prior.tops[i])
        && rows.every((r, i) => r.screenScale === cache.current[i]?.screenScale && Math.abs(r.baseTop - cache.current[i].baseTop) < .001)) return;
      geometry.current = { centers, tops, bottoms, height: viewport.clientHeight };
      cache.current = rows;
      lastLayoutDebug.current = -999;
      if (process.env.NODE_ENV !== "production") { stats.current.measurements++; stats.current.layoutReads += lines.length * 2 + 1; }
      sync(); if (!manualUntil.current) follow(activeRef.current, !initialized.current || nodesChanged);
      initialized.current = true;
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    const column = viewport.querySelector('[data-lyric-column]');
    if (column) observer.observe(column);
    document.fonts.addEventListener('loadingdone', measure);
    void document.fonts.ready.then(measure);
    return () => { disposed = true; observer.disconnect(); document.fonts.removeEventListener('loadingdone', measure); };
  }, [lines, fontSize, displayScale, follow, sync]);
  useEffect(() => {
    const audio = audioRef?.current;
    if (!audio) return;
    return driveSmoothClock(audio, time, timeOffsetSec, polished ? subscribeLyricClockFrame : undefined);
  }, [audioRef, time, timeOffsetSec, polished]);
  useEffect(() => {
    const id = instance.current;
    instances.add(id); liveInstance = id;
    const audio = audioRef?.current;
    const onSeek = () => { forceSnap.current = true; sync(); follow(activeRef.current, true); };
    const onPlay = () => scheduleFrame.current?.();
    const onPause = () => sync();
    audio?.addEventListener('seeking', onSeek); audio?.addEventListener('seeked', onSeek); audio?.addEventListener('loadedmetadata', onSeek); audio?.addEventListener('emptied', onSeek); audio?.addEventListener('pause', onPause); audio?.addEventListener('play', onPlay);
    if (process.env.NODE_ENV !== "production" && root.current) Object.assign(root.current, { lyricMotionStats: stats.current });
    return () => {
      instances.delete(id); if (liveInstance === id) liveInstance = Array.from(instances).at(-1);
      audio?.removeEventListener('seeking', onSeek); audio?.removeEventListener('seeked', onSeek); audio?.removeEventListener('loadedmetadata', onSeek); audio?.removeEventListener('emptied', onSeek); audio?.removeEventListener('pause', onPause); audio?.removeEventListener('play', onPlay);
    };
  }, [audioRef, sync]);
  useEffect(() => { sync(); scheduleFrame.current?.(); }, [currentTime, timeOffsetSec, syncOffsetMs, starts, sync]);
  useEffect(() => { if (reduced) follow(activeRef.current, true); }, [reduced, follow]);
  useLayoutEffect(() => {
    if (previousStyle.current !== polished && initialized.current) follow(activeRef.current, true);
    previousStyle.current = polished;
  }, [polished, follow]);
  useEffect(() => {
    if (settings.debugLyricSpring || new URLSearchParams(window.location.search).has("lyricDebug")) {
      console.info('[lyric-scroll-path]', JSON.stringify({ bpm: bpm ?? null, pace, omega, staggerMs, evaluator: 'evaluateDisplayedRowSpring', completion: '3.5px C1 quintic tail, max 110ms, device-pixel rest', clock: 'elapsed shared frame clock, no 50ms cap', positions: 'fractional pixels until completion' }));
    }
  }, [bpm, pace, omega, staggerMs, settings.debugLyricSpring]);
  const frame = useCallback((frameNow: number) => {
    if (liveInstance !== instance.current || document.hidden) return;
    const perfStart = previewPerfEnabled() ? performance.now() : 0;
    const began = process.env.NODE_ENV !== "production" ? performance.now() : 0;
    const rawNow = frameNow / 1000;
    const now = rawNow; // Analytical spring follows elapsed time after a slow frame.
    springFrameNow.current = now;
    sync(frameNow);
    if (manualUntil.current && !pointer.current && frameNow >= manualUntil.current) { manualUntil.current = 0; manualY.current = null; follow(activeRef.current, false, now); }
    const g = geometry.current, half = Math.max(1, g.height / 2);
    let styleWrites = 0;
    const write = (row: RowCache, key: string, value: string, apply: () => void) => {
      if (row.values[key] === value) return;
      recorder.current?.write(cache.current.indexOf(row), key, value, frameNow, row.settled);
      row.values[key] = value; apply(); styleWrites++;
    };
    for (let i = 0; i < cache.current.length; i++) {
      const row = cache.current[i], spring = springs.current[i];
      if (!row || !spring) continue;
      const state = polished && polishedSprings.current[i]
        ? advancePolishedRowSpring(polishedSprings.current[i], now)
        : row.settled ? { y: recorder.current?.ab.oldSettle ? spring.to : spring.restTo ?? spring.to, velocity: 0 } : evaluateDisplayedRowSpring(spring, () => now, recorder.current?.ab.oldSettle);
      if (now >= spring.t0) spring.previous = undefined;
      recorder.current?.step(i, frameNow, state.y, row.settled || ("settled" in state && state.settled));
      const y = manualY.current ?? state.y;
      if ("settled" in state && state.settled) {
        row.settled = true;
        spring.previous = undefined;
      }
      const drawnY = y;
      const screenY = g.centers[i] + drawnY + g.height * focusRatio;
      const sparePx = Math.max(fontSize * 2.5, g.height / Math.max(1, cache.current.length)) * 2;
      const shown = (screenY > -sparePx && screenY < g.height + sparePx) || Math.abs(i - activeRef.current) <= (polished ? 1 : 8);
      write(row, "visibility", shown ? "visible" : "hidden", () => { row.element.style.visibility = shown ? 'visible' : 'hidden'; });
      if (polished) {
        const near = Math.abs(i - activeRef.current) <= 1;
        write(row, "willChange", near ? "transform" : "auto", () => { row.element.style.willChange = near ? "transform" : "auto"; });
        write(row, "visualWillChange", near ? "transform, opacity" : "auto", () => { row.visual.style.willChange = near ? "transform, opacity" : "auto"; });
      } else {
        write(row, "willChange", "transform", () => { row.element.style.willChange = "transform"; });
        write(row, "visualWillChange", wordMode ? "" : "transform, opacity", () => { row.visual.style.willChange = wordMode ? "" : "transform, opacity"; });
      }
      if (!shown) continue;
      const scrollTransform = `translate3d(0,${drawnY}px,0)`;
      write(row, "scroll", scrollTransform, () => { row.element.style.transform = scrollTransform; });
      const positionDistance = (g.centers[i] + spring.to + (drawnY - (spring.restTo ?? spring.to))) / half;
      const visual = cylinderStyle(polished ? positionDistance : (i - activeRef.current) * fontSize * 2.5 / half, reduced);
      const focused = i === activeRef.current;
      // Word masks already own brightness. Derive their container's existing
      // dimming/blur from the displayed scroll position, not an index switch.
      // Subtract the device-pixel rest correction so focus reaches exactly zero.
      const timedWordMode = wordMode && rowData[i]?.wordTimed;
      const wordVisual = timedWordMode ? cylinderStyle(positionDistance, reduced) : visual;
      // Line mode: dim, blur and scale follow the row as it actually moves, so the
      // highlight travels with the scroll instead of jumping when the line changes.
      const lineVisual = wordMode ? null : cylinderStyle(positionDistance, reduced);
      const blur = recorder.current?.ab.disableBlurChanges ? 0 : lineVisual ? Math.round(lineVisual.blur * 64) / 64 : polished || timedWordMode ? wordVisual.blur : Math.round((focused ? 0 : visual.blur) * 8) / 8;
      const shape = lineVisual ?? visual;
      const scale = recorder.current?.ab.disableHighlightScale ? 1 : Math.round(shape.scale * 500) / 500;
      const transform = `translate3d(0,0,${shape.depth.toFixed(2)}px) rotateX(${shape.rotation.toFixed(2)}deg) scale(${scale.toFixed(3)})`;
      const opacity = String(lineVisual ? Math.round(lineVisual.opacity * 200) / 200 : polished && reduced ? 1 : timedWordMode || polished ? wordVisual.opacity : Math.round((focused ? 1 : visual.opacity) * 100) / 100);
      write(row, "visualTransform", transform, () => { row.visual.style.transform = transform; });
      write(row, "opacity", opacity, () => { row.visual.style.opacity = opacity; });
      if (wordMode) {
        write(row, "sharp", "1", () => { row.sharp.style.opacity = "1"; });
        const blurPx = polished ? Math.round((reduced ? 0 : blur * 2) * 4) / 4 : blur * 2;
        const filter = blurPx === 0 ? "none" : `blur(${blurPx}px)`;
        write(row, "wordBlur", filter, () => { row.sharp.style.filter = filter; });
        write(row, "blur", "0", () => { row.blur.style.opacity = "0"; });
      } else {
        write(row, "wordBlur", "none", () => { row.sharp.style.filter = "none"; });
        write(row, "sharp", String(1 - blur), () => { row.sharp.style.opacity = String(1 - blur); });
        write(row, "blur", String(blur), () => { row.blur.style.opacity = String(blur); });
      }
      if (process.env.NODE_ENV !== "production") stats.current.rowsUpdated++;
    }
    markPreviewCount("style writes", styleWrites);
    if (process.env.NODE_ENV !== "production") {
      Object.assign(stats.current, { frames: stats.current.frames + 1, active: activeRef.current });
      stats.current.maxWorkMs = Math.max(stats.current.maxWorkMs, performance.now() - began);
      const a = activeRef.current;
      if (debugLayout && a >= 0 && a !== lastLayoutDebug.current && g.centers[a] != null) {
        const state = evaluateRowSpring(springs.current[a], now);
        if (Math.abs(state.y - springs.current[a].to) < 0.05 && Math.abs(state.velocity) < 0.05) {
          const pair = (distance: number) => {
            const above = a - distance, below = a + distance;
            const style = cylinderStyle(-distance * fontSize * 2.5 / half, reduced);
            const mirror = cylinderStyle(distance * fontSize * 2.5 / half, reduced);
            return { distance, above: { row: above, blur: style.blur, opacity: style.opacity, scale: style.scale }, below: { row: below, blur: mirror.blur, opacity: mirror.opacity, scale: mirror.scale } };
          };
          const gapsAbove = Array.from({ length: 4 }, (_, j) => a - j - 1).filter(i => i >= 0).map(i => g.tops[i + 1] - g.bottoms[i]);
          const gapsBelow = Array.from({ length: 4 }, (_, j) => a + j).filter(i => i + 1 < g.tops.length).map(i => g.tops[i + 1] - g.bottoms[i]);
          console.info('[lyric-layout]', JSON.stringify({ active: a, activeCenterY: g.centers[a] + state.y + g.height * focusRatio, frameHeight: g.height, activeCenterRatio: (g.centers[a] + state.y) / g.height + focusRatio, gapsAbove, gapsBelow, pairs: [1, 2, 3, 4].filter(d => a - d >= 0 && a + d < g.centers.length).map(pair) }));
          lastLayoutDebug.current = a;
        }
      }
    }
    if (perfStart) markPreviewPhase("lyric update", perfStart);
  }, [debugLayout, focusRatio, follow, fontSize, reduced, sync, wordMode, rowData, polished]);
  useEffect(() => { lastLayoutDebug.current = -999; }, [debugLayout, focusRatio, fontSize, lines]);
  scheduleFrame.current = wakePreviewScheduler;
  useEffect(() => {
    const onVisible = () => { if (!document.hidden) scheduleFrame.current?.(); };
    document.addEventListener('visibilitychange', onVisible);
    const unsubscribe = subscribePreviewFrame("lyrics", frame);
    return () => { document.removeEventListener('visibilitychange', onVisible); unsubscribe(); };
  }, [frame]);
  const manualMove = useCallback((delta: number) => {
    manualUntil.current = performance.now() + FOLLOW_DELAY;
    const centers = geometry.current.centers;
    const current = manualY.current ?? (polished && polishedSprings.current[0]
      ? advancePolishedRowSpring(polishedSprings.current[0], getNowRef.current()).y
      : evaluateRowSpring(springs.current[0] ?? { from: 0, to: 0, t0: 0, v0: 0, omega }, getNowRef.current()).y);
    const y = Math.max(-(centers.at(-1) ?? 0), Math.min(-(centers[0] ?? 0), current + delta / displayScale));
    manualY.current = y;
    const now = getNowRef.current();
    springs.current = centers.map(() => ({ from: y, to: y, t0: now, v0: 0, omega }));
    if (polished) {
      polishedSprings.current = centers.map(() => createPolishedRowSpring(y, now, omega));
      for (const row of cache.current) row.settled = false;
    }
    scheduleFrame.current?.();
  }, [displayScale, omega, polished]);
  useEffect(() => {
    const element = root.current; if (!element) return;
    const wheel = (event: WheelEvent) => { event.preventDefault(); manualMove(-event.deltaY * (event.deltaMode === 1 ? fontSize : event.deltaMode === 2 ? geometry.current.height : 1)); };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [manualMove, fontSize]);
  const seek = useCallback((index: number) => {
    if (lastPointerMoved.current) return;
    const state = latest.current, stamp = state.lines[index]?.timestamp;
    if (stamp == null || !state.audioRef?.current) return;
    manualUntil.current = 0; manualY.current = null; forceSnap.current = true;
    state.audioRef.current.currentTime = Math.max(0, stamp + state.timeOffsetSec); sync(); follow(activeRef.current, true);
  }, [sync, follow]);
  // Stable context keeps per-row props to immutable data and line state. Audio
  // time stays a MotionValue; a frame never updates this provider or React state.
  const rowSettings = useMemo<LyricRowSettings>(() => ({ fontSize, reduced, debugLayout,
    disableHighlightScale, wordMode, time: lyricTime, register, seek, sustainMode, wipeMode, kicks, kickOffset: timeOffsetSec - syncOffsetMs / 1000 }),
  [fontSize, reduced, debugLayout, disableHighlightScale, wordMode, lyricTime, register, seek, sustainMode, wipeMode, kicks, timeOffsetSec, syncOffsetMs]);
  if (!lines.length) return <div className="w-full h-full flex flex-col items-center justify-center text-center p-6"><p className="text-sm text-white/40">No synchronized lyrics</p><p className="text-xs text-white/20 mt-1">Load or stamp lyrics to preview live sync</p></div>;
  return <LyricRowContext.Provider value={rowSettings}><div ref={root} data-lyrics-surface data-scroll-style={polished ? "polished" : "classic"} data-lyric-settle={polished ? "filtered-spring-quarter-pixel" : "quintic-3.5px-110ms"} data-focus-ratio={focusRatio} tabIndex={0} aria-label="Synchronized lyrics" className="relative w-full h-full overflow-clip pointer-events-auto"
    onPointerDown={event => { lastPointerMoved.current = false; pointer.current = { id: event.pointerId, start: event.clientY, last: event.clientY, moved: false }; manualMove(0); }}
    onPointerMove={event => { const p = pointer.current; if (!p || p.id !== event.pointerId) return;
      if (!p.moved && Math.abs(event.clientY - p.start) < 4) return;
      p.moved = true; lastPointerMoved.current = true; event.currentTarget.setPointerCapture(event.pointerId); manualMove(event.clientY - p.last); p.last = event.clientY; }}
    onPointerUp={event => { if (pointer.current?.id === event.pointerId) { pointer.current = null; manualUntil.current = performance.now() + FOLLOW_DELAY; } }}
    onPointerCancel={() => { pointer.current = null; manualUntil.current = performance.now() + FOLLOW_DELAY; }}
    onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') lastPointerMoved.current = false;
      if (['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp'].includes(event.key)) {
      event.preventDefault(); lastPointerMoved.current = false; manualMove((event.key.endsWith('Down') ? -1 : 1) * (event.key.startsWith('Page') ? geometry.current.height * 0.7 : fontSize * 2.5));
    } }}
    style={{ maskImage: "linear-gradient(to bottom,transparent,black 18%,black 82%,transparent)", WebkitMaskImage: "linear-gradient(to bottom,transparent,black 18%,black 82%,transparent)", transform: `scale(${displayScale})`, transformOrigin: 'center', touchAction: 'none', contain: 'layout paint' }}>
    {debugLayout && <div aria-hidden style={{ position: 'absolute', zIndex: 2, left: 0, right: 0, top: '50%', borderTop: '1px solid #f472b6', pointerEvents: 'none' }} />}
    <div data-lyric-column style={{ position: 'absolute', top: `${focusRatio * 100}%`, left: '7%', right: '7%', display: 'flex', flexDirection: 'column', rowGap: fontSize * 1.3 }}>
      {rowData.map(data => <LyricRow key={data.line.id} data={data}
        lineState={data.index === active ? "active" : wordMode && data.index === active - 1 ? "past"
          : wordMode && data.index === active + 1 ? "upcoming" : "static"} />)}
    </div>
  </div></LyricRowContext.Provider>;
}

// An audio-backed surface reads the authoritative clock itself. Ignore only
// the redundant ~30Hz React time prop; timeline-only previews still update.
export const AscendLyricDisplay = memo(LyricSurface, (before, after) =>
  before.lines === after.lines && before.audioRef === after.audioRef && before.timeOffsetSec === after.timeOffsetSec &&
  (before.audioRef?.current != null || before.currentTime === after.currentTime) &&
  (before.settings?.fontSize ?? DEFAULT_LYRIC_SETTINGS.fontSize) === (after.settings?.fontSize ?? DEFAULT_LYRIC_SETTINGS.fontSize) &&
  (before.settings?.highlightMode ?? "line") === (after.settings?.highlightMode ?? "line") &&
  (before.settings?.sustainMode ?? "manual") === (after.settings?.sustainMode ?? "manual") &&
  normalizeLyricWipeMode(before.settings?.wipeMode) === normalizeLyricWipeMode(after.settings?.wipeMode) &&
  normalizeLyricScrollStyle(before.settings?.scrollStyle) === normalizeLyricScrollStyle(after.settings?.scrollStyle) &&
  normalizeLyricSyncOffset(before.settings?.syncOffsetMs) === normalizeLyricSyncOffset(after.settings?.syncOffsetMs) &&
  (before.settings?.activeLinePosition ?? 50) === (after.settings?.activeLinePosition ?? 50) &&
  (before.settings?.debugLayout ?? false) === (after.settings?.debugLayout ?? false) &&
  (before.settings?.displayScale ?? 1) === (after.settings?.displayScale ?? 1) &&
  (before.settings?.scrollSpring ?? 0.5) === (after.settings?.scrollSpring ?? 0.5) &&
  before.kicks === after.kicks && (before.settings?.interludeEffect !== false) === (after.settings?.interludeEffect !== false) &&
  before.bpm === after.bpm && normalizeLyricScrollSpeed(before.settings?.scrollSpeed) === normalizeLyricScrollSpeed(after.settings?.scrollSpeed) && (before.settings?.scrollWithBpm !== false) === (after.settings?.scrollWithBpm !== false) &&
  (before.settings?.lineStaggerMs ?? 50) === (after.settings?.lineStaggerMs ?? 50) &&
  (before.settings?.debugLyricSpring ?? false) === (after.settings?.debugLyricSpring ?? false) &&
  before.getNow === after.getNow
);
