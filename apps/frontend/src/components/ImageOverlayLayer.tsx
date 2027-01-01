"use client";

import React, { useMemo } from "react";
import { activeImageClips, type ImageAsset, type ImageClip } from "../lib/imageAssets";

/* ------------------------------------------------------------------ */
/*  ImageOverlayLayer — renders placed V2 image clips as overlays on   */
/*  the video canvas during their active time range. Shared by all     */
/*  three video surfaces (editor preview, main preview, fullscreen)    */
/*  so placed images appear everywhere consistently.                   */
/*                                                                     */
/*  Placement v1: top-right corner, ~24% width, stacked vertically     */
/*  when concurrent. Fancy placement/transform controls are a future   */
/*  refinement. currentTime is PROJECT time (see lib/imageAssets).     */
/* ------------------------------------------------------------------ */

interface ImageOverlayLayerProps {
  clips: ImageClip[];
  assets: ImageAsset[];
  /** Project-time seconds. */
  currentTime: number;
}

const OVERLAY_WIDTH_PCT = 24;
const OVERLAY_GAP_PCT = 2;
const OVERLAY_TOP_PCT = 6;
const OVERLAY_RIGHT_PCT = 5;

export default function ImageOverlayLayer({
  clips,
  assets,
  currentTime,
}: ImageOverlayLayerProps) {
  const active = useMemo(
    () => activeImageClips(clips, currentTime),
    [clips, currentTime]
  );

  if (active.length === 0) return null;

  const byId = new Map(assets.map((a) => [a.id, a]));

  return (
    <>
      {active.map((clip, index) => {
        const asset = byId.get(clip.assetId);
        if (!asset) return null;
        return (
          <img
            key={clip.id}
            src={asset.url}
            alt={asset.name}
            draggable={false}
            className="pointer-events-none absolute z-[15] rounded-md object-contain shadow-lg shadow-black/50 ring-1 ring-white/25 bg-black/30"
            style={{
              width: `${OVERLAY_WIDTH_PCT}%`,
              top: `${OVERLAY_TOP_PCT + index * (OVERLAY_GAP_PCT + 12)}%`,
              right: `${OVERLAY_RIGHT_PCT}%`,
              maxHeight: "60%",
            }}
          />
        );
      })}
    </>
  );
}
