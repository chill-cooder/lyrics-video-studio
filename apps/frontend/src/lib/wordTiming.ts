import type { LyricLine, LyricWord } from "./lyrics";

// Accept minimum-duration padding in older saved projects, but never apply it
// to newly imported authored intervals or gap-bounded estimates.
export const MIN_WORD_S = 0.15;

/** Resolve missing ends once at import, before preview/export share the data. */
export function fixWordEnds<T extends { text: string; start: number; end?: number; endInferred?: true }>(words: T[], nextLineStart?: number): (T & { end: number })[] {
  return words.map((word, index) => {
    let end = word.end;
    // Any positive authored interval wins, including 1-20 ms closing tags.
    // Only the explicitly marked legacy 1ms placeholder is an estimate.
    if (end == null || (word.endInferred && end < word.start + 0.02)) end = words[index + 1]?.start;
    if (end == null) {
      const chars = Array.from(word.text.trim()).length;
      end = word.start + Math.min(1.2, Math.max(0.3, 0.3 + 0.06 * chars));
      if (nextLineStart != null) end = Math.min(end, nextLineStart);
    }
    // Overlapping vocals: a next line that starts before this word cannot close it.
    if (index === words.length - 1 && word.endInferred && nextLineStart != null && nextLineStart > word.start) end = Math.min(end, nextLineStart);
    return { ...word, end };
  });
}

/** Auto sustain only. A line's final word often has no authored end, so its end is
 * a short guess. When the next line follows soon, the word is held until then;
 * a longer gap is an instrumental, and the guess stands. */
export function holdLastWord(words: LyricWord[], nextLineStart?: number | null): LyricWord[] {
  const last = words.at(-1);
  if (!last?.endInferred || nextLineStart == null) return words;
  const held = nextLineStart - last.start;
  return held >= 1.2 && held <= 2.5 ? [...words.slice(0, -1), { ...last, end: nextLineStart }] : words;
}

type TimedPart = { text: string; start: number; end?: number };

/** One odd stamp must not cost a whole line its word timing. Keep every stamp in
 * the longest rising run, place only the others between their neighbours, and
 * give words that share one stamp equal shares by length. Returns [] when fewer
 * than half of the stamps are usable. */
export function repairWordParts(parts: TimedPart[], lineStart: number): TimedPart[] {
  const words = parts.flatMap((part, index): TimedPart[] => {
    const tokens = part.text.match(/\s*\S+\s*/g) ?? [];
    if (tokens.length < 2) return [part];
    const size = tokens.map(token => Array.from(token.trim()).length), total = size.reduce((a, b) => a + b, 0);
    const stop = part.end ?? parts[index + 1]?.start;
    const end = stop !== undefined && stop > part.start ? stop : part.start + 0.3 + 0.06 * total;
    let before = 0;
    return tokens.map((text, i) => {
      const start = part.start + (end - part.start) * before / total; before += size[i]!;
      return { text, start, end: i < tokens.length - 1 ? part.start + (end - part.start) * before / total : part.end };
    });
  });
  // Longest strictly rising run of starts at or after the line start.
  const length = words.map(() => 0), from = words.map(() => -1); let last = -1;
  words.forEach((word, i) => {
    if (!Number.isFinite(word.start) || word.start < lineStart - 1e-6) return;
    length[i] = 1;
    for (let j = 0; j < i; j++) if (length[j]! && words[j]!.start < word.start && length[j]! + 1 > length[i]!) { length[i] = length[j]! + 1; from[i] = j; }
    if (last < 0 || length[i]! > length[last]!) last = i;
  });
  const kept = new Set<number>(); for (let i = last; i >= 0; i = from[i]!) kept.add(i);
  if (kept.size * 2 < words.length) return [];
  const starts = words.map((word, i) => kept.has(i) ? word.start : NaN);
  if (!kept.has(0) && starts.find(Number.isFinite)! > lineStart) starts[0] = lineStart;
  for (let i = 0; i < starts.length; i++) {
    if (Number.isFinite(starts[i])) continue;
    let next = i; while (next < starts.length && !Number.isFinite(starts[next])) next++;
    const left = i ? starts[i - 1]! : lineStart;
    starts[i] = next < starts.length ? left + (starts[next]! - left) / (next - i + 1) : left + 0.3;
  }
  return words.map((word, i) => {
    const start = starts[i]!, next = starts[i + 1];
    let end = word.end;
    if (end !== undefined && !(end > start)) end = undefined;
    if (next !== undefined && (end === undefined || end > next || !kept.has(i) || !kept.has(i + 1))) end = next;
    return { text: word.text, start, end };
  });
}

/** Also repairs saved editor JSON from the old 1ms final-word importer. */
export function fixLyricWordEnds(lines: LyricLine[]): LyricLine[] {
  let nextLineStart: number | undefined;
  const fixed = [...lines];
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index];
    if (line.words?.length) fixed[index] = { ...line, words: fixWordEnds(line.words, nextLineStart) };
    if (line.timestamp !== null) nextLineStart = line.timestamp;
  }
  return fixed;
}

/** Ordered word/syllable intervals, allowing only the minimum-duration padding to overlap. */
export function hasValidWordTiming(line: LyricLine): boolean {
  if (!Number.isFinite(line.timestamp) || line.timestamp === null || !line.words?.length) return false;
  let previousEnd = line.timestamp;
  let previousStart = -Infinity;
  for (const word of line.words) {
    if (!word.text.trim() || /\s/.test(word.text.trim()) ||
      !Number.isFinite(word.start) || !Number.isFinite(word.end) ||
      word.start < line.timestamp - 1e-6 || word.start <= previousStart ||
      (word.start < previousEnd - 1e-6 && previousEnd > previousStart + MIN_WORD_S + 1e-6) ||
      word.end <= word.start) return false;
    previousStart = word.start;
    previousEnd = word.end;
  }
  return line.words.map(word => word.text).join("") === line.text;
}

export function hasWordTiming(lines: LyricLine[]): boolean {
  return lines.some(hasValidWordTiming);
}

export function wordProgress(word: Pick<LyricWord, "start" | "end">, time: number): number {
  if (!Number.isFinite(time) || word.end <= word.start) return 0;
  return Math.max(0, Math.min(1, (time - word.start) / (word.end - word.start)));
}

// One shared gradient definition. A 3x background covers the entire word at
// both endpoints, reproducing the original 12% soft edge without new gradients.
export const WORD_FILL_GRADIENT = "linear-gradient(90deg, #fff 48%, #ffffff59 52%)";
export function wordFillPosition(word: Pick<LyricWord, "start" | "end">, time: number): string {
  return `${78 - 56 * wordProgress(word, time)}%`;
}

export const WORD_VERTICAL_GRADIENT = "linear-gradient(0deg, #fff 48%, #ffffff59 52%)";
export function hasVerticalFill(word: LyricWord): boolean { return word.effects?.verticalFill === true; }
export function liftHeightEm(word: LyricWord): number {
  const value = word.effects?.liftHeightEm;
  return typeof value === "number" && Number.isFinite(value) ? Math.max(.01, Math.min(.15, value)) : .06;
}
export function selectedWordIndices(words: LyricWord[], start: number, end: number): number[] {
  let offset = 0;
  return words.flatMap((word, index) => {
    const from = offset + word.text.length - word.text.trimStart().length;
    offset += word.text.length;
    const to = offset - (word.text.length - word.text.trimEnd().length);
    return end > start && start < to && end > from ? [index] : [];
  });
}

export function wordVerticalFillPosition(word: Pick<LyricWord, "start" | "end">, time: number): string {
  return `${22 + 56 * wordProgress(word, time)}%`;
}

/** Gradual smoothstep rise, then an analytical critically damped return.
 * Entirely in media time, including the release after the authored interval. */
export function wordLift(word: LyricWord, time: number): number {
  if (!word.effects?.lift || !Number.isFinite(time) || word.end <= word.start || time <= word.start) return 0;
  const height = liftHeightEm(word);
  if (time <= word.end) {
    const p = wordProgress(word, time);
    return -height * p * p * (3 - 2 * p);
  }
  const elapsed = time - word.end;
  const value = -height * (1 + 22 * elapsed) * Math.exp(-22 * elapsed);
  return Math.abs(value) < .00001 ? 0 : value;
}

interface WordClock {
  get(): number;
  on(event: "change", update: (value: number) => void): () => void;
}

/** Normal words can finish within a natural reading time; sustained effects
 * retain the full interval. This changes paint timing, never stored word ends. */
export function wordWipeDurationMs(word: Pick<LyricWord, "text" | "start" | "end">, emphasize: boolean, mode: "fast" | "exact"): number {
  const durMs = Math.max((word.end - word.start) * 1000, 1);
  const charCount = Array.from(word.text.trim()).length;
  if (emphasize || mode === "exact") return durMs;
  return Math.min(durMs, Math.max(250, 140 * charCount)) * 0.9;
}

interface WordElement { style: {
  backgroundPositionX: string; backgroundPositionY?: string;
  backgroundImage?: string; backgroundSize?: string; transform?: string;
} }
interface WordAnimationOptions { reducedMotion?: boolean }

/** Paint during the shared clock update, rather than a second animation loop.
 * One subscription per prepared row; no layout reads or React state updates.
 */
export function bindWordFill(words: LyricWord[], elements: WordElement[], clock: WordClock, start: number, end: number | null, options: WordAnimationOptions = {}) {
  const positions: string[] = [];
  const transforms: string[] = [];
  const vertical = words.map(word => hasVerticalFill(word));
  elements.forEach((element, i) => {
    if (!element) return;
    element.style.backgroundImage = vertical[i] ? WORD_VERTICAL_GRADIENT : WORD_FILL_GRADIENT;
    element.style.backgroundSize = vertical[i] ? "100% 300%" : "300% 100%";
    element.style.backgroundPositionX = vertical[i] ? "50%" : "22%";
    element.style.backgroundPositionY = "50%";
  });
  const update = (time: number) => {
    if (!Number.isFinite(time)) return;
    const active = time >= start && (end === null || time < end);
    for (let i = 0; i < words.length; i++) {
      const position = vertical[i] ? (active ? wordVerticalFillPosition(words[i], time) : "78%")
        : active ? wordFillPosition(words[i], time) : "22%";
      if (elements[i] && positions[i] !== position) {
        positions[i] = position;
        if (vertical[i]) elements[i].style.backgroundPositionY = position;
        else elements[i].style.backgroundPositionX = position;
      }
      const transform = `translateY(${!options.reducedMotion ? wordLift(words[i], time).toFixed(6) : 0}em)`;
      if (elements[i] && transforms[i] !== transform) {
        transforms[i] = transform;
        elements[i].style.transform = transform;
      }
    }
  };
  update(clock.get());
  return clock.on("change", update);
}

/** Used for audio trim projection and for moving an authored line in the editor. */
export function shiftLyricTime(line: LyricLine, delta: number): LyricLine {
  return {
    ...line,
    timestamp: line.timestamp === null ? null : line.timestamp + delta,
    ...(line.words ? { words: line.words.map(word => ({ ...word, start: word.start + delta, end: word.end + delta })) } : {}),
  };
}
