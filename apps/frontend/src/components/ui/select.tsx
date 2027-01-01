"use client";

import { GlassSelect, GlassSelectOption, GlassSelectPopup, GlassSelectTrigger } from "@moerat/liquid-glass/react";
import { useFullGlass } from "./glass";

export function Select({ value, options, onValueChange, disabled, size = "sm", className = "", ...props }: {
  value: string; options: readonly { value: string; label: string; disabled?: boolean }[]; onValueChange: (value: string) => void;
  disabled?: boolean; size?: "sm" | "default"; className?: string; "aria-label": string; title?: string;
}) {
  if (!useFullGlass()) return <select value={value} disabled={disabled} onChange={event => onValueChange(event.target.value)}
    className={`glass-lite-select text-fg ${size === "sm" ? "h-[30px] text-[13px]" : "h-9 text-sm"} ${className}`} {...props}>
    {options.map(option => <option key={option.value} value={option.value} disabled={option.disabled}>{option.label}</option>)}
  </select>;
  return <GlassSelect value={value} onValueChange={onValueChange} disabled={disabled}>
    <GlassSelectTrigger size={size} className={`text-fg ${className}`} {...props} />
    <GlassSelectPopup radius={20} maxHeight={320}>
      {options.map(option => <GlassSelectOption key={option.value} value={option.value} disabled={option.disabled}>{option.label}</GlassSelectOption>)}
    </GlassSelectPopup>
  </GlassSelect>;
}
