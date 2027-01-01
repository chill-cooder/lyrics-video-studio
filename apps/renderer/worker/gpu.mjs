// Finds the NVIDIA cards and points Chromium's OpenGL at them. Nothing here
// silently falls back to software: a GPU export without a GPU stops.
import fs from 'node:fs/promises';
import path from 'node:path';
import {execFile, spawn} from 'node:child_process';
import {promisify} from 'node:util';
const run = promisify(execFile);

export async function listGpus() {
  const {stdout} = await run('nvidia-smi', ['--query-gpu=index,name,memory.total', '--format=csv,noheader,nounits'], {timeout: 20000}).catch(() => ({stdout: ''}));
  return stdout.trim().split('\n').filter(Boolean).map(line => { const [index, name, memory] = line.split(',').map(x => x.trim()); return {index: Number(index), name, memoryMiB: Number(memory)}; });
}
export async function useNvidiaOpenGL(folder) {
  for (const directory of ['/usr/lib64-nvidia', '/usr/local/nvidia/lib64', '/usr/lib/x86_64-linux-gnu', '/usr/lib64', '/opt/nvidia/lib64']) {
    const library = path.join(directory, 'libEGL_nvidia.so.0');
    if (!await fs.stat(library).catch(() => null)) continue;
    const vendor = path.join(folder, 'nvidia-egl.json');
    await fs.writeFile(vendor, JSON.stringify({file_format_version: '1.0.0', ICD: {library_path: library}}));
    process.env.__EGL_VENDOR_LIBRARY_FILENAMES = vendor;
    return library;
  }
  throw Error('The cloud machine has no NVIDIA graphics driver. Start the export again.');
}
export const isNvidia = renderer => /NVIDIA/i.test(renderer) && !/llvmpipe|softpipe|swiftshader|software/i.test(renderer);

/** One long-lived nvidia-smi: starting a new one every second costs a CPU core. */
export function watchGpus() {
  const devices = {}, child = spawn('nvidia-smi', ['--query-gpu=index,memory.used,utilization.gpu,utilization.encoder', '--format=csv,noheader,nounits', '-lms', '2000'], {stdio: ['ignore', 'pipe', 'ignore']});
  let rest = '';
  child.on('error', () => {});
  child.stdout.on('data', data => {
    const lines = (rest + data).split('\n'); rest = lines.pop();
    for (const line of lines) {
      const [index, memory, gpu, encoder] = line.split(',').map(Number); if (![index, memory, gpu, encoder].every(Number.isFinite)) continue;
      const d = devices[index] ||= {index, peakMiB: 0, samples: 0, gpuPercent: 0, encoderPercent: 0};
      d.peakMiB = Math.max(d.peakMiB, memory); d.samples++; d.gpuPercent += gpu; d.encoderPercent += encoder;
    }
  });
  return () => { child.kill(); return Object.values(devices).map(d => ({...d, gpuPercent: Math.round(d.gpuPercent / d.samples), encoderPercent: Math.round(d.encoderPercent / d.samples)})); };
}
