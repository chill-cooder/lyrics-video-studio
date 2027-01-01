"use client";

import { useEffect, useId } from "react";
import {
  isMotionValue,
  motion,
  useMotionValue,
  useTransform,
  type MotionValue,
} from "framer-motion";

// ---------------------------------------------------------------------------
// TracedLine — reusable "traveling light along a path" primitive.
// Presentational: the caller owns timing by driving `progress` (0..1),
// either as a static number or a framer MotionValue for per-frame updates.
// Current path shape: "frame-border" — new shapes extend the union + a case
// below without changing the props surface.
//
// Frame-border choreography (75/25 race meeting at the bottom-left corner):
//   head A — starts top-left, sweeps 75% of the perimeter (TL → TR → BR → BL)
//   head B — starts bottom-right, sweeps the remaining 25% (BR → BL)
// Visual treatment: each stroke is a soft under-glow + thin bright core with
// a gradient that fades the tail and peaks at the head, plus a small bright
// head "point of light" riding the leading tip (HTML divs so the glow reads
// in px, undistorted by the non-uniform viewBox scaling).
// ---------------------------------------------------------------------------

export type TracedLinePath = "frame-border";

export interface TracedLineProps {
  /** Palette stops blended into the stroke gradient (tail end). */
  colors: string[];
  /** 0..1 — how much of the path is traced. Externally driven. */
  progress: number | MotionValue<number>;
  /** Path shape. Only "frame-border" exists for now. */
  path: TracedLinePath;
  /** Core stroke thickness in viewBox units (×4 is the under-glow width). */
  strokeWidth?: number;
  /** Under-glow layer + bright traveling head points. */
  glow?: boolean;
  /** The single "light source" color: head glow + head end of gradients. */
  headColor?: string;
  className?: string;
}

// 16:9 viewBox so the padded border stays visually uniform on a 16:9 frame.
const BOX_W = 100;
const BOX_H = 56.25;
const PAD = 1.5;
const LO_X = PAD;
const HI_X = BOX_W - PAD;
const LO_Y = PAD;
const HI_Y = BOX_H - PAD;

// Perimeter-split choreography (pathLength normalizes these to percent).
const HEAD_A_SWEEP = 75;
const HEAD_B_START = 50; // BR in TL-based perimeter coordinates
const HEAD_B_SWEEP = 25;

// Two full-perimeter paths with opposite orientations (per the choreography):
// A: TL → TR → BR → BL → TL ; B: BR → BL → TL → TR → BR
const PATH_A_D = `M ${LO_X} ${LO_Y} H ${HI_X} V ${HI_Y} H ${LO_X} Z`;
const PATH_B_D = `M ${HI_X} ${HI_Y} H ${LO_X} V ${LO_Y} H ${HI_X} Z`;

/** Point on the padded frame perimeter for path position u ∈ [0, 100). */
function frameBorderPos(u: number): [number, number] {
  const p = ((u % 100) + 100) % 100;
  if (p < 25) {
    const t = p / 25;
    return [LO_X + t * (HI_X - LO_X), LO_Y];
  }
  if (p < 50) {
    const t = (p - 25) / 25;
    return [HI_X, LO_Y + t * (HI_Y - LO_Y)];
  }
  if (p < 75) {
    const t = (p - 50) / 25;
    return [HI_X - t * (HI_X - LO_X), HI_Y];
  }
  const t = (p - 75) / 25;
  return [LO_X, HI_Y - t * (HI_Y - LO_Y)];
}

/** viewBox position → CSS percent within the frame box. */
function posToPct(x: number, y: number): [number, number] {
  return [x, (y / BOX_H) * 100];
}

export default function TracedLine({
  colors,
  progress,
  path,
  strokeWidth = 0.6,
  glow = true,
  headColor,
  className = "",
}: TracedLineProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const gradAId = `tracedline-gradA-${uid}`;
  const gradBId = `tracedline-gradB-${uid}`;
  const blurId = `tracedline-soft-${uid}`;

  // Accept either an external MotionValue (per-frame control, zero re-render)
  // or a plain number (wrapped in an internal, synced MotionValue).
  const internalProgress = useMotionValue(
    typeof progress === "number" ? progress : 0
  );
  useEffect(() => {
    if (typeof progress === "number") internalProgress.set(progress);
  }, [progress, internalProgress]);
  const progressMV = isMotionValue(progress) ? progress : internalProgress;

  const stops = colors.length > 0 ? colors : ["#7c3aed", "#ec4899"];
  const tailColor = stops[Math.min(1, stops.length - 1)] ?? stops[0];
  const midColor = stops[0];
  const heroColor = headColor ?? stops[stops.length - 1] ?? "#ec4899";

  // Head A: drawn segment grows [0, 75p] from TL on path A.
  const dasharrayA = useTransform(
    progressMV,
    (p) => `${Math.max(0, p) * HEAD_A_SWEEP} 200`
  );
  // Head B: drawn segment grows [BR → BL] from B's path start (pos 0 = BR).
  const dasharrayB = useTransform(
    progressMV,
    (p) => `${Math.max(0, p) * HEAD_B_SWEEP} 200`
  );

  // Traveling head points (percent strings for HTML divs).
  const headAPos = useTransform(progressMV, (p) =>
    frameBorderPos(p * HEAD_A_SWEEP)
  );
  const headBPos = useTransform(progressMV, (p) =>
    frameBorderPos(HEAD_B_START + p * HEAD_B_SWEEP)
  );
  const headALeft = useTransform(headAPos, (pt) => `${posToPct(pt[0], pt[1])[0]}%`);
  const headATop = useTransform(headAPos, (pt) => `${posToPct(pt[0], pt[1])[1]}%`);
  const headBLeft = useTransform(headBPos, (pt) => `${posToPct(pt[0], pt[1])[0]}%`);
  const headBTop = useTransform(headBPos, (pt) => `${posToPct(pt[0], pt[1])[1]}%`);

  // Silence unused-param warnings if more shapes arrive later.
  void path;

  return (
    <div className={`pointer-events-none absolute inset-0 ${className}`} aria-hidden>
      <svg className="absolute inset-0 h-full w-full" viewBox={`0 0 ${BOX_W} ${BOX_H}`} preserveAspectRatio="none">
        <defs>
          {/* Tail → head gradient along each head's travel direction, so the
              trail fades behind while the tip sits at full hero intensity. */}
          <linearGradient id={gradAId} x1="0%" y1="0%" x2="25%" y2="100%">
            <stop offset="0%" stopColor={tailColor} stopOpacity="0.08" />
            <stop offset="55%" stopColor={midColor} stopOpacity="0.55" />
            <stop offset="100%" stopColor={heroColor} stopOpacity="1" />
          </linearGradient>
          <linearGradient id={gradBId} x1="100%" y1="100%" x2="0%" y2="100%">
            <stop offset="0%" stopColor={tailColor} stopOpacity="0.08" />
            <stop offset="100%" stopColor={heroColor} stopOpacity="1" />
          </linearGradient>
          <filter id={blurId} x="-30%" y="-30%" width="160%" height="160%">
            <feGaussianBlur stdDeviation="1.4" />
          </filter>
        </defs>

        {/* Soft under-glow layer (wider, blurred, dim). */}
        {glow && (
          <g filter={`url(#${blurId})`} opacity="0.35">
            <motion.path
              d={PATH_A_D}
              pathLength={100}
              fill="none"
              stroke={`url(#${gradAId})`}
              strokeWidth={strokeWidth * 4}
              strokeLinecap="round"
              strokeDashoffset={0}
              style={{ strokeDasharray: dasharrayA }}
            />
            <motion.path
              d={PATH_B_D}
              pathLength={100}
              fill="none"
              stroke={`url(#${gradBId})`}
              strokeWidth={strokeWidth * 4}
              strokeLinecap="round"
              strokeDashoffset={0}
              style={{ strokeDasharray: dasharrayB }}
            />
          </g>
        )}

        {/* Bright cores. */}
        <motion.path
          d={PATH_A_D}
          pathLength={100}
          fill="none"
          stroke={`url(#${gradAId})`}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDashoffset={0}
          style={{ strokeDasharray: dasharrayA }}
        />
        <motion.path
          d={PATH_B_D}
          pathLength={100}
          fill="none"
          stroke={`url(#${gradBId})`}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDashoffset={0}
          style={{ strokeDasharray: dasharrayB }}
        />
      </svg>

      {/* Traveling head points of light (HTML so the glow stays in px). */}
      {glow && (
        <>
          <motion.div
            className="absolute h-2 w-2 rounded-full"
            style={{
              left: headALeft,
              top: headATop,
              x: "-50%",
              y: "-50%",
              backgroundColor: heroColor,
              boxShadow: `0 0 12px 3px ${heroColor}, 0 0 26px 8px ${heroColor}44`,
            }}
          />
          <motion.div
            className="absolute h-2 w-2 rounded-full"
            style={{
              left: headBLeft,
              top: headBTop,
              x: "-50%",
              y: "-50%",
              backgroundColor: heroColor,
              boxShadow: `0 0 12px 3px ${heroColor}, 0 0 26px 8px ${heroColor}44`,
            }}
          />
        </>
      )}
    </div>
  );
}
