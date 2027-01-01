// Renders one export on this computer: node local.mjs <folder> <output.mp4>
// The folder holds project.json, job.json, audio and poster, and is removed afterwards.
// Progress goes to stdout as JSON lines. Closing stdin cancels the export, so a
// closed studio never leaves a browser or an encoder running.
import fs from 'node:fs/promises';
import {existsSync} from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {spawn} from 'node:child_process';
import {openBrowser} from './browser.mjs';
import {serveJob} from './server.mjs';
import {prepareProject, ffmpegArgs, encoderArgs} from './encode.mjs';
import {verifyOutput} from './verify.mjs';
const here = import.meta.dirname;

export function findChrome(env = process.env, platform = process.platform, exists = existsSync) {
  const windows = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter(Boolean);
  const places = platform === 'win32' ? [...windows.map(root => root + '/Google/Chrome/Application/chrome.exe'), ...windows.map(root => root + '/Microsoft/Edge/Application/msedge.exe')]
    : platform === 'darwin' ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
    : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/microsoft-edge', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  const found = [env.CHROMIUM_PATH, ...places].find(file => file && exists(file));
  if (!found) throw Error('Google Chrome was not found. Install the latest version, then export again.');
  return found;
}
const ffmpeg = args => new Promise((resolve, reject) => {
  const child = spawn('ffmpeg', ['-hide_banner', '-nostdin', '-v', 'error', ...args], {windowsHide: true, stdio: 'ignore', timeout: 30000});
  child.on('error', () => reject(Error('FFmpeg was not found. Install it, restart the studio, then export again.')));
  child.on('close', code => resolve(code === 0));
});
/** The first encoder that really works here at this size, tried on a few blank frames. */
export async function pickEncoder(p, video, works = ffmpeg) {
  const choices = [{encoder: 'hevc_nvenc', video: video.gpu}, {encoder: 'hevc_nvenc', video: video.gpu, bframes: false},
    ...['hevc_qsv', 'hevc_amf', 'hevc_videotoolbox'].map(encoder => ({encoder, video: {...video.gpu, anyLevel: true}})), {encoder: 'libx265', video: video.cpu}];
  for (const choice of choices) {
    const input = ['-f', 'lavfi', '-i', `color=s=${p.width}x${p.height}:r=${p.fps}:d=0.3`, '-pix_fmt', p.depth === 10 ? 'p010le' : 'nv12'];
    if (await works([...input, ...encoderArgs(p, choice), '-f', 'null', '-'])) return choice;
  }
  throw Error('This FFmpeg cannot make H.265 video. Install a full build of FFmpeg.');
}
async function unpackPage(target) {
  const pack = JSON.parse(await fs.readFile(path.join(here, '../../frontend/src/lib/server/cloudWorkerSource.json'), 'utf8'));
  for (const [name, text, encoding] of JSON.parse(zlib.brotliDecompressSync(Buffer.from(pack.pack, 'base64')))) {
    if (!name.startsWith('runtime/')) continue;
    const file = path.join(target, name); await fs.mkdir(path.dirname(file), {recursive: true}); await fs.writeFile(file, text, encoding);
  }
}

export async function renderLocally({folder, output, onProgress = () => {}, signal}) {
  const began = performance.now(), stop = new AbortController(), all = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  const p = prepareProject(JSON.parse(await fs.readFile(path.join(folder, 'project.json'), 'utf8'))), {video} = JSON.parse(await fs.readFile(path.join(folder, 'job.json'), 'utf8'));
  const progress = values => onProgress({frames: p.frames, elapsed: (performance.now() - began) / 1000, ...values});
  const chrome = findChrome(), stopped = new Promise((_, reject) => all.addEventListener('abort', () => reject(all.reason), {once: true})); stopped.catch(() => {});
  let encoder, browser, server;
  try {
    progress({stage: 'Checking this computer'});
    const choice = await pickEncoder(p, video);
    await unpackPage(folder);
    // Frames arrive in order. Each request is answered once the encoder has taken
    // the frame, which holds the page back when encoding is the slower half.
    let next = 0, start, told = 0;
    const onFrame = async (number, request) => {
      if (number !== next++) throw Error('A frame arrived out of order');
      for await (const chunk of request) if (!encoder.stdin.write(chunk)) await Promise.race([new Promise(resolve => encoder.stdin.once('drain', resolve)), stopped]);
      const seconds = (performance.now() - start) / 1000;
      // The first frames include warming up, so wait a moment before estimating.
      if (seconds < 3 || (seconds - told < 1 && next < p.frames)) return;
      told = seconds; progress({stage: 'Rendering on this computer', completed: next, fps: next / seconds, eta: (p.frames - next) * seconds / next});
    };
    server = await serveJob({folder, runtime: path.join(folder, 'runtime'), project: p, onFrame});
    progress({stage: 'Reading the song and artwork'});
    browser = await openBrowser({executable: chrome, profile: path.join(folder, 'browser'), width: p.designWidth, height: p.designHeight, scale: p.width / p.designWidth, local: true, signal: all});
    await browser.send('Page.navigate', {url: server.url + 'prepare'});
    await browser.until('window.__prepareInputs', 'Input preparation');
    await browser.evaluate('__prepareInputs()', 900000);
    progress({stage: 'Loading the scene'});
    await browser.send('Page.navigate', {url: server.url});
    await browser.until('window.__scene?.ready && window.__appleRenderer && window.__ambientProof && document.fonts.status==="loaded"', 'The scene', 180);
    await browser.evaluate(`(async()=>{if(!(await document.fonts.load('700 32px ExportGeist')).length)throw Error('The lyric font did not load');await document.fonts.ready;__scene.step(0);})()`);
    await browser.send('Emulation.setDefaultBackgroundColorOverride', {color: {r: 0, g: 0, b: 0, a: 0}});
    const gpu = await browser.evaluate(`(async()=>{const e=window.__engine=await __createEngine({post:'./frame/',slots:3,readbacks:3});
      for(let n=1;n/${p.fps}<${p.start};n++)__scene.step(n/${p.fps});return e.gpu;})()`, 900000);
    const partial = path.join(folder, 'output.mp4'), log = await fs.open(path.join(folder, 'ffmpeg.log'), 'w');
    encoder = spawn('ffmpeg', ffmpegArgs(p, {audio: path.join(folder, 'audio'), output: partial, local: true, ...choice}), {windowsHide: true, stdio: ['pipe', 'ignore', log.fd]});
    encoder.stdin.on('error', () => {});
    const finished = new Promise((resolve, reject) => { encoder.on('error', reject); encoder.on('close', code => code === 0 ? resolve() : reject(Error('The video encoder stopped. Try 1080p, or update your graphics driver.'))); });
    finished.catch(error => { if (!all.aborted) stop.abort(error); });
    start = performance.now(); progress({stage: 'Rendering on this computer', completed: 0});
    const stages = await Promise.race([stopped, browser.evaluate('__engine.render()', 0)]);
    if (next !== p.frames) throw Error(`Only ${next} of ${p.frames} frames were drawn`);
    const fps = p.frames / ((performance.now() - start) / 1000);
    progress({stage: 'Finishing the MP4', completed: p.frames, eta: 0});
    encoder.stdin.end(); await Promise.race([stopped, finished]); encoder = null; await log.close();
    progress({stage: 'Checking the finished video', completed: p.frames, eta: 0});
    const check = await verifyOutput(partial, p, {video: choice.video});
    await fs.copyFile(partial, output);
    return {gpu, encoder: choice.encoder, outputBytes: check.bytes, format: check.format, fps, frames: p.frames, seconds: (performance.now() - began) / 1000, stages};
  } catch (error) { throw all.aborted ? all.reason : error; }
  finally { encoder?.kill(); await browser?.close(); await server?.close(); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const [folder, output] = process.argv.slice(2), cancel = new AbortController(), say = value => process.stdout.write(JSON.stringify(value) + '\n');
  process.stdin.on('end', () => cancel.abort(Error('The export was cancelled'))).on('error', () => {}).resume();
  try { say({done: await renderLocally({folder, output, onProgress: say, signal: cancel.signal})}); }
  catch (error) { say({error: String(error?.message || error).slice(0, 800), log: (await fs.readFile(path.join(folder, 'ffmpeg.log'), 'utf8').catch(() => '')).slice(-1500)}); process.exitCode = 1; }
  // Chrome may hold its profile for a moment after closing.
  await fs.rm(folder, {recursive: true, force: true, maxRetries: 10, retryDelay: 300}).catch(() => {});
  process.exit();
}
