"use client";

import { GlassSlider, type GlassSliderProps } from "@moerat/liquid-glass/react";
import type { CSSProperties } from "react";
import { useFullGlass } from "./glass";

// Steps like .05 leave binary noise (0.15000000000000002) that would defeat "is this the default?".
const clean = (value: number) => Number(value.toFixed(6));

type SliderProps = Pick<GlassSliderProps, "min" | "max" | "step" | "disabled" | "className" | "getValueText" | "aria-label" | "onValueChange" | "onValueCommit"> & { value: number };

export function Slider({ onValueChange, onValueCommit, ...props }: SliderProps) {
  if (useFullGlass()) return <GlassSlider {...props} onValueChange={value => onValueChange?.(clean(value))} onValueCommit={value => onValueCommit?.(clean(value))} />;
  const { value, min = 0, max = 100, step = 1, className = "", getValueText, ...rest } = props;
  const commit = (event: { currentTarget: HTMLInputElement }) => onValueCommit?.(clean(event.currentTarget.valueAsNumber));
  return <input type="range" {...rest} value={value} min={min} max={max} step={step} aria-valuetext={getValueText?.(value)}
    className={`glass-lite-slider block w-full ${className}`} style={{ "--at": Math.max(0, Math.min(1, (value - min) / (max - min))) } as CSSProperties}
    onChange={event => onValueChange?.(clean(event.currentTarget.valueAsNumber))} onPointerUp={commit} onKeyUp={commit} onBlur={commit} />;
}
