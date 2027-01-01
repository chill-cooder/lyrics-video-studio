"use client";

import { useEffect, useState } from "react";
import { Segmented } from "./ui/segmented";
import { readGlassMode, saveGlassMode, useFullGlass, type GlassMode } from "./ui/glass";

export default function GlassModeControl() {
  const [mode, setMode] = useState<GlassMode>("auto"), [changed, setChanged] = useState(false);
  const engine = useFullGlass();
  useEffect(() => setMode(readGlassMode()), []);
  return <div className="space-y-2 border-t border-white/10 px-5 py-5">
    <p className="text-sm font-semibold text-fg">Glass effects</p>
    <Segmented<GlassMode> aria-label="Glass effects" value={mode} onValueChange={next => { setMode(next); saveGlassMode(next); setChanged(true); }}
      options={[{ value: "auto", label: "Auto" }, { value: "light", label: "Light" }, { value: "full", label: "Full" }]} />
    <p role="status" className="text-xs text-soft">{changed ? "Saved. This applies the next time you open the studio."
      : engine ? "Full glass is on. Choose Light if the studio feels slow." : "Light glass is on, which keeps the preview smooth on this computer."}</p>
  </div>;
}
