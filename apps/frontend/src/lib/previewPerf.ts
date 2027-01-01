/** Opt-in preview measurements. The overlay covers a rolling ten seconds. */
export type PreviewPhase = "beat sync" | "lyric update" | "ambient render" | "style writes" | "DOM mount/unmount";
type Sample = { at: number; ms: number };
const WINDOW_MS = 10_000;
const frameSamples: Sample[] = [];
const gpuSamples: Sample[] = [];
let gpuStatus = "Not measured";
const phaseSamples: Record<PreviewPhase, Sample[]> = {
  "beat sync": [], "lyric update": [], "ambient render": [],
  "style writes": [], "DOM mount/unmount": [],
};
type LineWindow = { line: number; at: number; frames: Sample[]; phases: Record<string, number>; longFrames: number; longTasks: number };
const lineWindows: LineWindow[] = [];
const finishedLines: Array<{ line: number; worstMs: number; over13_3: number; worstPhases: Record<string, number>; longFrames: number; longTasks: number }> = [];
let observer: PerformanceObserver | null = null;
let enabled = false;
let previousFrame = 0;
let nextGpuSourceId = 0;

export type PreviewGpuSubmission = { sourceId: number; id: number; submittedAt: number; t: number; activeKick: boolean };
type GpuRunDraw = { drawIndex: number; time: number | null; submittedTime: number | null; submissionId: number | null; submittedAt: number | null;
  completedAt: number | null; activeKick: boolean | null; ms: number | null; status: string };
type GpuRun = { sourceId: number; startedAt: number; draws: GpuRunDraw[]; bySubmission: Map<number, GpuRunDraw>;
  armed: { drawIndex: number; time: number } | null; extraSubmissionIds: number[]; duplicateResultIds: number[]; disabledDuringRun: boolean };
let gpuRun: GpuRun | null = null;

/** Renderer identity keeps pending warmup queries and other canvases out of a proof run. */
export function allocatePreviewGpuSourceId() { return ++nextGpuSourceId; }

/** Proof-only collector; ordinary preview retains only its rolling overlay samples. */
export function beginPreviewGpuRun(sourceId: number, expectedDraws: number) {
  if (!enabled) throw new Error("Enable preview performance measurements before a GPU run");
  if (gpuRun) throw new Error("A proof GPU run is already active");
  if (!Number.isInteger(expectedDraws) || expectedDraws < 1) throw new Error("GPU run needs a positive draw count");
  gpuRun = { sourceId, startedAt: performance.now(), bySubmission: new Map(), armed: null,
    extraSubmissionIds: [], duplicateResultIds: [], disabledDuringRun: false,
    draws: Array.from({ length: expectedDraws }, (_, drawIndex) => ({ drawIndex, time: null, submittedTime: null, submissionId: null,
      submittedAt: null, completedAt: null, activeKick: null, ms: null, status: "not submitted" })) };
}

/** Arm one explicit proof draw without adding a render or changing its parameters. */
export function preparePreviewGpuRunDraw(drawIndex: number, time: number) {
  if (!gpuRun || gpuRun.armed || !gpuRun.draws[drawIndex] || gpuRun.draws[drawIndex]!.time !== null)
    throw new Error("Invalid or repeated proof GPU draw");
  gpuRun.armed = { drawIndex, time };
  gpuRun.draws[drawIndex]!.time = time;
}

export function completePreviewGpuRunDraw() {
  if (!gpuRun?.armed) return;
  gpuRun.draws[gpuRun.armed.drawIndex]!.status = "no production submission";
  gpuRun.armed = null;
}

/** Called only for an actual production renderer submission, including query failures. */
export function markPreviewGpuSubmission(submission: PreviewGpuSubmission, status: string) {
  if (!gpuRun || gpuRun.sourceId !== submission.sourceId) return;
  if (!gpuRun.armed) { gpuRun.extraSubmissionIds.push(submission.id); return; }
  const row = gpuRun.draws[gpuRun.armed.drawIndex]!;
  row.submissionId = submission.id; row.submittedAt = submission.submittedAt;
  row.submittedTime = submission.t;
  row.activeKick = submission.activeKick; row.status = status;
  // Preserve both requested and submitted time; a different draw cannot fill this slot.
  if (submission.t !== gpuRun.armed.time) row.status = "submission time mismatch";
  gpuRun.bySubmission.set(submission.id, row);
  gpuRun.armed = null;
}

export function previewGpuRunSnapshot() {
  if (!gpuRun) throw new Error("No proof GPU run is active");
  const rows = gpuRun.draws.map(row => ({ ...row }));
  const matched = rows.filter(row => row.status === "EXT_disjoint_timer_query_webgl2" && row.ms !== null);
  const sorted = matched.map(row => row.ms!).sort((a, b) => a - b);
  const missing = rows.filter(row => row.status !== "EXT_disjoint_timer_query_webgl2");
  const complete = matched.length === rows.length && !gpuRun.extraSubmissionIds.length &&
    !gpuRun.duplicateResultIds.length && !gpuRun.disabledDuringRun;
  return { sourceId: gpuRun.sourceId, startedAt: gpuRun.startedAt, sampledAt: performance.now(),
    gpu: { status: complete ? "EXT_disjoint_timer_query_webgl2" : "Incomplete or invalid matched GPU run",
      samples: sorted.length, medianMs: percentile(sorted, .5), p95Ms: percentile(sorted, .95),
      meanMs: sorted.reduce((sum, ms) => sum + ms, 0) / (sorted.length || 1) },
    coverage: { expectedDraws: rows.length, submittedDraws: rows.filter(row => row.submissionId !== null).length,
      matchedSamples: matched.length, ratio: matched.length / rows.length, complete,
      missingDrawIndices: missing.map(row => row.drawIndex),
      missingSubmissionIds: missing.flatMap(row => row.submissionId === null ? [] : [row.submissionId]),
      extraSubmissionIds: gpuRun.extraSubmissionIds.slice(), duplicateResultIds: gpuRun.duplicateResultIds.slice(),
      disabledDuringRun: gpuRun.disabledDuringRun },
    classes: { rest: matched.filter(row => !row.activeKick).length, activeKick: matched.filter(row => row.activeKick).length },
    submittedClasses: { rest: rows.filter(row => row.activeKick === false).length, activeKick: rows.filter(row => row.activeKick === true).length },
    draws: rows };
}

export function finishPreviewGpuRun() {
  const result = previewGpuRunSnapshot(); gpuRun = null; return result;
}
export function cancelPreviewGpuRun() { gpuRun = null; }

function prune(samples: Sample[], now: number) {
  while (samples.length && samples[0]!.at < now - WINDOW_MS) samples.shift();
}

export function setPreviewPerfEnabled(value: boolean) {
  if (!value && gpuRun) gpuRun.disabledDuringRun = true;
  enabled = value;
  previousFrame = 0;
  frameSamples.length = 0;
  gpuSamples.length = 0;
  for (const samples of Object.values(phaseSamples)) samples.length = 0;
  lineWindows.length = 0; finishedLines.length = 0;
  observer?.disconnect(); observer = null;
  if (value && typeof PerformanceObserver !== "undefined") {
    const types = PerformanceObserver.supportedEntryTypes;
    const type = types.includes("long-animation-frame") ? "long-animation-frame" : types.includes("longtask") ? "longtask" : null;
    if (type) {
      observer = new PerformanceObserver(list => {
        for (const entry of list.getEntries()) for (const window of lineWindows) {
          if (entry.startTime >= window.at && entry.startTime < window.at + 800) {
            if (type === "long-animation-frame") window.longFrames++;
            else window.longTasks++;
          }
        }
      });
      observer.observe({ type, buffered: true });
    }
  }
}

export function markLineChange(line: number, now: number) {
  if (!enabled) return;
  performance.mark(`lyric-line-${line}`, { startTime: now });
  lineWindows.push({ line, at: now, frames: [], phases: {}, longFrames: 0, longTasks: 0 });
}

export function markPreviewCount(phase: "style writes" | "DOM mount/unmount", count: number) {
  if (!enabled || !count) return;
  const now = performance.now();
  phaseSamples[phase].push({ at: now, ms: count });
  prune(phaseSamples[phase], now);
}

export function previewLineWindows() { return finishedLines.slice(); }

export function previewPerfEnabled() { return enabled; }

/** Asynchronous WebGL timer results; never substitute CPU submission time. */
export function markPreviewGpu(ms: number | null, status: string, submission?: PreviewGpuSubmission) {
  gpuStatus = status;
  if (gpuRun && submission?.sourceId === gpuRun.sourceId) {
    const row = gpuRun.bySubmission.get(submission.id);
    if (row) {
      if (row.completedAt !== null) gpuRun.duplicateResultIds.push(submission.id);
      else {
        row.completedAt = performance.now();
        // Query failures or a time mismatch cannot later become a valid sample.
        if (row.status === "query pending") {
          row.status = ms !== null && Number.isFinite(ms) && ms >= 0 ? status : "Disjoint or invalid sample discarded";
          row.ms = ms !== null && Number.isFinite(ms) && ms >= 0 ? ms : null;
        }
      }
    }
  }
  if (!enabled || ms === null) return;
  const now = performance.now();
  gpuSamples.push({ at: now, ms });
  prune(gpuSamples, now);
}

/** Called from the playback tick; avoids a measurement-only rAF loop. */
export function markPreviewFrame(now: number) {
  if (previousFrame) frameSamples.push({ at: now, ms: now - previousFrame });
  if (previousFrame) for (const window of lineWindows) if (now >= window.at && now < window.at + 800)
    window.frames.push({ at: now, ms: now - previousFrame });
  previousFrame = now;
  prune(frameSamples, now);
  for (let i = lineWindows.length - 1; i >= 0; i--) {
    const window = lineWindows[i]!;
    if (now < window.at + 800) continue;
    const worst = window.frames.reduce((a, b) => a.ms >= b.ms ? a : b, { at: window.at, ms: 0 });
    const result = { line: window.line, worstMs: worst.ms, over13_3: window.frames.filter(f => f.ms > 13.3).length,
      worstPhases: Object.fromEntries((Object.keys(phaseSamples) as PreviewPhase[]).map(phase => [phase,
        phaseSamples[phase].filter(s => Math.abs(s.at - worst.at) <= Math.max(16, worst.ms)).reduce((sum, s) => sum + s.ms, 0)])),
      longFrames: window.longFrames, longTasks: window.longTasks };
    finishedLines.push(result); if (finishedLines.length > 30) finishedLines.shift();
    console.info("[lyric-line-perf]", JSON.stringify(result));
    lineWindows.splice(i, 1);
  }
}

export function markPreviewPhase(phase: PreviewPhase, start: number) {
  if (!enabled) return;
  const now = performance.now();
  phaseSamples[phase].push({ at: now, ms: now - start });
  prune(phaseSamples[phase], now);
}

function percentile(sorted: number[], p: number) {
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)]! : 0;
}

export function previewPerfSnapshot(windowMs = WINDOW_MS) {
  const now = performance.now();
  prune(frameSamples, now);
  const recentFrames = frameSamples.filter(sample => sample.at >= now - windowMs);
  const frames = recentFrames.map(sample => sample.ms).sort((a, b) => a - b);
  const averageMs = frames.reduce((sum, ms) => sum + ms, 0) / (frames.length || 1);
  const phases = Object.fromEntries((Object.keys(phaseSamples) as PreviewPhase[]).map(phase => {
    const samples = phaseSamples[phase];
    prune(samples, now);
    const recent = samples.filter(sample => sample.at >= now - windowMs);
    return [phase, recent.reduce((sum, sample) => sum + sample.ms, 0) / (recent.length || 1)];
  })) as Record<PreviewPhase, number>;
  prune(gpuSamples, now);
  const gpu = gpuSamples.filter(s => s.at >= now - windowMs).map(s => s.ms).sort((a,b) => a-b);
  return {
    frames: frames.length,
    deltaMs: recentFrames.at(-1)?.ms ?? 0,
    fps: averageMs ? 1000 / averageMs : 0,
    medianMs: percentile(frames, 0.5),
    p95Ms: percentile(frames, 0.95),
    p99Ms: percentile(frames, 0.99),
    over16_7: frames.filter(ms => ms > 16.7).length,
    over13_3: frames.filter(ms => ms > 13.3).length,
    phases,
    gpu: { status: gpuStatus, samples: gpu.length, medianMs: percentile(gpu,.5), p95Ms: percentile(gpu,.95) },
    lineChanges: finishedLines.slice(-10),
    observerType: observer ? (PerformanceObserver.supportedEntryTypes.includes("long-animation-frame") ? "long-animation-frame" : "longtask") : "none",
  };
}
