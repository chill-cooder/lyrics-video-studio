"use client";

import { GlassSwitch } from "@moerat/liquid-glass/react";
import { useFullGlass } from "./glass";

type SwitchProps = { checked: boolean; onCheckedChange?: (checked: boolean) => void; disabled?: boolean; className?: string; "aria-label"?: string };

export function Switch(props: SwitchProps) {
  if (useFullGlass()) return <GlassSwitch {...props} />;
  const { checked, onCheckedChange, className = "", ...rest } = props;
  return <button type="button" role="switch" aria-checked={checked} onClick={() => onCheckedChange?.(!checked)} className={`glass-lite-switch ${className}`} {...rest}><span /></button>;
}
