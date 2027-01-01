"use client";

import { useEffect, useState, type CSSProperties, type ElementType, type HTMLAttributes } from "react";
import { GlassScene, GlassSurface as EngineSurface, preloadGlassEngine, type GlassSceneProps } from "@moerat/liquid-glass/react";

const MODE_KEY = "lyrics-video.glass-mode.v1";
export type GlassMode = "auto" | "full" | "light";

export function readGlassMode(): GlassMode {
  try {
    const saved = localStorage.getItem(MODE_KEY);
    return saved === "full" || saved === "light" ? saved : "auto";
  } catch { return "auto"; }
}
export function saveGlassMode(mode: GlassMode) {
  try { localStorage.setItem(MODE_KEY, mode); } catch { /* The automatic choice still applies. */ }
}

let full: boolean | undefined;
/**
 * Whether to run the WebGL glass engine. The preview already keeps a small graphics card busy, so
 * PCs with four or fewer CPU threads get the same look drawn by CSS and never load the engine.
 * Decided once per page load: switching live would remount the panels and drop the loaded files.
 */
function fullGlass(): boolean {
  if (full === undefined) {
    const mode = readGlassMode();
    full = mode === "auto" ? (navigator.hardwareConcurrency ?? 8) > 4 : mode === "full";
  }
  return full;
}
/** False on the server and for the first client render, so hydration always matches. */
export function useFullGlass(): boolean {
  const [on, setOn] = useState(() => full ?? false);
  useEffect(() => setOn(fullGlass()), []);
  return on;
}

/**
 * A region of Liquid Glass. Everything the glass should bend has to be inside it; mark anything
 * that repaints every frame (the video preview, timeline tracks) with `data-lg-ignore` so
 * playback never triggers a recapture. Portaled overlays need a scene of their own.
 */
export function StudioScene({ className = "", ...props }: GlassSceneProps) {
  const engine = useFullGlass();
  useEffect(() => { if (engine) preloadGlassEngine(); }, [engine]);
  if (engine) return <GlassScene appearance="dark" adaptive={false} tintAmount={0.3} className={`studio-glass ${className}`} {...props} />;
  const { captureRoot, captureClosest, material, appearance, tintAmount, backdrop, telemetry, adaptive, specular, ...div } = props;
  return <div className={`studio-glass ${className}`} {...div} style={{ ...div.style, "--glass-under": backdrop } as CSSProperties} />;
}

type SurfaceProps = HTMLAttributes<HTMLElement> & {
  as?: ElementType; radius?: number | "capsule"; floating?: boolean; enter?: boolean; tint?: string;
};
export function GlassSurface({ as: Tag = "div", radius = 0, floating, enter, tint, className = "", style, ...props }: SurfaceProps) {
  if (useFullGlass()) return <EngineSurface as={Tag as "div"} radius={radius} floating={floating} enter={enter} tint={tint} className={className} style={style} {...props} />;
  return <Tag className={`glass-lite ${floating ? "glass-lite-floating" : ""} ${enter ? "glass-lite-enter" : ""} ${className}`}
    style={{ ...style, borderRadius: radius === "capsule" ? 999 : radius, "--glass-tint": tint }} {...props} />;
}

/** The cover's own colors behind the studio, which is what gives the glass something to refract. */
export function StudioBackdrop({ colors, imageUrl }: { colors: string[]; imageUrl: string | null }) {
  const [a = "#6d3f8f", b = "#b3541e", c = "#23507f", d = "#7a2348"] = colors;
  return <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 overflow-hidden bg-stage">
    {imageUrl
      ? <img src={imageUrl} alt="" className="h-full w-full object-cover" />
      : <div className="h-full w-full" style={{ backgroundImage: [
        `radial-gradient(circle at 8% 4%, ${a}, transparent 48%)`, `radial-gradient(circle at 96% 12%, ${b}, transparent 42%)`,
        `radial-gradient(circle at 78% 98%, ${c}, transparent 52%)`, `radial-gradient(circle at 12% 100%, ${d}, transparent 44%)`].join(",") }} />}
    <div className="absolute inset-0 bg-stage/45" />
  </div>;
}

/** Glass controls that use Space or arrows themselves, so global shortcuts must leave them alone. */
export function isGlassControl(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('select,[type="range"],[role="switch"],[role="slider"],[role="radio"],[role="tab"],[role="option"],[role="listbox"],[data-lg-select-trigger]') !== null;
}
