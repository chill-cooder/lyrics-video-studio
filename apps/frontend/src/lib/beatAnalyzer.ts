"use client";

import type { BeatAnalysis } from "../hooks/useBeatSync";

const SAMPLE_RATE = 44100;
/** Decoded audio is held in memory, so very long files are refused. */
export const MAX_AUDIO_SECONDS = 600;

async function decode(file: File): Promise<Float32Array> {
  let audio: AudioBuffer;
  try {
    // An offline context decodes straight to its own rate and needs no click to start.
    audio = await new OfflineAudioContext(1, 1, SAMPLE_RATE).decodeAudioData(await file.arrayBuffer());
  } catch {
    throw new Error("Could not read this audio. The file may be damaged or unsupported.");
  }
  if (audio.duration > MAX_AUDIO_SECONDS) throw new Error("This song is too long. Choose one of 10 minutes or less.");
  const mono = new Float32Array(audio.length);
  for (let channel = 0; channel < audio.numberOfChannels; channel++) {
    const data = audio.getChannelData(channel);
    for (let i = 0; i < mono.length; i++) mono[i] += data[i] / audio.numberOfChannels;
  }
  return mono;
}

/** Decode and analyze a song in a background worker on this device. */
export async function analyzeFile(file: File, signal: AbortSignal, onProgress: (fraction: number) => void): Promise<BeatAnalysis> {
  const samples = await decode(file);
  signal.throwIfAborted();
  const worker = new Worker(new URL("./beatAnalysis.worker.ts", import.meta.url), { type: "module" });
  let cancel: (() => void) | undefined;
  try {
    return await new Promise<BeatAnalysis>((resolve, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener("abort", cancel, { once: true });
      worker.onmessage = ({ data }: MessageEvent<{ fraction?: number; analysis?: BeatAnalysis; error?: string }>) => {
        if (data.analysis) resolve(data.analysis);
        else if (data.error) reject(new Error(data.error));
        else onProgress(data.fraction ?? 0);
      };
      worker.onerror = () => reject(new Error("Beat analysis could not run in this browser. Reload the page and try again."));
      worker.postMessage(samples, [samples.buffer]);
    });
  } finally {
    worker.terminate();
    if (cancel) signal.removeEventListener("abort", cancel);
  }
}
