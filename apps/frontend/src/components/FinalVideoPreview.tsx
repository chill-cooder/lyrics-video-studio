"use client";

import React, { useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import AmbientBackground, {
  type AmbientBackgroundHandle,
} from "./AmbientBackground";
import SixLineVisualizer from "./visualizer/SixLineVisualizer";
import { AscendLyricDisplay } from "./AscendLyricDisplay";
import ImageOverlayLayer from "./ImageOverlayLayer";
import CompositionLayer from "./CompositionLayer";
import type { Composition } from "../lib/composition";
import IntroSequence, { type IntroPhase } from "./IntroSequence";
import { DEFAULT_INTRO_DURATION, type IntroDuration } from "../lib/introSettings";
import type { BeatAnalysis } from "../hooks/useBeatSync";
import type { AmbientSettings } from "../lib/ambientSettings";
import type { VisualizerSettings } from "../lib/visualizerTypes";
import type { LyricLine } from "../lib/lyrics";
import type { ImageAsset, ImageClip } from "../lib/imageAssets";
import {
  LyricSettings,
  DEFAULT_LYRIC_SETTINGS,
} from "../lib/lyricSettings";
import {
  DEFAULT_PREVIEW_QUALITY,
  type PreviewQualityTier,
} from "../lib/previewQuality";

export interface FinalVideoPreviewProps {
  // Visual layers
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

  lyricSettings?: LyricSettings;

  // Playback state
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  hasAudio: boolean;

  /** Set when this preview lives inside a full-viewport covering surface
   *  (timeline editor, fullscreen overlay): its canvas layers keep rendering
   *  while every page-level layer idles behind the cover. */
  exclusiveSurface?: boolean;

  previewQuality?: PreviewQualityTier;

  // Placed V2 image clips (rendered as overlays during their time range).
  // currentTime is project time, matching clip coordinates.
  imageClips?: ImageClip[];
  imageAssets?: ImageAsset[];

  // Absolute trim head; subtracted from the audio clock for frame-accurate
  // lyric sync so canvas lyrics stay in project time when trimmed.
  trimStartSec?: number;

  // Track visibility from the editor (V1 eye → lyrics, V2 eye → images).
  // A1 eye mutes the audio element at the page level instead.
  hiddenLayers?: { lyrics?: boolean; images?: boolean };

  // One-shot intro sequence: when true the component plays the
  // artwork-to-background intro at the first playback start of the session
  // and then consumes it via onIntroStart (page-level flag, so the intro
  // fires exactly once across every surface).
  introAvailable?: boolean;
  introDuration?: IntroDuration;
  introReplayKey?: number;
  onIntroStart?: () => void;
}

export default function FinalVideoPreview({
  composition, offlineComposition = false, posterColors,
  backgroundUrl,
  posterUrl,
  ambientSettings,
  visualizerSettings,
  beatAnalysis,
  audioRef,
  ambientRef,
  syncedLyrics,
  lyricSettings = DEFAULT_LYRIC_SETTINGS,
  isPlaying,
  currentTime,
  duration,
  hasAudio,
  exclusiveSurface = false,
  previewQuality: qualityTier = DEFAULT_PREVIEW_QUALITY,
  imageClips = [],
  imageAssets = [],
  trimStartSec = 0,
  hiddenLayers,
  introAvailable = false,
  introDuration = DEFAULT_INTRO_DURATION,
  introReplayKey = 0,
  onIntroStart,
}: FinalVideoPreviewProps) {
  const side = Boolean(composition?.config.enabled && composition.config.artworkSide && posterUrl);
  const sceneLayer = composition?.config.enabled && posterUrl && !offlineComposition ?
    <CompositionLayer exclusive={exclusiveSurface} scene={composition} url={posterUrl} audio={audioRef} time={currentTime}
      trim={trimStartSec} duration={duration} intro={introDuration} focus={Math.max(.3,Math.min(.6,(lyricSettings.activeLinePosition ?? 50)/100))}/> : null;
  const sideStyle:React.CSSProperties|undefined = side ? {position:'absolute', inset:'0 auto auto 0',width:1920,height:1080,
    transform:'scale(var(--composition-scale,1))',transformOrigin:'top left',opacity:'var(--composition-reveal,0)'} : undefined;
  const hideLyrics = hiddenLayers?.lyrics === true;
  const hideImages = hiddenLayers?.images === true;

  // One-shot intro: starts at the very first playback of the session, on
  // whichever surface plays first; the page-level flag is consumed so it can
  // never replay on pause/resume or on other mounts.
  const [introActive, setIntroActive] = useState(false);
  const introStartedRef = useRef(false);
  const introRunRef = useRef(introReplayKey);
  // Lyric staging: during the intro the lyric layer starts hidden and rises
  // into view on the "lyrics" phase (after the artwork has merged), rather than
  // being pre-revealed under the black cover.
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

  // Bounded canvas. Layers use fillParent so they stay inside this box instead
  // of painting the viewport. Playback and settings belong to the page.
  return (
    <div className="absolute inset-0 overflow-hidden bg-black">
      {/* Layer 1: Ambient Background & Poster Wash */}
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
          qualityTier={qualityTier}
          exclusiveSurface={exclusiveSurface}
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
          qualityTier={qualityTier}
          exclusiveSurface={exclusiveSurface}
        />
      </div>

      {sceneLayer}
      {/* Layer 2b: Placed image overlays (V2 clips, z between visualizer and lyrics) */}
      {!hideImages && (
        <div className="absolute inset-0 z-[15] pointer-events-none">
          <ImageOverlayLayer
            clips={imageClips}
            assets={imageAssets}
            currentTime={currentTime}
          />
        </div>
      )}

      {/* Layer 3: Ascend Lyric Display (wrapper handles intro staging) */}
      {!hideLyrics && (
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
  );
}
