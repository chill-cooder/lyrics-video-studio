// Saves a song's beat analysis as JSON for the development pages (?beats=...).
// Usage: node scripts/analyze-song.mjs <song> <output.json>   (needs FFmpeg)
// Keep results in public/dev-beats/, which git ignores.
import {spawnSync} from 'node:child_process';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {analyzeBeats, SAMPLE_RATE} from '../src/lib/beatAnalysis.ts';

const [song, output] = process.argv.slice(2);
if (!song || !output) { console.error('Usage: node scripts/analyze-song.mjs <song> <output.json>'); process.exit(1); }
const {status, stdout, stderr, error} = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', song, '-map', '0:a:0', '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 'f32le', '-'], {maxBuffer: 2 ** 30});
if (error || status) { console.error(error?.message || String(stderr)); process.exit(1); }
const result = analyzeBeats(new Float32Array(stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + stdout.length)));
mkdirSync(path.dirname(path.resolve(output)), {recursive: true});
writeFileSync(output, JSON.stringify(result));
console.log(`${result.duration_seconds.toFixed(1)}s, ${result.bpm.toFixed(1)} BPM, ${result.bands.kick.hits.length} kicks -> ${output}`);
