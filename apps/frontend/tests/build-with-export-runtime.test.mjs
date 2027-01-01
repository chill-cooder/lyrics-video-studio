import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { buildWithExportRuntime } from '../scripts/build-with-export-runtime.mjs';

test('only the final build receives Vercel’s deployment adapter', () => {
  const env = { NEXT_ADAPTER_PATH: '/vercel/next/adapter.js', VERCEL: '1', VERCEL_IMMUTABLE_STATIC_FILES_ENABLED: '1' };
  const calls = [];
  buildWithExportRuntime({ env, run: (command, args, options) => calls.push({ command, args, options }) });
  assert.equal(calls.length, 3);
  assert.equal(calls[0].args[1], 'build');
  assert.equal(path.basename(calls[1].args[0]), 'pack.mjs');
  assert.equal(calls[2].args[1], 'build');
  assert.equal(calls[0].args[0], calls[2].args[0]);
  for (const { command, options } of calls) {
    assert.equal(command, process.execPath);
    assert.equal(path.basename(options.cwd), 'frontend');
    assert.equal(options.windowsHide, true);
    assert.equal(options.env.VERCEL, '1');
    assert.equal(options.env.VERCEL_IMMUTABLE_STATIC_FILES_ENABLED, '1');
  }
  assert.equal(Object.hasOwn(calls[0].options.env, 'NEXT_ADAPTER_PATH'), false);
  assert.equal(Object.hasOwn(calls[1].options.env, 'NEXT_ADAPTER_PATH'), false);
  assert.deepEqual(calls[2].options.env, env);
  assert.equal(env.NEXT_ADAPTER_PATH, '/vercel/next/adapter.js');
});

test('local builds retain the same prepare, package, final-build order', () => {
  const calls = [];
  buildWithExportRuntime({ env: {}, run: (command, args, options) => calls.push({ args, options }) });
  assert.deepEqual(calls.map(({ args }) => args.slice(1)), [['build'], [], ['build']]);
  assert.ok(calls.every(({ options }) => !Object.hasOwn(options.env, 'NEXT_ADAPTER_PATH')));
});

for (const failureStep of [1, 2, 3]) {
  test(`failure at build step ${failureStep} stops subsequent steps`, () => {
    let calls = 0;
    const failure = new Error('build failed');
    assert.throws(() => buildWithExportRuntime({
      env: {},
      run: () => { if (++calls === failureStep) throw failure; },
    }), error => error === failure);
    assert.equal(calls, failureStep);
  });
}
