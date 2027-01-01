"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import { createPortal } from "react-dom";
import { motion } from "framer-motion";
import AmbientBackground, { type AmbientBackgroundHandle } from "./AmbientBackground";
import SixLineVisualizer from "./visualizer/SixLineVisualizer";
import { AscendLyricDisplay } from "./AscendLyricDisplay";
import CompositionLayer from "./CompositionLayer";
import type { Composition } from "../lib/composition";
import IntroSequence, { type IntroPhase } from "./IntroSequence";
import { DEFAULT_INTRO_DURATION, type IntroDuration } from "../lib/introSettings";
import ImageOverlayLayer from "./ImageOverlayLayer";
import type { BeatAnalysis } from "../hooks/useBeatSync";
import type { AmbientSettings } from "../lib/ambientSettings";
import type { VisualizerSettings } from "../lib/visualizerTypes";
import type { LyricLine } from "../lib/lyrics";
import type { LyricSettings } from "../lib/lyricSettings";
import type { PreviewQualityTier } from "../lib/previewQuality";
import type { ImageAsset, ImageClip } from "../lib/imageAssets";
import { pushCoverSurface } from "../lib/videoSurface";
import { formatLyricTime } from "../lib/lyrics";
import PreviewPerfOverlay from "./PreviewPerfOverlay";

/**
 * Largest 16:9 rectangle fitting the current viewport (YouTube-style
 * letterboxing): viewport wider than 16:9 → vertical bars left/right;
 * taller → horizontal bars top/bottom. Measured in JS so the frame never
 * depends on CSS aspect-ratio/max-constraint interactions.
 */
function useLetterbox(): { width: number; height: number } {
  const measure = () => {
    if (typeof window === "undefined") return { width: 1280, height: 720 };
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (vw <= 0 || vh <= 0) return { width: 1280, height: 720 };
    if (vw / vh > 16 / 9) {
      const height = vh;
      return { width: Math.floor(height * (16 / 9)), height };
    }
    const width = vw;
    return { width, height: Math.floor(width * (9 / 16)) };
  };
  const [frame, setFrame] = useState(measure);
  useEffect(() => {
    const onResize = () => setFrame(measure());
    setFrame(measure());
    window.addEventListener("resize", onResize);
    window.addEventListener("orientationchange", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("orientationchange", onResize);
    };
  }, []);
  return frame;
}

export interface CleanFullscreenOverlayProps {
  /** Studio-only controls. Without it (as in the cloud exporter) the built-in ones render. */
  renderControls?: (visible: boolean) => React.ReactNode;
  composition?: Composition;
  offlineComposition?: boolean;
  posterColors: string[];
  backgroundUrl: string | null;
  /** RAW uploaded poster for the Apple-style ambient renderer. */
  posterUrl?: string | null;
  ambientSettings: AmbientSettings;
  visualizerSettings: VisualizerSettings;
  beatAnalysis: BeatAnalysis | null;
  audioRef: React.RefObject<HTMLAudioElement | null>;
  ambientRef: React.RefObject<AmbientBackgroundHandle | null>;
  syncedLyrics: LyricLine[];
  lyricSettings: LyricSettings;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  onTogglePlay: () => void;
  onClose: () => void;
  hasAudio: boolean;
  /** Placed V2 image clips (project-time; currentTime is project time). */
  imageClips?: ImageClip[];
  imageAssets?: ImageAsset[];
  /** Absolute trim head; subtracted from the audio clock for lyric sync. */
  trimStartSec?: number;
  /** Track visibility from the editor (V1 eye → lyrics, V2 eye → images). */
  hiddenLayers?: { lyrics?: boolean; images?: boolean };

  /** Live preview canvas resolution tier (backing-store sharpness). */
  previewQuality?: PreviewQualityTier;

  /** One-shot session intro (see FinalVideoPreview). */
  introAvailable?: boolean;
  introDuration?: IntroDuration;
  introReplayKey?: number;
  onIntroStart?: () => void;
}

export default function CleanFullscreenOverlay({  composition, offlineComposition = false, posterColors,
  backgroundUrl,
  posterUrl,
  ambientSettings,
  visualizerSettings,
  beatAnalysis,
  audioRef,
  ambientRef,
  syncedLyrics,
  lyricSettings,
  isPlaying,
  currentTime,
  duration,
  onTogglePlay,
  onClose,
  hasAudio,
  imageClips = [],
  imageAssets = [],
  trimStartSec = 0,
  hiddenLayers,
  previewQuality,
  introAvailable = false,
  introDuration = DEFAULT_INTRO_DURATION,
  introReplayKey = 0,
  onIntroStart,
  renderControls,
}: CleanFullscreenOverlayProps) {
  const side = Boolean(composition?.config.enabled && composition.config.artworkSide && posterUrl);
  const sceneLayer = composition?.config.enabled && posterUrl && !offlineComposition ?
    <CompositionLayer exclusive scene={composition} url={posterUrl} audio={audioRef} time={currentTime}
      trim={trimStartSec} duration={duration} intro={introDuration} focus={Math.max(.3,Math.min(.6,(lyricSettings.activeLinePosition ?? 50)/100))}/> : null;
  const sideStyle:React.CSSProperties|undefined = side ? {position:'absolute', inset:'0 auto auto 0',width:1920,height:1080,
    transform:'scale(var(--composition-scale,1))',transformOrigin:'top left',opacity:'var(--composition-reveal,0)'} : undefined;
  const [controlsVisible, setControlsVisible] = useState(true);
  const hideTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const frame = useLetterbox();

  // One-shot intro: plays if this surface handles the session's first play.
  const [introActive, setIntroActive] = useState(false);
  const introStartedRef = useRef(false);
  const introRunRef = useRef(introReplayKey);
  const [lyricsStaged, setLyricsStaged] = useState(true);
  useEffect(() => {
    if (introRunRef.current !== introReplayKey) {
      introRunRef.current = introReplayKey; introStartedRef.current = false;
    }
    if (introAvailable && !introStartedRef.current && isPlaying && hasAudio && posterUrl) {
      introStartedRef.current = true;
      setIntroActive(true);
      setLyricsStaged(false);
      onIntroStart?.();
    }
  }, [introAvailable, introReplayKey, isPlaying, hasAudio, posterUrl, onIntroStart]);
  const handleIntroPhase = (phase: IntroPhase) => {
    if (phase === "lyrics") setLyricsStaged(true);
  };

  // Auto-hide controls after 2.5s of no user movement
  const resetHideTimer = useCallback(() => {
    setControlsVisible(true);
    if (hideTimeoutRef.current) {
      clearTimeout(hideTimeoutRef.current);
    }
    hideTimeoutRef.current = setTimeout(() => {
      setControlsVisible(false);
    }, 2500);
  }, []);

  useEffect(() => {
    resetHideTimer();
    const handleActivity = () => resetHideTimer();

    window.addEventListener("mousemove", handleActivity);
    window.addEventListener("mousedown", handleActivity);
    window.addEventListener("keydown", handleActivity);
    window.addEventListener("touchstart", handleActivity);

    return () => {
      if (hideTimeoutRef.current) clearTimeout(hideTimeoutRef.current);
      window.removeEventListener("mousemove", handleActivity);
      window.removeEventListener("mousedown", handleActivity);
      window.removeEventListener("keydown", handleActivity);
      window.removeEventListener("touchstart", handleActivity);
    };
  }, [resetHideTimer]);

  // Keyboard controls: Escape to exit, Space to toggle play
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === " " && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) {
        e.preventDefault();
        onTogglePlay();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose, onTogglePlay]);

  // Lock body scroll
  useEffect(() => {
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = "";
    };
  }, []);

  // This overlay covers the whole viewport: while mounted, every non-overlay
  // canvas layer (page background, main preview) idles its render loop —
  // they own zero visible pixels behind the z-200 cover.
  useEffect(() => pushCoverSurface(), []);

  // THE single fullscreen implementation (both the main preview's expand
  // icon and the editor's fullscreen icon route here via page state).
  // Portaled to document.body so `fixed inset-0` is viewport-relative and
  // never trapped inside a transformed framer-motion ancestor.
  const overlay = (
    <div
      className={`fixed inset-0 z-[200] w-screen h-screen bg-black flex items-center justify-center overflow-hidden select-none ${
        !controlsVisible ? "cursor-none" : ""
      }`}
    >
      {/* 16:9 Letterboxed Video Canvas — explicit pixel frame from
          useLetterbox; leftover viewport space stays black bars. All
          content layers are absolute inset-0 inside this frame. */}
      <div
        className="relative overflow-hidden shadow-2xl bg-black"
        style={{ width: `${frame.width}px`, height: `${frame.height}px` }}
      >
        {/* Layer 1: Ambient Background */}
        <div data-intro-background className="absolute inset-0 z-0 pointer-events-none">
          <AmbientBackground
            ref={ambientRef}
            colors={posterColors}
            imageUrl={backgroundUrl}
            sourceUrl={posterUrl}
            beatAnalysis={beatAnalysis}
            settings={ambientSettings}
            audioRef={audioRef}
            fillParent
            qualityTier={previewQuality}
            exclusiveSurface
          />
        </div>

        {/* Layer 2: Six Line Visualizer */}
        <div className="absolute inset-0 z-10 pointer-events-none">
          <SixLineVisualizer
            showFrame={!side}
            audioRef={audioRef}
            beatAnalysis={beatAnalysis}
            colors={posterColors}
            settings={visualizerSettings}
            fillParent
            qualityTier={previewQuality}
            exclusiveSurface
          />
        </div>

        {sceneLayer}
        {/* Layer 2b: Placed image overlays (V2 clips) */}
        {hiddenLayers?.images !== true && (
          <div className="absolute inset-0 z-[15] pointer-events-none">
            <ImageOverlayLayer
              clips={imageClips}
              assets={imageAssets}
              currentTime={currentTime}
            />
          </div>
        )}

        {/* Layer 3: Ascend Lyric Display (wrapper handles intro staging) */}
        {hiddenLayers?.lyrics !== true && (
          <motion.div
            // Remount when the composition starts: values left by the centred layout's
            // animation would otherwise override this layer's scale and reveal.
            key={side ? "side" : "centred"}
            data-composition-lyrics={side || undefined}
              style={sideStyle}
              className="absolute inset-0 z-20 pointer-events-none flex items-center justify-center"
            initial={false}
            animate={
              side ? undefined : lyricsStaged
                ? { opacity: 1, y: 0, filter: "brightness(1)" }
                : { opacity: 0, y: 10, filter: "brightness(0.96)" }
            }
            transition={{ duration: 0.45, ease: "easeOut" }}
          >
            <AscendLyricDisplay
              lines={syncedLyrics}
              currentTime={currentTime}
              settings={lyricSettings}
              bpm={beatAnalysis?.bpm} kicks={beatAnalysis?.bands.kick?.hits}
              audioRef={audioRef}
              timeOffsetSec={trimStartSec}
              posterColors={posterColors}
            />
          </motion.div>
        )}

        {/* Artwork intro: approved GPU refraction and short dissolve */}
        {(side ? !offlineComposition && currentTime < introDuration && hasAudio : introActive) && (
          <IntroSequence
            key={introReplayKey} posterUrl={posterUrl} duration={introDuration} isPlaying={isPlaying}
            projectTime={side ? () => Math.max(0,(audioRef.current?.currentTime ?? currentTime+trimStartSec)-trimStartSec) : undefined}
            onPhaseChange={handleIntroPhase}
            onDone={() => { setLyricsStaged(true); setIntroActive(false); }}
          />
        )}
      </div>

      {ambientSettings.debugPerf && <PreviewPerfOverlay />}

      {renderControls ? renderControls(controlsVisible) : <>
      {/* Auto-Hiding Close Button (Top Right) */}
      <div
        className={`fixed top-5 right-5 z-[210] transition-opacity duration-300 ${
          controlsVisible ? "opacity-100 pointer-events-auto" : "opacity-0 pointer-events-none"
        }`}
      >
        <button
          onClick={onClose}
          className="flex items-center gap-1.5 rounded-full border border-white/15 bg-black/60 px-3 py-1.5 text-xs text-white/80 hover:text-white hover:bg-black/90 backdrop-blur-xl transition-colors shadow-lg"
          title="Exit Fullscreen (Esc)"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-3.5 w-3.5">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
          <kbd className="rounded bg-white/10 px-1 py-0.5 text-[9px] font-mono text-white/60">Esc</kbd>
        </button>
      </div>

      {/* Auto-Hiding Minimal Transport Bar (Bottom Center) */}
      <div
        className={`fixed bottom-6 left-1/2 -translate-x-1/2 z-[210] transition-all duration-300 ${
          controlsVisible ? "opacity-100 translate-y-0 pointer-events-auto" : "opacity-0 translate-y-4 pointer-events-none"
        }`}
      >
        <div className="flex items-center gap-3 rounded-full border border-white/15 bg-black/75 px-4 py-2 text-white backdrop-blur-2xl shadow-2xl">
          <button
            onClick={onTogglePlay}
            disabled={!hasAudio}
            className="flex h-8 w-8 items-center justify-center rounded-full bg-white text-black hover:bg-white/90 disabled:opacity-40 transition-all font-semibold shadow-md"
            title={isPlaying ? "Pause (Space)" : "Play (Space)"}
          >
            {isPlaying ? (
              <svg viewBox="0 0 24 24" fill="currentColor" className="h-4 w-4">
                <rect x="6" y="4" width="4" height="16" rx="1" />
                <rect x="14" y="4" width="4" height="16" rx="1" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" fill="currentColor" className="h-4 w-4 ml-0.5">
                <path d="M8 5v14l11-7z" />
              </svg>
            )}
          </button>

          <div className="font-mono text-xs text-white/80 tabular-nums">
            {formatLyricTime(currentTime)}
            <span className="mx-1.5 text-white/30">/</span>
            {formatLyricTime(duration)}
          </div>
        </div>
      </div>
      </>}
    </div>
  );

  if (typeof document === "undefined") return overlay;
  return createPortal(overlay, document.body);
}
