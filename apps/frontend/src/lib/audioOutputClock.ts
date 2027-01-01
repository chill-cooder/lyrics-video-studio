/** Reuse the SAME media-element graph as the visualizer. Never create a
 * second MediaElementSource, which would steal/mute the user's audio. */
const contexts = new WeakMap<HTMLAudioElement, AudioContext>();
export function registerAudioOutputClock(audio: HTMLAudioElement, context: AudioContext) {
  contexts.set(audio, context);
}
export function audioOutputClockInfo(audio: HTMLAudioElement, now = performance.now()) {
  const context = contexts.get(audio);
  if (!context || context.state !== "running") return { method: "media-element fallback", baseLatency: null, outputLatency: null, renderToOutputSeconds: 0 };
  const stamp = context.getOutputTimestamp?.();
  const usable = stamp && stamp.performanceTime > 0 && stamp.contextTime > 0;
  // getOutputTimestamp already includes output-device latency. Do not also
  // subtract outputLatency/baseLatency when this mapping is available.
  const heardContext = usable ? stamp.contextTime + (now - stamp.performanceTime) / 1000 : context.currentTime - (context.outputLatency ?? context.baseLatency ?? 0);
  return { method: usable ? "getOutputTimestamp" : "outputLatency fallback", baseLatency: context.baseLatency, outputLatency: context.outputLatency ?? null,
    renderToOutputSeconds: Math.max(0, Math.min(.5, context.currentTime - heardContext)) };
}
export function readHeardPlayhead(audio: HTMLAudioElement, smoothed: number, now: number) {
  return audio.paused || audio.seeking ? smoothed : Math.max(0, smoothed - audioOutputClockInfo(audio, now).renderToOutputSeconds * (audio.playbackRate || 1));
}
export const SYNC_OFFSET_KEY = "lyrics-video.beat-preview-offset-ms.v1";
export function readPreviewCalibration() {
  try { const value = Number(localStorage.getItem(SYNC_OFFSET_KEY)); return Number.isFinite(value) ? Math.max(-250, Math.min(250, value)) : 0; } catch { return 0; }
}
export function savePreviewCalibration(value: number) {
  const offset = Math.max(-250, Math.min(250, value));
  try { localStorage.setItem(SYNC_OFFSET_KEY, String(offset)); } catch { /* private-mode storage */ }
  return offset;
}
