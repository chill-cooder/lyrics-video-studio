"use client";

import { memo, useMemo } from "react";
import type { LyricLine } from "../lib/lyrics";
import { PlayIcon } from "./FullscreenGlassControls";
import { Button } from "./ui/button";
import { GlassSurface } from "./ui/glass";
import { Select } from "./ui/select";
import { PREVIEW_QUALITY_TIERS, type PreviewQualityTier } from "../lib/previewQuality";

const clock = (seconds: number) => {
  const s = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
};

/** The song drawn as its own lyric lines: one block per line, gaps where nobody sings. */
const LineBlocks = memo(function LineBlocks({ lines, duration, played }: { lines: LyricLine[]; duration: number; played?: boolean }) {
  const blocks = useMemo(() => lines.filter(line => (line.timestamp ?? 0) < duration).map((line, i) => {
    const start = line.timestamp ?? 0, next = lines[i + 1]?.timestamp ?? duration;
    const end = Math.max(start + 0.2, Math.min(next, line.words?.at(-1)?.end ?? start + 6));
    return { id: line.id, left: start / duration * 100, width: Math.max(0.15, (Math.min(end, duration) - start) / duration * 100 - 0.12) };
  }), [lines, duration]);
  return <>{blocks.map(b => <span key={b.id} className={`absolute inset-y-0 rounded-[2px] ${played ? "bg-marigold" : "bg-white/30"}`}
    style={{ left: `${b.left}%`, width: `${b.width}%` }} />)}</>;
});

export default function StudioTransport({ lines, currentTime, duration, isPlaying, hasAudio, bpm, quality, onQualityChange, onToggle, onSeek }: {
  lines: LyricLine[]; currentTime: number; duration: number; isPlaying: boolean; hasAudio: boolean; bpm?: number;
  quality: PreviewQualityTier; onQualityChange: (tier: PreviewQualityTier) => void;
  onToggle: () => void; onSeek: (time: number) => void;
}) {
  const ready = hasAudio && duration > 0;
  const at = ready ? Math.min(100, currentTime / duration * 100) : 0;
  let current = "";
  for (const line of lines) { if ((line.timestamp ?? 0) > currentTime) break; current = line.text; }
  const seekFrom = (event: React.PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    onSeek(Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)) * duration);
  };
  return <GlassSurface as="section" radius={28} aria-label="Playback" className="flex shrink-0 items-center gap-4 px-4 py-3">
    <Button size="icon" className="!h-12 !w-12 shrink-0" onClick={onToggle} disabled={!hasAudio} aria-label={isPlaying ? "Pause" : "Play"}>
      <PlayIcon playing={isPlaying} />
    </Button>
    <div className="min-w-0 flex-1">
      <p className="truncate text-sm text-soft">{!hasAudio ? "Add a song to start playback" : current || (lines.length ? "Intro" : "No timed lyrics yet")}</p>
      <div role="slider" tabIndex={ready ? 0 : -1} aria-label="Song position" aria-disabled={!ready} aria-valuemin={0}
        aria-valuemax={Math.round(duration) || 0} aria-valuenow={Math.round(currentTime)} aria-valuetext={`${clock(currentTime)} of ${clock(duration)}`}
        onPointerDown={event => { if (ready) { event.currentTarget.setPointerCapture(event.pointerId); seekFrom(event); } }}
        onPointerMove={event => { if (ready && event.currentTarget.hasPointerCapture(event.pointerId)) seekFrom(event); }}
        onKeyDown={event => {
          const step = event.key === "ArrowRight" || event.key === "ArrowUp" ? 5 : event.key === "ArrowLeft" || event.key === "ArrowDown" ? -5 : 0;
          const to = event.key === "Home" ? 0 : event.key === "End" ? duration : step ? currentTime + step : undefined;
          if (ready && to !== undefined) { event.preventDefault(); onSeek(Math.max(0, Math.min(duration, to))); }
        }}
        className={`relative mt-1 h-8 touch-none rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-marigold ${ready ? "cursor-pointer" : ""}`}>
        <span className="absolute inset-x-0 top-1/2 h-px bg-line" />
        {ready && <>
          <span className="absolute inset-x-0 inset-y-2"><LineBlocks lines={lines} duration={duration} /></span>
          <span className="absolute inset-x-0 inset-y-2" style={{ clipPath: `inset(0 ${100 - at}% 0 0)` }}>
            <span className="absolute inset-x-0 top-1/2 h-px bg-marigold" /><LineBlocks lines={lines} duration={duration} played /></span>
          <span className="playhead absolute inset-y-0.5 w-0.5 rounded-full bg-fg" style={{ left: `calc(${at}% - 1px)` }} />
        </>}
      </div>
    </div>
    <div className="shrink-0 text-right">
      <p className="font-mono text-sm tabular-nums text-fg">{clock(currentTime)} <span className="text-faint">/ {clock(duration)}</span></p>
      <div className="mt-1 flex items-center justify-end gap-3 text-xs text-faint">
        {bpm ? <span className="tabular-nums max-sm:hidden">{Math.round(bpm)} BPM</span> : null}
        <Select aria-label="Preview quality" title="Preview quality" value={quality} onValueChange={value => onQualityChange(value as PreviewQualityTier)}
          options={PREVIEW_QUALITY_TIERS.map(tier => ({ value: tier.id, label: tier.label }))} />
      </div>
    </div>
  </GlassSurface>;
}
