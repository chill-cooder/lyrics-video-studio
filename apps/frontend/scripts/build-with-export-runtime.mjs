import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(import.meta.url);
const frontend = path.resolve(path.dirname(script), '..');
const next = path.join(frontend, 'node_modules/next/dist/bin/next');
const packager = path.resolve(frontend, '../renderer/pack.mjs');

export function buildWithExportRuntime({ env = process.env, run = execFileSync } = {}) {
  // This first build only supplies CSS to the portable renderer. Vercel's
  // injected adapter enables immutable asset paths instead of static/chunks,
  // and must only package the final build, after the renderer pack is current.
  const preparationEnv = { ...env };
  delete preparationEnv.NEXT_ADAPTER_PATH;
  const options = { cwd: frontend, stdio: 'inherit', windowsHide: true };
  run(process.execPath, [next, 'build'], { ...options, env: preparationEnv });
  run(process.execPath, [packager], { ...options, env: preparationEnv });
  // Preserve every deployment variable for the actual deployable Next build.
  run(process.execPath, [next, 'build'], { ...options, env: { ...env } });
}

if (process.argv[1] && path.resolve(process.argv[1]) === script) buildWithExportRuntime();
