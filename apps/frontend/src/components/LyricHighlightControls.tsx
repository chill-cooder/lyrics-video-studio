"use client";

import { useId, useMemo } from "react";
import type { LyricLine } from "../lib/lyrics";
import { normalizeLyricSyncOffset, type LyricSettings } from "../lib/lyricSettings";
import { hasValidWordTiming } from "../lib/wordTiming";
import { Segmented } from "./ui/segmented";
import { Slider } from "./ui/slider";

export default function LyricHighlightControls({ lines, mode = "line", onChange, sustainMode = "manual", onSustainModeChange, wipeMode = "exact", onWipeModeChange, syncOffsetMs, onSyncOffsetChange }: {
  lines: LyricLine[]; mode?: LyricSettings["highlightMode"]; onChange: (mode: "line" | "word") => void;
  sustainMode?: "manual" | "auto"; onSustainModeChange?: (mode: "manual" | "auto") => void;
  wipeMode?: "fast" | "exact"; onWipeModeChange?: (mode: "fast" | "exact") => void;
  syncOffsetMs?: number; onSyncOffsetChange?: (value: number) => void;
}) {
  const id = useId();
  const count = useMemo(() => lines.filter(hasValidWordTiming).length, [lines]);
  const effective = count > 0 ? mode : "line";
  const title = "mb-2 text-sm font-medium";
  return <div className="flex flex-col gap-4 text-xs" aria-describedby={`${id}-help`}>
    <Segmented aria-label="Lyric highlighting" value={effective} onValueChange={onChange}
      options={[{ value: "line", label: "Line by line" }, { value: "word", label: "Word by word", disabled: !count }]} />
    {onSustainModeChange && <div><p className={title}>Sustain effects</p>
      <Segmented aria-label="Sustain effects" value={sustainMode} onValueChange={onSustainModeChange}
        options={[{ value: "manual", label: "Manual" }, { value: "auto", label: "Auto" }]} /></div>}
    {onWipeModeChange && <div><p className={title}>Highlight timing</p>
      <Segmented aria-label="Highlight timing" value={wipeMode} onValueChange={onWipeModeChange}
        options={[{ value: "fast", label: "Fast" }, { value: "exact", label: "Exact" }]} /></div>}
    {onSyncOffsetChange && <div>
      <span className="mb-1 flex justify-between text-sm"><span>Sync offset</span><span className="font-mono text-xs tabular-nums text-soft">{normalizeLyricSyncOffset(syncOffsetMs)} ms</span></span>
      <Slider aria-label="Sync offset" min={-300} max={300} step={1} value={normalizeLyricSyncOffset(syncOffsetMs)} onValueChange={onSyncOffsetChange} />
      <span className="text-faint">Positive values highlight words earlier. Applies to Word-by-Word mode.</span>
    </div>}
    <p id={`${id}-help`} className="text-faint">{!count
      ? "Word highlighting requires valid word timestamps in enhanced LRC or TTML."
      : count < lines.length ? `${count} of ${lines.length} lines have word timing. Other lines use line highlighting.`
        : "Word timestamps detected. Both highlighting modes are available."}</p>
  </div>;
}
