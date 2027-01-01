"use client";

import { memo } from "react";
import type { LyricLine } from "../lib/lyrics";
import { normalizeLyricScrollSpeed, normalizeLyricScrollStyle, type LyricSettings } from "../lib/lyricSettings";
import { lyricTempoPace } from "../lib/lyricMotion";
import LyricHighlightControls from "./LyricHighlightControls";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Slider } from "./ui/slider";
import { Switch } from "./ui/switch";
import { Segmented } from "./ui/segmented";

function Range({ label, value, shown, min, max, step, low, high, onChange }: {
  label: string; value: number; shown: string; min: number; max: number; step: number; low?: string; high?: string; onChange: (value: number) => void;
}) {
  return <div className="text-sm">
    <span className="mb-1 flex justify-between gap-3"><span>{label}</span><span className="font-mono text-xs tabular-nums text-soft">{shown}</span></span>
    <Slider aria-label={label} min={min} max={max} step={step} value={value} onValueChange={onChange} />
    {low && <span className="flex justify-between text-xs text-faint"><span>{low}</span><span>{high}</span></span>}
  </div>;
}

// Playback re-renders the page several times a second; these controls only change with their props.
export default memo(function LyricStyleControls({ lines, settings, bpm, onChange }: {
  lines: LyricLine[]; settings: LyricSettings; bpm?: number; onChange: (settings: LyricSettings) => void;
}) {
  const set = <K extends keyof LyricSettings>(key: K, value: LyricSettings[K]) => onChange({ ...settings, [key]: value });
  const speed = normalizeLyricScrollSpeed(settings.scrollSpeed), matching = settings.scrollWithBpm !== false;
  return <>
    <Card>
      <CardHeader><CardTitle>Scroll</CardTitle></CardHeader>
      <CardContent className="space-y-5">
        <Range label="Scroll speed" value={speed} shown={`${Math.round(speed * 100)}%`} min={0.5} max={1.5} step={0.05} low="Calmer" high="Faster"
          onChange={value => set("scrollSpeed", value)} />
        <label className="flex items-start gap-3 text-sm">
          <Switch className="mt-0.5" checked={matching} onCheckedChange={on => set("scrollWithBpm", on)} />
          <span>Match the song&apos;s BPM
            <span className="block text-xs text-faint">{!matching ? "Every song scrolls at the same speed."
              : bpm ? `${Math.round(bpm)} BPM sets ${lyricTempoPace(bpm).toFixed(2)}×. The slider adjusts it from there.` : "Waiting for a song to be analyzed."}</span></span>
        </label>
        <Range label="Lyric scroll spring" value={settings.scrollSpring}
          shown={`${settings.scrollSpring < 0.35 ? "Fluid" : settings.scrollSpring > 0.7 ? "Snappy" : "Balanced"} (${settings.scrollSpring.toFixed(2)})`}
          min={0.1} max={1} step={0.05} low="Soft / slow" high="Stiff / snappy" onChange={value => set("scrollSpring", value)} />
        <Range label="Line stagger (ms)" value={settings.lineStaggerMs ?? 50} shown={`${settings.lineStaggerMs ?? 50} ms`} min={0} max={120} step={5}
          low="Together" high="More cascade" onChange={value => set("lineStaggerMs", value)} />
        {settings.highlightMode === "word" && <div className="flex items-center justify-between gap-3 text-sm">Scroll style
          <Segmented aria-label="Scroll style" className="max-w-48" value={normalizeLyricScrollStyle(settings.scrollStyle)} onValueChange={value => set("scrollStyle", value)}
            options={[{ value: "polished", label: "Polished" }, { value: "classic", label: "Classic" }]} /></div>}
      </CardContent>
    </Card>
    <Card>
      <CardHeader><CardTitle>Text</CardTitle></CardHeader>
      <CardContent className="space-y-5">
        <Range label="Text size" value={settings.fontSize} shown={`${settings.fontSize}px`} min={20} max={100} step={1} onChange={value => set("fontSize", value)} />
        <Range label="Lyric block size" value={settings.displayScale} shown={`${Math.round(settings.displayScale * 100)}%`} min={0.7} max={1.5} step={0.05} onChange={value => set("displayScale", value)} />
        <Range label="Height of the active line" value={settings.activeLinePosition ?? 50} shown={`${settings.activeLinePosition ?? 50}%`} min={30} max={60} step={1}
          low="Higher" high="Lower" onChange={value => set("activeLinePosition", value)} />
      </CardContent>
    </Card>
    <Card>
      <CardHeader><CardTitle>Highlighting</CardTitle></CardHeader>
      <CardContent>
        <LyricHighlightControls lines={lines} mode={settings.highlightMode} sustainMode={settings.sustainMode} wipeMode={settings.wipeMode}
          syncOffsetMs={settings.syncOffsetMs} onWipeModeChange={value => set("wipeMode", value)} onSyncOffsetChange={value => set("syncOffsetMs", value)}
          onSustainModeChange={value => set("sustainMode", value)} onChange={value => set("highlightMode", value)} />
      </CardContent>
    </Card>
    <Card>
      <CardHeader><CardTitle>Instrumentals</CardTitle></CardHeader>
      <CardContent>
        <label className="flex items-start gap-3 text-sm">
          <Switch className="mt-0.5" checked={settings.interludeEffect !== false} onCheckedChange={on => set("interludeEffect", on)} />
          <span>Show beat rings when nobody is singing
            <span className="block text-xs text-faint">Appears in gaps of 5 seconds or more and fills up as the vocals come back.</span></span>
        </label>
      </CardContent>
    </Card>
    {process.env.NODE_ENV !== "production" && <Card><CardHeader><CardTitle>Developer</CardTitle></CardHeader><CardContent className="space-y-2 text-sm text-soft">
      <label className="flex gap-3"><Switch checked={settings.debugLyricSpring ?? false} onCheckedChange={on => set("debugLyricSpring", on)} />Log lyric spring measurements</label>
      <label className="flex gap-3"><Switch checked={settings.debugLayout ?? false} onCheckedChange={on => set("debugLayout", on)} />Show lyric layout guides</label>
    </CardContent></Card>}
  </>;
});
