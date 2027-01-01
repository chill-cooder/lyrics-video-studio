// One export, start to finish, on the cloud machine:
// inputs -> prepared audio/artwork -> GPU frames -> NVENC -> checked MP4 + report.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import readline from 'node:readline';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {openBrowser, delay} from './browser.mjs';
import {serveJob} from './server.mjs';
import {prepareProject, ffmpegArgs} from './encode.mjs';
import {listGpus, useNvidiaOpenGL, isNvidia, watchGpus} from './gpu.mjs';
import {verifyOutput} from './verify.mjs';
const here = path.dirname(fileURLToPath(import.meta.url)), sha = data => crypto.createHash('sha256').update(data).digest('hex');

/** The browser's shared frame file sits somewhere inside its own profile. */
async function findRing(folder, bytes, marker) {
  for (const entry of await fs.readdir(folder, {recursive: true, withFileTypes: true}).catch(() => [])) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name), stat = await fs.stat(file).catch(() => null);
    if (stat?.size !== bytes + marker.length) continue;
    const handle = await fs.open(file), tail = Buffer.alloc(marker.length);
    try { await handle.read(tail, 0, tail.length, bytes); } finally { await handle.close(); }
    if (tail.toString() === marker) return file;
  }
  throw Error('The shared frame file was not found');
}

export async function runExport({folder, output, execution, onProgress = () => {}, hooks = {}}) {
  const began = performance.now(), controller = new AbortController(), {signal} = controller, laps = {};
  const lap = async (name, work) => { const t = performance.now(); try { return await work(); } finally { laps[name] = Math.round(performance.now() - t) / 1000; } };
  const state = {stage: 'Preparing', completed: 0, frames: 1};
  const progress = values => { Object.assign(state, values); onProgress({...state, elapsed: (performance.now() - began) / 1000}); };
  let server, stopGpuWatch, feeder, memoryTimer, lowestMemory = Infinity; const browsers = [];
  const cancel = () => controller.abort(Error('The export was cancelled'));
  process.once('SIGTERM', cancel); process.once('SIGINT', cancel);
  try {
    const source = await fs.readFile(path.join(folder, 'project.json')), p = prepareProject(JSON.parse(source)), gpu = execution.mode === 'gpu';
    state.frames = p.frames;
    await fs.mkdir(output, {recursive: true});
    const cards = gpu ? await listGpus() : [];
    if (gpu) {
      if (!cards.length) throw Error('The cloud machine has no GPU. Start the export again.');
      await useNvidiaOpenGL(folder); stopGpuWatch = watchGpus();
    }
    // Drawing uses the first card. Encoding gets the second one when there is one.
    const encoderDevice = cards.at(-1)?.index;
    const checkMemory = () => { const free = os.freemem(); lowestMemory = Math.min(lowestMemory, free); if (free < 7e8) controller.abort(Error('The cloud machine ran out of memory')); };
    memoryTimer = setInterval(checkMemory, 2000); checkMemory();
    server = await serveJob({folder, runtime: path.join(here, '../runtime'), project: p});

    const renderers = Math.max(1, execution.renderers ?? 1), work = await fs.mkdtemp(path.join(await roomyFolder(p, renderers), 'lyrics-frames-'));
    progress({stage: 'Reading the song and artwork'});
    const open = index => openBrowser({profile: path.join(work, 'browser' + index), width: p.designWidth, height: p.designHeight, scale: p.width / p.designWidth, gpu, signal}).then(b => { browsers.push(b); return b; });
    const pool = await lap('browserStart', () => Promise.all(Array.from({length: renderers}, (_, i) => open(i))));
    await lap('prepareInputs', async () => {
      await pool[0].send('Page.navigate', {url: server.url + 'prepare'});
      await pool[0].until('window.__prepareInputs', 'Input preparation');
      await pool[0].evaluate('__prepareInputs()', 600000);
    });

    progress({stage: 'Loading the scene'});
    const next = {frame: 0}, ready = new Map(), marker = 'lyrics-' + crypto.randomBytes(12).toString('hex'), started = {};
    let send = () => {};
    const pump = () => { for (let item; (item = ready.get(next.frame)); next.frame++) { ready.delete(next.frame); send(`${item.renderer} ${item.slot}`); } };
    const engines = await lap('sceneLoad', () => Promise.all(pool.map(async (browser, index) => {
      browser.on('Runtime.bindingCalled', event => { if (event.name === '__frameReady') { const item = JSON.parse(event.payload); ready.set(item.frame, item); pump(); } });
      await browser.send('Runtime.addBinding', {name: '__frameReady'});
      await browser.send('Page.navigate', {url: server.url});
      await browser.until('window.__scene?.ready && window.__appleRenderer && window.__ambientProof && document.fonts.status==="loaded"', 'The scene', 90);
      await browser.evaluate(`(async()=>{if(!(await document.fonts.load('700 32px ExportGeist')).length)throw Error('The lyric font did not load');await document.fonts.ready;__scene.step(0);})()`);
      await browser.send('Emulation.setDefaultBackgroundColorOverride', {color: {r: 0, g: 0, b: 0, a: 0}});
      const engine = await browser.evaluate(`(async()=>{const e=window.__engine=await __createEngine(${JSON.stringify({renderer: index, renderers, marker: marker + index})});
        for(let n=1;n/${p.fps}<${p.start};n++)__scene.step(n/${p.fps});return {gpu:e.gpu,bytes:e.frameBytes,slots:e.slots};})()`, 600000);
      if (gpu && !isNvidia(engine.gpu)) throw Error('Drawing did not run on the NVIDIA GPU: ' + engine.gpu);
      return {...engine, file: await findRing(path.join(work, 'browser' + index), engine.bytes * engine.slots, marker + index)};
    })));
    const context = {browsers: pool, project: p, engines, output, server};
    if (hooks.loaded) { const early = await hooks.loaded(context); if (early) return early; }

    const file = path.join(output, 'output.mp4'), log = await fs.open(path.join(output, 'ffmpeg.log'), 'w');
    const command = ['ffmpeg', ...ffmpegArgs(p, {audio: path.join(folder, 'audio'), output: file, encoder: execution.encoder, video: execution.video, device: encoderDevice ?? 0, card: cards.at(-1)?.name})];
    feeder = spawn(process.env.PYTHON || 'python3', [path.join(here, 'feeder.py'), JSON.stringify({bytes: engines[0].bytes, files: engines.map(e => e.file), command})], {stdio: ['pipe', 'pipe', log.fd]});
    const finished = new Promise((resolve, reject) => { feeder.on('error', reject); feeder.on('close', code => code === 0 ? resolve() : reject(Error('The video encoder stopped. See ffmpeg.log'))); });
    finished.catch(error => { if (!signal.aborted) controller.abort(error); }); feeder.stdin.on('error', () => {}); signal.addEventListener('abort', () => feeder?.kill(), {once: true});
    const release = (renderer, slot) => { pool[renderer].send('Runtime.evaluate', {expression: `__releaseSlot(${slot})`}).catch(() => {}); };
    started.at = performance.now(); let lastReport = 0;
    readline.createInterface({input: feeder.stdout}).on('line', line => {
      const [renderer, slot] = line.split(' ').map(Number); release(renderer, slot); state.completed = Math.min(p.frames, state.completed + 1);
      const seconds = (performance.now() - started.at) / 1000; if (seconds - lastReport < 3) return; lastReport = seconds;
      const fps = state.completed / seconds; progress({stage: 'Rendering', fps, eta: (p.frames - state.completed) / fps});
    });
    send = line => feeder.stdin.write(line + '\n'); pump();
    const stopped = new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), {once: true}));
    const stages = await lap('render', () => Promise.race([stopped, Promise.all(pool.map(browser => browser.evaluate('__engine.render()', 0)))]));
    await hooks.rendered?.(context);
    if (next.frame !== p.frames) throw Error(`Only ${next.frame} of ${p.frames} frames were drawn`);
    progress({stage: 'Finishing the MP4', completed: p.frames, eta: 0});
    await lap('finishFile', () => { feeder.stdin.end(); return finished; }); await log.close(); feeder = null;
    await Promise.all(browsers.map(b => b.close()));
    progress({stage: 'Checking the finished video'});
    const check = await lap('verify', () => verifyOutput(file, p, {video: execution.video, device: encoderDevice}));
    const average = stages.map(({frames, lyricFrames, ...ms}) => ({frames, lyricFrames, ...Object.fromEntries(Object.entries(ms).map(([k, v]) => [k, Math.round(100 * v / Math.max(1, frames)) / 100]))}));
    return {status: 'complete', gpu: engines[0].gpu, cards, encoder: execution.encoder, encoderDevice, project: {name: p.name, preset: p.preset, width: p.width, height: p.height, fps: p.fps, depth: p.depth, frames: p.frames, seconds: p.outputSeconds},
      snapshotSHA256: sha(source), analysisSHA256: sha(JSON.stringify(p.analysis)), outputBytes: check.bytes, format: check.format, validation: check, renderFps: Math.round(10 * p.frames / laps.render) / 10,
      fps: p.frames / laps.render, stageMsPerFrame: average, seconds: laps, memory: {lowestFreeBytes: lowestMemory, totalBytes: os.totalmem()}};
  } catch (error) { throw signal.aborted ? signal.reason : error; }
  finally {
    clearInterval(memoryTimer); process.removeListener('SIGTERM', cancel); process.removeListener('SIGINT', cancel);
    feeder?.kill(); await Promise.all(browsers.map(b => b.close())); await server?.close();
    const usage = stopGpuWatch?.(); if (usage) await fs.writeFile(path.join(output, 'gpu-usage.json'), JSON.stringify(usage));
  }
}
/** Shared memory when it is large enough, otherwise the scratch disk's page cache. */
async function roomyFolder(p, renderers) {
  const need = p.width * p.height * 3 * 6 * renderers + 1e9;
  for (const folder of ['/dev/shm', os.tmpdir()]) { const s = await fs.statfs(folder).catch(() => null); if (s && s.bavail * s.bsize > need * 1.5) return folder; }
  throw Error('The cloud machine has too little scratch space');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [folder, output] = process.argv.slice(2), {id, nonce, rendererSourceSHA256, execution, startedAt} = JSON.parse(process.env.EXPORT_JOB);
  const identity = {id, nonce, rendererSourceSHA256, executionSHA256: sha(JSON.stringify(execution))};
  const onProgress = state => console.log(JSON.stringify({event: 'lyric-export-progress', id, nonce, ...state}));
  let report;
  try {
    report = await runExport({folder, output, execution, onProgress});
    report.elapsed = (Date.now() - startedAt) / 1000; report.execution = {...execution, nvidiaVerified: isNvidia(report.gpu)};
  } catch (error) { report = {status: 'failed', error: String(error?.message || error).slice(0, 800)}; process.exitCode = 2; }
  report.gpuUsage = JSON.parse(await fs.readFile(path.join(output, 'gpu-usage.json'), 'utf8').catch(() => 'null')) ?? undefined;
  await fs.writeFile(path.join(output, 'report.json'), JSON.stringify({...report, cloudJob: identity}, null, 1));
  console.log(report.status === 'complete' ? `Finished ${report.project.frames} frames at ${report.renderFps} fps` : 'Export failed: ' + report.error);
  await delay(50);
}
