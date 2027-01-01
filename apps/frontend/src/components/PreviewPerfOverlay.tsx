"use client";

import { useEffect, useState } from "react";
import { previewPerfSnapshot, setPreviewPerfEnabled } from "../lib/previewPerf";

export default function PreviewPerfOverlay() {
  const [snapshot, setSnapshot] = useState(() => previewPerfSnapshot());
  useEffect(() => {
    setPreviewPerfEnabled(true);
    console.info("[preview-path]", {
      scheduler: "clock -> beat -> lyrics -> ambient",
      ambientRenderers: Array.from(document.querySelectorAll("[data-ambient-renderer]"),
        element => element.getAttribute("data-ambient-renderer")),
    });
    const id = window.setInterval(() => setSnapshot(previewPerfSnapshot()), 500);
    return () => { window.clearInterval(id); setPreviewPerfEnabled(false); };
  }, []);
  const n = (value: number) => value.toFixed(1);
  const changes = snapshot.lineChanges;
  const sorted = changes.map(change => change.worstMs).sort((a, b) => a - b);
  const median = sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)]! : 0;
  const worst = sorted.at(-1) ?? 0;
  return <div data-preview-perf role="status" className="pointer-events-none fixed left-3 top-3 z-[220] rounded-lg bg-black/85 p-3 font-mono text-xs leading-5 text-white shadow-lg">
    <div>rAF Δ {n(snapshot.deltaMs)} ms · avg {n(snapshot.fps)} fps</div>
    <div>p95 {n(snapshot.p95Ms)} ms · p99 {n(snapshot.p99Ms)} ms</div>
    <div>last 10s: &gt;16.7 {snapshot.over16_7} · &gt;13.3 {snapshot.over13_3} / {snapshot.frames}</div>
    <div>lyric {n(snapshot.phases["lyric update"])} ms · ambient {n(snapshot.phases["ambient render"])} ms · beat {n(snapshot.phases["beat sync"])} ms</div>
    <div>GPU ambient: {snapshot.gpu.samples ? `${snapshot.gpu.medianMs.toFixed(3)} ms median · ${snapshot.gpu.p95Ms.toFixed(3)} ms p95` : snapshot.gpu.status} ({snapshot.gpu.samples} samples)</div>
    <div>line +800ms ({changes.length}/10): median worst {n(median)} · worst {n(worst)} ms</div>
    <div>&gt;13.3 per change {changes.map(c => c.over13_3).join(", ") || "—"} · {snapshot.observerType}</div>
    {changes.at(-1) && <div>last worst: {Object.entries(changes.at(-1)!.worstPhases).map(([key, value]) => `${key} ${n(value)}`).join(" · ")}</div>}
  </div>;
}
