// Starts the real studio and exports one second through it, as the Export window
// does with "This computer": node apps/renderer/tests/studio-export.mjs
import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
const root = path.resolve(import.meta.dirname, '../../..'), fixtures = path.join(root, 'docs/composition-verification'), wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const origin = 'http://localhost:3107', api = origin + '/api/local-export', headers = {origin, 'sec-fetch-site': 'same-origin'};
const studio = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'dev', '-p', '3107'], {cwd: path.join(root, 'apps/frontend'), stdio: 'inherit'});
const status = async () => (await (await fetch(api)).json());
const send = (id, padding = 0) => {
  const form = new FormData(); form.set('id', id); form.set('snapshot', new Blob([JSON.stringify(project)]));
  form.set('audio', new Blob([audio, new Uint8Array(padding)])); form.set('poster', new Blob([poster]));
  return fetch(api, {method: 'POST', headers, body: form});
};
const finish = async () => { for (;;) { const {job} = await status(); if (!['running', 'cancelling'].includes(job.status)) return job; await wait(1000); } };
const expect = (ok, message, detail = '') => { if (!ok) throw Error(message + ' ' + JSON.stringify(detail)); console.log('ok: ' + message); };
const project = {...JSON.parse(await fs.readFile(path.join(fixtures, 'runs/profile-before/project.json'), 'utf8')), preset: '1080p', fps: 30, depth: 8, quality: 'standard', start: 8, seconds: 1, filename: 'studio-test.mp4'};
const [audio, poster] = await Promise.all(['palace.wav', 'palace.png'].map(name => fs.readFile(path.join(fixtures, 'fixtures', name))));
try {
  for (let n = 0; !await status().then(s => s.available, () => false); n++) { if (n > 120) throw Error('The studio did not start'); await wait(1000); }
  expect((await fetch(api, {method: 'POST', headers: {origin: 'https://evil.example'}, body: new FormData()})).status === 403, 'another website is refused');
  const first = await send(crypto.randomUUID()); expect(first.status === 201, 'an export starts', await first.clone().json());
  expect((await send(crypto.randomUUID())).status === 409, 'a second export waits its turn');
  const job = await finish(); expect(job.status === 'complete' && (await fs.stat(job.savedTo)).size === job.outputBytes, 'the video is saved in Downloads', job);
  // 40 MB of trailing silence: a real song must reach the renderer whole.
  const large = await send(crypto.randomUUID(), 40e6); expect(large.status === 201, 'a large song is accepted', await large.clone().json());
  await wait(2500); await fetch(api, {method: 'DELETE', headers});
  const cancelled = await finish(); expect(cancelled.status === 'cancelled', 'an export can be cancelled', cancelled);
} catch (error) { console.error(error); process.exitCode = 1; }
finally { studio.kill(); await wait(1000); process.exit(); }
