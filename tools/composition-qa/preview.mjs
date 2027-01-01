// Studio integration on an isolated production server. All media are original fixtures.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {spawn} from 'node:child_process';
import {randomUUID,createHash} from 'node:crypto';
import {openChromium,delay} from './browser.mjs';
const root=path.resolve('docs/composition-verification'),settings=JSON.parse(await fs.readFile(path.join(root,'runs/profile-before/project.json'),'utf8'));
const pass=randomUUID(),port=38921,base='http://127.0.0.1:'+port;
const server=spawn(process.execPath,['node_modules/next/dist/bin/next','start','-H','127.0.0.1','-p',String(port)],{cwd:path.resolve('apps/frontend'),windowsHide:true,stdio:'ignore',env:{...process.env,STUDIO_USER:'fixture',STUDIO_PASSWORD:pass}});
let chrome;
const profile=await fs.mkdtemp(path.join(os.tmpdir(),'lyric-composition-preview-'));
const headers={Authorization:'Basic '+Buffer.from('fixture:'+pass).toString('base64')};
const wait=async(fn,about)=>{for(let i=0;i<150;i++){if(await fn())return;await delay(200);}throw Error('Timed out '+about);};
try{
  await wait(()=>fetch(base,{headers}).then(r=>r.ok).catch(()=>false),'starting production studio');
  chrome=await openChromium({profile,token:'qa',width:1920,height:1080});
  await chrome.send('Network.setExtraHTTPHeaders',{headers});
  const js=s=>chrome.evaluate(s);
  await chrome.send('Page.navigate',{url:base});
  await wait(()=>js('Boolean(document.querySelector("input[type=file]"))'),'loading studio');
  for(const name of ['palace','print','ember']){
    const audio=await fs.readFile(path.join(root,'fixtures',name+'.wav')),hash=createHash('sha256').update(audio).digest('hex');
    const p=JSON.parse(await fs.readFile(path.join(root,'runs',name==='palace'?'profile-before':name+'-inputs','project.json'),'utf8'));
    const out=path.join(root,'preview',name);await fs.mkdir(out,{recursive:true});
    await js(`(async()=>{localStorage.setItem('lyrics-video.composition.v1.'+${JSON.stringify(hash)},JSON.stringify({title:${JSON.stringify(p.composition.title)},artist:'Studio Sessions'}));
      localStorage.setItem('lyrics-video.intro-duration.v1','2');localStorage.setItem('lyrics-video.highlight-mode.v1','word');
      const db=await new Promise((r,j)=>{const q=indexedDB.open('lyrics-audio-analysis-v1',1);q.onupgradeneeded=()=>q.result.createObjectStore('results');q.onsuccess=()=>r(q.result);q.onerror=j;});
      await new Promise((r,j)=>{const tx=db.transaction('results','readwrite');tx.objectStore('results').put(${JSON.stringify(JSON.stringify(p.analysis))},${JSON.stringify(hash)});tx.oncomplete=r;tx.onerror=j});db.close();})()`);
    await chrome.send('Page.navigate',{url:base});
    await wait(()=>js('Boolean(document.querySelector("input[type=file]"))'),'reloading studio');
    const files=async(selector,ext)=>{
      const {root:{nodeId}}=await chrome.send('DOM.getDocument');
      const result=await chrome.send('DOM.querySelector',{nodeId,selector});
      if(!result.nodeId)throw Error('Missing upload control '+selector);
      await chrome.send('DOM.setFileInputFiles',{nodeId:result.nodeId,files:[path.join(root,'fixtures',name+'.'+ext)]});
    };
    await files('input[accept*="image/jpeg"]','png');await files('input[accept*="audio/mpeg"]','wav');
    await wait(()=>js('document.querySelector("audio")?.readyState>=2'),'importing cached track');
    await files('[aria-label="Upload lyrics file"]','lrc');
    const setting='Array.from(document.querySelectorAll("select")).find(e=>[...e.options].some(o=>o.value==="gold_dust"))';
    await wait(()=>js('('+setting+')?.options[0].text.includes("·") && document.querySelector("[data-composition-lyrics]")!==null'),'analyzing poster');
    const suggestion=await js(setting+'.options[0].text');
    const proof={suggestion};
    await js(`(()=>{const e=${setting};e.value='rain';e.dispatchEvent(new Event('change',{bubbles:true}))})()`);
    proof.override=await js(`JSON.parse(localStorage.getItem('lyrics-video.composition.v1.'+${JSON.stringify(hash)})).preset`);
    await js(`(()=>{const e=${setting};e.value='auto';e.dispatchEvent(new Event('change',{bubbles:true}))})()`);
    proof.sections=await js('Array.from(document.querySelectorAll("input[aria-label^=Section]")).map(e=>[e.getAttribute("aria-label"),e.value])');
    // Capture the actual editor snapshot for the later coordinator submission.
    await js(`(()=>{const native=window.fetch.bind(window);window.fetch=async(input,init)=>{
      if(input==='/api/exports'){
        if(init?.method==='POST'){window.fixtureSnapshot=JSON.parse(init.body).snapshot;return Response.json({error:'Snapshot recorded by QA'},{status:409});}
        return Response.json({job:null,executionCells:{}});
      }
      return native(input,init);
    };document.querySelector('button[aria-label="Export video"]').click();})()`);
    await wait(()=>js('!!document.querySelector(\'[aria-label="Export execution"]\')'),'opening export dialog');
    await js(`(()=>{const e=document.querySelector('[aria-label="Export execution"]');e.value='cpu';e.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    await wait(()=>js("Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='Export MP4'&&!b.disabled)"),'freezing input');
    await js("Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Export MP4').click()");
    await wait(()=>js('!!window.fixtureSnapshot'),'reading snapshot');
    const snapshot=await js('window.fixtureSnapshot');
    await fs.writeFile(path.join(out,'project.json'),JSON.stringify(snapshot));proof.noise=snapshot.composition.art.noise;
    await js('document.querySelector(\'[aria-label="Close export"]\').click()');
    if(p.composition.sections.length){
      await js(`(()=>{const e=document.querySelector('[aria-label="Section 1 start"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'6.75');e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
      await js("Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Save times').click()");
      proof.savedEdit=await js(`JSON.parse(localStorage.getItem('lyrics-video.composition.v1.'+${JSON.stringify(hash)})).sections?.[0]?.start`);
      await js("Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Use detected times').click()");
    }
    await js('document.querySelector(\'[aria-label="Expand to fullscreen"]\').click()');
    await wait(()=>js('document.querySelectorAll("[data-composition-lyrics]").length>=2'),'entering fullscreen');
    await delay(3000);
    for(const t of (name==='palace'?[0,.9,2.5,3.9,5.5,8.5,11.5,15.5,19.5]:name==='print'?[.9,4,8.5,17.5]:[.9,4,19,32,57.5,63])){
      await js('document.querySelector("audio").currentTime='+t);
      await delay(350);
      const shot=await chrome.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
      await fs.writeFile(path.join(out,String(t)+'.png'),Buffer.from(shot.data,'base64'));
    }
    await fs.writeFile(path.join(out,'ui.json'),JSON.stringify(proof,null,2));console.log(name,proof);
    await chrome.send('Page.navigate',{url:base});
    await wait(()=>js('Boolean(document.querySelector("input[type=file]"))'),'resetting studio');
  }
}finally{await chrome?.close();server.kill();await fs.rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:300});}
