import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
const exec=promisify(execFile);
export const delay=ms=>new Promise(r=>setTimeout(r,ms));

export async function findChromium() {
  const candidates=[process.env.CHROMIUM_PATH,...(process.platform==='win32'?[`${process.env.PROGRAMFILES}/Google/Chrome/Application/chrome.exe`,`${process.env['PROGRAMFILES(X86)']}/Microsoft/Edge/Application/msedge.exe`]:['/usr/bin/chromium','/usr/bin/chromium-browser','/usr/bin/google-chrome'])].filter(Boolean);
  for(const candidate of candidates)try{await fs.access(candidate);return candidate;}catch{}
  throw Error('Chromium not found. Set CHROMIUM_PATH to the installed browser executable');
}

export async function openChromium({profile,token,width=1920,height=1080,dpr=1,signal,backend=process.env.EXPORT_GL_BACKEND || 'gl',postDataLimit=1}) {
  const executable=await findChromium();
  if (!['gl', 'gl-egl'].includes(backend)) throw Error('EXPORT_GL_BACKEND must be gl or gl-egl (OpenGL); software backends are not silently selected');
  if (process.platform === 'linux' && process.getuid?.() === 0 && process.env.EXPORT_ALLOW_NO_SANDBOX !== '1') throw Error('Chromium is running as root. Use an unprivileged account, or explicitly set EXPORT_ALLOW_NO_SANDBOX=1 inside the isolated notebook runtime');
  await fs.mkdir(profile,{recursive:true});
  // Kaggle's existing Mesa llvmpipe OpenGL driver is performance-blocklisted
  // for WebGL2. This explicit diagnostic opt-in does not select SwiftShader,
  // alter the preview browser, or imply hardware acceleration/qualification.
  const args=['--headless=new','--enable-gpu',...(process.env.EXPORT_GL_ALLOW_BLOCKLISTED==='1'?['--ignore-gpu-blocklist']:[]),'--remote-debugging-port=0',`--user-data-dir=${profile}`,'--no-first-run','--disable-background-networking','--disable-renderer-backgrounding','--disable-background-timer-throttling','--disable-backgrounding-occluded-windows',
    // Repaint whole tiles on NVIDIA. Partial reuse made a few antialiased edge
    // pixels depend on which earlier frames happened to be captured.
    ...(process.env.EXPORT_WHOLE_TILES==='1'?['--disable-partial-raster','--disable-checker-imaging']:[]),'--autoplay-policy=no-user-gesture-required','--disk-cache-size=1','--media-cache-size=1','--use-gl=angle',`--use-angle=${backend}`,`--window-size=${width},${height}`,...(process.platform === 'linux' && process.env.EXPORT_ALLOW_NO_SANDBOX === '1' ? ['--no-sandbox'] : []),'about:blank'];
  const child=spawn(executable,args,{windowsHide:true,detached:process.platform!=='win32',stdio:['ignore','ignore','pipe']});
  let startupError='',stderr=''; child.on('error',e=>{startupError=e.message;});child.stderr.on('data',b=>{stderr=(stderr+b).slice(-6000);});
  let closed=false;
  const terminate=async()=>{if(closed)return;closed=true;if(process.platform==='win32'){child.kill();await exec('powershell.exe',['-NoProfile','-File',fileURLToPath(new URL('./close-chromium.ps1',import.meta.url)),'-Profile',profile],{windowsHide:true,timeout:15000}).catch(()=>{});}else{try{process.kill(-child.pid,'SIGTERM');}catch{}await delay(250);try{process.kill(-child.pid,'SIGKILL');}catch{}}};
  try {
  let port;
  for(let i=0;i<100;i++){signal?.throwIfAborted();if(startupError||child.exitCode!==null)throw Error('Chromium startup failed: '+startupError+' '+stderr);try{port=Number((await fs.readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);if(port)break;}catch{}await delay(100);}
  if(!port)throw Error('Chromium startup timed out: '+stderr);
  const tabs=await(await fetch(`http://127.0.0.1:${port}/json/list`)).json(), target=tabs.find(t=>t.type==='page');
  if(!target){child.kill();throw Error('Chromium page unavailable');}
  const ws=new WebSocket(target.webSocketDebuggerUrl),pending=new Map();let id=0;
  await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});
  const traffic={};
  ws.onmessage=e=>{const bytes=Buffer.byteLength(e.data),m=JSON.parse(e.data),key=m.method||'responses',row=traffic[key] ||= {messages:0,bytes:0,maxBytes:0};row.messages++;row.bytes+=bytes;row.maxBytes=Math.max(row.maxBytes,bytes);const p=pending.get(m.id);if(p){pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result);}};
  const rejectAll=()=>{for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error('Chromium connection closed'));}pending.clear();};
  ws.onclose=rejectAll;
  const send=(method,params={})=>new Promise((resolve,reject)=>{if(ws.readyState!==1)return reject(Error('Chromium connection closed'));const n=++id,timer=setTimeout(()=>{pending.delete(n);reject(Error('Chromium timeout: '+method));},60000);timer.unref();pending.set(n,{resolve,reject,timer});ws.send(JSON.stringify({id:n,method,params}));});
  const evaluate=async expression=>{const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||JSON.stringify(r.exceptionDetails));return r.result.value;};
  let closing;
  const onAbort=()=>{void close();};
  const close=()=>closing ||= (async()=>{signal?.removeEventListener('abort',onAbort);try{if(ws.readyState===1)await Promise.race([send('Browser.close'),delay(1500)]);}catch{}ws.close();rejectAll();await terminate();})();
  signal?.addEventListener('abort',onAbort,{once:true});
  try {
    // Network defaults to unlimited POST body inspection (0). Raw video must
    // reach the helper, not be duplicated as giant JSON debugging events.
    if(![0,1].includes(postDataLimit))throw Error('Invalid diagnostic POST body limit');
    await send('Page.enable');await send('Runtime.enable');await send('Network.enable',{maxPostDataSize:postDataLimit});
    await send('Network.setExtraHTTPHeaders',{headers:{'X-Export-Token':token}});
    await send('Network.setBlockedURLs',{urls:['https://*','file://*','http://localhost:*','http://[::1]:*']});
    await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:dpr,mobile:false});
    return {child,send,evaluate,close,executable,args,diagnostics:()=>({args,stderr,executable,postDataLimit,traffic:structuredClone(traffic)})};
  } catch(e){await close();throw e;}
  } catch(e){await terminate();throw e;}
}
