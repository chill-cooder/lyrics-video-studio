import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const here=path.dirname(fileURLToPath(import.meta.url));
const repo=path.resolve(here,'../..'), source=path.join(repo,'apps/frontend/src');
const output=path.resolve(process.argv[2] || path.join(repo,'.ambient-runtime/renderer-build'));
// Never write into the live components, or accept an arbitrary source directory.
if(output===source || output.startsWith(source+path.sep)) throw Error('Runtime output must be outside frontend/src');
await fs.rm(output,{recursive:true,force:true});await fs.mkdir(path.join(output,'source'),{recursive:true});
for (const folder of ['components','lib','hooks','fonts']) await fs.cp(path.join(source,folder),path.join(output,'source',folder),{recursive:true});
const manifest=[];
async function walk(folder){ for(const e of await fs.readdir(folder,{withFileTypes:true})){const p=path.join(folder,e.name);if(p===path.join(output,'source/lib/server'))continue;if(e.isDirectory())await walk(p);else manifest.push({file:path.relative(path.join(output,'source'),p).split(path.sep).join('/'),sha256:crypto.createHash('sha256').update(await fs.readFile(p)).digest('hex')});} }
await walk(path.join(output,'source'));
async function adapter(file, before, after) {
  const p=path.join(output,'source',file);let text=await fs.readFile(p,'utf8');
  if(text.split(before).length!==2)throw Error('Offline adapter anchor changed: '+file);
  await fs.writeFile(p,text.replace(before,after));
}
await adapter('lib/appleAmbient.ts','debugFlow(params) {','debugTexture() { return {gl,texture:pool.D.tex,width:pool.D.w,height:pool.D.h,format:rtInternalFormat===gl.RGBA16F?"RGBA16F":"RGBA8"}; },\n    debugFlow(params) {');
await adapter('lib/appleAmbient.ts','const artworkSource=prepareArtworkSource(img),artworkTex=gl.createTexture();', 'const stored=(window as any).__jobArtwork; if(!stored)throw new Error("Stored artwork missing"); const artworkSource={...stored,lab:Float32Array.from(stored.lab)}, artworkTex=gl.createTexture();');
await adapter('components/AppleAmbientCanvas.tsx','if (audio && !audio.paused && frameNow - qualityCheckRef.current >= 500)', 'if (!(window as any).__freezeAmbientQuality && audio && !audio.paused && frameNow - qualityCheckRef.current >= 500)');
await adapter('lib/visualizerAudio.ts','const context = new window.AudioContext();','const context = new window.AudioContext({sampleRate:48000});');
await adapter('lib/visualizerAudio.ts','engine.analyser.getFloatFrequencyData(engine.frequencyData);',
  'const stored=(window as any).__offlineFFT; if (!stored) throw new Error("Stored FFT missing"); const index=Math.max(0,Math.min(stored.length-1,Math.round((window as any).__songtime*(window as any).__job.fps))); engine.frequencyData.set(stored[index]);');
// Lyrics are drawn from inside the export canvas; the live page keeps using the body.
await adapter('components/CleanFullscreenOverlay.tsx','return createPortal(overlay, document.body);','return createPortal(overlay, (window as any).__exportStage);');
await fs.copyFile(path.join(here,'page/scene.tsx'),path.join(output,'entry.tsx'));
await fs.copyFile(path.join(here,'page/prepare.ts'),path.join(output,'prepare.ts'));
await fs.writeFile(path.join(output,'font-stub.js'),`export default function localFont(){return {className:'export-geist',style:{fontFamily:'ExportGeist'}}}`);
await fs.mkdir(path.join(output,'fonts'),{recursive:true});
await fs.copyFile(path.join(source,'fonts/geist/Geist-Variable.woff2'),path.join(output,'fonts/geist.woff2'));
await fs.copyFile(path.join(source,'fonts/geist/LICENSE.txt'),path.join(output,'fonts/LICENSE.txt'));
const titleFont=path.join(repo,'apps/frontend/public/fonts/poppins');
await fs.copyFile(path.join(titleFont,'Poppins-SemiBold.ttf'),path.join(output,'fonts/title.ttf'));
await fs.copyFile(path.join(titleFont,'OFL.txt'),path.join(output,'fonts/title-OFL.txt'));
const fontFiles=['fonts/geist.woff2','fonts/LICENSE.txt','fonts/title.ttf','fonts/title-OFL.txt'];
await fs.copyFile(path.join(repo,'apps/frontend/public/licenses/AMLL-AGPL-3.0.txt'),path.join(output,'LICENSE-AMLL.txt'));
for(const name of ['react','react-dom','framer-motion'])await fs.copyFile(path.join(repo,'apps/frontend/node_modules',name,name==='framer-motion'?'LICENSE.md':'LICENSE'),path.join(output,`LICENSE-${name}.txt`));
const cssFolder=path.join(repo,'apps/frontend/.next/static/chunks');
const styles=(await fs.readdir(cssFolder)).filter(f=>f.endsWith('.css')).sort();
if(!styles.length)throw Error('Run the frontend production build before building the export runtime');
const css=(await Promise.all(styles.map(f=>fs.readFile(path.join(cssFolder,f),'utf8')))).join('\n');
// Portable font URLs below are relative to the isolated runtime, never the studio host.
const portableCSS=css.replace(/@font-face\s*\{[^}]*font-family:\s*["']?Composition (?:Sans|Title)["']?\s*;[^}]*\}/gi,'');
await fs.writeFile(path.join(output,'style.css'),portableCSS+`\n@font-face{font-family:ExportGeist;src:url(./fonts/geist.woff2);font-weight:100 900;font-display:swap}@font-face{font-family:"Composition Title";src:url(./fonts/title.ttf);font-weight:600}@font-face{font-family:"Composition Sans";src:url(./fonts/geist.woff2);font-weight:100 900}[data-composition-lyrics] [data-lyric-column]{left:8%!important;right:50%!important}html,body{margin:0;width:100%;height:100%;overflow:hidden}`);
for(const name of ['clock.js','engine.js'])await fs.copyFile(path.join(here,'page',name),path.join(output,name));
const require=createRequire(import.meta.url), {webpack}=require(path.join(repo,'apps/frontend/node_modules/next/dist/compiled/webpack/webpack.js'));
// Global component CSS is already included in style.css from the production build.
const stats=await new Promise((resolve,reject)=>webpack({mode:'production',entry:{scene:path.join(output,'entry.tsx'),prepare:path.join(output,'prepare.ts')},output:{path:output,filename:'[name].js',publicPath:'./runtime/'},resolve:{extensions:['.tsx','.ts','.js','.mjs'],modules:[path.join(repo,'apps/frontend/node_modules')],alias:{'next/font/local':path.join(output,'font-stub.js'),
  // Reading lyrics from a PDF belongs to the editor. It was 430 KB of the 1 MB notebook limit.
  'pdfjs-dist':false}},module:{rules:[{test:/\.css$/,type:'asset/source'},{test:/\.tsx?$/,exclude:/node_modules/,use:path.join(here,'swc-loader.cjs')}]},plugins:[new webpack.DefinePlugin({'process.env.NODE_ENV':JSON.stringify('production')})],optimization:{minimize:false},performance:{hints:false}},(err,stats)=>err||stats.hasErrors()?reject(err||Error(stats.toString({all:false,errors:true}))):resolve(stats)));
const bundled=new Map();
async function licenseFor(module){
  if(module.modules){for(const child of module.modules)await licenseFor(child);return;}
  let folder=module.resource&&path.dirname(module.resource);if(!folder?.includes('node_modules'))return;
  while(folder.includes('node_modules')){
    const p=await fs.readFile(path.join(folder,'package.json'),'utf8').then(JSON.parse).catch(()=>null);
    if(p?.name&&p?.version){
      if(bundled.has(p.name))return;
      const names=(await fs.readdir(folder)).filter(n=>/^(?:licen[sc]e|notice)(?:\.(?:md|txt))?$/i.test(n));
      if(!names.length)throw Error('Bundled dependency has no reviewed license file: '+p.name);
      const files=[];await fs.mkdir(path.join(output,'licenses'),{recursive:true});
      for(const name of names){const file=`licenses/${p.name.replace(/[@/]/g,'_')}-${name}`;await fs.copyFile(path.join(folder,name),path.join(output,file));files.push(file);}
      bundled.set(p.name,{name:p.name,version:p.version,license:p.license||'See bundled notice',files});return;
    }
    folder=path.dirname(folder);
  }
}
for(const module of stats.compilation.modules)await licenseFor(module);
// Kaggle limits notebook source to 1 MB. Compact the production bundles before
// packing them; dependency licenses remain in the separate bundled notices.
const swc=require(path.join(repo,'apps/frontend/node_modules/next/dist/build/swc/index.js'));
await swc.loadBindings();
for(const name of Object.keys(stats.compilation.assets).filter(file=>file.endsWith('.js'))){
  const file=path.join(output,name),result=await swc.minify(await fs.readFile(file,'utf8'),{compress:true,mangle:true,sourceMap:false,format:{comments:false}});
  await fs.writeFile(file,result.code);
}
// Only these built files travel with a job; source copies stay in build scratch.
manifest.sort((a,b)=>a.file.localeCompare(b.file));
const dependencies=[...bundled.values()].sort((a,b)=>a.name.localeCompare(b.name));
const runtimeFiles=[...(await fs.readdir(output)).filter(f=>/\.(js|css|txt)$/.test(f)&&f!=='font-stub.js'),...dependencies.flatMap(x=>x.files)].sort();
const hashes=[];for(const f of [...runtimeFiles,...fontFiles])hashes.push({file:f,sha256:crypto.createHash('sha256').update(await fs.readFile(path.join(output,f))).digest('hex')});
await fs.writeFile(path.join(output,'manifest.json'),JSON.stringify({source:manifest,runtime:hashes,bundledDependencies:dependencies,files:[...runtimeFiles,...fontFiles]},null,2));
console.log('Built the export page:',output);
