// Runs the app's "Google Colab" exports. The studio starts it when it runs on this PC, and
// `colab/background.vbs` keeps one running from Windows sign-in for the deployed site. By hand:
//   node --env-file=apps/frontend/.env.local apps/renderer/colab/helper.mjs
// It starts a free Colab GPU through Google's own command-line tool (inside WSL),
// reports progress to the app, and saves each finished MP4 in your Downloads folder.
// Nothing is rendered on this computer.
import fs from 'node:fs/promises';
import {existsSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('.') && !path.extname(specifier) && context.parentURL?.startsWith('file:') && existsSync(fileURLToPath(new URL(specifier + '.ts', context.parentURL)))) specifier += '.ts';
    return next(specifier, context);
  },
  load: (url, context, next) => next(url, url.endsWith('.json') ? {...context, importAttributes: {type: 'json'}} : context),
});
const lib = name => import('../../frontend/src/lib/' + name + '.ts');
const {exportStore, updateJob, storedJob, removeExportAssets, EXPORT_TABLE, EXPORT_BUCKET} = await lib('server/cloudExportStore');
const {checkReport} = await lib('server/cloudExport'), {parseCloudProgress} = await lib('cloudExportPolicy');

const SESSION = 'lyrics-export', ACTIVE = ['queued', 'running', 'cancelling'], RESULTS = '/content/hevc-results', PART = 32 * 1024 * 1024;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms)), say = text => console.log(new Date().toLocaleTimeString(), text);
export const linuxPath = file => '/mnt/' + file[0].toLowerCase() + file.slice(2).replaceAll('\\', '/');

function colab(args, {input = '', timeout = 120000} = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('wsl.exe', ['-d', 'Ubuntu', '--', 'colab', ...args], {windowsHide: true}); let output = '';
    const timer = setTimeout(() => { child.kill(); reject(Error('Colab did not answer in time')); }, timeout);
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { output += data; });
    child.on('error', reject); child.stdin.on('error', () => {}); child.stdin.end(input);
    child.on('close', code => { clearTimeout(timer); if (code === 0) resolve(output); else reject(Error(output.trim().split('\n').at(-1)?.slice(0, 300) || 'Colab stopped')); });
  });
}
/** Runs a little Python on the Colab machine and returns the one value it reports. */
async function python(code, timeout) {
  const mark = 'R' + crypto.randomBytes(6).toString('hex');
  const output = await colab(['exec', '-s', SESSION, '--timeout', '90'], {timeout, input: `import json,os,subprocess,hashlib\n${code}\nprint('${mark}'+json.dumps(result)+'${mark}')\n`});
  const found = output.split(mark); if (found.length < 3) throw Error('Colab gave an unreadable answer: ' + output.trim().slice(-300));
  return JSON.parse(found[1]);
}
const hasSession = async () => (await colab(['sessions'])).includes(`[${SESSION}]`);

async function getGpu(onWait) {
  for (let attempt = 1; !await hasSession(); attempt++) {
    say('Asking Colab for a free T4 GPU');
    try { await colab(['new', '-s', SESSION, '--gpu', 'T4'], {timeout: 300000}); return; }
    // Free GPUs come and go; keep asking for about half an hour.
    catch (error) { if (attempt === 25) throw Error('Colab has no free GPU for you right now. Try again later. (' + error.message + ')'); say(error.message); await onWait(); await delay(60000); }
  }
}
/** Stops Windows from going to sleep during an export. */
function stayAwake() {
  const script = `$t=Add-Type -PassThru -Name P -Namespace W -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);';while(Get-Process -Id ${process.pid} -ErrorAction SilentlyContinue){[void]$t::SetThreadExecutionState(1);Start-Sleep 30}`;
  const child = spawn('powershell.exe', ['-NoProfile', '-Command', script], {windowsHide: true, stdio: 'ignore'}); child.on('error', () => {});
  return () => child.kill();
}

async function begin(row, folder, onWait) {
  await getGpu(onWait);
  const {data, error} = await exportStore().storage.from(EXPORT_BUCKET).download(row.id + '/cell.py');
  if (error) throw Error('Cannot read the export job from storage');
  const file = path.join(folder, 'cell.py'); await fs.writeFile(file, Buffer.from(await data.arrayBuffer()));
  await colab(['upload', '-s', SESSION, linuxPath(file), '/content/cell.py']); await fs.rm(file);
  // Its own process group: losing this connection does not stop the render.
  await python(`subprocess.run('pkill -f content/cell.py; pkill -f lyrics-export-; rm -rf ${RESULTS} /content/run.log',shell=True)
subprocess.Popen('python3 -u /content/cell.py > /content/run.log 2>&1',shell=True,start_new_session=True)
open('/content/job','w').write('${row.id}')
result=True`);
}
const look = () => python(`log=open('/content/run.log').read()[-6000:] if os.path.exists('/content/run.log') else ''
report=open('${RESULTS}/report.json').read() if 'Export finished with code' in log and os.path.exists('${RESULTS}/report.json') else None
result={'job':open('/content/job').read() if os.path.exists('/content/job') else None,'log':log,'report':report,'ended':'Export finished with code' in log}`);

async function fetchVideo(row, folder, report, onProgress) {
  const remote = `${RESULTS}/output.mp4`, count = Math.ceil(report.outputBytes / PART), local = path.join(folder, 'video.part'), whole = await fs.open(local, 'w');
  try {
    let next = 0, done = 0;
    const lane = async () => {
      for (let n; (n = next++) < count;) for (let attempt = 1; ; attempt++) {
        const piece = path.join(folder, 'piece-' + n);
        try {
          const sha = await python(`f=open('${remote}','rb');f.seek(${n * PART});b=f.read(${PART});open('/content/piece-${n}','wb').write(b);result=hashlib.sha256(b).hexdigest()`);
          await colab(['download', '-s', SESSION, '/content/piece-' + n, linuxPath(piece)], {timeout: 600000});
          const bytes = await fs.readFile(piece); if (crypto.createHash('sha256').update(bytes).digest('hex') !== sha) throw Error('A piece arrived damaged');
          await whole.write(bytes, 0, bytes.length, n * PART); await onProgress(++done, count); break;
        } catch (error) { if (attempt === 4) throw error; await delay(3000 * attempt); }
        finally { await fs.rm(piece, {force: true}); }
      }
    };
    await Promise.all(Array.from({length: 5}, lane));
  } finally { await whole.close(); }
  if ((await fs.stat(local)).size !== report.outputBytes) throw Error('The downloaded video is incomplete');
  const target = path.join(os.homedir(), 'Downloads'), {name, ext} = path.parse(row.snapshot.filename); await fs.mkdir(target, {recursive: true});
  let file = path.join(target, name + ext); for (let n = 2; existsSync(file); n++) file = path.join(target, `${name} (${n})${ext}`);
  await fs.copyFile(local, file); return file;
}

async function exportJob(row) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'lyrics-colab-'));
  const save = async (values, progress) => { row = await updateJob(row, {...values, progress: {...row.progress, helper: true, ...progress}}); return row; };
  const finish = async values => {
    // A cancel click may land between two updates; repeat until this one is stored.
    const {done = {}, ...fields} = values;
    for (let n = 0; n < 5; n++) { await save(fields, done); if (row.state === values.state) break; }
    await removeExportAssets(row.id).catch(() => {}); await colab(['stop', '-s', SESSION]).catch(() => {});
  };
  const sleepAgain = stayAwake(), waiting = async () => { row = await storedJob(row.id); if (row.cancel_requested) throw Error('Cancelled'); await save({}, {stage: 'Waiting for a free Colab GPU'}); };
  try {
    say(`Export: ${row.snapshot.filename}`); let failures = 0, restarts = 0;
    const resumed = row.state === 'running' && await hasSession() && (await look().catch(() => null))?.job === row.id;
    await save({state: 'running'}, {stage: 'Starting a free Colab GPU'});
    const heartbeat = setInterval(() => { save({}, {}).catch(() => {}); }, 40000);
    try { if (!resumed) await begin(row, folder, waiting); } finally { clearInterval(heartbeat); }
    for (;;) {
      await delay(6000); row = await storedJob(row.id);
      if (row.cancel_requested) { await finish({state: 'cancelled'}); say('Cancelled'); return; }
      let state;
      try { state = await look(); failures = 0; }
      catch (error) {
        if (++failures < 5) continue;
        // Free sessions can be taken back at any time; a render then starts over once.
        if (restarts++) throw Error('Colab ended the free session twice. Try again later. (' + error.message + ')');
        say('Colab ended the session. Starting again'); failures = 0; await colab(['stop', '-s', SESSION]).catch(() => {});
        await save({}, {stage: 'Colab ended the session. Starting again', completed: 0}); await begin(row, folder, waiting); continue;
      }
      if (!state.ended) { await save({state: 'running'}, parseCloudProgress(state.log, row.nonce) ?? {}); continue; }
      if (!state.report) throw Error('The Colab render stopped without a report: ' + state.log.trim().split('\n').at(-2)?.slice(0, 200));
      const report = JSON.parse(state.report); checkReport(row, report);
      say(`Rendered at ${report.renderFps} fps. Saving ${Math.round(report.outputBytes / 1e6)} MB`);
      await save({}, {stage: 'Saving the video to your PC', completed: row.snapshot.frames, eta: null});
      const file = await fetchVideo(row, folder, report, (done, count) => save({}, {stage: `Saving the video to your PC: ${Math.round(100 * done / count)}%`}));
      await finish({state: 'complete', report, error: null, done: {stage: 'Complete', completed: row.snapshot.frames, frames: row.snapshot.frames, fps: report.fps, elapsed: report.elapsed, eta: 0, savedTo: file, inputCleanup: 'complete'}});
      say('Saved: ' + file); return;
    }
  } catch (error) {
    say('Failed: ' + error.message); row = await storedJob(row.id);
    if (row.cancel_requested) await finish({state: 'cancelled'});
    else if (ACTIVE.includes(row.state)) await finish({state: 'failed', error: String(error.message).slice(0, 500)});
  } finally { sleepAgain(); await fs.rm(folder, {recursive: true, force: true}); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Holding this port is what keeps a second helper from running.
  await new Promise(resolve => net.createServer().once('error', () => { say('The Colab helper is already running.'); process.exit(0); }).listen(47831, '127.0.0.1', resolve));
  const waitingJob = async () => { const {data, error} = await exportStore().from(EXPORT_TABLE).select('*').in('state', ACTIVE).eq('progress->execution->>service', 'colab').limit(1); if (error) throw Error('The export queue did not answer'); return data[0]; };
  // Ubuntu is only woken when there is a job, so waiting costs almost nothing.
  const signedIn = async row => {
    await updateJob(row, {progress: {...row.progress, helper: true, stage: 'Connecting to Google Colab'}});
    for (let attempt = 1; ; attempt++) {
      try { await colab(['sessions'], {timeout: 90000}); return storedJob(row.id); }
      catch (error) {
        say('Colab is not ready: ' + error.message); if (attempt < 3) { await delay(10000); continue; }
        await updateJob(await storedJob(row.id), {state: 'failed', error: 'Google Colab did not connect. If you were signed out, run this in PowerShell and export again: wsl -d Ubuntu -- colab sessions'}); return null;
      }
    }
  };
  say('Ready. Export a video with "Google Colab" selected.');
  for (let quiet = false; ;) {
    try {
      const row = await waitingJob(); quiet = false;
      if (row) { const job = await signedIn(row); if (job && ACTIVE.includes(job.state)) await exportJob(job); } else if (process.argv.includes('--until-empty')) process.exit(0);
    } catch (error) { if (!quiet) say(error.message + '. Trying again'); quiet = true; }
    await delay(8000);
  }
}
