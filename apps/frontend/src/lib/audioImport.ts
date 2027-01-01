"use client";

import type { BeatAnalysis } from "../hooks/useBeatSync";
import { audioFileHash, readAudioAnalysis, storeAudioAnalysis } from "./audioAnalysisCache";
import { analyzeFile } from "./beatAnalyzer";

export const ACCEPTED_AUDIO_TYPES = ["audio/mpeg", "audio/wav", "audio/x-wav", "audio/wave", "audio/mp4", "audio/x-m4a", "audio/mp4a-latm", "audio/ogg", "audio/x-ogg"];
export const ACCEPTED_AUDIO_EXTENSIONS = [".mp3", ".wav", ".m4a", ".ogg"];
export const MAX_AUDIO_BYTES = 50 * 1024 * 1024;
export const AUDIO_ANALYSIS_IN_PROGRESS_MESSAGE = "A song is already being analyzed. Please wait for it to finish.";
export type AnalysisPhase = "checking" | "analyzing" | "done" | "cancelled" | "error";
export interface AnalysisProgress { phase: AnalysisPhase; message: string; percent?: number }
export interface AudioAnalysisResult { analysis: BeatAnalysis; audioHash: string; cached: boolean; persisted: boolean }

let controller: AbortController | null = null;
let progress: AnalysisProgress | null = null;
const subscribers = new Set<() => void>();
export const isAudioAnalysisInProgress = () => controller !== null;
export const getAnalysisProgress = () => progress;
export const subscribeAnalysisProgress = (fn: () => void) => { subscribers.add(fn); return () => { subscribers.delete(fn); }; };
export function cancelAudioAnalysis() { controller?.abort(new DOMException("Analysis cancelled.", "AbortError")); }
function publish(phase: AnalysisPhase, message: string, percent?: number) { progress = { phase, message, percent }; subscribers.forEach(fn => fn()); }
export function isAcceptedAudioFile(file: File): boolean {
  return ACCEPTED_AUDIO_EXTENSIONS.some(ext => file.name.toLowerCase().endsWith(ext)) || ACCEPTED_AUDIO_TYPES.includes(file.type);
}

/** The one way a song enters the studio. Everything here runs on this device. */
export async function analyzeAudioFile(file: File): Promise<AudioAnalysisResult> {
  if (controller) throw new Error(AUDIO_ANALYSIS_IN_PROGRESS_MESSAGE);
  if (file.size > MAX_AUDIO_BYTES) throw new Error("Audio file is too large (maximum 50 MB). Choose a smaller or lower-bitrate export.");
  if (!isAcceptedAudioFile(file)) throw new Error("Please choose an MP3, WAV, M4A, or OGG file.");
  const owner = new AbortController(), { signal } = owner;
  controller = owner;
  try {
    publish("checking", "Checking for a saved analysis…");
    const audioHash = await audioFileHash(file), saved = await readAudioAnalysis(audioHash);
    signal.throwIfAborted();
    if (saved) {
      publish("done", "Loaded the saved analysis for this song.");
      return { ...saved, audioHash, cached: true };
    }
    publish("analyzing", "Finding the beat…");
    const analysis = await analyzeFile(file, signal, fraction => publish("analyzing", "Finding the beat…", Math.round(fraction * 100)));
    signal.throwIfAborted();
    const persisted = await storeAudioAnalysis(audioHash, analysis);
    signal.throwIfAborted();
    publish("done", persisted ? "Beat found and saved for next time." : "Beat found. This browser blocks storage, so it is kept for this tab only.");
    return { analysis, audioHash, cached: false, persisted };
  } catch (error) {
    const message = signal.aborted ? "Analysis cancelled." : error instanceof Error ? error.message : "Analysis failed. Please try again.";
    publish(signal.aborted ? "cancelled" : "error", message);
    throw new Error(message);
  } finally { controller = null; }
}
