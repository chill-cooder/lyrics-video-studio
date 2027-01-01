"use client";
import { useSyncExternalStore } from "react";
import { cancelAudioAnalysis, getAnalysisProgress, subscribeAnalysisProgress } from "../lib/audioImport";
import { Button } from "./ui/button";

export default function AudioAnalysisProgress() {
  const progress = useSyncExternalStore(subscribeAnalysisProgress, getAnalysisProgress, () => null);
  const active = progress?.phase === "checking" || progress?.phase === "analyzing";
  if (!progress || (!active && progress.phase !== "done")) return null;
  return <div className="my-2 rounded-2xl border border-marigold/60 bg-marigold/10 p-3 text-sm" data-analysis-progress={progress.phase}>
    <p role="status" aria-live="polite">{progress.message}</p>
    {progress.phase === "analyzing" && <progress aria-label="Beat analysis progress" max={100} value={progress.percent} className="mt-2 w-full" />}
    {active && <Button variant="secondary" size="sm" onClick={cancelAudioAnalysis} className="mt-2">Cancel</Button>}
  </div>;
}
