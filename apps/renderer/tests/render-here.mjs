// Renders one real second of a sample project on this machine, exactly as the
// "This computer" export does: node tests/render-here.mjs [1080p|2k|4k] [8|10]
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {exportVideo} from '../../frontend/src/lib/exportVideo.ts';
const [preset = '1080p', depth = '8'] = process.argv.slice(2), root = path.resolve(import.meta.dirname, '../../..'), fixtures = path.join(root, 'docs/composition-verification');
const project = {...JSON.parse(await fs.readFile(path.join(fixtures, 'runs/profile-before/project.json'), 'utf8')), preset, fps: 30, depth: Number(depth), quality: 'standard', start: 8, seconds: 1};
const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'lyrics-export-')), output = path.resolve(process.env.RENDER_OUTPUT || path.join(os.tmpdir(), `render-${preset}.mp4`));
await fs.writeFile(path.join(folder, 'project.json'), JSON.stringify(project));
await fs.writeFile(path.join(folder, 'job.json'), JSON.stringify({video: {gpu: exportVideo(project, true), cpu: exportVideo(project, false)}}));
await fs.copyFile(path.join(fixtures, 'fixtures/palace.wav'), path.join(folder, 'audio')); await fs.copyFile(path.join(fixtures, 'fixtures/palace.png'), path.join(folder, 'poster'));
const child = spawn(process.execPath, ['--no-warnings', path.join(root, 'apps/renderer/worker/local.mjs'), folder, output], {stdio: ['pipe', 'pipe', 'inherit']});
let result; createInterface({input: child.stdout}).on('line', line => { console.log(line); result = JSON.parse(line); });
await new Promise(resolve => child.on('close', resolve));
if (!result?.done || result.done.frames !== 30 || !(await fs.stat(output)).size) { console.error('The render failed'); process.exit(1); }
if (await fs.stat(folder).catch(() => null)) { console.error('The temporary folder was not removed'); process.exit(1); }
console.log('Saved ' + output);
