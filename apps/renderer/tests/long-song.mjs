// The longest song the studio accepts, in the real app and the real renderer:
// node apps/renderer/tests/long-song.mjs. Takes several minutes and about 4 GB of memory.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFileSync, spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {openBrowser, delay} from '../worker/browser.mjs';
import {findChrome} from '../worker/local.mjs';
import {exportVideo} from '../../frontend/src/lib/exportVideo.ts';
import {MAX_AUDIO_BYTES} from '../../frontend/src/lib/audioLimits.ts';
const root = path.resolve(import.meta.dirname, '../../..'), fixtures = path.join(root, 'docs/composition-verification'), seconds = 1780;
const work = await fs.mkdtemp(path.join(os.tmpdir(), 'lyrics-long-')), song = path.join(work, 'long.wav'), origin = 'http://127.0.0.1:3108';
execFileSync('ffmpeg', ['-v', 'error', '-stream_loop', '-1', '-i', path.join(fixtures, 'fixtures/palace.wav'), '-t', String(seconds), '-ar', '44100', '-ac', '2', '-c:a', 'pcm_s16le', song]);
const {size} = await fs.stat(song); console.log(`Song: ${seconds / 60} minutes, ${Math.round(size / 1048576)} MB`);
if (size > MAX_AUDIO_BYTES) throw Error('The test song is over the limit');
const studio = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'dev', '-H', '127.0.0.1', '-p', '3108'], {cwd: path.join(root, 'apps/frontend'), stdio: 'inherit'});
let browser;
try {
  for (let n = 0; !await fetch(origin).then(r => r.ok, () => false); n++) { if (n > 120) throw Error('The studio did not start'); await delay(1000); }
  browser = await openBrowser({executable: findChrome(), profile: path.join(work, 'profile'), local: true});
  await browser.send('Page.navigate', {url: origin});
  await browser.until(`document.querySelector('input[accept*="audio/mpeg"]')`, 'The studio', 120); await delay(3000);
  const {root: {nodeId}} = await browser.send('DOM.getDocument'), input = await browser.send('DOM.querySelector', {nodeId, selector: 'input[accept*="audio/mpeg"]'}), began = Date.now();
  await browser.send('DOM.setFileInputFiles', {nodeId: input.nodeId, files: [song]});
  for (let shown = ''; ;) {
    const text = await browser.evaluate(`document.querySelector('[data-analysis-progress]')?.innerText+'|'+(document.querySelector('[role=alert],.text-rose-300')?.innerText||'')+'|'+(document.querySelector('[data-analysis-progress] progress')?.value||'')`, 120000);
    if (text !== shown) console.log(Math.round((Date.now() - began) / 1000) + 's ' + (shown = text).replaceAll('\n', ' '));
    if (/Beat found/.test(text)) break;
    if (/too long|too large|Could not|failed|could not run/.test(text)) throw Error(text);
    if (Date.now() - began > 15 * 60000) throw Error('Beat detection took over 15 minutes');
    await delay(3000);
  }
  const loaded = await browser.evaluate(`document.querySelector('audio')?.duration`); if (Math.abs(loaded - seconds) > 1) throw Error('The player shows the wrong length: ' + loaded);
  console.log('ok: the studio found the beat in a 30-minute song'); await browser.close(); browser = null;

  // The last second of the song needs the most preparation.
  const folder = path.join(work, 'job'), output = path.join(work, 'long.mp4'); await fs.mkdir(folder);
  const project = {...JSON.parse(await fs.readFile(path.join(fixtures, 'runs/profile-before/project.json'), 'utf8')), preset: '1080p', fps: 30, depth: 8, quality: 'standard', duration: seconds, audioDuration: seconds, start: seconds - 2, seconds: 1};
  await fs.writeFile(path.join(folder, 'project.json'), JSON.stringify(project)); await fs.writeFile(path.join(folder, 'job.json'), JSON.stringify({video: {gpu: exportVideo(project, true), cpu: exportVideo(project, false)}}));
  await fs.rename(song, path.join(folder, 'audio')); await fs.copyFile(path.join(fixtures, 'fixtures/palace.png'), path.join(folder, 'poster'));
  const child = spawn(process.execPath, ['--no-warnings', path.join(root, 'apps/renderer/worker/local.mjs'), folder, output], {stdio: ['pipe', 'pipe', 'inherit']});
  let result; createInterface({input: child.stdout}).on('line', line => { console.log(line); result = JSON.parse(line); }); await new Promise(resolve => child.on('close', resolve));
  if (result?.done?.frames !== 30) throw Error('The export failed'); console.log('ok: the end of a 30-minute song was exported');
} catch (error) { console.error(error); process.exitCode = 1; }
finally { await browser?.close(); studio.kill(); await delay(1500); await fs.rm(work, {recursive: true, force: true, maxRetries: 10, retryDelay: 300}).catch(() => {}); process.exit(); }
