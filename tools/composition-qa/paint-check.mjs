import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import {stripTypeScriptTypes} from 'node:module';
import {openChromium} from './browser.mjs';

const sources=path.resolve('apps/frontend/src/lib');
const root=path.resolve('docs/composition-verification'),output=path.resolve(process.argv[2]??root);
await fs.mkdir(output,{recursive:true});
const served=new Map();
for(const name of ['composition','compositionParticles','compositionPaint','compositionLiving']){
  const source=await fs.readFile(path.join(sources,name+'.ts'),'utf8');
  const outputText=stripTypeScriptTypes(source,{mode:'transform'});
  served.set('/'+name,['text/javascript',outputText]);
}
for(const [name,local] of [['sans','geist']]){
  served.set('/'+name,['font/woff2',await fs.readFile('.ambient-runtime/web-export-runtime/fonts/'+local+'.woff2')]);
}
served.set('/poster',['image/png',await fs.readFile(path.join(root,'fixtures/palace.png'))]);
served.set('/',['text/html',"<style>@font-face{font-family:'Composition Sans';src:url(/sans);font-weight:100 900}</style>"]);
const server=http.createServer((req,res)=>{
  const asset=served.get(req.url);
  if(!asset){res.writeHead(404);res.end();return;}
  res.writeHead(200,{'content-type':asset[0]});res.end(asset[1]);
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const profile=await fs.mkdtemp(path.join(os.tmpdir(),'lyric-paint-check-'));
let browser;
try{
  browser=await openChromium({profile,token:'fixture',width:960,height:540});
  const origin='http://127.0.0.1:'+server.address().port;
  await browser.send('Page.navigate',{url:origin});
  const project=JSON.parse(await fs.readFile(path.join(root,'preview/palace/project.json'),'utf8'));
  const result=await browser.evaluate('(async function(p){'+String.raw`
    const {prepareComposition,loadCompositionAssets}=await import('/compositionPaint');
    const {randomStream,LIVING_LAYOUT,DEFAULT_COMPOSITION}=await import('/composition');
    const image=await loadCompositionAssets('/poster',true),scene=p.composition;
    const build=()=>prepareComposition(scene,image,960,540,20,2);
    const readback=document.createElement('canvas');readback.width=960;readback.height=540;
    const pixels=readback.getContext('2d',{willReadFrequently:true});pixels.globalCompositeOperation='copy';
    const digest=async c=>{pixels.drawImage(c,0,0);return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',pixels.getImageData(0,0,960,540).data)),v=>v.toString(16).padStart(2,'0')).join('');};
    const tStreak=2+scene.config.layout.move+8+4*randomStream(scene.songId+'/streak')()+.8;
    const times=[0,2.5,3.9,5.5,8.5,11.5,15.5,tStreak];
    const sample=async(renderer,t)=>{const state=renderer.paint(t,()=>0);return {art:await digest(renderer.artwork),particles:await digest(renderer.particles),count:state.count};};
    const a=build(),b=build(),forward={},reverse={};
    for(const t of times)forward[t]=await sample(a,t);
    for(const t of [...times].reverse())reverse[t]=await sample(b,t);
    const effects={};
    for(const flag of ['streak','foil','pushIn']){
      scene.config[flag].enabled=false;
      const off=await sample(build(),tStreak);
      effects[flag]=off.art!==forward[tStreak].art;
      scene.config[flag].enabled=true;
    }
    // The borderless style: same seek guarantee, real motion, each switch visible, no straight edge.
    const moving={...scene,art:{...scene.art,sparks:Array.from({length:30},(_,i)=>[(i%6+.5)/6,(Math.floor(i/6)+.5)/5,1])},config:{...structuredClone(scene.config),style:'living',layout:LIVING_LAYOUT,living:{...DEFAULT_COMPOSITION.living}}};
    const render=value=>prepareComposition(value,image,960,540,20,2),livingTimes=[2.1,3.9,6.2,9.5,15.5],one=render(moving),two=render(moving),living={forward:{},reverse:{},effects:{}};
    for(const t of livingTimes)living.forward[t]=await sample(one,t);
    for(const t of [...livingTimes].reverse())living.reverse[t]=await sample(two,t);
    living.seekIdentical=livingTimes.every(t=>JSON.stringify(living.forward[t])===JSON.stringify(living.reverse[t]));
    living.moves=new Set(livingTimes.slice(1).map(t=>living.forward[t].art)).size===livingTimes.length-1;
    for(const flag of ['motion','haze','glow','sparkle']){
      const off=structuredClone(moving);off.config.living[flag]=0;if(flag==='motion')off.config.pushIn.enabled=false;const r=render(off);living.effects[flag]=(await sample(r,9.5)).art!==living.forward[9.5].art;
      if(flag==='motion'){const a=await sample(r,9.5),b=await sample(r,13.5);living.stillWithoutMotion=a.art===b.art;}
      r.dispose();
    }
    const bare=structuredClone(moving);bare.config.titleUnderArtwork=false;const edges=render(bare);edges.paint(9.5,()=>0);
    const alpha=edges.artwork.getContext('2d').getImageData(0,0,960,540).data;living.largestAlphaStep=0;
    for(let y=1;y<540;y++)for(let x=1;x<960;x++){const i=(y*960+x)*4+3;living.largestAlphaStep=Math.max(living.largestAlphaStep,Math.abs(alpha[i]-alpha[i-4]),Math.abs(alpha[i]-alpha[i-3840]));}
    for(const r of [one,two,edges])r.dispose();
    scene.title='Light🌙'.repeat(82);scene.artist='Å ø 音'.repeat(40);
    const long=build();long.paint(5.5,()=>0);
    function bounds(c){
      const data=c.getContext('2d').getImageData(0,0,960,540).data;
      let minX=960,maxX=-1,minY=540,maxY=-1;
      for(let y=445;y<540;y++)for(let x=0;x<960;x++)if(data[(y*960+x)*4+3]>90){minX=Math.min(x,minX);maxX=Math.max(x,maxX);minY=Math.min(y,minY);maxY=Math.max(y,maxY);}
      return {minX,maxX,minY,maxY};
    }
    const sheet=document.createElement('canvas');sheet.width=1920;sheet.height=1620;
    const sg=sheet.getContext('2d');scene.title='Hall of Light';scene.artist='Studio Sessions';
    const large=prepareComposition(scene,image,1920,1080,20,2);
    [2.1,2.25,2.4,2.6,2.9,3.6].forEach((t,i)=>{large.paint(t,()=>0);const x=i%3*640,y=Math.floor(i/3)*360;sg.fillStyle='#4a2f12';sg.fillRect(x,y,640,360);sg.drawImage(large.artwork,x,y,640,360);sg.fillStyle='#fff';sg.font='16px sans-serif';sg.fillText((t-2).toFixed(2)+' s',x+10,y+24);});
    large.paint(6,()=>0);sg.fillStyle='#4a2f12';sg.fillRect(0,720,1920,900);sg.drawImage(large.artwork,1000,600,900,420,0,720,1920,896);
    return {sheet:sheet.toDataURL('image/png'),seekIdentical:times.every(t=>JSON.stringify(forward[t])===JSON.stringify(reverse[t])),effects,forward,reverse,tStreak,longLabelBounds:bounds(long.artwork),living};
  `+'})('+JSON.stringify(project).replace('"move":1,','"move":1.8,"spring":{"frequency":5.2,"damping":0.74},')+')');
  await fs.writeFile(path.join(output,'paint-check.png'),Buffer.from(result.sheet.split(',')[1],'base64'));delete result.sheet;
  await fs.writeFile(path.join(output,'paint-check.json'),JSON.stringify(result,null,2));
  if(!result.seekIdentical||Object.values(result.effects).some(v=>!v))throw Error('Painter checks failed');
  const l=result.living;if(!l.seekIdentical||!l.moves||!l.stillWithoutMotion||l.largestAlphaStep>12||Object.values(l.effects).some(v=>!v))throw Error('Living artwork checks failed: '+JSON.stringify({...l,forward:undefined,reverse:undefined}));
  console.log(JSON.stringify({living:{effects:l.effects,largestAlphaStep:l.largestAlphaStep},seekIdentical:result.seekIdentical,effects:result.effects,longLabelBounds:result.longLabelBounds}));
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));await fs.rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:300});}
