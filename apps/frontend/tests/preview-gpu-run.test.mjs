import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const code = stripTypeScriptTypes(readFileSync(new URL('../src/lib/previewPerf.ts', import.meta.url), 'utf8'));
const perf = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
const status = 'EXT_disjoint_timer_query_webgl2';
const submission = (id, t, sourceId = 1) => ({ sourceId, id, t, submittedAt: id, activeKick: id % 2 === 0 });
const submit = (drawIndex, id, t, state = 'query pending') => {
  perf.preparePreviewGpuRunDraw(drawIndex, t);
  const row = submission(id, t);
  perf.markPreviewGpuSubmission(row, state);
  perf.completePreviewGpuRunDraw();
  return row;
};

test('matched run retains all 600 draw IDs through delayed results independently of rolling overlay', () => {
  perf.setPreviewPerfEnabled(true);
  perf.beginPreviewGpuRun(1, 600);
  const rows = Array.from({ length: 600 }, (_, i) => submit(i, i + 61, (i + 61) / 60));
  // A warmup query and another canvas must never enter the measured population.
  perf.markPreviewGpu(999, status, submission(60, 1));
  perf.markPreviewGpu(999, status, submission(61, 61 / 60, 2));
  rows.toReversed().forEach((row, i) => perf.markPreviewGpu(i + 1, status, row));
  const run = perf.finishPreviewGpuRun();
  assert.equal(run.coverage.complete, true);
  assert.equal(run.coverage.matchedSamples, 600);
  assert.deepEqual(run.draws.map(row => row.submissionId), rows.map(row => row.id));
  assert.equal(run.gpu.medianMs, 300);
  assert.equal(run.gpu.p95Ms, 570);
  assert.deepEqual(run.classes, { rest: 300, activeKick: 300 });
  assert.equal(perf.previewPerfSnapshot().gpu.samples, 602, 'overlay population remains separately visible');
});

test('disjoint, unavailable, and missing production submissions leave honest incomplete coverage', () => {
  perf.setPreviewPerfEnabled(true);
  perf.beginPreviewGpuRun(1, 4);
  const good = submit(0, 1, 1), disjoint = submit(1, 2, 2);
  submit(2, 3, 3, 'GPU timer queue full');
  perf.preparePreviewGpuRunDraw(3, 4);
  perf.completePreviewGpuRunDraw();
  perf.markPreviewGpu(5, status, good);
  perf.markPreviewGpu(null, 'Disjoint sample discarded', disjoint);
  const run = perf.finishPreviewGpuRun();
  assert.equal(run.coverage.complete, false);
  assert.equal(run.gpu.samples, 1);
  assert.equal(run.coverage.submittedDraws, 3);
  assert.deepEqual(run.coverage.missingDrawIndices, [1, 2, 3]);
  assert.deepEqual(run.coverage.missingSubmissionIds, [2, 3]);
  assert.equal(run.draws[2].status, 'GPU timer queue full');
  assert.equal(run.draws[3].status, 'no production submission');
});

test('unexpected draws and duplicate timer results cannot silently produce a passing run', () => {
  perf.setPreviewPerfEnabled(true);
  perf.beginPreviewGpuRun(1, 1);
  const row = submit(0, 1, 1);
  perf.markPreviewGpuSubmission(submission(2, 2), 'query pending');
  perf.markPreviewGpu(5, status, row);
  perf.markPreviewGpu(9, status, row);
  const run = perf.finishPreviewGpuRun();
  assert.equal(run.coverage.complete, false);
  assert.deepEqual(run.coverage.extraSubmissionIds, [2]);
  assert.deepEqual(run.coverage.duplicateResultIds, [1]);
  assert.equal(run.draws[0].ms, 5);
});

test('an incorrect submitted time and instrumentation disabled during a run invalidate coverage', () => {
  perf.setPreviewPerfEnabled(true);
  perf.beginPreviewGpuRun(1, 1);
  perf.preparePreviewGpuRunDraw(0, 1);
  const row = submission(1, 2);
  perf.markPreviewGpuSubmission(row, 'query pending');
  perf.markPreviewGpu(5, status, row);
  perf.setPreviewPerfEnabled(false);
  const run = perf.finishPreviewGpuRun();
  assert.equal(run.coverage.complete, false);
  assert.equal(run.coverage.disabledDuringRun, true);
  assert.equal(run.draws[0].status, 'submission time mismatch');
  assert.equal(run.draws[0].submittedTime, 2);
  assert.equal(run.gpu.samples, 0);
});
