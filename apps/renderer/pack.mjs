// Packs the renderer into the web app: node apps/renderer/pack.mjs
// The app sends this file to Kaggle inside each private notebook.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url)), repo = path.resolve(here, '../..'), frontend = path.join(repo, 'apps/frontend');
const target = path.join(frontend, 'src/lib/server/cloudWorkerSource.json'), scratch = path.join(repo, '.ambient-runtime/renderer-build');
const sha = data => crypto.createHash('sha256').update(data).digest('hex'), isText = file => /\.(?:tsx?|[cm]?js|css|json|txt|md|py)$/.test(file) || !path.extname(file);
const text = async file => (await fs.readFile(file, 'utf8')).replaceAll('\r\n', '\n');

// The pack only changes when something it is made from changes.
const inputs = [];
async function input(file) {
  const stat = await fs.stat(file);
  if (stat.isDirectory()) { for (const name of (await fs.readdir(file)).sort()) if (name !== 'server' && name !== '__pycache__') await input(path.join(file, name)); }
  else inputs.push([path.relative(repo, file).split(path.sep).join('/'), sha(isText(file) ? await text(file) : await fs.readFile(file))]);
}
for (const file of ['src/components', 'src/lib', 'src/hooks', 'src/fonts', 'src/styles/globals.css', 'public/fonts', 'public/licenses/AMLL-AGPL-3.0.txt', 'package-lock.json', 'postcss.config.mjs']) await input(path.join(frontend, file));
for (const file of ['page', 'worker', 'build.mjs', 'pack.mjs', 'swc-loader.cjs']) await input(path.join(here, file));
// The page's styles come from the app build that has just finished.
const styles = path.join(frontend, '.next/static/chunks');
for (const name of (await fs.readdir(styles).catch(() => [])).filter(name => name.endsWith('.css')).sort()) inputs.push(['style', sha(await fs.readFile(path.join(styles, name)))]);
const inputsSHA256 = sha(JSON.stringify(inputs));
const previous = JSON.parse(await fs.readFile(target, 'utf8').catch(() => '{}'));
if (previous.format === 2 && previous.inputsSHA256 === inputsSHA256 && !process.argv.includes('--force')) console.log('The export renderer is already up to date.');
else {
  execFileSync(process.execPath, [path.join(here, 'build.mjs'), scratch], {stdio: 'inherit', windowsHide: true});
  const files = [], add = async (name, file) => files.push(isText(name) ? [name, await text(file), 'utf8'] : [name, (await fs.readFile(file)).toString('base64'), 'base64']);
  for (const name of JSON.parse(await fs.readFile(path.join(scratch, 'manifest.json'), 'utf8')).files) await add('runtime/' + name, path.join(scratch, name));
  for (const name of (await fs.readdir(path.join(here, 'worker'))).sort()) if (/\.(?:mjs|py)$/.test(name) && !['launch.py', 'local.mjs'].includes(name)) await add('worker/' + name, path.join(here, 'worker', name));
  const bytes = Buffer.from(JSON.stringify(files)), launcher = await text(path.join(here, 'worker/launch.py')), dependencies = JSON.parse(await text(path.join(here, 'worker/dependencies.json')));
  const pack = zlib.brotliCompressSync(bytes, {params: {[zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_LGWIN]: 24, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: bytes.length}}).toString('base64');
  const packSHA256 = sha(bytes), sourceSHA256 = sha(JSON.stringify({launcher, dependencies, packSHA256}));
  await fs.writeFile(target, JSON.stringify({format: 2, sourceSHA256, inputsSHA256, packSHA256, dependencies, launcher, pack}));
  console.log(`Packed the export renderer: ${Math.round((pack.length + launcher.length) / 1000)} KB of Kaggle's 1000 KB notebook limit.`);
}
