"use client";

import { GlassSegmented, GlassSegmentedItem } from "@moerat/liquid-glass/react";
import { useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { useFullGlass } from "./glass";

type Option<T extends string> = { value: T; label: string; disabled?: boolean };
type SegmentedProps<T extends string> = {
  value: T; options: readonly Option<T>[]; onValueChange: (value: T) => void; className?: string; disabled?: boolean; "aria-label": string;
  /** Tabs control `panel-<value>` and are labelled `tab-<value>`. Default: a choice of one. */
  kind?: "tabs" | "radio";
};

export function Segmented<T extends string>({ kind = "radio", ...props }: SegmentedProps<T>) {
  const tab = (value: T) => kind === "tabs" ? { id: `tab-${value}`, "aria-controls": `panel-${value}`, className: "!flex-auto" } : {};
  if (!useFullGlass()) return <LightSegmented kind={kind} {...props} tab={tab} />;
  const { value, options, onValueChange, className = "", ...rest } = props;
  return <GlassSegmented kind={kind} value={value} onValueChange={next => onValueChange(next as T)} className={`w-full text-xs font-medium text-soft ${className}`} {...rest}>
    {options.map(option => <GlassSegmentedItem key={option.value} value={option.value} disabled={option.disabled} {...tab(option.value)}>{option.label}</GlassSegmentedItem>)}
  </GlassSegmented>;
}

/** The pill is one element moved by a CSS spring; layout is read only when the choice changes. */
function LightSegmented<T extends string>({ kind, value, options, onValueChange, className = "", disabled, tab, ...rest }: SegmentedProps<T> & {
  kind: "tabs" | "radio"; tab: (value: T) => { id?: string; "aria-controls"?: string; className?: string };
}) {
  const bar = useRef<HTMLDivElement>(null), pill = useRef<HTMLSpanElement>(null);
  const labels = options.map(option => option.label).join("\n");
  useLayoutEffect(() => {
    const root = bar.current, mark = pill.current;
    if (!root || !mark) return;
    const place = () => {
      const chosen = root.querySelector<HTMLElement>('[data-chosen="true"]');
      mark.style.opacity = chosen ? "1" : "0";
      if (!chosen?.offsetWidth) return;
      mark.style.width = `${chosen.offsetWidth}px`;
      mark.style.transform = `translateX(${chosen.offsetLeft}px)`;
    };
    place();
    const observer = new ResizeObserver(place); // Also places the pill when a hidden panel opens.
    observer.observe(root);
    return () => observer.disconnect();
  }, [value, labels]);
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const open = options.filter(option => !option.disabled), at = open.findIndex(option => option.value === value);
    const to = event.key === "Home" ? 0 : event.key === "End" ? open.length - 1
      : event.key === "ArrowRight" || event.key === "ArrowDown" ? (at + 1) % open.length
      : event.key === "ArrowLeft" || event.key === "ArrowUp" ? (at - 1 + open.length) % open.length : -1;
    const next = open[to];
    if (!next || disabled) return;
    event.preventDefault(); onValueChange(next.value);
    bar.current?.querySelector<HTMLElement>(`[data-value="${CSS.escape(next.value)}"]`)?.focus();
  };
  const none = !options.some(option => option.value === value);
  return <div ref={bar} role={kind === "tabs" ? "tablist" : "radiogroup"} onKeyDown={move} className={`glass-lite-segmented w-full text-xs font-medium text-soft ${className}`} {...rest}>
    <span ref={pill} aria-hidden className="glass-lite-pill" />
    {options.map((option, i) => {
      const chosen = option.value === value, { className: extra = "", ...ids } = tab(option.value);
      return <button key={option.value} type="button" role={kind === "tabs" ? "tab" : "radio"} data-value={option.value} data-chosen={chosen} disabled={disabled || option.disabled}
        {...(kind === "tabs" ? { "aria-selected": chosen } : { "aria-checked": chosen })} tabIndex={chosen || none && i === 0 ? 0 : -1}
        className={extra} {...ids} onClick={() => onValueChange(option.value)}>{option.label}</button>;
    })}
  </div>;
}
