"use client";

import { memo } from "react";
import type { VisualizerSettings } from "../lib/visualizerTypes";
import { DEFAULT_VISUALIZER_SETTINGS } from "../lib/visualizerSettings";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "./ui/card";
import { Slider } from "./ui/slider";
import { Switch } from "./ui/switch";

interface VisualizerControlsProps {
  settings: VisualizerSettings;
  onChange: (settings: VisualizerSettings) => void;
}

function ResetIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-4 w-4">
      <path strokeLinecap="round" strokeLinejoin="round" d="M3 12a9 9 0 1 0 3-6.7" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M3 4v6h6" />
    </svg>
  );
}

function percent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

function VisualizerControls({ settings, onChange }: VisualizerControlsProps) {
  const update = <K extends keyof VisualizerSettings>(
    key: K,
    value: VisualizerSettings[K],
  ) => {
    onChange({ ...settings, [key]: value });
  };

  const slider = (
    label: string,
    key: "intensity" | "opacity" | "width" | "height" | "positionX" | "positionY",
    min: number,
    max: number,
    step: number,
  ) => (
    <div className={`space-y-1 ${!settings.enabled ? "opacity-45" : ""}`}>
      <span className="flex items-center justify-between gap-3 text-xs font-medium text-soft">
        <span>{label}</span>
        <span className="font-mono text-[11px] text-faint">{percent(settings[key])}</span>
      </span>
      <Slider
        min={min}
        max={max}
        step={step}
        value={settings[key]}
        disabled={!settings.enabled}
        onValueChange={value => update(key, value)}
        aria-label={label}
      />
    </div>
  );

  return (
    <div>
      <Card>
        <CardHeader>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <CardTitle>Flow lines</CardTitle>
              <CardDescription className="mt-1">
                Six rounded flow columns shaped by the track&apos;s frequency and rhythm.
              </CardDescription>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                className="spring-press rounded-full p-1.5 text-faint hover:bg-raised hover:text-marigold disabled:opacity-40"
                disabled={
                  settings.width === DEFAULT_VISUALIZER_SETTINGS.width &&
                  settings.height === DEFAULT_VISUALIZER_SETTINGS.height &&
                  settings.positionX === DEFAULT_VISUALIZER_SETTINGS.positionX &&
                  settings.positionY === DEFAULT_VISUALIZER_SETTINGS.positionY
                }
                onClick={() => onChange({ ...settings, width: DEFAULT_VISUALIZER_SETTINGS.width, height: DEFAULT_VISUALIZER_SETTINGS.height, positionX: DEFAULT_VISUALIZER_SETTINGS.positionX, positionY: DEFAULT_VISUALIZER_SETTINGS.positionY })}
                aria-label="Reset visualizer size and position"
                title="Reset visualizer size and position"
              >
                <ResetIcon />
              </button>
              <label className="flex items-center gap-2 text-xs font-medium text-soft">
                <Switch
                  checked={settings.enabled}
                  onCheckedChange={on => update("enabled", on)}
                  aria-label="Six Flow Lines enabled"
                />
                {settings.enabled ? "Enabled" : "Disabled"}
              </label>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-3.5">
          {slider("Intensity", "intensity", 0, 1.5, 0.01)}
          {slider("Opacity", "opacity", 0, 1, 0.01)}
          <div className="rounded-2xl border border-white/10 bg-white/[0.05] p-3.5">
            <p className="mb-3 text-sm font-semibold text-fg">Visualizer box</p>
            <div className="space-y-3.5">
              {slider("Box width", "width", 0.2, 0.95, 0.01)}
              {slider("Box height", "height", 0.16, 0.8, 0.01)}
              {slider("Move horizontally", "positionX", 0, 1, 0.01)}
              {slider("Move vertically", "positionY", 0, 1, 0.01)}
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

export default memo(VisualizerControls);
