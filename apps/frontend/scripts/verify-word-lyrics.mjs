// Production browser proof against the real import UI, audio element and renderer.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const port = 10000 + Math.floor(Math.random() * 40000);
const chrome = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', [
  '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${path.join(tmpdir(), 'word-lyrics-' + Date.now())}`,
  '--no-first-run', '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required',
  '--disable-background-timer-throttling', '--window-size=1280,1000', 'about:blank',
], { windowsHide: true, stdio: 'ignore' });
let ws, send;
const report = { checks: [], errors: [] };
const check = (name, value) => { assert.ok(value, name); report.checks.push(name); };
try {
  let pages;
  for (let i = 0; i < 80; i++) { try { pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); break; } catch { await delay(250); } }
  if (!pages) throw Error('Chrome did not start');
  ws = new WebSocket(pages.find(page => page.type === 'page').webSocketDebuggerUrl);
  await new Promise(resolve => ws.addEventListener('open', resolve, { once: true }));
  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.method === 'Runtime.exceptionThrown') report.errors.push(message.params.exceptionDetails.text);
    if (message.id) {
      const p = pending.get(message.id); pending.delete(message.id);
      message.error ? p.reject(message.error) : p.resolve(message.result);
    }
  });
  send = (method, params = {}) => new Promise((resolve, reject) => {
    const n = ++id; pending.set(n, { resolve, reject }); ws.send(JSON.stringify({ id: n, method, params }));
  });
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const waitFor = async expression => {
    for (let i = 0; i < 100; i++) { if (await evaluate(expression)) return; await delay(100); }
    throw Error('Timed out: ' + expression);
  };
  await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
  // Existing local studio credentials stay in memory and are never printed.
  const env = {};
  for (const file of ['.env', '.env.local']) {
    try { for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = /^([A-Z_]+)=(.*)$/.exec(line); if (m) env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
    } } catch {}
  }
  if (env.STUDIO_PASSWORD) await send('Network.setExtraHTTPHeaders', { headers: {
    Authorization: 'Basic ' + Buffer.from(`${env.STUDIO_USER || 'studio'}:${env.STUDIO_PASSWORD}`).toString('base64'),
  } });
  await send('Page.navigate', { url: `http://localhost:${process.env.LYRIC_PORT || 3211}/` });
  await waitFor('!!document.querySelector(\'[aria-label="Upload lyrics file"]\')');
  // Exercise XML parsing using the production functions in a real DOMParser.
  const source = ['wordTiming', 'ttml', 'lyrics'].map(name => stripTypeScriptTypes(
    readFileSync(new URL(`../src/lib/${name}.ts`, import.meta.url), 'utf8')
  ).replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '')).join('\n');
  await evaluate(`window.__wordParsers = (() => { ${source}; return {parseLRC, parseTTML, hasWordTiming, hasValidWordTiming}; })()`);
  const ttml = '<tt xmlns="http://www.w3.org/ns/ttml"><body><div begin="10s"><p begin="1s" end="4s" xml:space="preserve"><span begin="0s" end="1s">Hello,</span>  <span begin="1.5s" end="2.5s">world!</span></p></div></body></tt>';
  const parsed = await evaluate(`__wordParsers.parseTTML(${JSON.stringify(ttml)})`);
  assert.deepEqual(parsed[0].words, [{ text: 'Hello,  ', start: 11, end: 12 }, { text: 'world!', start: 12.5, end: 13.5 }]);
  check('standard TTML parent-relative timing and spacing', parsed[0].timestamp === 11);
  const apple = '<tt xmlns="http://www.w3.org/ns/ttml" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" itunes:timing="Word"><body><div><p begin="00:11.000" end="00:14.000"><span begin="00:11.000" end="00:12.000">Hello, </span><span begin="00:12.500" end="00:13.500">world!</span></p></div></body></tt>';
  assert.deepEqual((await evaluate(`__wordParsers.parseTTML(${JSON.stringify(apple)})`))[0].words, parsed[0].words.map((word, i) => ({ ...word, text: i === 0 ? 'Hello, ' : word.text })));
  check('explicit Apple/AMLL absolute media times', true);
  for (const [name, xml] of [
    ['line-only TTML', '<tt><body><p begin="1s" end="4s">Hello world</p></body></tt>'],
    ['phrase timing', '<tt><body><p begin="1s"><span begin="0s" end="2s">Hello world</span></p></body></tt>'],
    ['incomplete timing', '<tt><body><p begin="1s">Hello <span begin="0s" end="2s">world</span></p></body></tt>'],
    ['invalid word duration', '<tt><body><p begin="1s"><span begin="1s" end="0s">Hello</span></p></body></tt>'],
  ]) check(name + ' falls back', !await evaluate(`__wordParsers.hasWordTiming(__wordParsers.parseTTML(${JSON.stringify(xml)}))`));
  check('malformed TTML returns an import error', await evaluate('(() => {try {__wordParsers.parseTTML("<tt><p>");return false;} catch {return true;}})()'));

  const upload = async (filename, content) => {
    await evaluate(`(() => { window.confirm=()=>true; const input=document.querySelector('[aria-label="Upload lyrics file"]');
      const data=new DataTransfer();data.items.add(new File([${JSON.stringify(content)}],${JSON.stringify(filename)}));
      input.files=data.files;input.dispatchEvent(new Event('change',{bubbles:true})); })()`);
    await delay(250);
  };
  const wordRadio = 'document.querySelector(\'input[type="radio"][value="word"]\')';
  const mode = value => evaluate(`document.querySelector('input[type="radio"][value="${value}"]').click()`);
  await upload('ordinary.lrc', '[00:01]Hello,  world!\n[00:04]A second line');
  check('ordinary LRC disables word option and keeps line mode', await evaluate(`${wordRadio}.disabled && document.querySelector('input[type="radio"][value="line"]').checked`));
  const enhanced = '[00:01]<00:01>Hello,  <00:02>world!<00:04>\n[00:05]<00:05>A <00:06>second <00:07>line<00:08>';
  await upload('enhanced.lrc', enhanced);
  check('enhanced LRC enables word option', !await evaluate(`${wordRadio}.disabled`));
  // A local silent fixture directly on the existing audio element avoids any
  // provider/upload analysis calls while testing its real browser clock.
  await evaluate(`(() => { const wav=new ArrayBuffer(44+8000*600*2),v=new DataView(wav);
    const text=(o,s)=>[...s].forEach((c,i)=>v.setUint8(o+i,c.charCodeAt(0)));
    text(0,'RIFF');v.setUint32(4,wav.byteLength-8,true);text(8,'WAVEfmt ');v.setUint32(16,16,true);
    v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,8000,true);v.setUint32(28,16000,true);
    v.setUint16(32,2,true);v.setUint16(34,16,true);text(36,'data');v.setUint32(40,wav.byteLength-44,true);
    document.querySelector('audio').src=URL.createObjectURL(new Blob([wav],{type:'audio/wav'})); })()`);
  await waitFor('document.querySelector("audio").readyState>=2');
  const seek = async time => {
    await evaluate(`document.querySelector('audio').currentTime=${time}`);
    await waitFor(`!document.querySelector('audio').seeking && Math.abs(document.querySelector('audio').currentTime-${time})<.01`);
    await delay(70);
  };
  const state = () => evaluate(`(() => {const surface=document.querySelector('[data-lyrics-surface]');return {
    words:[...surface.querySelectorAll('[aria-current="true"] [data-lyric-word]')].map(e=>({text:e.textContent,fill:e.dataset.wordFill==='vertical'?e.style.backgroundPositionY:e.style.backgroundPositionX,start:e.dataset.wordStart,end:e.dataset.wordEnd})),
    preparedRows:surface.querySelectorAll('[data-lyric-row]:has([data-lyric-word])').length,
    boxes:[...surface.querySelectorAll('[data-lyric-row]')].map(e=>({height:e.offsetHeight,top:e.offsetTop})),
    active:surface.querySelector('[aria-current="true"]')?.textContent,
    settle:surface.dataset.lyricSettle};})()`);
  await seek(1.5); const lineState = await state();
  await mode('word'); await delay(100); const half = await state();
  check('word mode mounts authored active words', half.words.length === 2 && half.words[0].text === 'Hello,');
  check('halfway fill uses exact audio time', half.words[0].fill === '50%');
  assert.deepEqual(half.boxes, lineState.boxes); check('switching modes preserves row heights and layout', true);
  check('existing finite spring is preserved', half.settle === 'quintic-3.5px-110ms');
  await delay(250); assert.deepEqual((await state()).words, half.words); check('paused fill is stable', true);
  await seek(3); const later = await state();
  check('forward seeking completes earlier words and fills later word', later.words[0].fill !== half.words[0].fill && later.words[1].fill !== half.words[1].fill);
  await seek(1.5); assert.deepEqual((await state()).words, half.words); check('backward seeking restores exact fill', true);
  await mode('line'); await delay(100); check('line switch is immediate', (await state()).words.length === 0);
  await mode('word'); await delay(100); assert.deepEqual((await state()).words, half.words); check('word switch resumes at current position', true);
  await evaluate("document.querySelector('[data-lyrics-surface]').scrollIntoView({block:'center'})");
  await delay(250);
  const desktop = await send('Page.captureScreenshot', { format: 'png' });
  await evaluate("document.querySelector('audio').play()"); await delay(250);
  await evaluate("document.querySelector('audio').pause()");
  check('play and pause advance the same audio-backed fill', (await state()).words[0].fill !== half.words[0].fill);
  await upload('mixed.lrc', '[00:01]<00:01>Hello <00:02>world<00:03>\n[00:05]A plain line');
  await seek(5.5);
  check('mixed files use line fallback on an untimed-word row', !await evaluate(`${wordRadio}.disabled`) && (await state()).words.length === 0);
  await seek(0);
  check('seeking before the first line clears active word fill', (await state()).words.length === 0);
  await upload('song.ttml', apple); await seek(11.5);
  check('TTML upload drives the real renderer', (await state()).words[0]?.start === '11');
  await upload('ordinary-again.lrc', '[00:01]A new song\n[00:04]Next line');
  check('changing to ordinary LRC disables word mode without stale words', await evaluate(`${wordRadio}.disabled`) && (await state()).words.length === 0);

  let fixtureCapture;
  if (process.env.WORD_LYRIC_FIXTURE) {
    const filename = path.basename(process.env.WORD_LYRIC_FIXTURE);
    const content = readFileSync(process.env.WORD_LYRIC_FIXTURE, 'utf8');
    await upload(filename, content);
    check('supplied file enables the real word-mode control', !await evaluate(`${wordRadio}.disabled`));
    report.fixture = await evaluate(`(() => { const lines=__wordParsers.parseLRC(${JSON.stringify(content)}), timed=lines.filter(__wordParsers.hasValidWordTiming);
      return {lines:lines.length,wordTimedLines:timed.length,wordSegments:timed.reduce((n,line)=>n+line.words.length,0)}; })()`);
    check('supplied file keeps all 89 visible lyric lines', (await state()).boxes.length === 89);
    await mode('word'); await seek(8.21);
    const firstWord = (await state()).words[0];
    check('supplied file first word uses the line marker and fills halfway', firstWord?.start === '8' && firstWord?.end === '8.42' && firstWord.fill === '50%');
    await seek(11.15);
    check('supplied file line-only interjection keeps line highlighting', (await state()).words.length === 0);
    await seek(222);
    check('supplied file final word uses the timestamp-only ending boundary', (await state()).words.at(-1)?.end === '223.56');
    await seek(8.21);
    await evaluate(`${wordRadio}.scrollIntoView({block:'center'})`); await delay(200);
    fixtureCapture = await send('Page.captureScreenshot', { format: 'png' });
  }

  const long = Array.from({length:1000},(_,i)=>{
    const stamp=t=>`${Math.floor(t/60).toString().padStart(2,'0')}:${(t%60).toFixed(2).padStart(5,'0')}`;
    const t=i*4;return `[${stamp(t)}]<${stamp(t)}>Follow <${stamp(t+1)}>the <${stamp(t+2)}>music!<${stamp(t+3)}>`;
  }).join('\n');
  await upload('long.lrc', long); await mode('word'); await seek(201);
  const longState = await state();
  check('1000-line song bounds preparation to three adjacent rows', longState.words.length === 3 && longState.preparedRows <= 3);
  report.frameTiming = {};
  await evaluate("document.querySelector('[data-lyrics-surface]').scrollIntoView({block:'center'})");
  for (const highlightMode of ['line', 'word']) {
    await mode(highlightMode); await seek(201); await delay(300);
    report.frameTiming[highlightMode] = await evaluate(`new Promise(async resolve=>{const audio=document.querySelector('audio');await audio.play();const frames=[];let last=performance.now();const end=last+2500;
      const tick=now=>{frames.push(now-last);last=now;if(now<end)requestAnimationFrame(tick);else{audio.pause();frames.sort((a,b)=>a-b);resolve({frames:frames.length,medianMs:frames[Math.floor(frames.length/2)],p95Ms:frames[Math.floor(frames.length*.95)],maxMs:frames.at(-1)});}};requestAnimationFrame(tick);})`);
  }
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await upload('mobile.lrc', enhanced); await seek(1.5);
  await evaluate("document.querySelector('[data-lyrics-surface]').scrollIntoView({block:'center'})");
  await delay(250);
  check('mobile page has no horizontal overflow', await evaluate('document.documentElement.scrollWidth<=window.innerWidth'));
  check('no uncaught browser errors', report.errors.length === 0);
  const out = process.env.WORD_LYRIC_PROOF_DIR || path.join(tmpdir(), 'word-lyrics-proof');
  mkdirSync(out, { recursive: true });
  const capture = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path.join(out, 'desktop.png'), Buffer.from(desktop.data, 'base64'));
  if (fixtureCapture) writeFileSync(path.join(out, 'supplied-file.png'), Buffer.from(fixtureCapture.data, 'base64'));
  writeFileSync(path.join(out, 'mobile.png'), Buffer.from(capture.data, 'base64'));
  writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ...report, output: out }, null, 2));
} finally {
  if (send) await Promise.race([send('Browser.close').catch(() => {}), delay(1000)]);
  ws?.close(); chrome.kill();
}
