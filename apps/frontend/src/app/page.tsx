"use client";

import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AmbientBackgroundHandle } from "../components/AmbientBackground";
import PosterUpload from "../components/PosterUpload";
import AudioUpload from "../components/AudioUpload";
import LyricSync from "../components/LyricSync";
import AmbientControls from "../components/AmbientControls";
import CompositionControls from "../components/CompositionControls";
import {useComposition} from "../hooks/useComposition";
import IntroControls from "../components/IntroControls";
import { DEFAULT_INTRO_DURATION, INTRO_DURATION_STORAGE_KEY, normalizeIntroDuration, type IntroDuration } from "../lib/introSettings";
import VisualizerControls from "../components/VisualizerControls";
import LyricStyleControls from "../components/LyricStyleControls";
import StudioTransport from "../components/StudioTransport";
import FinalVideoPreview from "../components/FinalVideoPreview";
import GlassModeControl from "../components/GlassModeControl";
import { setEasyPreviewPace } from "../lib/sharedPreviewScheduler";
import FullscreenGlassControls from "../components/FullscreenGlassControls";
import { Button } from "../components/ui/button";
import { GlassSurface, StudioBackdrop, StudioScene, useFullGlass } from "../components/ui/glass";
import { Segmented } from "../components/ui/segmented";
import { type BeatAnalysis, useBeatSync } from "../hooks/useBeatSync";
import { SOURCE_URL } from "../lib/ownerAccess";
import type { LyricLine } from "../lib/lyrics";
import { shiftLyricTime } from "../lib/wordTiming";
import {
  DEFAULT_AMBIENT_SETTINGS,
  type AmbientSettings,
} from "../lib/ambientSettings";
import { DEFAULT_VISUALIZER_SETTINGS } from "../lib/visualizerSettings";
import type { VisualizerSettings } from "../lib/visualizerTypes";
import {
  DEFAULT_LYRIC_SETTINGS,
  LYRIC_HIGHLIGHT_MODE_STORAGE_KEY,
  LYRIC_WIPE_MODE_STORAGE_KEY,
  LYRIC_SCROLL_STYLE_STORAGE_KEY,
  LYRIC_SCROLL_WITH_BPM_STORAGE_KEY,
  LYRIC_SCROLL_SPEED_STORAGE_KEY,
  LYRIC_INTERLUDE_STORAGE_KEY,
  normalizeLyricScrollSpeed,
  normalizeLyricScrollStyle,
  normalizeLyricWipeMode,
  readLyricHighlightMode,
  type LyricSettings,
} from "../lib/lyricSettings";
import {
  DEFAULT_PREVIEW_QUALITY,
  type PreviewQualityTier,
} from "../lib/previewQuality";
import {
  clampImageClipRange,
  isAcceptedImageFile,
  makeAssetId,
  AUDIO_TRIM_MIN_DURATION,
  type AudioTrim,
  type ImageAsset,
  type ImageClip,
} from "../lib/imageAssets";
import {
  AUDIO_ANALYSIS_IN_PROGRESS_MESSAGE,
  isAcceptedAudioFile,
  isAudioAnalysisInProgress,
  analyzeAudioFile,
} from "../lib/audioImport";
import {
  useProjectHistory,
  type ProjectSnapshot,
} from "../hooks/useProjectHistory";

// Opened on demand, so the studio itself starts with less to download and compile.
const PreviewExportDialog = lazy(() => import('../components/PreviewExportDialog'));
const Timeline = lazy(() => import('../components/Timeline'));
const CleanFullscreenOverlay = lazy(() => import('../components/CleanFullscreenOverlay'));

const STUDIO_TABS = [
  { id: "song", label: "Song" },
  { id: "lyrics", label: "Lyrics" },
  { id: "style", label: "Lyric style" },
  { id: "artwork", label: "Artwork" },
  { id: "background", label: "Background" },
] as const;
type StudioTab = (typeof STUDIO_TABS)[number]["id"];

// A hidden settings panel skips playback re-renders. Song and Lyrics keep updating:
// one finishes uploads, the other listens for Space while it is out of sight.
const StudioPanel = memo(function StudioPanel({ id, tab, children }: { id: StudioTab; tab: StudioTab; children: React.ReactNode }) {
  return <div role="tabpanel" id={`panel-${id}`} aria-labelledby={`tab-${id}`} hidden={tab !== id}>{children}</div>;
}, (before, after) => before.id !== "song" && before.id !== "lyrics" && before.tab !== before.id && after.tab !== after.id);

export default function HomePage() {
  const [posterColors, setPosterColors] = useState<string[]>([]);
  const [backgroundUrl, setBackgroundUrl] = useState<string | null>(null);
  // RAW uploaded poster (object URL) — feeds the Apple-style ambient
  // renderer, which samples the artwork itself rather than the graded wash.
  const [posterUrl, setPosterUrl] = useState<string | null>(null);
  const [beatAnalysis, setBeatAnalysis] = useState<BeatAnalysis | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [songId,setSongId]=useState("");
  const [audioFileName, setAudioFileName] = useState<string | null>(null);
  const [lyricLines, setLyricLines] = useState<LyricLine[]>([]);
  const [ambientSettings, setAmbientSettings] = useState<AmbientSettings>(
    DEFAULT_AMBIENT_SETTINGS
  );
  const [visualizerSettings, setVisualizerSettings] = useState<VisualizerSettings>(
    DEFAULT_VISUALIZER_SETTINGS
  );
  const [lyricSettings, setLyricSettings] = useState<LyricSettings>(
    DEFAULT_LYRIC_SETTINGS
  );
  useEffect(() => {
    try {
      const highlightMode = readLyricHighlightMode(localStorage);
      if (highlightMode) setLyricSettings(settings => ({ ...settings, highlightMode }));
      const sustainMode = localStorage.getItem("lyrics-video.sustain-mode.v1");
      if (sustainMode === "manual" || sustainMode === "auto") {
        setLyricSettings(settings => ({ ...settings, sustainMode }));
      }
      const wipeMode = normalizeLyricWipeMode(localStorage.getItem(LYRIC_WIPE_MODE_STORAGE_KEY));
      setLyricSettings(settings => ({ ...settings, wipeMode }));
      const scrollStyle = normalizeLyricScrollStyle(localStorage.getItem(LYRIC_SCROLL_STYLE_STORAGE_KEY));
      setLyricSettings(settings => ({ ...settings, scrollStyle }));
      const scrollWithBpm = localStorage.getItem(LYRIC_SCROLL_WITH_BPM_STORAGE_KEY) !== "false";
      setLyricSettings(settings => ({ ...settings, scrollWithBpm }));
      const interludeEffect = localStorage.getItem(LYRIC_INTERLUDE_STORAGE_KEY) !== "false";
      setLyricSettings(settings => ({ ...settings, interludeEffect }));
      const savedSpeed = localStorage.getItem(LYRIC_SCROLL_SPEED_STORAGE_KEY);
      if (savedSpeed !== null) setLyricSettings(settings => ({ ...settings, scrollSpeed: normalizeLyricScrollSpeed(Number(savedSpeed)) }));
      const savedOffset = localStorage.getItem("lyrics-video.sync-offset-ms.v1");
      const syncOffsetMs = savedOffset === null ? 60 : Number(savedOffset);
      if (Number.isFinite(syncOffsetMs) && syncOffsetMs >= -300 && syncOffsetMs <= 300) {
        setLyricSettings(settings => ({ ...settings, syncOffsetMs }));
      }
    } catch { /* Storage can be unavailable in private mode. */ }
  }, []);
  const updateLyricSettings = useCallback((settings: LyricSettings) => {
    setLyricSettings(settings);
    try {
      localStorage.setItem(LYRIC_HIGHLIGHT_MODE_STORAGE_KEY, settings.highlightMode ?? "line");
      localStorage.setItem("lyrics-video.sustain-mode.v1", settings.sustainMode ?? "manual");
      localStorage.setItem(LYRIC_WIPE_MODE_STORAGE_KEY, normalizeLyricWipeMode(settings.wipeMode));
      localStorage.setItem(LYRIC_SCROLL_STYLE_STORAGE_KEY, normalizeLyricScrollStyle(settings.scrollStyle));
      localStorage.setItem(LYRIC_INTERLUDE_STORAGE_KEY, String(settings.interludeEffect !== false));
      localStorage.setItem(LYRIC_SCROLL_SPEED_STORAGE_KEY, String(normalizeLyricScrollSpeed(settings.scrollSpeed)));
      localStorage.setItem(LYRIC_SCROLL_WITH_BPM_STORAGE_KEY, String(settings.scrollWithBpm !== false));
      localStorage.setItem("lyrics-video.sync-offset-ms.v1", String(settings.syncOffsetMs ?? 60));
    }
    catch { /* The live setting still works when storage is unavailable. */ }
  }, []);
  // Live-preview canvas backing-store quality (1080p/2K/4K). Page-level so
  // the main preview, the editor's canvas-only preview, and the fullscreen
  // overlay all share one selection.
  const [previewQuality, setPreviewQuality] = useState<PreviewQualityTier>(
    DEFAULT_PREVIEW_QUALITY
  );
  // Part 7 Chunk 2: media-pool images, placed V2 clips, and the A1 trim
  // range (absolute audio seconds; null = full length).
  const [imageAssets, setImageAssets] = useState<ImageAsset[]>([]);
  const [imageClips, setImageClips] = useState<ImageClip[]>([]);
  const [audioTrim, setAudioTrim] = useState<AudioTrim | null>(null);
  // Track visibility persists beyond the editor session (applies to the
  // main preview + fullscreen too). Locks are editor-session-local.
  const [hiddenTracks, setHiddenTracks] = useState<{
    lyrics: boolean;
    images: boolean;
    audio: boolean;
  }>({ lyrics: false, images: false, audio: false });

  const toggleTrackVisibility = useCallback(
    (track: "lyrics" | "images" | "audio") => {
      setHiddenTracks((prev) => ({ ...prev, [track]: !prev[track] }));
    },
    []
  );

  /* ---- Undo/redo history (snapshot-based, app state) ---- */
  // Ref mirror so stable commit wrappers always see current values.
  const snapshotRef = useRef<ProjectSnapshot>({
    lyricLines: [],
    imageClips: [],
    audioTrim: null,
  });
  snapshotRef.current = { lyricLines, imageClips, audioTrim };
  const getSnapshot = useCallback(() => snapshotRef.current, []);
  const applySnapshot = useCallback((s: ProjectSnapshot) => {
    setLyricLines(s.lyricLines);
    setImageClips(s.imageClips);
    setAudioTrim(s.audioTrim);
  }, []);
  const { commit, undo, redo, canUndo, canRedo, clear: clearHistory } =
    useProjectHistory(getSnapshot, applySnapshot);

  // Commit wrappers — the ONLY paths that record history. Drags commit
  // once on release; taps/commits commit once per action.
  const commitLyricLines = useCallback(
    (next: LyricLine[]) => {
      // Chronological-order guarantee: every consumer (canvas scroll math,
      // V1 lane, LyricSync list + highlight, undo snapshots) assumes
      // timestamp-ascending order, but retime edits write timestamps
      // in place and can scramble array order. Normalizing here covers
      // ALL edit paths at the single chokepoint. Stable sort: text-only
      // edits never reshuffle. Nulls last, matching parseLRC convention.
      const previousById = new Map(snapshotRef.current.lyricLines.map(line => [line.id, line]));
      const ordered = next.map(line => {
        const previous = previousById.get(line.id);
        // Text changes invalidate authored word boundaries. Retime edits move
        // existing intervals together; reset removes them. Undo keeps originals.
        if (!previous || !line.words || previous.words !== line.words) return line;
        if (line.text !== previous.text || line.timestamp === null) return { ...line, words: undefined };
        if (previous.timestamp !== null && line.timestamp !== previous.timestamp) {
          return { ...line, words: shiftLyricTime(previous, line.timestamp - previous.timestamp).words };
        }
        return line;
      }).sort(
        (a, b) => (a.timestamp ?? Infinity) - (b.timestamp ?? Infinity)
      );
      commit({ ...snapshotRef.current, lyricLines: ordered });
    },
    [commit]
  );
  const commitImageClips = useCallback(
    (next: ImageClip[]) => {
      commit({ ...snapshotRef.current, imageClips: next });
    },
    [commit]
  );
  const commitAudioTrim = useCallback(
    (next: AudioTrim | null) => {
      commit({ ...snapshotRef.current, audioTrim: next });
    },
    [commit]
  );

  const trimStart = audioTrim?.start ?? 0;

  const syncedLyrics = useMemo(() => {
    return lyricLines
      .filter(
        (line): line is LyricLine & { timestamp: number } =>
          line.timestamp !== null
      )
      .sort((a, b) => (a.timestamp as number) - (b.timestamp as number))
      // Project-time projection: hide (don't clamp) lines trimmed away
      // with the audio head. Canvas + V1 lane consume project time.
      .map((line) => shiftLyricTime(line, -trimStart))
      .filter((line) => (line.timestamp as number) >= -1e-6);
  }, [lyricLines, trimStart]);

  const [tab, setTab] = useState<StudioTab>("song");
  const [isTimelineOpen, setIsTimelineOpen] = useState(false);
  const [isFullscreenOpen, setIsFullscreenOpen] = useState(false);
  const [isPreviewExportOpen, setIsPreviewExportOpen] = useState(false);
  const [exportLocked, setExportLocked] = useState(false);
  // Session-scoped one-shot: the video intro (artwork → ripple → background)
  // plays exactly once at the very first playback, on whichever surface is
  // playing (main preview, timeline preview, or fullscreen).
  const [introDuration, setIntroDuration] = useState<IntroDuration>(DEFAULT_INTRO_DURATION);
  const [introReplayKey, setIntroReplayKey] = useState(0);
  useEffect(() => {
    try { setIntroDuration(normalizeIntroDuration(localStorage.getItem(INTRO_DURATION_STORAGE_KEY))); } catch { /* Live controls still work without storage. */ }
  }, []);
  const updateIntroDuration = (value: IntroDuration) => {
    setIntroDuration(value);
    try { localStorage.setItem(INTRO_DURATION_STORAGE_KEY, String(value)); } catch { /* Keep the live value. */ }
  };
  const [introConsumed, setIntroConsumed] = useState(false);
  const handleIntroStart = useCallback(() => setIntroConsumed(true), []);
  const ambientRef = useRef<AmbientBackgroundHandle>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  // Tracks the live audio object URL regardless of which importer created
  // it (main card or media pool) so pool imports can revoke the previous one.
  const audioUrlRef = useRef<string | null>(null);
  const imageAssetsRef = useRef<ImageAsset[]>([]);
  useEffect(() => {
    imageAssetsRef.current = imageAssets;
  }, [imageAssets]);

  // Revoke page-owned object URLs on unmount (pool-imported audio + images).
  // Card-imported audio URLs are revoked by AudioUpload itself; revoking an
  // already-revoked URL is a safe no-op.
  useEffect(() => {
    return () => {
      if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
      imageAssetsRef.current.forEach((a) => URL.revokeObjectURL(a.url));
    };
  }, []);

  // Escape key handler for the single fullscreen preview overlay.
  // Fallback path only: browser-native Esc exits native fullscreen without
  // ever reaching keydown (synced back via fullscreenchange below).
  useEffect(() => {
    if (!isFullscreenOpen) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsFullscreenOpen(false);
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [isFullscreenOpen]);

  // ---- Native browser fullscreen for the preview overlay ----
  // The overlay alone can only fill the viewport below the browser chrome;
  // the real Fullscreen API hides tabs/address bar and reports the
  // monitor's resolution (exact 16:9 screens then show zero bars via the
  // existing letterbox math, which stays as the non-16:9 fallback).
  const isFullscreenOpenRef = useRef(isFullscreenOpen);
  isFullscreenOpenRef.current = isFullscreenOpen;

  const closeFullscreen = useCallback(() => {
    try {
      const doc = document as Document & {
        webkitFullscreenElement?: Element | null;
        webkitExitFullscreen?: () => Promise<void> | void;
      };
      if (doc.fullscreenElement ?? doc.webkitFullscreenElement) {
        const exit =
          doc.exitFullscreen?.bind(doc) ?? doc.webkitExitFullscreen?.bind(doc);
        const result = exit?.();
        if (result instanceof Promise) result.catch(() => {});
      }
    } catch {
      // Non-fatal: overlay state below still closes.
    }
    setIsFullscreenOpen(false);
  }, []);

  const enterFullscreen = useCallback(() => {
    setIsFullscreenOpen(true);
    // Synchronous in the click handler: browsers require transient user
    // activation. Rejection (permissions/iframe/iOS) falls back silently
    // to viewport-fill — the overlay stays fully usable.
    try {
      const el = document.documentElement as HTMLElement & {
        webkitRequestFullscreen?: () => Promise<void> | void;
      };
      const request =
        el.requestFullscreen?.bind(el) ?? el.webkitRequestFullscreen?.bind(el);
      const result = request?.();
      if (result instanceof Promise) {
        result.catch((err) =>
          console.warn("Native fullscreen unavailable, using viewport fallback:", err)
        );
      }
    } catch (err) {
      console.warn("Native fullscreen unavailable, using viewport fallback:", err);
    }
  }, []);

  // Browser-native exit (Esc consumed by the browser) never reaches our
  // keydown handler — sync overlay state back instead.
  useEffect(() => {
    const onNativeChange = () => {
      const doc = document as Document & {
        webkitFullscreenElement?: Element | null;
      };
      if (!(doc.fullscreenElement ?? doc.webkitFullscreenElement)) {
        if (isFullscreenOpenRef.current) setIsFullscreenOpen(false);
      }
    };
    document.addEventListener("fullscreenchange", onNativeChange);
    document.addEventListener("webkitfullscreenchange", onNativeChange);
    return () => {
      document.removeEventListener("fullscreenchange", onNativeChange);
      document.removeEventListener("webkitfullscreenchange", onNativeChange);
    };
  }, []);


  const handleKickHit = useCallback((strength: number) => {
    ambientRef.current?.triggerPulse(strength);
  }, []);

  // Snare events remain available to other consumers, but never pulse the background.
  const handleSnareHit = useCallback(() => {}, []);

  const handleAmbient = useCallback(
    (kick: number, snare: number) => {
      ambientRef.current?.setAmbientLevels(kick, snare);
    },
    []
  );

  const { isPlaying, currentTime, duration, absoluteDuration, toggle, seek } = useBeatSync(
    audioRef,
    beatAnalysis,
    {
      onKick: handleKickHit,
      onSnare: handleSnareHit,
      onAmbient: handleAmbient,
    },
    audioTrim
  );

  // Project duration drives clip clamping (trimmed length, or full length).
  const projectDuration = audioTrim
    ? Math.max(0, audioTrim.end - audioTrim.start)
    : absoluteDuration;

  const compositionModel=useComposition(songId,audioFileName,posterUrl,audioUrl,lyricLines,trimStart,projectDuration,absoluteDuration);
  const handleAudioSource = (url: string | null, fileName: string | null, id?:string) => {
    setSongId(id??"");
    audioUrlRef.current = url;
    setAudioUrl(url);
    setAudioFileName(fileName);
    // Any (re)load through the main card resets the trim to full length.
    // Raw setters + history clear: file replacement is not undoable.
    setAudioTrim(null);
    clearHistory();
  };

  /**
   * Media-pool audio import: the SAME flow as the main AudioUpload card
   * (shared analyzeAudioFile — no duplicated logic). Replaces the
   * current project audio, resets trim, and re-runs beat analysis.
   * Not undoable — clears history.
   */
  const importAudioFile = useCallback(async (file: File): Promise<void> => {
    if (isAudioAnalysisInProgress()) {
      throw new Error(AUDIO_ANALYSIS_IN_PROGRESS_MESSAGE);
    }
    if (!isAcceptedAudioFile(file)) {
      throw new Error("Please choose an MP3, WAV, M4A, or OGG file.");
    }
    const { analysis,audioHash } = await analyzeAudioFile(file);
    setSongId(audioHash);
    if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
    const url = URL.createObjectURL(file);
    audioUrlRef.current = url;
    setAudioUrl(url);
    setAudioFileName(file.name);
    setAudioTrim(null);
    clearHistory();
    setBeatAnalysis(analysis);
  }, [clearHistory]);

  /**
   * Media-pool image import. Returns the created assets synchronously so
   * a file-drop directly onto the V2 track can import + place in one step.
   */
  const addImageAssets = useCallback((files: File[]): ImageAsset[] => {
    const accepted = files.filter(isAcceptedImageFile);
    if (accepted.length === 0) return [];
    const created: ImageAsset[] = accepted.map((file) => ({
      id: makeAssetId(),
      name: file.name,
      url: URL.createObjectURL(file),
    }));
    // Asset imports are NOT undoable (approved default): undoing an import
    // while placed clips reference the asset would orphan clips. Placing,
    // moving, trimming and deleting clips are still fully tracked.
    setImageAssets((prev) => [...prev, ...created]);
    // Probe intrinsic dimensions asynchronously for nicer thumbnails.
    created.forEach((asset) => {
      const probe = new Image();
      probe.onload = () => {
        setImageAssets((prev) =>
          prev.map((a) =>
            a.id === asset.id
              ? { ...a, width: probe.naturalWidth, height: probe.naturalHeight }
              : a
          )
        );
      };
      probe.src = asset.url;
    });
    return created;
  }, []);

  const addImageClip = useCallback(
    (clip: ImageClip) => {
      const { start, end } = clampImageClipRange(
        clip.start,
        clip.end,
        projectDuration
      );
      commitImageClips([
        ...snapshotRef.current.imageClips,
        { ...clip, start, end },
      ]);
    },
    [projectDuration, commitImageClips]
  );

  const updateImageClip = useCallback(
    (id: string, start: number, end: number) => {
      const { start: s, end: e } = clampImageClipRange(
        start,
        end,
        projectDuration
      );
      commitImageClips(
        snapshotRef.current.imageClips.map((c) =>
          c.id === id ? { ...c, start: s, end: e } : c
        )
      );
    },
    [projectDuration, commitImageClips]
  );

  const deleteImageClip = useCallback(
    (id: string) => {
      commitImageClips(
        snapshotRef.current.imageClips.filter((c) => c.id !== id)
      );
    },
    [commitImageClips]
  );

  const handleAudioTrimChange = useCallback(
    (trim: AudioTrim) => {
      const abs = absoluteDuration > 0 ? absoluteDuration : trim.end;
      const start = Math.max(0, Math.min(trim.start, abs - AUDIO_TRIM_MIN_DURATION));
      const end = Math.max(
        start + AUDIO_TRIM_MIN_DURATION,
        Math.min(trim.end, Math.max(AUDIO_TRIM_MIN_DURATION, abs))
      );
      commitAudioTrim({ start, end });
    },
    [absoluteDuration, commitAudioTrim]
  );

  const resetAudioTrim = useCallback(() => {
    commitAudioTrim(null);
  }, [commitAudioTrim]);

  useEffect(() => {
    return () => {
      if (backgroundUrl) URL.revokeObjectURL(backgroundUrl);
    };
  }, [backgroundUrl]);

  const handleBackgroundGenerated = (url: string | null) => {
    setBackgroundUrl(url);
  };

  const handleColorsExtracted = (colors: string[]) => {
    setPosterColors(colors);
    // Preserve the user's ambient sliders across poster changes: resetting
    // to defaults here wiped sigma/drift/spread/vignette tuning on every
    // upload, which read as the field "ignoring" its controls.
  };

  const backdrop = useMemo(() => <StudioBackdrop colors={posterColors} imageUrl={backgroundUrl} />, [posterColors, backgroundUrl]);
  const fullGlass = useFullGlass();
  useEffect(() => setEasyPreviewPace(!fullGlass), [fullGlass]);
  const songTitle = compositionModel.options.title || compositionModel.title;
  const previewProps = {
    composition: compositionModel.scene, posterColors, backgroundUrl, posterUrl, ambientSettings, visualizerSettings, beatAnalysis,
    audioRef, ambientRef, syncedLyrics, lyricSettings, isPlaying, currentTime, duration, hasAudio: !!audioUrl, previewQuality,
    imageClips, imageAssets, trimStartSec: trimStart, hiddenLayers: hiddenTracks, introDuration, introReplayKey,
    introAvailable: !introConsumed && !isFullscreenOpen, onIntroStart: handleIntroStart,
  };

  return (
    <>
      <div inert={exportLocked} style={{ display: 'contents' }}>
      <audio
        ref={audioRef}
        src={audioUrl ?? undefined}
        preload="auto"
        style={{ display: "none" }}
        // A1 track visibility = mute. The analyser taps the signal
        // pre-mute, so visuals keep dancing while silent.
        muted={hiddenTracks.audio}
      />

      <StudioScene className="relative isolate">
      {backdrop}
      <main className="flex min-h-dvh flex-col text-fg lg:h-dvh">
        <header className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 lg:px-5">
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-lg font-semibold">{songTitle || "Lyrics Video"}</h1>
            {compositionModel.options.artist && <p className="truncate text-sm text-soft">{compositionModel.options.artist}</p>}
          </div>
          <div className="flex items-center gap-2">
            <a href={SOURCE_URL} target="_blank" rel="noopener noreferrer" className="px-2 text-sm text-soft hover:text-fg">GitHub</a>
            <Button variant="secondary" onClick={() => setIsTimelineOpen(true)}>Open Editor</Button>
            <Button variant="secondary" onClick={enterFullscreen} aria-label="Expand to fullscreen">Fullscreen</Button>
            <Button aria-label="Export video" onClick={() => { audioRef.current?.pause(); setIsPreviewExportOpen(true); }}>Export video</Button>
          </div>
        </header>

        <div className="flex min-h-0 flex-1 flex-col gap-4 px-4 pb-4 lg:flex-row lg:px-5 lg:pb-5">
          <div className="flex min-w-0 flex-col gap-4 lg:flex-1">
            <div className="studio-stage min-h-0 lg:flex-1">
              {/* The preview repaints every frame; ignored, it never makes the glass recapture. */}
              <div data-lg-ignore className="studio-screen relative overflow-hidden rounded-[22px] bg-black shadow-2xl shadow-black/40">
                {!isTimelineOpen && <FinalVideoPreview {...previewProps} />}
              </div>
            </div>
            <StudioTransport lines={syncedLyrics} currentTime={currentTime} duration={duration} isPlaying={isPlaying} hasAudio={!!audioUrl}
              bpm={beatAnalysis?.bpm} quality={previewQuality} onQualityChange={setPreviewQuality} onToggle={toggle} onSeek={seek} />
          </div>

          <GlassSurface as="aside" radius={28} aria-label="Video settings" className="flex min-h-0 flex-col lg:w-[420px] lg:shrink-0">
            <div className="shrink-0 p-3 pb-2">
              <Segmented<StudioTab> kind="tabs" aria-label="Settings" value={tab} onValueChange={setTab} className="studio-tabs"
                options={STUDIO_TABS.map(({ id, label }) => ({ value: id, label }))} />
            </div>
            {/* Panels stay mounted: the upload cards own their files. */}
            <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain rounded-b-[28px]">
              <StudioPanel id="song" tab={tab}>
                <AudioUpload onBeatAnalysis={setBeatAnalysis} onAudioSource={handleAudioSource} externalFileName={audioFileName} />
                <PosterUpload onColorsExtracted={handleColorsExtracted} onBackgroundGenerated={handleBackgroundGenerated} onPosterSource={setPosterUrl} />
              </StudioPanel>
              <StudioPanel id="lyrics" tab={tab}>
                {!isTimelineOpen && <LyricSync onMetadata={metadata => compositionModel.update(metadata)} lines={lyricLines} onChange={commitLyricLines}
                  audioRef={audioRef} hasAudio={!!audioUrl} isPlaying={isPlaying}
                  // LyricSync stores absolute timestamps (tap stamps audio.currentTime).
                  currentTime={currentTime + trimStart} audioFileName={audioFileName} />}
              </StudioPanel>
              <StudioPanel id="style" tab={tab}>
                <LyricStyleControls lines={syncedLyrics} settings={lyricSettings} bpm={beatAnalysis?.bpm} onChange={updateLyricSettings} />
              </StudioPanel>
              <StudioPanel id="artwork" tab={tab}>
                <CompositionControls model={compositionModel} duration={projectDuration} identity={songId} />
                <IntroControls duration={introDuration} onChange={updateIntroDuration} canReplay={!!posterUrl && !!audioUrl}
                  onReplay={() => { if (compositionModel.scene?.config.artworkSide) seek(0); setIntroConsumed(false); setIntroReplayKey(value => value + 1); if (!isPlaying) toggle(); }} />
              </StudioPanel>
              <StudioPanel id="background" tab={tab}>
                <AmbientControls settings={ambientSettings} onChange={setAmbientSettings} />
                <VisualizerControls settings={visualizerSettings} onChange={setVisualizerSettings} />
                <div className="flex items-center justify-between gap-3 px-5 py-5 text-sm text-soft">
                  <span>{beatAnalysis ? `${beatAnalysis.bands.kick?.hits.length ?? 0} kicks, ${beatAnalysis.bands.snare?.hits.length ?? 0} snares found` : "No song analyzed yet"}</span>
                  <Button variant="secondary" size="sm" onClick={() => ambientRef.current?.triggerPulse(1)}>Test a beat</Button>
                </div>
                <GlassModeControl />
              </StudioPanel>
            </div>
          </GlassSurface>
        </div>
      </main>
      </StudioScene>

      {/* Timeline Editor overlay (portals itself to document.body, so it is
          not trapped inside the transformed motion layout above). Normal
          editor view: media pool + bounded preview + transport + tracks. */}
      {isTimelineOpen && (
         <Suspense fallback={<div role="status" className="fixed inset-0 z-[100] flex items-center justify-center bg-stage text-soft">Opening the editor…</div>}><Timeline
           lines={lyricLines}
           onChange={commitLyricLines}
           duration={duration}
           currentTime={currentTime}
           audioRef={audioRef}
           isPlaying={isPlaying}
           onTogglePlay={toggle}
           onSeek={seek}
           onClose={() => setIsTimelineOpen(false)}
           backdrop={backdrop}
           sustainMode={lyricSettings.sustainMode}
           onFullscreenPreview={() => enterFullscreen()}
           audioFileName={audioFileName}
           trimStartSec={trimStart}
           audioTrim={audioTrim}
           absoluteDuration={absoluteDuration}
           onAudioTrimChange={handleAudioTrimChange}
           onResetAudioTrim={resetAudioTrim}
           imageAssets={imageAssets}
           imageClips={imageClips}
           onImportAudio={importAudioFile}
           onAddImageAssets={addImageAssets}
           onAddImageClip={addImageClip}
           onUpdateImageClip={updateImageClip}
           onDeleteImageClip={deleteImageClip}
           onUndo={undo}
           onRedo={redo}
           canUndo={canUndo}
           canRedo={canRedo}
           hiddenTracks={hiddenTracks}
           onToggleTrackVisibility={toggleTrackVisibility}
             videoPreviewNode={<FinalVideoPreview {...previewProps} exclusiveSurface />}
         /></Suspense>
      )}

      {/* THE single fullscreen overlay (portals itself to document.body).
          Both the main preview's expand icon and the editor's fullscreen
          icon route here: video only, edge-to-edge, minimal auto-hiding
          play/pause, no other UI. */}
      {isFullscreenOpen && (
        <Suspense fallback={<div className="fixed inset-0 z-[200] bg-black" />}><CleanFullscreenOverlay composition={compositionModel.scene}
          renderControls={visible => <FullscreenGlassControls visible={visible} isPlaying={isPlaying} hasAudio={!!audioUrl} currentTime={currentTime}
            duration={duration} color={posterColors[0]} onTogglePlay={toggle} onClose={closeFullscreen} />}
          posterColors={posterColors}
          backgroundUrl={backgroundUrl}
          posterUrl={posterUrl}
          ambientSettings={ambientSettings}
          visualizerSettings={visualizerSettings}
          beatAnalysis={beatAnalysis}
          audioRef={audioRef}
          ambientRef={ambientRef}
          syncedLyrics={syncedLyrics}
          lyricSettings={lyricSettings}
          isPlaying={isPlaying}
          currentTime={currentTime}
          duration={duration}
          onTogglePlay={toggle}
           onClose={() => closeFullscreen()}
           hasAudio={!!audioUrl}
           previewQuality={previewQuality}
           imageClips={imageClips}
           imageAssets={imageAssets}
           trimStartSec={trimStart}
           hiddenLayers={hiddenTracks}
           introDuration={introDuration} introReplayKey={introReplayKey}
           introAvailable={!introConsumed}
           onIntroStart={handleIntroStart}
         /></Suspense>
      )}
      </div>
      {isPreviewExportOpen && <Suspense fallback={<div role="status" className="fixed inset-0 z-[400] flex items-center justify-center bg-black/80 text-white">Loading export controls…</div>}>
        <PreviewExportDialog backdrop={backdrop} onClose={() => setIsPreviewExportOpen(false)} onLock={setExportLocked} source={{
          name: (audioFileName || 'lyrics-video').replace(/\.[^.]+$/, ''),
          audioUrl, posterUrl, posterColors, analysis: beatAnalysis,
          composition:compositionModel.scene, compositionPending:compositionModel.pending, lines: syncedLyrics, ambientSettings, lyricSettings, visualizerSettings, introDuration,
          currentTime, duration, audioDuration: absoluteDuration, trimStart,
          imageClips, hiddenLayers: hiddenTracks,
        }} />
      </Suspense>}
    </>
  );
}
