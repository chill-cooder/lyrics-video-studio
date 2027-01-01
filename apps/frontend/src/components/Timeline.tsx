"use client";

import React, { useRef, useState, useEffect, useCallback, type RefObject, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { LyricLine } from "../lib/lyrics";
import { formatLyricTime } from "../lib/lyrics";
import { shiftLyricTime } from "../lib/wordTiming";
import {
  AUDIO_TRIM_MIN_DURATION,
  IMAGE_CLIP_DEFAULT_DURATION,
  IMAGE_CLIP_MIN_DURATION,
  clampImageClipRange,
  isAcceptedImageFile,
  makeClipId,
  type AudioTrim,
  type ImageAsset,
  type ImageClip,
} from "../lib/imageAssets";
import { isAcceptedAudioFile } from "../lib/audioImport";
import AudioAnalysisProgress from "./AudioAnalysisProgress";
import TimelineInspector, { type InspectorTarget } from "./TimelineInspector";
import { normalizeEffectId } from "../lib/lyrics";
import { Button } from "./ui/button";
import { GlassSurface, StudioScene, isGlassControl } from "./ui/glass";
import { PlayIcon } from "./FullscreenGlassControls";
import { pushCoverSurface } from "../lib/videoSurface";

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

/** Track ids for lock/visibility (V1 lyrics, V2 images, A1 audio). */
export type EditorTrackId = "lyrics" | "images" | "audio";
export interface HiddenTracks {
  lyrics: boolean;
  images: boolean;
  audio: boolean;
}

interface TimelineProps {
  /** The studio backdrop, repeated here because the editor is portaled over the page. */
  backdrop?: ReactNode;
  sustainMode?: "manual" | "auto";
  lines: LyricLine[];
  onChange: (lines: LyricLine[]) => void;
  duration: number;
  currentTime: number;
  audioRef: RefObject<HTMLAudioElement | null>;
  isPlaying: boolean;
  onTogglePlay: () => void;
  onSeek: (time: number) => void;
  onClose: () => void;
  videoPreviewNode: ReactNode;
  /** Callback to enter fullscreen preview from within the editor */
  onFullscreenPreview?: () => void;
  audioFileName?: string | null;
  /** Absolute trim.head in audio seconds (project time = absolute − this). */
  trimStartSec?: number;
  /** Absolute A1 trim range; null = full length. */
  audioTrim?: AudioTrim | null;
  /** Full media length regardless of trim (trim-handle limits). */
  absoluteDuration?: number;
  onAudioTrimChange?: (trim: AudioTrim) => void;
  onResetAudioTrim?: () => void;
  /* --- Media pool / V2 images (Part 7 Chunk 2) --- */
  imageAssets?: ImageAsset[];
  imageClips?: ImageClip[];
  /** Same flow as the main audio uploader; rejects with a user message. */
  onImportAudio?: (file: File) => Promise<void>;
  /** Returns the created assets (for import+place in one V2 drop). */
  onAddImageAssets?: (files: File[]) => ImageAsset[];
  onAddImageClip?: (clip: ImageClip) => void;
  onUpdateImageClip?: (id: string, start: number, end: number) => void;
  onDeleteImageClip?: (id: string) => void;
  /* --- Undo/redo (snapshot history lives in the page) --- */
  onUndo?: () => void;
  onRedo?: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  /* --- Track visibility (page state: previews render outside Timeline) --- */
  hiddenTracks?: HiddenTracks;
  onToggleTrackVisibility?: (track: EditorTrackId) => void;
}

/** Drag MIME for pool-row → V2-track asset drags. */
const IMAGE_ASSET_MIME = "application/x-image-asset";

type ClipDragState = {
  id: string;
  mode: "move" | "trim-l" | "trim-r";
  origStart: number;
  origEnd: number;
  curStart: number;
  curEnd: number;
  grabOffset: number;
};

type AudioTrimDragState = {
  edge: "l" | "r";
  start: number;
  end: number;
};

type ToolId = "select" | "trim" | "razor" | "link";

/* ------------------------------------------------------------------ */
/*  Constants                                                          */
/* ------------------------------------------------------------------ */

const TRACK_HEADER_WIDTH = 140; // px — left column for track labels
const RULER_HEIGHT = 28;
const TRACK_HEIGHT = 48;
const TRACK_GAP = 1;      // 1px border between tracks
const TRANSPORT_HEIGHT = 48;

/* ------------------------------------------------------------------ */
/*  Inline SVG icon helpers                                            */
/* ------------------------------------------------------------------ */

function IconSkipStart() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className="h-3.5 w-3.5">
      <rect x="4" y="5" width="2.5" height="14" rx="0.5" />
      <path d="M19 5L9 12l10 7z" />
    </svg>
  );
}
function IconSkipEnd() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className="h-3.5 w-3.5">
      <rect x="17.5" y="5" width="2.5" height="14" rx="0.5" />
      <path d="M5 5l10 7-10 7z" />
    </svg>
  );
}
function IconExpand() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-3.5 w-3.5">
      <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
    </svg>
  );
}
function IconClose() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </svg>
  );
}
function IconEye() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className="h-3 w-3">
      <path d="M2 12s3.7-8 10-8 10 8 10 8-3.7 8-10 8S2 12 2 12Z" />
      <circle cx="12" cy="12" r="2.5" />
    </svg>
  );
}
function IconEyeOff() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className="h-3 w-3">
      <path d="m3 3 18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 4.3A10.8 10.8 0 0 1 12 4c5.2 0 8.9 4 10 8a11.8 11.8 0 0 1-3 5.1M6.2 6.2C3.9 7.7 2.5 10.2 2 12c.5 1.8 1.9 4.3 4.2 5.8A10.8 10.8 0 0 0 12 20c1.1 0 2.2-.2 3.2-.5" />
    </svg>
  );
}
function IconLock() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className="h-3 w-3">
      <rect x="5" y="11" width="14" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 1 1 8 0v4" />
    </svg>
  );
}

/* Tool icons */
function IconPointer() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className="h-3.5 w-3.5">
      <path d="M4 2l14 10.5L11 14l-3 8L4 2z" />
    </svg>
  );
}
function IconTrim() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-3.5 w-3.5">
      <path d="M4 20h16M4 4h16M12 4v16" />
    </svg>
  );
}
function IconRazor() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-3.5 w-3.5">
      <path d="M12 2v20M7 7l5 5 5-5" />
    </svg>
  );
}
function IconLinkChain() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-3.5 w-3.5">
      <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.5 1.5" />
      <path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.5-1.5" />
    </svg>
  );
}
function IconZoomIn() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-3.5 w-3.5">
      <circle cx="11" cy="11" r="8" />
      <line x1="21" y1="21" x2="16.65" y2="16.65" />
      <line x1="11" y1="8" x2="11" y2="14" />
      <line x1="8" y1="11" x2="14" y2="11" />
    </svg>
  );
}
function IconZoomOut() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-3.5 w-3.5">
      <circle cx="11" cy="11" r="8" />
      <line x1="21" y1="21" x2="16.65" y2="16.65" />
      <line x1="8" y1="11" x2="14" y2="11" />
    </svg>
  );
}
function IconUndo() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-3.5 w-3.5">
      <path d="M9 14 4 9l5-5" />
      <path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5v0a5.5 5.5 0 0 1-5.5 5.5H11" />
    </svg>
  );
}
function IconRedo() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-3.5 w-3.5">
      <path d="m15 14 5-5-5-5" />
      <path d="M20 9H9.5A5.5 5.5 0 0 0 4 14.5v0A5.5 5.5 0 0 0 9.5 20H13" />
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/*  Tool definitions                                                   */
/* ------------------------------------------------------------------ */

const TOOLS: { id: ToolId; label: string; Icon: React.FC; enabled: boolean; tooltip: string }[] = [
  { id: "select",  label: "Select",  Icon: IconPointer,   enabled: true,  tooltip: "Select / Move (A)" },
  { id: "trim",    label: "Trim",    Icon: IconTrim,       enabled: true,  tooltip: "Trim edges (T) — audio lane + image clips" },
  // Razor + Link are intentionally inert placeholders (Part 7 Chunk 2):
  // no clip-splitting use case and no multi-track linking exist yet.
  { id: "razor",   label: "Razor",   Icon: IconRazor,      enabled: false, tooltip: "Razor / Cut — coming soon" },
  { id: "link",    label: "Link",    Icon: IconLinkChain,   enabled: false, tooltip: "Link / Unlink — coming soon" },
];

/* ------------------------------------------------------------------ */
/*  Track header component                                             */
/* ------------------------------------------------------------------ */

function TrackHeader({
  label,
  color,
  track,
  locked,
  hidden,
  onToggleLock,
  onToggleVisibility,
}: {
  label: string;
  color: string;
  track: EditorTrackId;
  locked: boolean;
  hidden: boolean;
  onToggleLock: (track: EditorTrackId) => void;
  onToggleVisibility: (track: EditorTrackId) => void;
}) {
  return (
    <div
      className="flex items-center gap-1 border-b border-white/10 bg-white/[0.05] px-2 select-none"
      style={{ height: TRACK_HEIGHT, width: TRACK_HEADER_WIDTH }}
    >
      <div className="mr-1 h-2 w-2 rounded-sm" style={{ backgroundColor: color }} />
      <span className="flex-1 truncate text-[11px] font-medium text-white/70">{label}</span>
      <button
        onClick={() => onToggleVisibility(track)}
        className={`spring-press rounded-full p-1 ${hidden ? "text-amber-300/90 hover:text-amber-200" : "text-white/60 hover:text-white"}`}
        title={hidden ? "Show track layer in preview" : "Hide track layer in preview"}
      >
        {hidden ? <IconEyeOff /> : <IconEye />}
      </button>
      <button
        onClick={() => onToggleLock(track)}
        className={`spring-press rounded-full p-1 ${locked ? "text-amber-300/90 hover:text-amber-200" : "text-white/60 hover:text-white"}`}
        title={locked ? "Unlock track (allow edits)" : "Lock track (prevent edits)"}
      >
        <IconLock />
      </button>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Main component                                                     */
/* ------------------------------------------------------------------ */

export default function Timeline({
  backdrop,
  sustainMode = "manual",
  lines,
  onChange,
  duration,
  currentTime,
  audioRef,
  isPlaying,
  onTogglePlay,
  onSeek,
  onClose,
  videoPreviewNode,
  onFullscreenPreview,
  audioFileName,
  trimStartSec = 0,
  audioTrim = null,
  absoluteDuration,
  onAudioTrimChange,
  onResetAudioTrim,
  imageAssets = [],
  imageClips = [],
  onImportAudio,
  onAddImageAssets,
  onAddImageClip,
  onUpdateImageClip,
  onDeleteImageClip,
  onUndo,
  onRedo,
  canUndo = false,
  canRedo = false,
  hiddenTracks = { lyrics: false, images: false, audio: false },
  onToggleTrackVisibility,
}: TimelineProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const poolFileRef = useRef<HTMLInputElement>(null);
  const [zoomLevel, setZoomLevel] = useState(50); // pixels per second
  const [activeTool, setActiveTool] = useState<ToolId>("select");
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragTime, setDragTime] = useState<number | null>(null);
  /* --- Media pool import state --- */
  const [poolDragging, setPoolDragging] = useState(false);
  const [poolError, setPoolError] = useState<string | null>(null);
  const [poolAnalyzing, setPoolAnalyzing] = useState(false);
  const retryAudioRef = useRef<File | null>(null);
  /* --- V2 clip interaction state --- */
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  /* --- V1 lyric selection (single-click selects for the Inspector;
         double-click is reserved for inline text-edit mode) --- */
  const [selectedLyricId, setSelectedLyricId] = useState<string | null>(null);
  const [clipDrag, setClipDrag] = useState<ClipDragState | null>(null);
  const [dropIndicatorT, setDropIndicatorT] = useState<number | null>(null);
  /* --- A1 trim interaction state (live preview, committed on release) --- */
  const [audioTrimDrag, setAudioTrimDrag] = useState<AudioTrimDragState | null>(null);
  /* --- Lyric text editing (double-click a V1 clip) --- */
  const [editingLineId, setEditingLineId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  /* --- Track locks (editor-session-local; visibility lives in the page) --- */
  const [lockedTracks, setLockedTracks] = useState<Record<EditorTrackId, boolean>>({
    lyrics: false,
    images: false,
    audio: false,
  });
  /* --- Transient V2 lane hint (e.g. drop with no audio loaded) --- */
  const [v2Hint, setV2Hint] = useState<string | null>(null);
  const v2HintTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flashV2Hint = useCallback((msg: string) => {
    setV2Hint(msg);
    if (v2HintTimeout.current) clearTimeout(v2HintTimeout.current);
    v2HintTimeout.current = setTimeout(() => setV2Hint(null), 2600);
  }, []);

  useEffect(() => {
    return () => {
      if (v2HintTimeout.current) clearTimeout(v2HintTimeout.current);
    };
  }, []);

  const toggleLock = useCallback((track: EditorTrackId) => {
    setLockedTracks((prev) => ({ ...prev, [track]: !prev[track] }));
  }, []);

  const anyPointerDrag = draggingId !== null || clipDrag !== null || audioTrimDrag !== null;

  /* ---- Keyboard shortcuts ---- */
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const inField =
        e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
      // Undo/redo first: skipped inside text fields so native input
      // undo keeps working while editing lyric text.
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !inField && (e.key === "z" || e.key === "Z") && !e.shiftKey) {
        e.preventDefault();
        setEditingLineId(null);
        onUndo?.();
        return;
      }
      if (
        mod &&
        !inField &&
        ((e.key === "z" || e.key === "Z") && e.shiftKey || e.key === "y" || e.key === "Y")
      ) {
        e.preventDefault();
        setEditingLineId(null);
        onRedo?.();
        return;
      }
      // Esc cancels an inline text edit before it ever closes the editor.
      if (e.key === "Escape") {
        if (editingLineId !== null) {
          setEditingLineId(null);
          return;
        }
        onClose();
      }
      if (e.key === " " && !inField && !isGlassControl(e.target)) {
        e.preventDefault();
        onTogglePlay();
      }
      if (!inField && (e.key === "a" || e.key === "A")) setActiveTool("select");
      if (!inField && (e.key === "t" || e.key === "T")) setActiveTool("trim");
      if (!inField && (e.key === "Delete" || e.key === "Backspace") && selectedClipId) {
        if (lockedTracks.images) return;
        e.preventDefault();
        onDeleteImageClip?.(selectedClipId);
        setSelectedClipId(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose, onTogglePlay, selectedClipId, onDeleteImageClip, onUndo, onRedo, editingLineId, lockedTracks.images]);

  /* ---- Lock body scroll ---- */
  useEffect(() => {
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = ""; };
  }, []);

  /* The editor covers the whole viewport (fixed inset-0 z-100): while
     mounted, every page-level canvas layer idles its render loop. The
     editor's own preview (videoPreviewNode) renders with exclusiveSurface
     and is unaffected. */
  useEffect(() => pushCoverSurface(), []);

  /* ---- Derived values ---- */
  const trackWidth = Math.max(800, duration * zoomLevel);

  // Full media length for trim-handle limits (duration itself is the
  // trimmed project length once a trim exists).
  const absDur = absoluteDuration && absoluteDuration > 0 ? absoluteDuration : duration;
  const effTrim: AudioTrim =
    audioTrim ?? { start: 0, end: Math.max(absDur, 0) };
  // Live trim preview while dragging an A1 edge (committed on release).
  const shownTrim = audioTrimDrag
    ? { start: audioTrimDrag.start, end: audioTrimDrag.end }
    : effTrim;
  const isTrimmed =
    shownTrim.start > 0.01 || (absDur > 0 && shownTrim.end < absDur - 0.01);

  // V1 lane works in PROJECT time: hide (don't clamp) lines trimmed away
  // with the audio head. Commits convert back to absolute (see pointer-up).
  const syncedLines = lines
    .filter(
      (l) => l.timestamp !== null && (l.timestamp as number) >= trimStartSec - 1e-6
    )
    .map((l) => shiftLyricTime(l, -trimStartSec))
    .sort((a, b) => (a.timestamp as number) - (b.timestamp as number));

  const assetById = new Map(imageAssets.map((a) => [a.id, a]));

  /* ---- Inspector selection (lyric single-click or image clip) ---- */
  const selectedLyricLine =
    selectedLyricId !== null
      ? lines.find((l) => l.id === selectedLyricId) ?? null
      : null;
  const selectedImageClip =
    selectedClipId !== null
      ? imageClips.find((c) => c.id === selectedClipId) ?? null
      : null;
  const inspectorTarget: InspectorTarget | null = selectedLyricLine
    ? { kind: "lyric", line: selectedLyricLine, nextStart: lines[lines.indexOf(selectedLyricLine) + 1]?.timestamp }
    : selectedImageClip
    ? {
        kind: "image",
        clip: selectedImageClip,
        asset: assetById.get(selectedImageClip.assetId),
      }
    : null;

  /* ---- Client-X → project time ---- */
  const xToTime = useCallback((clientX: number): number => {
    if (!trackRef.current || duration <= 0) return 0;
    const rect = trackRef.current.getBoundingClientRect();
    return Math.max(0, Math.min(duration, (clientX - rect.left) / zoomLevel));
  }, [duration, zoomLevel]);

  // Ruler ticks
  const ticks: number[] = [];
  if (duration > 0) {
    const tickInterval = zoomLevel < 20 ? 30 : zoomLevel < 40 ? 10 : zoomLevel < 100 ? 5 : 1;
    for (let t = 0; t <= duration; t += tickInterval) {
      ticks.push(t);
    }
  }

  /* ---- Seek by clicking ruler / track ---- */
  const seekFromClick = useCallback((e: React.MouseEvent) => {
    if (draggingId || clipDrag || audioTrimDrag) return;
    if (!trackRef.current || duration <= 0) return;
    const rect = trackRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const t = Math.max(0, Math.min(duration, x / zoomLevel));
    onSeek(t);
  }, [draggingId, clipDrag, audioTrimDrag, duration, zoomLevel, onSeek]);

  /* ---- Drag-to-retime ---- */
  const handlePointerDown = useCallback((e: React.PointerEvent, lineId: string, initialTime: number) => {
    if (activeTool !== "select") return;
    if (lockedTracks.lyrics) return;
    if (editingLineId !== null) return;
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDraggingId(lineId);
    setDragTime(initialTime);
  }, [activeTool, lockedTracks.lyrics, editingLineId]);

  const handlePointerMove = useCallback((e: React.PointerEvent) => {
    if (!draggingId || !trackRef.current || duration <= 0) return;
    const rect = trackRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    setDragTime(Math.max(0, Math.min(duration, x / zoomLevel)));
  }, [draggingId, duration, zoomLevel]);

  const handlePointerUp = useCallback((e: React.PointerEvent) => {
    if (!draggingId) return;
    (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    if (dragTime !== null) {
      // dragTime is project time — convert back to absolute on commit.
      const absoluteTime = dragTime + trimStartSec;
      onChange(lines.map((l) => l.id === draggingId ? { ...l, timestamp: absoluteTime } : l));
    }
    setDraggingId(null);
    setDragTime(null);
  }, [draggingId, dragTime, lines, onChange, trimStartSec]);

  /* ---- Inline lyric text editing (double-click a V1 clip) ----
     Commits through onChange (the shared lyricLines array), so the edit
     shows up in LyricSync's list too — and is undoable via history. */
  const commitTextEdit = useCallback(() => {
    if (editingLineId === null) return;
    const text = editDraft.trim();
    const line = lines.find((l) => l.id === editingLineId);
    setEditingLineId(null);
    // Empty input cancels instead of blanking the line (no accidental
    // deletions); unchanged text is a no-op (no history entry).
    if (!line || text.length === 0 || text === line.text) return;
    onChange(lines.map((l) => (l.id === editingLineId ? { ...l, text } : l)));
  }, [editingLineId, editDraft, lines, onChange]);

  /* ---- Zoom ---- */
  const zoomIn  = () => setZoomLevel((z) => Math.min(z * 1.4, 500));
  const zoomOut = () => setZoomLevel((z) => Math.max(z / 1.4, 8));

  /* ---- Media pool file import (drop-zone + browse share one path) ---- */
  const handlePoolFiles = useCallback(async (files: File[]) => {
    if (files.length === 0) return;
    setPoolError(null);
    const audioFiles = files.filter(isAcceptedAudioFile);
    const imageFiles = files.filter(
      (f) => !isAcceptedAudioFile(f) && isAcceptedImageFile(f)
    );
    const rejected = files.length - audioFiles.length - imageFiles.length;

    if (imageFiles.length > 0) {
      onAddImageAssets?.(imageFiles);
    }
    if (audioFiles.length > 0) {
      const file = audioFiles[0] as File;
      if (audioFiles.length > 1) {
        setPoolError("One audio track only — using the first file.");
      }
      if (!onImportAudio) {
        setPoolError("Audio import is not wired up.");
        return;
      }
      setPoolAnalyzing(true);
      retryAudioRef.current = file;
      try {
        await onImportAudio(file);
      } catch (err) {
        setPoolError(err instanceof Error ? err.message : "Audio import failed.");
      } finally {
        setPoolAnalyzing(false);
      }
      return;
    }
    if (rejected > 0 && imageFiles.length === 0) {
      setPoolError("Only audio (mp3/wav/m4a/ogg) and images (png/jpg/svg/webp/gif).");
    }
  }, [onAddImageAssets, onImportAudio]);

  /* ---- V2: place an asset at a drop time ---- */
  const placeImageClip = useCallback((assetId: string, atTime: number) => {
    if (lockedTracks.images) {
      flashV2Hint("V2 is locked — unlock the track to place clips");
      return;
    }
    if (!onAddImageClip || duration <= 0) return;
    const { start, end } = clampImageClipRange(
      atTime,
      atTime + IMAGE_CLIP_DEFAULT_DURATION,
      duration
    );
    const clip: ImageClip = { id: makeClipId(), assetId, start, end };
    onAddImageClip(clip);
    setSelectedClipId(clip.id);
    setSelectedLyricId(null);
  }, [onAddImageClip, duration, lockedTracks.images, flashV2Hint]);

  /* ---- V2 clip body/edge drags (pointer capture, project-time math) ---- */
  const handleClipPointerDown = useCallback((
    e: React.PointerEvent,
    clip: ImageClip,
    mode: ClipDragState["mode"]
  ) => {
    if (lockedTracks.images) return;
    if (mode === "move" && activeTool !== "select") return;
    if (mode !== "move" && activeTool !== "trim") return;
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setSelectedClipId(clip.id);
    setSelectedLyricId(null);
    // Grab offset keeps the clip from jumping: move preserves the
    // pointer's relative position inside the clip body.
    const grabOffset = mode === "move" ? xToTime(e.clientX) - clip.start : 0;
    setClipDrag({
      id: clip.id, mode,
      origStart: clip.start, origEnd: clip.end,
      curStart: clip.start, curEnd: clip.end,
      grabOffset,
    });
  }, [activeTool, xToTime, lockedTracks.images]);

  const handleClipPointerMove = useCallback((e: React.PointerEvent) => {
    if (!clipDrag || duration <= 0) return;
    const t = xToTime(e.clientX);
    if (clipDrag.mode === "move") {
      const len = clipDrag.origEnd - clipDrag.origStart;
      const s = Math.max(0, Math.min(t - clipDrag.grabOffset, Math.max(0, duration - len)));
      setClipDrag({ ...clipDrag, curStart: s, curEnd: s + len });
    } else if (clipDrag.mode === "trim-l") {
      const s = Math.max(0, Math.min(t, clipDrag.origEnd - IMAGE_CLIP_MIN_DURATION));
      setClipDrag({ ...clipDrag, curStart: s });
    } else {
      const en = Math.max(clipDrag.origStart + IMAGE_CLIP_MIN_DURATION, Math.min(t, duration));
      setClipDrag({ ...clipDrag, curEnd: en });
    }
  }, [clipDrag, duration, xToTime]);

  const handleClipPointerUp = useCallback((e: React.PointerEvent) => {
    if (!clipDrag) return;
    (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    onUpdateImageClip?.(clipDrag.id, clipDrag.curStart, clipDrag.curEnd);
    setClipDrag(null);
  }, [clipDrag, onUpdateImageClip]);

  /* ---- A1 audio trim edge drags (project pointer → absolute trim) ----
     The lane is laid out in project coordinates: pointer project time p
     maps to absolute H0 + p where H0 is the pre-drag head (effTrim is
     stable until commit on release). Raw (unclamped) p allows restoring
     trimmed-away headroom by dragging past the lane edge. */
  const handleAudioTrimPointerDown = useCallback((
    e: React.PointerEvent,
    edge: "l" | "r"
  ) => {
    if (activeTool !== "trim" || absDur <= 0) return;
    if (lockedTracks.audio) return;
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setAudioTrimDrag({ edge, start: effTrim.start, end: effTrim.end });
  }, [activeTool, absDur, effTrim, lockedTracks.audio]);

  const handleAudioTrimPointerMove = useCallback((e: React.PointerEvent) => {
    if (!audioTrimDrag || !trackRef.current || absDur <= 0) return;
    const rect = trackRef.current.getBoundingClientRect();
    const pRaw = (e.clientX - rect.left) / zoomLevel;
    if (audioTrimDrag.edge === "l") {
      const newStart = Math.max(
        0,
        Math.min(effTrim.start + pRaw, effTrim.end - AUDIO_TRIM_MIN_DURATION)
      );
      setAudioTrimDrag({ ...audioTrimDrag, start: newStart });
    } else {
      const projectDur = Math.max(0, effTrim.end - effTrim.start);
      const newEnd = Math.max(
        effTrim.start + AUDIO_TRIM_MIN_DURATION,
        Math.min(absDur, effTrim.end + (pRaw - projectDur))
      );
      setAudioTrimDrag({ ...audioTrimDrag, end: newEnd });
    }
  }, [audioTrimDrag, absDur, zoomLevel, effTrim]);

  const handleAudioTrimPointerUp = useCallback((e: React.PointerEvent) => {
    if (!audioTrimDrag) return;
    (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    onAudioTrimChange?.({ start: audioTrimDrag.start, end: audioTrimDrag.end });
    setAudioTrimDrag(null);
  }, [audioTrimDrag, onAudioTrimChange]);

  /* ---- Transport helpers ---- */
  const skipToStart = () => onSeek(0);
  const skipToEnd   = () => onSeek(duration);

  /* ============================================================== */
  /*  Render                                                         */
  /* ============================================================== */

  const totalTrackContentHeight = RULER_HEIGHT + (TRACK_HEIGHT + TRACK_GAP) * 3;

  // Portaled to document.body so the fixed fullscreen editor is positioned
  // against the viewport — not against a transformed framer-motion ancestor
  // (which would trap `fixed inset-0` inside the page column and clip the
  // transport controls). SSR-safe: Timeline only ever mounts on the client.
  const editor = (
    <StudioScene className="fixed inset-0 isolate z-[100] flex flex-col gap-2.5 p-2.5 text-white select-none">
      {backdrop}

      {/* ============ TOP BAR ============ */}
      <GlassSurface radius="capsule" className="flex-none flex items-center justify-between px-4 h-12">
        {/* Left: title + toolbar */}
        <div className="flex items-center gap-4">
          <span className="text-xs font-semibold tracking-widest text-white/60 uppercase">Edit</span>
          <div className="h-4 w-px bg-white/10" />
          {/* Toolbar */}
          <div className="flex items-center gap-0.5">
            {TOOLS.map((tool) => (
              <button
                key={tool.id}
                title={tool.tooltip}
                disabled={!tool.enabled}
                onClick={() => tool.enabled && setActiveTool(tool.id)}
                className={`spring-press flex items-center gap-1 rounded-full px-3 py-1.5 text-[11px] ${
                  activeTool === tool.id
                    ? "bg-marigold/90 text-ink font-semibold"
                    : tool.enabled
                    ? "text-white/50 hover:bg-white/8 hover:text-white/80"
                    : "text-white/20 cursor-not-allowed"
                }`}
              >
                <tool.Icon />
                <span className="hidden sm:inline">{tool.label}</span>
              </button>
            ))}
            {/* Undo / redo (snapshot history, not browser navigation) */}
            <div className="mx-1 h-4 w-px bg-white/10" />
            <button
              onClick={() => { setEditingLineId(null); onUndo?.(); }}
              disabled={!canUndo}
              title="Undo (Ctrl+Z)"
              className={`spring-press rounded-full p-1.5 ${
                canUndo
                  ? "text-white/60 hover:bg-white/10 hover:text-white"
                  : "text-white/20 cursor-not-allowed"
              }`}
            >
              <IconUndo />
            </button>
            <button
              onClick={() => { setEditingLineId(null); onRedo?.(); }}
              disabled={!canRedo}
              title="Redo (Ctrl+Shift+Z)"
              className={`spring-press rounded-full p-1.5 ${
                canRedo
                  ? "text-white/60 hover:bg-white/10 hover:text-white"
                  : "text-white/20 cursor-not-allowed"
              }`}
            >
              <IconRedo />
            </button>
          </div>
        </div>

        {/* Right: zoom + close */}
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1 rounded-full bg-black/20 px-1.5 py-0.5">
            <button onClick={zoomOut} className="spring-press rounded-full p-1.5 text-white/75 hover:bg-white/10 hover:text-white" title="Zoom Out">
              <IconZoomOut />
            </button>
            <span className="w-14 text-center text-[10px] font-mono text-white/50">{Math.round(zoomLevel)}px/s</span>
            <button onClick={zoomIn} className="spring-press rounded-full p-1.5 text-white/75 hover:bg-white/10 hover:text-white" title="Zoom In">
              <IconZoomIn />
            </button>
          </div>
          <Button variant="secondary" size="sm" onClick={onClose} title="Close Editor (Esc)">
            <IconClose />
            <span className="hidden sm:inline">Close</span>
          </Button>
        </div>
      </GlassSurface>

      {/* ============ TOP WORKSPACE: MEDIA POOL (LEFT) + PREVIEW (RIGHT) ============ */}
      <div className="flex-none flex gap-2.5" style={{ height: "35vh", minHeight: 210, maxHeight: 380 }}>
        {/* Left Panel: Media Pool / Assets (drop-zone for file import) */}
        <GlassSurface
          radius={22}
          className={`w-72 sm:w-80 flex-none flex flex-col ${
            poolDragging ? "outline-2 outline-marigold" : ""
          }`}
          onDragOver={(e) => {
            if (Array.from(e.dataTransfer.types ?? []).includes("Files")) {
              e.preventDefault();
              e.dataTransfer.dropEffect = "copy";
              setPoolDragging(true);
            }
          }}
          onDragLeave={(e) => {
            e.preventDefault();
            setPoolDragging(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            setPoolDragging(false);
            void handlePoolFiles(Array.from(e.dataTransfer.files ?? []));
          }}
        >
          {/* Media Pool Header */}
          <div className="flex-none flex items-center justify-between border-b border-white/10 px-4 py-2">
            <div className="flex items-center gap-1.5">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-3.5 w-3.5 text-white/60">
                <path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z" />
              </svg>
              <span className="text-[11px] font-semibold tracking-wider uppercase text-white/80">Media Pool</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="rounded bg-white/5 px-1.5 py-0.5 text-[9px] font-mono text-white/65">
                {(audioFileName ? 1 : 0) + imageAssets.length} assets
              </span>
              <button
                onClick={() => { setPoolError(null); poolFileRef.current?.click(); }}
                className="spring-press grid h-6 w-6 place-items-center rounded-full bg-white/15 text-sm leading-none text-white hover:bg-white/25"
                title="Import files (audio or images)"
              >
                +
              </button>
            </div>
          </div>
          <input
            ref={poolFileRef}
            type="file"
            multiple
            accept="audio/*,image/*,.mp3,.wav,.m4a,.ogg,.png,.jpg,.jpeg,.svg,.webp,.gif"
            className="hidden"
            onChange={(e) => {
              void handlePoolFiles(Array.from(e.target.files ?? []));
              e.target.value = "";
            }}
          />

          {/* Media Asset List */}
          <div className="flex-1 overflow-y-auto p-2 space-y-2">
            {poolDragging && (
              <div className="rounded border border-indigo-400/50 bg-indigo-500/10 p-2 text-center text-[11px] text-indigo-200">
                Drop audio or images to import
              </div>
            )}
            {audioFileName ? (
              <div className="group flex items-center gap-2.5 rounded-xl border border-white/10 bg-white/[0.07] p-2 hover:bg-white/[0.12] hover:border-white/20 transition-all">
                {/* Audio Thumbnail Icon */}
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded bg-amber-500/15 border border-amber-500/30 text-amber-400">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5">
                    <path d="M9 18V5l12-2v13" />
                    <circle cx="6" cy="18" r="3" />
                    <circle cx="18" cy="16" r="3" />
                  </svg>
                </div>
                {/* File Details */}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium text-white/90" title={audioFileName}>
                    {audioFileName}
                  </p>
                  <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-white/70 font-mono">
                    <span className="text-amber-300/70 font-semibold">AUDIO</span>
                    <span>•</span>
                    <span>{formatLyricTime(duration)}</span>
                  </div>
                </div>
                {/* Active Indicator */}
                <div className="h-1.5 w-1.5 rounded-full bg-emerald-400 shrink-0" title="Active audio track" />
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center h-24 text-center p-3 rounded border border-dashed border-white/10 text-white/60">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="h-6 w-6 mb-1 text-white/20">
                  <path d="M9 18V5l12-2v13" />
                  <circle cx="6" cy="18" r="3" />
                  <circle cx="18" cy="16" r="3" />
                </svg>
                <span className="text-[11px]">Drop audio here, or click + to browse</span>
              </div>
            )}
            {poolAnalyzing && (
              <AudioAnalysisProgress />
            )}
            {poolError && (
              <div className="rounded border border-rose-400/30 bg-rose-500/10 p-2 text-center text-[11px] text-rose-200">
                {poolError}
                {!poolAnalyzing && retryAudioRef.current && <Button variant="secondary" size="sm" className="mt-2" onClick={() => handlePoolFiles([retryAudioRef.current!])}>Try again</Button>}
              </div>
            )}

            {/* Images & Logos */}
            <div className="flex items-center justify-between px-1 pt-1">
              <span className="text-[10px] font-semibold tracking-wider uppercase text-white/65">
                Images & Logos
              </span>
              <span className="text-[9px] font-mono text-white/60">
                {imageAssets.length > 0 ? `${imageAssets.length} · drag onto V2` : "drop files above"}
              </span>
            </div>
            {imageAssets.length > 0 ? (
              imageAssets.map((asset) => (
                <div
                  key={asset.id}
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData(IMAGE_ASSET_MIME, asset.id);
                    e.dataTransfer.effectAllowed = "copy";
                  }}
                  className="group flex items-center gap-2.5 rounded-xl border border-white/10 bg-white/[0.07] p-2 hover:bg-white/[0.12] hover:border-emerald-400/40 transition-all cursor-grab active:cursor-grabbing"
                  title="Drag onto the V2 Images track to place"
                >
                  <img
                    src={asset.url}
                    alt={asset.name}
                    draggable={false}
                    className="h-10 w-10 shrink-0 rounded object-cover border border-white/15 bg-black/40"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-medium text-white/90" title={asset.name}>
                      {asset.name}
                    </p>
                    <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-white/70 font-mono">
                      <span className="text-emerald-300/80 font-semibold">IMAGE</span>
                      {asset.width && asset.height && (
                        <>
                          <span>•</span>
                          <span>{asset.width}×{asset.height}</span>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              ))
            ) : (
              <div className="flex flex-col items-center justify-center h-16 text-center p-2 rounded border border-dashed border-white/8 bg-white/[0.02] text-white/60">
                <span className="text-[11px]">No images yet — drop png/jpg/svg here</span>
              </div>
            )}
          </div>
        </GlassSurface>

        {/* Right Panel: Video Preview (repaints every frame, so the glass ignores it) */}
        <div data-lg-ignore className="flex-1 min-w-0 flex flex-col items-center justify-center relative overflow-hidden">
          <div className="h-full max-w-full aspect-video relative rounded-[18px] overflow-hidden shadow-2xl ring-1 ring-white/10 bg-black flex items-center justify-center">
            {videoPreviewNode}

            {/* Fullscreen icon pinned to top-right of the video preview */}
            {onFullscreenPreview && (
              <button
                onClick={onFullscreenPreview}
                className="absolute top-2 right-2 spring-press z-20 rounded-full bg-black/55 p-2 text-white/90 hover:bg-black/80"
                title="Fullscreen Preview"
              >
                <IconExpand />
              </button>
            )}
          </div>
        </div>

        {/* Right Panel: Inspector (clip properties for the current selection) */}
        <TimelineInspector
          sustainMode={sustainMode}
          target={inspectorTarget}
          lyricsLocked={lockedTracks.lyrics}
          imagesLocked={lockedTracks.images}
          onWordEffectsChange={(id, words) => {
            if (lockedTracks.lyrics) return;
            onChange(lines.map(line => line.id === id ? { ...line, words } : line));
          }}
          onLyricTextChange={(id, text) => {
            const trimmed = text.trim();
            if (trimmed.length === 0) return;
            onChange(lines.map((l) => (l.id === id ? { ...l, text: trimmed } : l)));
          }}
          onToggleHook={(id) => {
            onChange(
              lines.map((l) => (l.id === id ? { ...l, isHook: !(l.isHook === true) } : l))
            );
          }}
          onLyricEffectChange={(id, effectId) => {
            onChange(
              lines.map((l) =>
                l.id === id ? { ...l, effectId: normalizeEffectId(effectId) } : l
              )
            );
          }}
          onImageTimingChange={(id, s, e) => onUpdateImageClip?.(id, s, e)}
          onRemoveImageClip={(id) => {
            onDeleteImageClip?.(id);
            setSelectedClipId(null);
          }}
          onClose={() => {
            setSelectedLyricId(null);
            setSelectedClipId(null);
          }}
        />
      </div>

      {/* ============ TRANSPORT BAR ============ */}
      <GlassSurface
        radius="capsule"
        className="flex-none flex items-center justify-center gap-4 self-center px-5"
        style={{ height: TRANSPORT_HEIGHT }}
      >
        <button onClick={skipToStart} className="spring-press rounded-full p-1.5 text-white/75 hover:bg-white/10 hover:text-white" title="Skip to Start">
          <IconSkipStart />
        </button>
        <Button size="icon" onClick={onTogglePlay} aria-label={isPlaying ? "Pause" : "Play"} title={isPlaying ? "Pause (Space)" : "Play (Space)"}>
          <PlayIcon playing={isPlaying} />
        </Button>
        <button onClick={skipToEnd} className="spring-press rounded-full p-1.5 text-white/75 hover:bg-white/10 hover:text-white" title="Skip to End">
          <IconSkipEnd />
        </button>
        <div className="ml-2 font-mono text-xs text-white/70 tabular-nums">
          {formatLyricTime(currentTime)}
          <span className="mx-1 text-white/60">/</span>
          {formatLyricTime(duration)}
        </div>
      </GlassSurface>

      {/* ============ TIMELINE TRACKS ============ */}
      <div data-lg-ignore className="flex-1 min-h-0 flex flex-col overflow-hidden rounded-[22px] border border-white/10 bg-black/45">
        {/* Horizontal layout: track headers (fixed) | scrollable track content */}
        <div className="flex flex-1 overflow-hidden">

          {/* ---- Track headers (left column, fixed) ---- */}
          <div className="flex-none flex flex-col border-r border-white/10 bg-white/[0.04]" style={{ width: TRACK_HEADER_WIDTH }}>
            {/* Ruler header spacer */}
            <div className="border-b border-white/10 bg-white/[0.05]" style={{ height: RULER_HEIGHT }} />
            <TrackHeader
              label="V1  Lyrics"
              color="#6366f1"
              track="lyrics"
              locked={lockedTracks.lyrics}
              hidden={hiddenTracks.lyrics}
              onToggleLock={toggleLock}
              onToggleVisibility={(t) => onToggleTrackVisibility?.(t)}
            />
            <TrackHeader
              label="V2  Images"
              color="#22c55e"
              track="images"
              locked={lockedTracks.images}
              hidden={hiddenTracks.images}
              onToggleLock={toggleLock}
              onToggleVisibility={(t) => onToggleTrackVisibility?.(t)}
            />
            <TrackHeader
              label="A1  Audio"
              color="#f59e0b"
              track="audio"
              locked={lockedTracks.audio}
              hidden={hiddenTracks.audio}
              onToggleLock={toggleLock}
              onToggleVisibility={(t) => onToggleTrackVisibility?.(t)}
            />
          </div>

          {/* ---- Scrollable track area ---- */}
          <div
            ref={scrollRef}
            className="flex-1 overflow-x-auto overflow-y-hidden relative"
          >
            <div
              ref={trackRef}
              className="relative"
              style={{ width: `${trackWidth}px`, minWidth: "100%", height: totalTrackContentHeight }}
            >
              {/* ---- Ruler ---- */}
              <div
                className="absolute top-0 left-0 right-0 border-b border-white/10 bg-white/[0.07] cursor-pointer"
                style={{ height: RULER_HEIGHT }}
                onClick={seekFromClick}
              >
                {ticks.map((t) => (
                  <div
                    key={t}
                    className="absolute top-0 bottom-0 flex flex-col justify-end pointer-events-none"
                    style={{ left: `${t * zoomLevel}px` }}
                  >
                    <div className="h-full border-l border-white/15" />
                    <span className="absolute bottom-0.5 left-1 text-[9px] font-mono text-white/35 leading-none whitespace-nowrap">
                      {formatLyricTime(t)}
                    </span>
                  </div>
                ))}
              </div>

              {/* ---- Vertical grid lines through all tracks ---- */}
              <div className="absolute left-0 right-0 pointer-events-none" style={{ top: RULER_HEIGHT, bottom: 0 }}>
                {ticks.map((t) => (
                  <div key={t} className="absolute top-0 bottom-0 w-px bg-white/[0.04]" style={{ left: `${t * zoomLevel}px` }} />
                ))}
              </div>

              {/* ---- TRACK 1: Lyrics ---- */}
              <div
                className="absolute left-0 right-0 border-b border-white/10 bg-white/[0.03] cursor-pointer"
                style={{ top: RULER_HEIGHT, height: TRACK_HEIGHT }}
                onClick={seekFromClick}
              >
                {duration > 0 && syncedLines.map((line, idx) => {
                  const isDragging = draggingId === line.id;
                  const timeToUse = isDragging && dragTime !== null ? dragTime : (line.timestamp as number);
                  const nextTime = idx < syncedLines.length - 1 ? (syncedLines[idx + 1].timestamp as number) : duration;
                  const endT = Math.max(timeToUse + 0.15, nextTime);
                  const clipWidthPx = Math.max((endT - timeToUse) * zoomLevel, 8);
                  const leftPx = timeToUse * zoomLevel;
                  const selected = selectedLyricId === line.id;

                  return (
                    <div
                      key={line.id}
                      className={`absolute top-1 bottom-1 rounded-[3px] flex items-center overflow-hidden transition-shadow ${
                        isDragging
                          ? "bg-indigo-500 z-30 shadow-lg shadow-indigo-500/30 ring-1 ring-indigo-300"
                          : selected
                          ? "bg-indigo-500/70 z-30 ring-1 ring-indigo-200"
                          : "bg-indigo-600/50 hover:bg-indigo-500/60 z-10 border border-indigo-400/20"
                      } ${activeTool === "select" ? "cursor-grab active:cursor-grabbing" : ""}`}
                      style={{
                        left: `${leftPx}px`,
                        width: `${Math.max(clipWidthPx - 1, 6)}px`,
                        touchAction: "none",
                      }}
                      onPointerDown={(e) => handlePointerDown(e, line.id, timeToUse)}
                      onPointerMove={handlePointerMove}
                      onPointerUp={handlePointerUp}
                      onPointerCancel={handlePointerUp}
                      onClick={(e) => {
                        // Single-click selects for the Inspector (and must
                        // not bubble to the lane's click-to-seek).
                        e.stopPropagation();
                        setSelectedLyricId(line.id);
                        setSelectedClipId(null);
                      }}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        if (lockedTracks.lyrics) return;
                        setEditingLineId(line.id);
                        setEditDraft(line.text);
                      }}
                      title={lockedTracks.lyrics ? line.text : `${line.text} · double-click to edit text`}
                    >
                      {editingLineId === line.id ? (
                        <input
                          autoFocus
                          value={editDraft}
                          onChange={(e) => setEditDraft(e.target.value)}
                          onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.key === "Enter") commitTextEdit();
                            // Escape is handled globally (cancels the edit).
                          }}
                          onBlur={() => commitTextEdit()}
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => e.stopPropagation()}
                          onDoubleClick={(e) => e.stopPropagation()}
                          className="mx-1 h-5 min-w-0 flex-1 select-text rounded bg-black/70 px-1 text-[10px] font-medium text-white outline-none ring-1 ring-indigo-300"
                          style={{ pointerEvents: "auto" }}
                        />
                      ) : (
                        <span className="truncate px-1.5 text-[10px] font-medium text-white/90 pointer-events-none">
                          {line.text}
                        </span>
                      )}
                      {isDragging && (
                        <span className="absolute right-1 top-0.5 rounded bg-black/60 px-1 text-[8px] font-mono text-white/90 pointer-events-none">
                          {formatLyricTime(timeToUse)}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* ---- TRACK 2: Images ---- */}
              <div
                className="absolute left-0 right-0 border-b border-white/10 bg-white/[0.02] cursor-pointer"
                style={{ top: RULER_HEIGHT + TRACK_HEIGHT + TRACK_GAP, height: TRACK_HEIGHT }}
                onClick={seekFromClick}
                onDragOver={(e) => {
                  const types = Array.from(e.dataTransfer.types ?? []);
                  if (types.includes(IMAGE_ASSET_MIME) || types.includes("Files")) {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = "copy";
                    setDropIndicatorT(xToTime(e.clientX));
                  }
                }}
                onDragLeave={() => setDropIndicatorT(null)}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const t = xToTime(e.clientX);
                  setDropIndicatorT(null);
                  if (duration <= 0) {
                    flashV2Hint("Load audio first — the timeline needs a duration");
                    return;
                  }
                  if (lockedTracks.images) {
                    flashV2Hint("V2 is locked — unlock the track to place clips");
                    return;
                  }
                  const assetId = e.dataTransfer.getData(IMAGE_ASSET_MIME);
                  if (assetId && assetById.has(assetId)) {
                    placeImageClip(assetId, t);
                    return;
                  }
                  // File drop straight onto V2: import + place in one step.
                  const files = Array.from(e.dataTransfer.files ?? []).filter(isAcceptedImageFile);
                  if (files.length > 0 && onAddImageAssets) {
                    const created = onAddImageAssets(files);
                    if (created[0]) placeImageClip(created[0].id, t);
                  }
                }}
              >
                {duration > 0 && imageClips.length === 0 && (
                  <div className="absolute inset-y-1 left-0 right-0 flex items-center justify-center pointer-events-none">
                    <span className="text-[10px] text-white/15 italic">Drag images here from the media pool</span>
                  </div>
                )}
                {dropIndicatorT !== null && (
                  <div
                    className="absolute top-0 bottom-0 w-0.5 bg-emerald-400 z-40 pointer-events-none"
                    style={{ left: `${dropIndicatorT * zoomLevel}px` }}
                  />
                )}
                {v2Hint && (
                  <div className="absolute left-2 top-1 z-40 pointer-events-none rounded bg-black/70 px-1.5 py-0.5 text-[9px] text-amber-200">
                    {v2Hint}
                  </div>
                )}
                {duration > 0 && imageClips.map((clip) => {
                  const drag = clipDrag?.id === clip.id ? clipDrag : null;
                  const s = drag ? drag.curStart : clip.start;
                  const en = drag ? drag.curEnd : clip.end;
                  const asset = assetById.get(clip.assetId);
                  const selected = selectedClipId === clip.id;
                  return (
                    <div
                      key={clip.id}
                      className={`absolute top-1 bottom-1 rounded-[3px] flex items-center overflow-hidden transition-shadow ${
                        drag
                          ? "bg-emerald-500 z-30 shadow-lg shadow-emerald-500/30 ring-1 ring-emerald-200"
                          : selected
                          ? "bg-emerald-500/70 z-30 ring-1 ring-emerald-200"
                          : "bg-emerald-600/45 hover:bg-emerald-500/55 z-10 border border-emerald-400/25"
                      } ${activeTool === "select" ? "cursor-grab active:cursor-grabbing" : ""}`}
                      style={{
                        left: `${s * zoomLevel}px`,
                        width: `${Math.max((en - s) * zoomLevel - 1, 6)}px`,
                        touchAction: "none",
                      }}
                      onPointerDown={(e) => handleClipPointerDown(e, clip, "move")}
                      onPointerMove={handleClipPointerMove}
                      onPointerUp={handleClipPointerUp}
                      onPointerCancel={handleClipPointerUp}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedLyricId(null);
                      }}
                      title={`${asset?.name ?? "Image"} · ${formatLyricTime(s)} → ${formatLyricTime(en)}${activeTool === "trim" ? " · drag edges to trim" : " · drag to move, Del removes"}`}
                    >
                      {asset && (
                        <img
                          src={asset.url}
                          alt=""
                          draggable={false}
                          className="h-full w-6 shrink-0 object-cover pointer-events-none border-r border-emerald-300/20"
                        />
                      )}
                      <span className="truncate px-1.5 text-[10px] font-medium text-white/90 pointer-events-none">
                        {asset?.name ?? "Image"}
                      </span>
                      {selected && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            if (lockedTracks.images) return;
                            onDeleteImageClip?.(clip.id);
                            setSelectedClipId(null);
                          }}
                          className="ml-auto mr-1 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-black/60 text-[10px] leading-none text-white/80 hover:bg-black hover:text-white transition-colors"
                          title="Remove clip"
                        >
                          ×
                        </button>
                      )}
                      {activeTool === "trim" && (
                        <>
                          <div
                            onPointerDown={(e) => handleClipPointerDown(e, clip, "trim-l")}
                            onPointerMove={handleClipPointerMove}
                            onPointerUp={handleClipPointerUp}
                            onPointerCancel={handleClipPointerUp}
                            className="absolute left-0 top-0 bottom-0 w-2.5 cursor-ew-resize bg-emerald-200/60 hover:bg-emerald-100 transition-colors"
                            title="Trim start"
                          />
                          <div
                            onPointerDown={(e) => handleClipPointerDown(e, clip, "trim-r")}
                            onPointerMove={handleClipPointerMove}
                            onPointerUp={handleClipPointerUp}
                            onPointerCancel={handleClipPointerUp}
                            className="absolute right-0 top-0 bottom-0 w-2.5 cursor-ew-resize bg-emerald-200/60 hover:bg-emerald-100 transition-colors"
                            title="Trim end"
                          />
                        </>
                      )}
                      {drag && (
                        <span className="absolute right-1 top-0.5 rounded bg-black/60 px-1 text-[8px] font-mono text-white/90 pointer-events-none">
                          {formatLyricTime(drag.mode === "trim-l" ? s : en)}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* ---- TRACK 3: Audio (trimmable in Trim mode) ---- */}
              <div
                className="absolute left-0 right-0 bg-white/[0.03] cursor-pointer"
                style={{ top: RULER_HEIGHT + (TRACK_HEIGHT + TRACK_GAP) * 2, height: TRACK_HEIGHT }}
                onClick={seekFromClick}
              >
                {duration > 0 && (() => {
                  const shownDur = Math.max(0, shownTrim.end - shownTrim.start);
                  if (shownDur <= 0) return null;
                  const trimming = activeTool === "trim";
                  return (
                    <>
                      <div
                        className={`absolute top-1 bottom-1 left-0 rounded-[3px] border overflow-hidden ${
                          audioTrimDrag
                            ? "border-amber-300/70 shadow-lg shadow-amber-500/20"
                            : "border-amber-500/20"
                        }`}
                        style={{ width: `${shownDur * zoomLevel}px` }}
                        title={trimming
                          ? `Trimmed ${formatLyricTime(shownTrim.start)} → ${formatLyricTime(shownTrim.end)} of ${formatLyricTime(absDur)} · drag edges`
                          : "Audio"}
                      >
                        {/* Simple waveform-like gradient bar */}
                        <div className="absolute inset-0 bg-gradient-to-r from-amber-600/30 via-amber-500/40 to-amber-600/30" />
                        {/* Fake waveform texture */}
                        <div className="absolute inset-0 flex items-center gap-px px-1 opacity-40 pointer-events-none">
                          {Array.from({ length: Math.min(Math.floor(shownDur * zoomLevel / 3), 400) }, (_, i) => {
                            const h = 20 + Math.sin(i * 0.7) * 30 + Math.sin(i * 1.3) * 20 + Math.random() * 15;
                            return (
                              <div
                                key={i}
                                className="w-[2px] shrink-0 rounded-full bg-amber-400"
                                style={{ height: `${Math.min(h, 90)}%` }}
                              />
                            );
                          })}
                        </div>
                        <span className="absolute left-2 top-1/2 -translate-y-1/2 text-[10px] font-medium text-amber-200/60 pointer-events-none">
                          {isTrimmed
                            ? `Audio · ${formatLyricTime(shownTrim.start)}–${formatLyricTime(shownTrim.end)}`
                            : "Audio"}
                        </span>
                        {trimming && (
                          <>
                            <div
                              onPointerDown={(e) => handleAudioTrimPointerDown(e, "l")}
                              onPointerMove={handleAudioTrimPointerMove}
                              onPointerUp={handleAudioTrimPointerUp}
                              onPointerCancel={handleAudioTrimPointerUp}
                              className="absolute left-0 top-0 bottom-0 w-2.5 cursor-ew-resize bg-amber-200/70 hover:bg-amber-100 transition-colors"
                              style={{ touchAction: "none" }}
                              title="Trim start (cut head)"
                            />
                            <div
                              onPointerDown={(e) => handleAudioTrimPointerDown(e, "r")}
                              onPointerMove={handleAudioTrimPointerMove}
                              onPointerUp={handleAudioTrimPointerUp}
                              onPointerCancel={handleAudioTrimPointerUp}
                              className="absolute right-0 top-0 bottom-0 w-2.5 cursor-ew-resize bg-amber-200/70 hover:bg-amber-100 transition-colors"
                              style={{ touchAction: "none" }}
                              title="Trim end (cut tail)"
                            />
                          </>
                        )}
                      </div>
                      {isTrimmed && onResetAudioTrim && !lockedTracks.audio && (
                        <button
                          onClick={(e) => { e.stopPropagation(); onResetAudioTrim(); }}
                          className="absolute right-2 top-1/2 -translate-y-1/2 rounded bg-white/10 px-1.5 py-0.5 text-[9px] font-medium text-white/60 hover:bg-white/20 hover:text-white transition-colors"
                          title="Reset trim to full length"
                        >
                          Reset
                        </button>
                      )}
                    </>
                  );
                })()}
              </div>

              {/* ---- PLAYHEAD ---- */}
              {duration > 0 && (
                <div
                  className="pointer-events-none absolute z-50"
                  style={{ left: `${currentTime * zoomLevel}px`, top: 0, bottom: 0 }}
                >
                  {/* Head triangle */}
                  <div className="absolute -left-[5px] top-0 w-0 h-0"
                    style={{
                      borderLeft: "5px solid transparent",
                      borderRight: "5px solid transparent",
                      borderTop: "7px solid #ef4444",
                    }}
                  />
                  {/* Vertical line */}
                  <div className="absolute left-0 top-[6px] bottom-0 w-px bg-red-500" />
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </StudioScene>
  );

  if (typeof document === "undefined") return editor;
  return createPortal(editor, document.body);
}
