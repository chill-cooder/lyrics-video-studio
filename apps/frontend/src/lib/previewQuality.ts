// Preview quality tiers for the live in-browser preview. These control the
// canvas backing-store resolution only (sharper pixels in the same CSS box);
// they have nothing to do with any export/render pipeline.

export type PreviewQualityTier = "1080p" | "2k" | "4k";

export interface PreviewQualityTierInfo {
  id: PreviewQualityTier;
  label: string;
  /** Target frame height in pixels (16:9 width implied: 1920/2560/3840). */
  height: number;
}

export const PREVIEW_QUALITY_TIERS: readonly PreviewQualityTierInfo[] = [
  { id: "1080p", label: "1080p", height: 1080 },
  { id: "2k", label: "2K", height: 1440 },
  { id: "4k", label: "4K", height: 2160 },
];

export const DEFAULT_PREVIEW_QUALITY: PreviewQualityTier = "1080p";

export function tierInfo(tier: PreviewQualityTier): PreviewQualityTierInfo {
  return (
    PREVIEW_QUALITY_TIERS.find((t) => t.id === tier) ??
    PREVIEW_QUALITY_TIERS[0]
  );
}

/**
 * Backing-store scale for a canvas layer rendered in CSS-pixel space:
 * canvas.width = cssWidth * scale, then ctx.setTransform(scale, ...).
 *
 * The tier contributes targetHeight / cssHeight (proportional to the layer's
 * actual aspect, so a 16:9 fullscreen box at 1080p gets a true 1920x1080
 * buffer), and the device pixel ratio is applied on top as a floor (still
 * capped at 2 as before) so a high-DPI view never falls below native
 * sharpness. The result is always >= 1, so CSS size and internal size never
 * diverge below 1:1.
 *
 * Tier-driven upscale is gated behind `allowTierUpscale`: bounded previews
 * (the small card preview) must keep the historical Math.min(2, dpr) scale.
 * Applying the full-frame tier to a small box (e.g. a 412px-tall preview at
 * "1080p" on a DPR-1 display) produced 2x backing stores — 4x the pixels for
 * per-frame shadowBlur glow fills, which starved the compositor. Only large
 * exclusive surfaces (fullscreen overlay) may spend the extra pixels.
 */
export function visualizerScaleForTier(
  tier: PreviewQualityTier,
  cssHeight: number,
  devicePixelRatio: number,
  allowTierUpscale: boolean = false
): number {
  const dprScale = Math.min(devicePixelRatio || 1, 2);
  if (!allowTierUpscale) return Math.max(1, dprScale);
  // Tier scale is capped at 2x of the layer's CSS height. Even for exclusive
  // surfaces the cap bounds per-frame texture cost when CSS size is small
  // relative to the tier target.
  const tierScale = cssHeight > 0 ? Math.min(2, tierInfo(tier).height / cssHeight) : 1;
  return Math.max(1, tierScale, dprScale);
}

/**
 * Long-edge pixel count for AmbientBackground's CPU per-pixel field.
 * Every pixel runs 5 Gaussian site evaluations in JS on the main thread, so
 * this stays small: the field is organic gradients displayed under a 28px CSS
 * blur, where 128px of source resolution is visually indistinguishable from
 * much larger buffers. Higher tiers add headroom for very large screens only.
 */
export function ambientFieldLongEdge(tier: PreviewQualityTier): number {
  switch (tier) {
    case "2k":
      return 176;
    case "4k":
      return 256;
    case "1080p":
    default:
      return 128;
  }
}
