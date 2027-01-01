import type { IntroDuration } from './introSettings';
import type { BeatAnalysis } from '../hooks/useBeatSync';
import type { AmbientSettings } from './ambientSettings';
import type { LyricLine } from './lyrics';
import type { LyricSettings } from './lyricSettings';
import type { VisualizerSettings } from './visualizerTypes';

import type { Composition } from './composition';
export interface PreviewExportSource {
  composition?:Composition;
  compositionPending?:string|null;
  name: string;
  audioUrl: string | null;
  posterUrl: string | null;
  posterColors: string[];
  analysis: BeatAnalysis | null;
  lines: LyricLine[];
  ambientSettings: AmbientSettings;
  lyricSettings: LyricSettings;
  visualizerSettings: VisualizerSettings;
  currentTime: number;
  duration: number;
  audioDuration: number;
  trimStart: number;
  introDuration?: IntroDuration;
  imageClips: unknown[];
  hiddenLayers: { lyrics?: boolean; images?: boolean; audio?: boolean };
}

export function sampleRange(start: number, duration: number, seconds: number, fps: number) {
  if (!Number.isFinite(start) || !Number.isFinite(duration) || duration <= 0) throw Error('Load an audio track first');
  const first = Math.max(0, start);
  const frames = Math.min(seconds * fps, Math.floor((duration - first) * fps + 1e-7));
  if (frames < 1) throw Error('Move the playhead back; less than one frame remains');
  return { start: first, frames, seconds: frames / fps };
}

export function previewExportBlock(source: PreviewExportSource): string | null {
  if (!source.audioUrl || !source.posterUrl) return 'Load the project audio and poster first.';
  if (source.compositionPending) return source.compositionPending;
  if (!source.analysis) return 'Finish beat analysis first. The test export uses the exact saved result from this preview.';
  if (source.ambientSettings.renderer !== 'apple') return 'This test export currently supports the Apple ambient background.';
  if (source.imageClips.length) return 'Export of image clips is awaiting parity verification.';
  if (source.hiddenLayers.audio) return 'Silent-track sample export is awaiting verification. Enable the audio track for this test.';
  if (!source.duration) return 'Wait for the audio duration to load.';
  return null;
}

export function snapshotPreviewExport(source: PreviewExportSource, options: { preset: string; fps: number; depth: number; seconds: number; start: number }) {
  const blocked=previewExportBlock(source);if(blocked)throw Error(blocked);
  const range=sampleRange(options.start,source.duration,options.seconds,options.fps);
  // URLs stay in the browser and are streamed separately. Analysis is copied in
  // full; no different fixture or fresh analysis request can enter this job.
  return structuredClone({version:1,name:source.name,preset:options.preset,fps:options.fps,depth:options.depth,seconds:options.seconds,start:range.start,duration:source.duration,audioDuration:source.audioDuration,trimStart:source.trimStart,orientation:'landscape',
    ...(source.composition ? {composition:source.composition}:{}),introDuration:source.introDuration,posterColors:source.posterColors,analysis:source.analysis,lines:source.lines,ambientSettings:source.ambientSettings,lyricSettings:source.lyricSettings,visualizerSettings:source.visualizerSettings,hiddenLayers:source.hiddenLayers,imageClips:[]});
}
