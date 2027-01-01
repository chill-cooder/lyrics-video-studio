// Starts the pinned Chromium and speaks its DevTools protocol directly.
import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
export const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

/** `local` is someone's own computer: keep Chrome's sandbox, its own choice of
 * graphics driver, and its list of drivers known to crash. */
export const browserArgs = ({profile, width, height, gpu = true, local = false}) => ['--headless=new', ...(local ? [] : ['--no-sandbox']), '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
  `--window-size=${width},${height}`, '--force-color-profile=srgb', '--autoplay-policy=no-user-gesture-required', '--mute-audio',
  // The page may only talk to this job's own server.
  '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1', '--disable-background-networking', '--disable-component-update', '--disable-extensions',
  '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows',
  // Lyrics are page elements drawn into a GPU canvas; frames are never paced to a display.
  '--enable-blink-features=CanvasDrawElement', '--disable-frame-rate-limit', '--disable-gpu-vsync',
  // Without NVIDIA's OpenGL, a canvas drawn on the GPU can keep blurred lyrics from
  // earlier lines. Drawn on the processor, every line is right on any computer.
  ...(local ? ['--disable-accelerated-2d-canvas', ...(process.env.EXPORT_BROWSER_ARGS || '').split(' ').filter(Boolean)] : ['--use-gl=angle', '--use-angle=gl-egl', '--ignore-gpu-blocklist']), ...(gpu ? ['--enable-gpu', '--enable-gpu-rasterization'] : []), 'about:blank'];

export async function openBrowser({executable = process.env.CHROMIUM_PATH, profile, width = 1920, height = 1080, scale = 1, gpu = true, local = false, signal}) {
  await fs.mkdir(profile, {recursive: true});
  const args = browserArgs({profile, width, height, gpu, local}), windows = process.platform === 'win32';
  const child = spawn(executable, args, {detached: !windows, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe']});
  let log = '', socket, closed = false;
  child.on('error', error => { log += error.message; });
  child.stderr.on('data', data => { log = (log + data).slice(-8000); });
  const pending = new Map(), listeners = new Map();
  const stop = reason => { for (const p of pending.values()) { clearTimeout(p.timer); p.reject(Error(reason)); } pending.clear(); };
  const close = async () => {
    if (closed) return; closed = true; signal?.removeEventListener('abort', close);
    stop('The browser was closed'); socket?.close();
    if (windows) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {windowsHide: true, stdio: 'ignore'}).on('error', () => {});
    else for (const name of ['SIGTERM', 'SIGKILL']) { try { process.kill(-child.pid, name); } catch {} await delay(200); }
  };
  signal?.addEventListener('abort', close, {once: true});
  try {
    let port;
    for (let n = 0; !port; n++) {
      signal?.throwIfAborted();
      if (child.exitCode !== null || n > 300) throw Error('The browser did not start: ' + log);
      port = Number((await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '')).split('\n')[0]);
      if (!port) await delay(100);
    }
    const tab = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === 'page');
    socket = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(Error('The browser connection failed')); });
    let id = 0;
    socket.onclose = () => stop('The browser stopped: ' + log.slice(-600));
    socket.onmessage = event => {
      const message = JSON.parse(event.data), p = pending.get(message.id);
      if (p) { pending.delete(message.id); clearTimeout(p.timer); if (message.error) p.reject(Error(p.method + ': ' + message.error.message)); else p.resolve(message.result); }
      else listeners.get(message.method)?.(message.params);
    };
    const send = (method, params = {}, timeout = 60000) => new Promise((resolve, reject) => {
      if (socket.readyState !== 1) return reject(Error('The browser stopped: ' + log.slice(-600)));
      const call = ++id, timer = timeout ? setTimeout(() => { pending.delete(call); reject(Error('The browser did not answer: ' + method)); }, timeout) : undefined;
      pending.set(call, {method, resolve, reject, timer}); socket.send(JSON.stringify({id: call, method, params}));
    });
    const evaluate = async (expression, timeout) => {
      const result = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true}, timeout);
      if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    };
    // A computer with animations turned off must still export the same video.
    await Promise.all([send('Page.enable'), send('Runtime.enable'), send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-reduced-motion', value: 'no-preference'}]}), send('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: scale, mobile: false})]);
    const until = async (expression, what, seconds = 60) => {
      for (const end = Date.now() + seconds * 1000; ;) {
        signal?.throwIfAborted(); if (await evaluate(`Boolean(${expression})`)) return;
        const failure = await evaluate('window.__sceneError||window.__loadError||""'); if (failure) throw Error(failure);
        if (Date.now() > end) throw Error(what + ' did not finish loading'); await delay(50);
      }
    };
    return {child, send, evaluate, until, close, on: (method, listener) => listeners.set(method, listener), log: () => log, args};
  } catch (error) { await close(); throw error; }
}
