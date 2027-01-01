import { fixLyricWordEnds, fixWordEnds, hasValidWordTiming, repairWordParts } from "./wordTiming";
import { parseTTMLDocument } from "./ttml";

export interface LyricWord {
  /** Includes authored spacing and punctuation; concatenation equals line.text. */
  text: string;
  start: number;
  end: number;
  /** The final word's duration was estimated rather than authored. */
  endInferred?: true;
  /** Explicit note metadata wins over the provisional duration heuristic. */
  sustained?: boolean;
  effects?: { lift?: boolean; liftHeightEm?: number; verticalFill?: boolean; sparkle?: boolean };
}

export interface LyricLine {
  id: string;
  text: string;
  timestamp: number | null;
  words?: LyricWord[];
  /** Hook-line flag — data only for now (Inspector toggle, undoable). */
  isHook?: boolean;
  chorusGroup?: number;
  chorusEnd?: number;
  /** Assigned lyric effect id — stored only, not rendered yet. */
  effectId?: string | null;
}

/**
 * Lyric effect catalog. "none" is the default and is normalized to null on
 * commit. "outline" was removed (raster-heavy static-stroke overlay) —
 * stored outline lines are migrated to "glow" by normalizeEffectId below.
 */
export const LYRIC_EFFECT_IDS = ["none", "spotlight", "glow"] as const;
export type LyricEffectId = (typeof LYRIC_EFFECT_IDS)[number];

export function normalizeEffectId(effectId: string | null | undefined): string | null {
  if (!effectId || effectId === "none") return null;
  // Migration: the retired "outline" effect becomes "glow".
  if (effectId === "outline") return "glow";
  return (LYRIC_EFFECT_IDS as readonly string[]).includes(effectId) ? effectId : null;
}

function createId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function createLyricLines(rawText: string): LyricLine[] {
  return taggedLines(rawText.split(/\r?\n/).map(text=>({id:createId(),text:text.trim(),timestamp:null}))).filter(line=>line.text.length>0);
}

export function formatLyricTime(seconds: number): string {
  if (!isFinite(seconds)) return "0:00";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export type LyricFormat = "lrc" | "srt" | "txt" | "pdf" | "ttml";

const LRC_TAG_RE = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
const ENHANCED_LRC_WORD_TAG_RE = /<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>/g;
const SRT_RANGE_RE =
  /(\d{2}):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{2}):(\d{2}):(\d{2})[,.](\d{3})/;
const METADATA_ONLY_RE = /^\s*(\[[^\]]*\])+\s*$/;

function fracToSeconds(frac: string | undefined): number {
  if (!frac) return 0;
  return parseInt(frac.padEnd(3, "0"), 10) / 1000;
}

export function detectFormat(filename: string, content: string): LyricFormat {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".lrc")) return "lrc";
  if (lower.endsWith(".srt")) return "srt";
  if (lower.endsWith(".pdf")) return "pdf";
  if (lower.endsWith(".ttml") || lower.endsWith(".xml")) return "ttml";
  if (lower.endsWith(".txt")) return "txt";
  if (/<(?:\w+:)?tt[\s>]/i.test(content)) return "ttml";
  if (/\[\d{1,3}:\d{2}([.:]\d{1,3})?\]/.test(content)) return "lrc";
  if (/\d{2}:\d{2}:\d{2}[,.]\d{3}\s*-->/.test(content)) return "srt";
  return "txt";
}

/** Markers belong to the source order, before repeated LRC timestamps are sorted. */
function taggedLines(input: LyricLine[]): LyricLine[] {
  if (!input.some(line=>/^\s*\[\/?chorus\]/i.test(line.text))) return input;
  let group = 0, active = false;
  const rows: LyricLine[] = [];
  for (const original of input) {
    const marker = original.text.match(/^\s*\[(\/?chorus)\]\s*/i);
    if (!original.text.trim() || marker?.[1].startsWith('/')) {
      const last = rows.at(-1);
      if (active && last && original.timestamp != null) last.chorusEnd = original.timestamp;
      active = false;
    }
    let row = original;
    if (marker) {
      if (!marker[1].startsWith('/')) { group++; active = true; }
      const text = original.text.slice(marker[0].length);
      const words = original.words?.map(word=>({...word,text:word.text.replace(/\[\/?chorus\]\s*/ig,'')})).filter(word=>word.text.trim());
      row = {...original,text,...(words ? {words} : {})};
    }
    if (row.text.trim()) rows.push(active ? {...row,chorusGroup:group} : row);
  }
  return rows;
}

export function parseLRC(content: string): LyricLine[] {
  const lines: LyricLine[] = [];
  const boundaries: number[] = [];
  const pending = new Map<LyricLine, { text: string; start: number; end?: number }[]>();
  let chorusGroup = 0, inChorus = false;
  for (let raw of content.split(/\r?\n/)) {
    const marker = raw.match(/^\s*((?:\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]\s*)*)\[(\/?chorus)\]\s*/i);
    if (marker) {
      inChorus = !marker[2].startsWith('/');
      if (inChorus) chorusGroup++;
      else if (marker[1] && lines.at(-1)?.chorusGroup === chorusGroup) {
        const end = parseManualTimestamp(marker[1].trim().slice(1,-1));
        if (end !== null) lines[lines.length-1].chorusEnd = end;
      }
      raw = marker[1] + raw.slice(marker[0].length);
      if (raw.trim() === marker[1].trim()) continue;
    } else if (!raw.trim()) inChorus = false;
    // Consecutive leading square tags replay a line. Square tags after text
    // starts are word markers, including files mixing [time] and <time>.
    const prefix = raw.match(/^\s*(?:\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]\s*)+/)?.[0] ?? "";
    const stamps: number[] = [];
    LRC_TAG_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = LRC_TAG_RE.exec(prefix)) !== null) {
      const secs = parseInt(m[2], 10);
      if (secs >= 60) continue;
      stamps.push(
        parseInt(m[1], 10) * 60 + secs + fracToSeconds(m[3])
      );
    }
    const body = raw.slice(prefix.length).replace(LRC_TAG_RE, tag => `<${tag.slice(1, -1)}>`).trim();
    const text = body.replace(ENHANCED_LRC_WORD_TAG_RE, "").trim();
    // Only an explicit empty timestamp row can bound the preceding last word.
    // A following lyric's start is not that word's authored end.
    if (text.length === 0) boundaries.push(...stamps);
    const tags = [...body.matchAll(/<(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?>/g)];
    const parts = tags.map((tag, index) => ({
      text: body.slice(tag.index! + tag[0].length, tags[index + 1]?.index ?? body.length),
      start: Number(tag[2]) < 60 ? Number(tag[1]) * 60 + Number(tag[2]) + fracToSeconds(tag[3]) : NaN,
    }));
    const firstWord = tags.length ? body.slice(0, tags[0].index) : "";
    // Enhanced LRC may use [line time] as the first word's authored start:
    // [00:01]Hello <00:02>world. An extra <00:01> is optional.
    if (firstWord.trim() && stamps.length) parts.unshift({ text: firstWord, start: stamps[0] });
    if (stamps.length === 0) {
      if (text.length === 0) continue;
      if (METADATA_ONLY_RE.test(raw)) continue;
      lines.push({ id: createId(), text, timestamp: null, ...(inChorus ? {chorusGroup} : {}) });
      continue;
    }
    if (text.length === 0) continue;
    for (const timestamp of stamps) {
      const line: LyricLine = { id: createId(), text, timestamp, ...(inChorus ? {chorusGroup} : {}) };
      lines.push(line);
      // Repeated line tags replay the same authored intervals at a fixed offset.
      if (parts.length) {
        const delta = timestamp - stamps[0];
        pending.set(line, parts.map((part, i) => ({ ...part, start: part.start + delta,
          end: parts[i + 1] ? parts[i + 1].start + delta : undefined })));
      }
    }
  }
  lines.sort(
    (a, b) => (a.timestamp ?? Infinity) - (b.timestamp ?? Infinity)
  );
  boundaries.sort((a, b) => a - b);
  let boundaryIndex = 0;
  // Keep closing tags/empty rows; estimate an unbounded final word without
  // stretching its wipe through the silence before the next lyric.
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i], parts = pending.get(line);
    if (!parts) continue;
    // Some files place an empty end row out of timestamp order. It cannot
    // close this line's final word before that word has even started.
    const lastWordStart = parts.findLast(part => part.text.trim().length > 0)?.start ?? line.timestamp!;
    while (boundaryIndex < boundaries.length && boundaries[boundaryIndex] <= Math.max(line.timestamp!, lastWordStart)) boundaryIndex++;
    const boundary = boundaries[boundaryIndex];
    const terminal = boundary !== undefined && boundary <= (lines[i + 1]?.timestamp ?? Infinity) ? boundary : NaN;
    const sung = parts.filter(part => part.text.trim().length > 0);
    const words = fixWordEnds(sung.map(part => {
      const end = part.end ?? terminal;
      const startOnly = part.end === undefined && !Number.isFinite(terminal);
      return { text: part.text, start: part.start,
        end: startOnly ? undefined : end,
        ...(startOnly ? { endInferred: true as const } : {}) };
    }), lines[i + 1]?.timestamp ?? undefined);
    if (words.length) {
      words[words.length - 1].text = words[words.length - 1].text.trimEnd();
      words[0].text = words[0].text.trimStart();
    }
    if (hasValidWordTiming({ ...line, words })) line.words = words;
    else pending.set(line, sung.map(part => ({ ...part, end: part.end ?? (Number.isFinite(terminal) ? terminal : undefined) })));
  }
  // Only a file that proves to be word-synced gets its odd lines repaired;
  // anything else keeps line timing instead of invented word timing.
  if (lines.some(line => line.words)) lines.forEach((line, i) => {
    if (line.words || line.timestamp === null) return;
    // A one-word line may carry no word tag: its own timestamp is the word's.
    const parts = pending.get(line) ?? (/\s/.test(line.text) ? [] : [{ text: line.text, start: line.timestamp }]);
    const repaired = repairWordParts(parts, line.timestamp), next = lines[i + 1]?.timestamp ?? undefined;
    const words = fixWordEnds(repaired.map(part => part.end === undefined ? { ...part, endInferred: true as const } : part),
      next !== undefined && next > (repaired.at(-1)?.start ?? Infinity) ? next : undefined) as LyricWord[];
    if (!words.length) return;
    words[words.length - 1].text = words[words.length - 1].text.trimEnd();
    words[0].text = words[0].text.trimStart();
    if (hasValidWordTiming({ ...line, words })) line.words = words;
  });
  return lines;
}

export function parseTTML(content: string): LyricLine[] {
  return taggedLines(parseTTMLDocument(content).map(line => ({ ...line, id: createId() })));
}

export function parseSRT(content: string): LyricLine[] {
  const lines: LyricLine[] = [];
  for (const block of content.split(/\r?\n\s*\r?\n/)) {
    const rows = block
      .split(/\r?\n/)
      .map((row) => row.trim())
      .filter((row) => row.length > 0);
    if (rows.length === 0) continue;
    const tcIdx = rows.findIndex((row) => SRT_RANGE_RE.test(row));
    if (tcIdx === -1) {
      if (/^\[\/?chorus\]$/i.test(rows[0])) lines.push({id:createId(),text:rows[0],timestamp:null});
      continue;
    }
    for (const text of rows.slice(0,tcIdx)) if (/^\[\/?chorus\]$/i.test(text)) lines.push({id:createId(),text,timestamp:null});
    const m = SRT_RANGE_RE.exec(rows[tcIdx]);
    if (!m) continue;
    const timestamp =
      parseInt(m[1], 10) * 3600 +
      parseInt(m[2], 10) * 60 +
      parseInt(m[3], 10) +
      parseInt(m[4], 10) / 1000;
    const text = rows.slice(tcIdx + 1).join(" ").trim();
    if (text.length === 0) continue;
    lines.push({ id: createId(), text, timestamp });
  }
  return taggedLines(lines);
}

export function loadLyricsFile(filename: string, content: string): LyricLine[] {
  // Round-trip the existing "Download Synced Lyrics (JSON)" format, including
  // per-word effects. Other upload formats keep their existing parsers.
  if (filename.toLowerCase().endsWith(".json")) {
    const lines: unknown = JSON.parse(content);
    const invalid = () => { throw new Error("Invalid lyrics JSON. Upload a saved synced-lyrics.json file."); };
    if (!Array.isArray(lines)) return invalid();
    const ids = new Set<string>();
    for (const line of lines) {
      if (!line || typeof line !== "object" || typeof line.id !== "string" ||
        !line.id || ids.has(line.id) || typeof line.text !== "string" ||
        (line.timestamp !== null && (typeof line.timestamp !== "number" || !Number.isFinite(line.timestamp)))) return invalid();
      ids.add(line.id);
      if (line.words === undefined) continue;
      if (!Array.isArray(line.words)) return invalid();
      for (const word of line.words) {
        if (!word || typeof word !== "object" || typeof word.text !== "string" ||
          typeof word.start !== "number" || !Number.isFinite(word.start) ||
          (word.end !== undefined && (typeof word.end !== "number" || !Number.isFinite(word.end)))) return invalid();
        if (word.effects === undefined) continue;
        if (!word.effects || typeof word.effects !== "object" || Array.isArray(word.effects)) return invalid();
        for (const flag of ["lift", "verticalFill", "sparkle"]) {
          if (word.effects[flag] !== undefined && typeof word.effects[flag] !== "boolean") return invalid();
        }
        if (word.effects.liftHeightEm !== undefined &&
          (typeof word.effects.liftHeightEm !== "number" || !Number.isFinite(word.effects.liftHeightEm))) return invalid();
      }
    }
    return fixLyricWordEnds(taggedLines(lines as LyricLine[]));
  }
  switch (detectFormat(filename, content)) {
    case "lrc":
      return parseLRC(content);
    case "srt":
      return parseSRT(content);
    case "ttml":
      return parseTTML(content);
    default:
      return createLyricLines(content);
  }
}

// Pinned to the installed pdfjs-dist major so the worker URL below always
// matches the bundled API version.
const PDFJS_WORKER_SRC =
  "https://cdn.jsdelivr.net/npm/pdfjs-dist@6.3.289/build/pdf.worker.min.mjs";

let pdfWorkerConfigured = false;

type PDFTextItem = {
  str?: unknown;
  transform?: [number, number, number, number, number, number];
};

/**
 * Extract lyric lines from a PDF file (text layer only — a scanned/image-only
 * PDF has no extractable text and resolves to an error instead).
 *
 * Async, unlike the LRC/SRT/TXT parsers: PDF.js loads and walks every page.
 * Visual rows are reconstructed by grouping text items on their shared
 * baseline (PDF y-coordinate), then the joined text goes through
 * `createLyricLines` — so every line comes out with `timestamp: null` and
 * flows into the same tap-to-mark/manual-entry path as a .txt upload.
 */
export async function parsePDF(file: File): Promise<LyricLine[]> {
  // Dynamic import: pdfjs-dist touches DOM APIs at module scope, so it must
  // only load in the browser (this lib is also imported by server code).
  const pdfjs = await import("pdfjs-dist");
  if (!pdfWorkerConfigured) {
    pdfjs.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_SRC;
    pdfWorkerConfigured = true;
  }
  const data = await file.arrayBuffer();
  const pdf = await pdfjs.getDocument({ data }).promise;
  const pageTexts: string[] = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    // Group items into visual rows by baseline y (PDF origin is bottom-left,
    // so sort rows top-first), ordering items left-to-right within a row.
    const rows = new Map<number, { x: number; str: string }[]>();
    for (const raw of content.items) {
      const item = raw as PDFTextItem;
      if (typeof item.str !== "string" || item.str.length === 0) continue;
      const t = item.transform;
      const y = t ? Math.round(t[5]) : 0;
      const x = t ? t[4] : 0;
      const bucket = rows.get(y);
      if (bucket) bucket.push({ x, str: item.str });
      else rows.set(y, [{ x, str: item.str }]);
    }
    const sortedY = [...rows.keys()].sort((a, b) => b - a);
    const lines = sortedY.map((y) =>
      rows
        .get(y)!
        .sort((a, b) => a.x - b.x)
        .map((frag) => frag.str)
        .join(" ")
    );
    pageTexts.push(lines.join("\n"));
  }
  const lines = createLyricLines(pageTexts.join("\n"));
  if (lines.length === 0) {
    throw new Error("No readable text found in this PDF");
  }
  return lines;
}

export function parseManualTimestamp(value: string): number | null {
  const v = value.trim();
  if (v.length === 0) return null;
  const withMin = /^(\d+):(\d{1,2})(?:[.:](\d{1,3}))?$/.exec(v);
  if (withMin) {
    const secs = parseInt(withMin[2], 10);
    if (secs >= 60) return null;
    return (
      parseInt(withMin[1], 10) * 60 + secs + fracToSeconds(withMin[3])
    );
  }
  const bare = /^(\d+)(?:[.:](\d{1,3}))?$/.exec(v);
  if (bare) {
    return parseInt(bare[1], 10) + fracToSeconds(bare[2]);
  }
  return null;
}

export function getActiveLineIndex(
  lines: LyricLine[],
  currentTime: number
): number {
  let best = -1;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].timestamp;
    if (
      t !== null &&
      t <= currentTime &&
      (best === -1 || t >= (lines[best].timestamp as number))
    ) {
      best = i;
    }
  }
  return best;
}

/**
 * Focus-window range for the lyric display: up to `2 * radius + 1` lines
 * centered on `center` when possible, clamped to list edges (fewer lines
 * above at song start, fewer below at song end). Guaranteed non-empty
 * whenever total > 0. NaN/negative/overshooting centers are sanitized —
 * a poisoned center must never blank the display.
 */
export function computeLyricWindow(
  center: number,
  total: number,
  radius: number
): { lo: number; hi: number } {
  if (!isFinite(total) || total <= 0) return { lo: 0, hi: 0 };
  const n = Math.floor(total);
  const size = Math.min(n, radius * 2 + 1);
  const safeCenter = isFinite(center)
    ? Math.max(0, Math.min(Math.round(center), n - 1))
    : 0;
  const lo = Math.max(0, Math.min(safeCenter - radius, n - size));
  return { lo, hi: lo + size };
}

export function createTimestampedLines(
  items: Array<{ text: string; timestamp: number }>
): LyricLine[] {
  return items
    .map((item) => ({ text: item.text.trim(), timestamp: item.timestamp }))
    .filter((item) => item.text.length > 0 && isFinite(item.timestamp))
    .map((item) => ({
      id: createId(),
      text: item.text,
      timestamp: item.timestamp,
    }));
}
