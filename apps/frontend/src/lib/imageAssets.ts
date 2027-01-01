"use client";

/* ------------------------------------------------------------------ */
/*  Media-pool + timeline image model (Part 7 Chunk 2)                  */
/*                                                                     */
/*  Time base: every clip position is stored in PROJECT time, i.e.      */
/*  absoluteAudioTime - trim.start. Trimming the audio therefore        */
/*  composes with ruler, playhead, lyric clips and image ranges        */
/*  without rewriting any stored timestamps.                           */
/* ------------------------------------------------------------------ */

export interface ImageAsset {
  id: string;
  name: string;
  /** Object URL created via URL.createObjectURL (revoke on removal). */
  url: string;
  width?: number;
  height?: number;
}

export interface ImageClip {
  id: string;
  assetId: string;
  /** Project-time seconds. */
  start: number;
  /** Project-time seconds. Always > start. */
  end: number;
}

export interface AudioTrim {
  /** Absolute audio seconds. */
  start: number;
  /** Absolute audio seconds. Always > start. */
  end: number;
}

export const IMAGE_CLIP_DEFAULT_DURATION = 5; // s
export const IMAGE_CLIP_MIN_DURATION = 0.5; // s
export const AUDIO_TRIM_MIN_DURATION = 1; // s

const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".svg", ".webp", ".gif"];

export function isAcceptedImageFile(file: File): boolean {
  const name = file.name.toLowerCase();
  if (IMAGE_EXTENSIONS.some((ext) => name.endsWith(ext))) return true;
  return file.type.startsWith("image/");
}

export function makeAssetId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `asset-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
}

export function makeClipId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `clip-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
}

/** Clamp a prospective image-clip range into [0, projectDuration]. */
export function clampImageClipRange(
  start: number,
  end: number,
  projectDuration: number
): { start: number; end: number } {
  const s = Math.max(0, Math.min(start, Math.max(0, projectDuration - IMAGE_CLIP_MIN_DURATION)));
  const e = Math.max(
    s + IMAGE_CLIP_MIN_DURATION,
    Math.min(end, Math.max(IMAGE_CLIP_MIN_DURATION, projectDuration))
  );
  return { start: s, end: e };
}

/** Clips active at project time t, sorted by start. */
export function activeImageClips(clips: ImageClip[], t: number): ImageClip[] {
  return clips
    .filter((c) => t >= c.start && t < c.end)
    .sort((a, b) => a.start - b.start);
}
