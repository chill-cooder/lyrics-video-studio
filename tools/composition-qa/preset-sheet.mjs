// Draw every particle preset with the real painter: node .../preset-sheet.mjs OUTPUT.png [PRESET]
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import {stripTypeScriptTypes} from 'node:module';
import {openChromium} from './browser.mjs';
const [output,only]=process.argv.slice(2),served=new Map([['/',['text/html','<canvas></canvas>']]]);
for(const name of ['composition','compositionParticles'])served.set('/'+name,['text/javascript',stripTypeScriptTypes(await fs.readFile('apps/frontend/src/lib/'+name+'.ts','utf8'),{mode:'transform'})]);
const server=http.createServer((req,res)=>{const a=served.get(req.url);res.writeHead(a?200:404,{'content-type':a?.[0]??'text/plain'});res.end(a?.[1]);});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const profile=await fs.mkdtemp(path.join(os.tmpdir(),'lyric-presets-'));let browser;
try{
  browser=await openChromium({profile,token:'fixture',width:960,height:540});
  await browser.send('Page.navigate',{url:'http://127.0.0.1:'+server.address().port});
  await browser.evaluate('new Promise(r=>document.readyState==="complete"?r():addEventListener("load",r))');
  const url=await browser.evaluate('(async only=>{'+String.raw`
    const {PRESETS,DEFAULT_COMPOSITION,scheduleBursts}=await import('/composition'),{prepareParticles}=await import('/compositionParticles');
    const covers={gold_dust:['#3a2906',['#efc069','#ba9448','#705527']],embers:['#1b0707',['#dc2726','#ff7a4a']],leaves:['#33441c',['#d98a33','#8fb04a','#c9542c']],petals:['#8a4a63',['#ffc2d9','#f58fb5','#fff0f4']],
      snow:['#31506e',['#dcefff','#a8cdec']],rain:['#1c2a38',['#9cc3e6','#d5e6f5']],stars:['#0a1130',['#cfe0ff','#8fb0ff','#ffffff']],bokeh:['#35224d',['#ffb45e','#d06bff','#63d2ff']],grain_specks:['#173f44',['#b33528','#c9c0ae','#928b7e']],sparks:['#14100e',['#ffb04a','#ff7a2a']],fireflies:['#0c1a14',['#d8f06a','#f2d65c']],smoke:['#191416',['#a33b32','#c9b8a8']],feathers:['#2a2a3a',['#cfd6ee','#e8dccb']],confetti:['#2a1238',['#f0476a','#4ac6e8','#f7c948']]};
    const names=only?[only]:PRESETS.filter(p=>p!=='none'),cols=only?1:3,w=only?1920:640,h=w*9/16,sheet=document.createElement('canvas');
    sheet.width=cols*w;sheet.height=Math.ceil(names.length/cols)*h;const g=sheet.getContext('2d');
    names.forEach((preset,i)=>{
      const layer=document.createElement('canvas');layer.width=1920;layer.height=1080;const pg=layer.getContext('2d');
      const [background,accents]=covers[preset],config=structuredClone(DEFAULT_COMPOSITION);config.elements.preset=preset;
      const scene={songId:'sheet',config,art:{accents,dominant:accents[0],suggestion:preset},sections:[{start:10,end:40}]};
      const count=prepareParticles(scene,scheduleBursts([{start:10,end:40},{start:200,end:210}],240,3,config))(pg,24);
      const x=i%cols*w,y=Math.floor(i/cols)*h;g.globalCompositeOperation='source-over';g.fillStyle=background;g.fillRect(x,y,w,h);
      g.globalCompositeOperation=['petals','snow'].includes(preset)?'source-over':'screen';g.drawImage(layer,x,y,w,h);
      g.globalCompositeOperation='source-over';g.fillStyle='#fff';g.font='18px sans-serif';g.fillText(preset+' '+count,x+12,y+26);
    });
    return sheet.toDataURL('image/png');
  `+'})('+JSON.stringify(only??'')+')');
  await fs.writeFile(output,Buffer.from(url.split(',')[1],'base64'));
}finally{await browser?.close();server.close();await fs.rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:300});}
