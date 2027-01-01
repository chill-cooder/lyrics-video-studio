// Runs the beat analysis away from the main thread. The song never leaves this browser.
import { analyzeBeats } from "./beatAnalysis";

addEventListener("message", ({ data }: MessageEvent<Float32Array>) => {
  try {
    postMessage({ analysis: analyzeBeats(data, fraction => postMessage({ fraction })) });
  } catch (error) {
    postMessage({ error: error instanceof Error ? error.message : "Beat analysis failed." });
  }
});
