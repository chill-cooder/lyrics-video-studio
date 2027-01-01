import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
const port = 10000 + Math.floor(Math.random() * 40000);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const chrome = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', [
  '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${path.join(tmpdir(), 'lyrics-profile-' + Date.now())}`,
  '--no-first-run', '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required',
  '--disable-background-timer-throttling', '--window-size=1100,850', 'about:blank',
], { windowsHide: true, stdio: 'ignore' });
let ws, closeBrowser;
try {
  let pages;
  for (let i = 0; i < 80; i++) { try { pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); break; } catch { await delay(250); } }
  if (!pages) throw new Error('Chrome did not start');
  ws = new WebSocket(pages.find(page => page.type === 'page' && page.url === 'about:blank').webSocketDebuggerUrl);
  await new Promise(resolve => ws.addEventListener('open', resolve, { once: true }));
  let id = 0; const pending = new Map(); const trace = []; let traceComplete;
  ws.addEventListener('message', event => { const m = JSON.parse(event.data); if(m.method==='Tracing.dataCollected') trace.push(...m.params.value); if(m.method==='Tracing.tracingComplete') traceComplete?.(); if (m.id) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(m.error) : p.resolve(m.result); } });
  const send = (method, params = {}) => new Promise((resolve, reject) => { const n = ++id; pending.set(n, { resolve, reject }); ws.send(JSON.stringify({ id: n, method, params })); });
  closeBrowser = () => send('Browser.close');
  const evaluate = async expression => { const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails)); return r.result.value; };
  await send('Performance.enable');
  const query = new URLSearchParams();
  if(process.argv.includes('--ambient')) query.set('ambient','1');
  await send('Page.navigate', { url: `http://localhost:3000/dev/lyrics-motion?${query}` });
  for (let i = 0; i < 120; i++) { if (await evaluate('!!window.__motionLab && document.querySelector("audio").readyState >= 2')) break; await delay(500); }
  await evaluate('document.fonts.ready'); await delay(1500);
  // Native audio controls update their own layout during playback. Keep
  // them out of the lyric-specific layout measurements in every variant.
  await evaluate('document.querySelector("audio").controls = false; document.querySelector("audio").style.display = "none"'); await delay(300);
  // Exercise the measured rows once so glyph rasterization and JS startup
  // compilation do not get confused with steady playback. Earlier short-
  // warmup measurements are retained separately in the local reports.
  await evaluate('window.__motionLab.play()'); await delay(8500);
  await evaluate('window.__motionLab.pause(); window.__motionLab.seek(0)'); await delay(1200);
  const metrics = async () => Object.fromEntries((await send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]));
  const report = { environment: await evaluate(`(() => { const canvas=document.querySelector('canvas'); const gl=canvas?.getContext('webgl2'); const ext=gl?.getExtension('WEBGL_debug_renderer_info'); return {userAgent:navigator.userAgent,canvas:canvas ? [canvas.width,canvas.height] : null,gpu:ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : null}; })()`) };
  for (const mode of ['idle', 'spring-cylinder']) {
    await evaluate('window.__motionLab.reset()');
    await evaluate('(()=>{const s=document.querySelector("[data-lyrics-surface]")?.lyricMotionStats;if(s)s.maxWorkMs=0})()');
    if(process.argv.includes('--trace') && mode!=='idle') await send('Tracing.start',{categories:'devtools.timeline,disabled-by-default-devtools.timeline',transferMode:'ReportEvents'});
    if (mode !== 'idle') await evaluate('window.__motionLab.play()');
    const before = await metrics();
    const componentBefore = await evaluate('document.querySelector("[data-lyrics-surface]")?.lyricMotionStats && ({...document.querySelector("[data-lyrics-surface]").lyricMotionStats})');
    const frames = await evaluate(`new Promise(resolve => { const deltas = []; let last; const start = performance.now(); function tick(now) { if(last) deltas.push(now-last); last=now; if(now-start < 8000) requestAnimationFrame(tick); else resolve(deltas); } requestAnimationFrame(tick); })`);
    const after = await metrics();
    const sorted = [...frames].sort((a,b)=>a-b);
    report[mode] = { fps: 1000/(frames.reduce((a,b)=>a+b,0)/frames.length), p95Ms: sorted[Math.floor(sorted.length*.95)], maxMs: Math.max(...frames), over33ms: frames.filter(v=>v>33.5).length,
      layouts: after.LayoutCount-before.LayoutCount, layoutMs: (after.LayoutDuration-before.LayoutDuration)*1000,
      taskMs: (after.TaskDuration-before.TaskDuration)*1000, react: await evaluate('window.__motionLab.stats()') };
    const componentAfter = await evaluate('document.querySelector("[data-lyrics-surface]")?.lyricMotionStats && ({...document.querySelector("[data-lyrics-surface]").lyricMotionStats})');
    if (componentAfter) report[mode].component = Object.fromEntries(Object.keys(componentAfter).map(key => [key, key === 'maxWorkMs' ? componentAfter[key] : componentAfter[key] - componentBefore[key]]));
    if(process.argv.includes('--trace') && mode!=='idle') { const done = new Promise(resolve=>{traceComplete=resolve}); await send('Tracing.end'); await done;
      report.trace = {layouts:trace.filter(e=>e.name==='Layout').map(e=>({ms:e.dur/1000,args:e.args})).slice(0,30),longTasks:trace.filter(e=>e.ph==='X'&&e.dur>20000).map(e=>({name:e.name,ms:e.dur/1000,args:e.args})).slice(0,30)}; }
  }
  await evaluate('window.__motionLab.pause()');
  mkdirSync('scripts/lyrics-profile-out', { recursive: true });
  writeFileSync(`scripts/lyrics-profile-out/${process.argv[2] || 'latest'}.json`, JSON.stringify(report, null, 2));
  console.log('Frame profile:', JSON.stringify(report));
  if (process.argv.includes('--verify')) {
    const state = () => evaluate(`(() => { const root=document.querySelector('[data-lyrics-surface]'); const s=root.lyricMotionStats; const row=root.querySelector('[aria-current="true"]'); const a=root.getBoundingClientRect(), b=row?.getBoundingClientRect(); return {...s, centerError:b ? (b.top+b.height/2)-(a.top+a.height*Number(root.dataset.focusRatio || .5)) : null}; })()`);
    await evaluate('window.__motionLab.seek(0)'); await delay(1400);
    const restAndTravel = await evaluate(`new Promise(resolve => {
      const root=document.querySelector('[data-lyrics-surface]');
      const nodes=new Map(Array.from(root.querySelectorAll('[data-lyric-id]')).map(n=>[n.dataset.lyricId,n]));
      const samples=[]; const start=performance.now();
      const initial=root.lyricMotionStats.y;
      window.__motionLab.seek(.85);
      function tick(now) {
        const s=root.lyricMotionStats;
        samples.push({ms:now-start,y:s.y,target:s.target,rows:s.rowsUpdated,targets:s.targetChanges});
        if(now-start<1500) requestAnimationFrame(tick);
        else resolve({initial,samples,stableIdentity:Array.from(nodes).every(([id,n])=>root.querySelector('[data-lyric-id="'+id+'"]')===n)});
      } requestAnimationFrame(tick);
    })`);
    const tail=restAndTravel.samples.filter(s=>s.ms>1100);
    const velocities=restAndTravel.samples.slice(1).map((s,i)=>Math.abs(s.y-restAndTravel.samples[i].y)/(s.ms-restAndTravel.samples[i].ms));
    if(!restAndTravel.stableIdentity) throw new Error('Rows remounted during transition');
    if(tail.some(s=>s.y!==tail[0].y || s.rows!==tail[0].rows || s.targets!==tail[0].targets)) throw new Error('Stack or depth continued moving during rest');
    if(Math.abs(tail[0].y-tail[0].target)>.25) throw new Error('Spring did not settle accurately');
    const peak=Math.max(...velocities), peakIndex=velocities.indexOf(peak);
    if(peakIndex<1 || velocities.at(-1)!==0 || peak<.1) throw new Error('Missing acceleration/deceleration/rest');
    report.motion={stableIdentity:true,stationaryAtRest:true,oneTargetChange:tail[0].targets-restAndTravel.samples[0].targets<=1,peakVelocityPxPerMs:peak,trace:restAndTravel.samples};
    await evaluate('window.__motionLab.seek(17)'); await delay(1200);
    const start = await state();
    await evaluate('window.__motionLab.seek(25.5)'); await delay(100);
    const moving = await state();
    if (Math.abs(moving.y-moving.target)<1 || Math.abs(moving.y-start.y)<1) throw new Error('Seek snapped instead of springing: '+JSON.stringify({start,moving}));
    await evaluate('window.__motionLab.seek(26.35)'); await delay(60);
    const retargeted = await state();
    if (Math.abs(retargeted.y-retargeted.target)<1) throw new Error('Retarget snapped');
    await delay(1300); const settled=await state();
    if (Math.abs(settled.centerError)>2) throw new Error('Active line not centered: '+settled.centerError);
    const point = await evaluate(`(() => { const r=document.querySelector('[data-lyrics-surface]').getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
    await send('Input.dispatchMouseEvent', {type:'mouseWheel',...point,deltaX:0,deltaY:180}); await delay(200);
    const manual = await state(); await evaluate('window.__motionLab.seek(27.2)'); await delay(500);
    const held = await state();
    if (Math.abs(manual.y-held.y)>1) throw new Error('Auto-follow fought manual input');
    await delay(3500); const resumed = await state();
    if (Math.abs(resumed.centerError)>2) throw new Error('Manual follow did not resume');
    await evaluate('window.__motionLab.resize(42)'); await delay(1200);
    const resized=await state(); if(Math.abs(resized.centerError)>2) throw new Error('Font resize lost focus');
    const clickPoint=await evaluate(`(() => {const r=document.querySelector('[data-lyric-row="33"] button').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
    await send('Input.dispatchMouseEvent',{type:'mousePressed',...clickPoint,button:'left',clickCount:1});
    await send('Input.dispatchMouseEvent',{type:'mouseReleased',...clickPoint,button:'left',clickCount:1}); await delay(1300);
    const clicked=await state(); if(clicked.active!==33) throw new Error('Lyric click did not seek');
    await send('Emulation.setDeviceMetricsOverride',{width:420,height:850,deviceScaleFactor:1,mobile:false}); await delay(1300);
    const narrow=await state(); if(Math.abs(narrow.centerError)>2) throw new Error('Narrow wrapping lost focus');
    const touchPoint=await evaluate(`(() => {const r=document.querySelector('[data-lyrics-surface]').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
    await send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[touchPoint]});
    await send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{...touchPoint,y:touchPoint.y-100}]});
    await send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]}); await delay(200);
    const dragged=await state(); if(Math.abs(dragged.y-narrow.y)<50) throw new Error('Touch drag did not move lyrics');
    await delay(3500); const touchResumed=await state(); if(Math.abs(touchResumed.centerError)>2) throw new Error('Touch follow did not resume');
    writeFileSync('scripts/lyrics-profile-out/narrow.png',Buffer.from((await send('Page.captureScreenshot')).data,'base64'));
    await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
    await send('Page.reload'); await delay(500);
    for(let i=0;i<120;i++){ if(await evaluate('!!window.__motionLab && document.querySelector("audio").readyState>=2')) break; await delay(500); }
    await evaluate('window.__motionLab.seek(17)'); await delay(150);
    const reduced=await state(); if(Math.abs(reduced.y-reduced.target)>0.1) throw new Error('Reduced motion animated');
    const transforms=await evaluate(`Array.from(document.querySelectorAll('[data-lyric-visual]')).filter(n=>n.parentElement.style.visibility==='visible').map(n=>n.style.transform)`);
    if(transforms.some(t=>!(/rotateX\(0(?:\.0+)?deg\)/.test(t)))) throw new Error('Reduced motion still rotates: '+JSON.stringify(transforms));
    report.behavior={springRetarget:true,centerError:settled.centerError,manualHeld:true,manualResumed:true,fontResizeError:resized.centerError,clickSeeks:true,touchDragAndResume:true,narrowCenterError:narrow.centerError,reducedMotion:true};
  }
  writeFileSync(`scripts/lyrics-profile-out/${process.argv[2] || 'latest'}.json`, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally { if(closeBrowser) await Promise.race([closeBrowser().catch(()=>{}), delay(1000)]); ws?.close(); chrome.kill(); }
