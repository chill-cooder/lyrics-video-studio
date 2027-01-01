// A loopback server for one job's page, inputs and prepared data. The random
// first path segment keeps every other process and page out.
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import {createReadStream, createWriteStream} from 'node:fs';
import {pipeline} from 'node:stream/promises';
const TYPES = {'.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.json': 'application/json', '.txt': 'text/plain'};

const page = (p, prepare) => `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="./runtime/style.css">
<style>#stage{position:fixed;left:0;top:0;width:${p.designWidth}px;height:${p.designHeight}px}#stage-content{position:relative;width:${p.designWidth}px;height:${p.designHeight}px;overflow:hidden}</style>
<canvas id="stage" layoutsubtree content="drawable" width="${p.width}" height="${p.height}"><div id="stage-content" drawable></div></canvas><div id="root"></div>
<script src="./runtime/clock.js"></script><script>
window.__exportStage=document.getElementById('stage-content');
const load=src=>new Promise((resolve,reject)=>{const s=document.createElement('script');s.src=src;s.onload=resolve;s.onerror=()=>reject(Error('Could not load '+src));document.body.append(s);});
(async()=>{window.__job=await(await fetch('./project')).json();${prepare ? `await load('./runtime/prepare.js');` : `
const [art,fft]=await Promise.all([fetch('./artwork').then(r=>r.json()),fetch('./fft').then(r=>r.arrayBuffer())]);
window.__jobArtwork=art;const raw=new Float32Array(fft);window.__offlineFFT=Array.from({length:raw.length/512},(_,i)=>raw.subarray(i*512,(i+1)*512));
await load('./runtime/engine.js');await load('./runtime/scene.js');`}})().catch(e=>{window.__loadError=e.message;});
</script>`;

/** `onFrame` receives finished frames when no shared file carries them. */
export async function serveJob({folder, runtime, project, onFrame}) {
  const token = crypto.randomBytes(24).toString('hex');
  const stored = {audio: 'audio', poster: 'poster', artwork: 'artwork.json', fft: 'fft.bin'};
  const server = http.createServer(async (req, res) => {
    try {
      const [, key, ...rest] = new URL(req.url, 'http://127.0.0.1').pathname.split('/'), name = rest.join('/');
      if (key !== token) { res.writeHead(404); return res.end(); }
      if (req.method === 'POST' && ['artwork', 'fft'].includes(name)) {
        await pipeline(req, createWriteStream(path.join(folder, stored[name])));
        res.writeHead(200); return res.end('{}');
      }
      if (req.method === 'POST' && name.startsWith('frame/') && onFrame) { await onFrame(Number(name.slice(6)), req); res.writeHead(200); return res.end(); }
      const headers = {'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'};
      if (name === '' || name === 'prepare') { res.writeHead(200, {...headers, 'Content-Type': 'text/html'}); return res.end(page(project, name === 'prepare')); }
      if (name === 'project') { res.writeHead(200, {...headers, 'Content-Type': 'application/json'}); return res.end(JSON.stringify(project)); }
      const file = stored[name] ? path.join(folder, stored[name]) : name.startsWith('runtime/') && !name.includes('..') ? path.join(runtime, name.slice(8)) : null;
      if (!file) { res.writeHead(404); return res.end(); }
      const stream = createReadStream(file);
      await new Promise((resolve, reject) => { stream.once('open', resolve); stream.once('error', reject); });
      res.writeHead(200, {...headers, 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream'});
      await pipeline(stream, res);
    } catch (error) { if (res.headersSent) res.destroy(error); else { res.writeHead(404); res.end(); } }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {url: `http://127.0.0.1:${server.address().port}/${token}/`, close: () => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); }};
}
