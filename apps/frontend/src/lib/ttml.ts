import type { LyricLine, LyricWord } from "./lyrics";
import { hasValidWordTiming } from "./wordTiming";

const ITUNES = "http://music.apple.com/lyric-ttml-internal";
const XML = "http://www.w3.org/XML/1998/namespace";
const TTM = "http://www.w3.org/ns/ttml#metadata";

/** Media clock and offset expressions; unsupported frames/ticks stay untimed. */
export function parseTTMLTime(value: string | null): number | null {
  if (!value) return null;
  const offset = /^(\d+(?:\.\d+)?)(h|m|s|ms)?$/.exec(value);
  if (offset) return Number(offset[1]) * ({ h: 3600, m: 60, s: 1, ms: .001 }[offset[2] ?? "s"]);
  const clock = /^(?:(\d+):)?(\d{1,2}):(\d{2})(?:\.(\d+))?$/.exec(value);
  if (!clock || Number(clock[2]) >= 60 || Number(clock[3]) >= 60) return null;
  return Number(clock[1] ?? 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3]) + Number(`0.${clock[4] ?? 0}`);
}

/** Browser XML parser: no HTML insertion, external resources, or new dependencies. */
export function parseTTMLDocument(content: string): Omit<LyricLine, "id">[] {
  if (typeof DOMParser === "undefined") throw new Error("Import TTML in the browser.");
  if (/<!DOCTYPE|<!ENTITY/i.test(content)) throw new Error("TTML document declarations are not supported.");
  const doc = new DOMParser().parseFromString(content, "application/xml");
  if (doc.getElementsByTagNameNS("*", "parsererror").length || doc.documentElement.localName !== "tt") {
    throw new Error("Could not read this TTML file. Check that it contains valid TTML XML.");
  }
  const root = doc.documentElement;
  const timeBase = root.getAttributeNS("http://www.w3.org/ns/ttml#parameter", "timeBase");
  if (timeBase && timeBase !== "media") throw new Error("Only media-time TTML is supported.");
  if ([...doc.getElementsByTagName("*")].some(node => node.getAttribute("timeContainer") === "seq")) {
    throw new Error("Sequential TTML timing is not supported. Use parallel media-time TTML.");
  }
  // Apple/AMLL lyric TTML uses absolute song times at every depth. Standard
  // TTML uses parent-relative media times. Select only via explicit metadata.
  const lyricTiming = root.getAttributeNS(ITUNES, "timing");
  const absolute = lyricTiming === "Word" || lyricTiming === "Line";
  const intervals = new WeakMap<Element, { start: number | null; end: number | null }>();
  const interval = (element: Element): { start: number | null; end: number | null } => {
    const cached = intervals.get(element);
    if (cached) return cached;
    const parent = element.parentElement ? interval(element.parentElement) : { start: 0, end: null };
    const base = absolute ? 0 : parent.start;
    const begin = parseTTMLTime(element.getAttribute("begin"));
    const end = parseTTMLTime(element.getAttribute("end"));
    const dur = parseTTMLTime(element.getAttribute("dur"));
    const start = element.hasAttribute("begin") ? (begin === null || base === null ? null : base + begin) : parent.start;
    const authoredEnd = element.hasAttribute("end") ? (end === null || base === null ? null : base + end)
      : dur !== null && start !== null ? start + dur : parent.end;
    const result = { start, end: authoredEnd === null ? null : Math.min(authoredEnd, parent.end ?? Infinity) };
    intervals.set(element, result);
    return result;
  };
  const lines: Omit<LyricLine, "id">[] = [];
  for (const p of doc.getElementsByTagNameNS("*", "p")) {
    const parts: { text: string; timing: { start: number | null; end: number | null; sustained?: boolean } | null }[] = [];
    const walk = (node: Node, timing: typeof parts[number]["timing"] = null, preserve = false) => {
      if (node.nodeType === 3) {
        let text = node.textContent ?? "";
        if (!preserve) {
          // XML indentation is not lyric spacing. Inline spaces are retained.
          if (/^[\t\r\n ]*$/.test(text) && /[\r\n]/.test(text)) return;
          text = text.replace(/[\t\r\n ]+/g, " ");
        }
        if (text) parts.push({ text, timing });
        return;
      }
      if (node.nodeType !== 1) return;
      const element = node as Element;
      const role = element.getAttributeNS(TTM, "role");
      if (["x-translation", "x-roman", "x-bg"].includes(role ?? "")) return;
      if (element.localName === "br") { parts.push({ text: "\n", timing: null }); return; }
      const space = element.getAttributeNS(XML, "space");
      preserve = space === "preserve" || (space !== "default" && preserve);
      if (element.localName === "span" && element.hasAttribute("begin") &&
        (element.hasAttribute("end") || element.hasAttribute("dur"))) timing = interval(element);
      // Optional explicit annotation, not an inference from typography or text.
      const sustained = element.getAttribute("data-sustained");
      if (timing && (sustained === "true" || sustained === "false")) timing = { ...timing, sustained: sustained === "true" };
      for (const child of element.childNodes) walk(child, timing, preserve);
    };
    walk(p, null, p.closest('[xml\\:space="preserve"]') !== null);
    const text = parts.map(part => part.text).join("").trim();
    if (!text) continue;
    const lineTime = interval(p);
    const line: LyricLine = { id: "", text, timestamp: lineTime.start };
    const words: LyricWord[] = [];
    let leading = "", complete = true;
    for (const part of parts) {
      if (!part.text.trim()) {
        if (words.length) words[words.length - 1].text += part.text;
        else leading += part.text;
        continue;
      }
      if (part.timing?.start === null || part.timing?.end === null || !part.timing) { complete = false; break; }
      const previous = words.at(-1);
      if (previous && previous.start === part.timing.start && previous.end === part.timing.end && previous.sustained === part.timing.sustained) previous.text += part.text;
      else words.push({ text: leading + part.text, start: part.timing.start, end: part.timing.end,
        ...(part.timing.sustained === undefined ? {} : { sustained: part.timing.sustained }) });
      leading = "";
    }
    if (words.length) { words[0].text = words[0].text.trimStart(); words[words.length - 1].text = words[words.length - 1].text.trimEnd(); }
    if (lyricTiming !== "Line" && complete && hasValidWordTiming({ ...line, words })) line.words = words;
    const { id: _id, ...result } = line;
    lines.push(result);
  }
  if (!lines.length) throw new Error("No readable lyric lines found in this TTML file.");
  return lines.sort((a, b) => (a.timestamp ?? Infinity) - (b.timestamp ?? Infinity));
}
