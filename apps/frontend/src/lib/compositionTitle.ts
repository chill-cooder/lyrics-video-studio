import type {Composition} from './composition';

export type Title={height:number;paint(g:CanvasRenderingContext2D,centre:number,top:number,t?:number):void};
/** The artwork's dominant colour, lifted to a bright light that reads on dark backgrounds. */
export function glowColor(hex:string):[number,number,number]{
  const n=parseInt(hex.replace('#','').padEnd(6,'0').slice(0,6),16),rgb=[n>>16&255,n>>8&255,n&255];
  const max=Math.max(...rgb,1),lifted=rgb.map(v=>v/max*255);
  return lifted.map(v=>Math.round(v*.82+255*.18)) as [number,number,number];
}
/** Plain song name over the artist, both centred. Sizes are 1920x1080 units;
 * `density` is output pixels per unit, so large exports stay sharp. */
export function prepareTitle(scene:Composition,width:number,density:number):Title {
  const layout=scene.config.layout,canvas=document.createElement('canvas'),g=canvas.getContext('2d')!;
  const font=(px:number)=>`600 ${px}px "Composition Title", "Composition Sans", sans-serif`;
  const measure=(text:string,px:number)=>{g.font=font(px);return g.measureText(text).width;};
  const clip=(text:string,px:number)=>{
    if(measure(text,px)<=width)return text;
    const glyphs=Array.from(text);while(glyphs.length&&measure(glyphs.join('')+'…',px)>width)glyphs.pop();
    return glyphs.join('').trimEnd()+'…';
  };
  // Song name: shrink a little to stay on one line, then wrap once, then clip.
  const name=scene.title.trim(),wanted=54*(layout.titleScale??1);let px=wanted;
  while(px>wanted*.72&&measure(name,px)>width)px--;
  const rows=name?[name]:[];
  if(name&&measure(name,px)>width){
    const words=name.split(/\s+/);let first=words[0]!,i=1;
    while(i<words.length&&measure(first+' '+words[i],px)<=width)first+=' '+words[i++];
    rows[0]=clip(first,px);const rest=words.slice(i).join(' ');if(rest)rows.push(clip(rest,px));
  }
  // Credits read as one list: "A, B & C" becomes "A · B · C".
  const artist=scene.artist.trim().split(/\s*(?:,|&)\s*/).filter(Boolean).join('  ·  ');let small=23*(layout.artistScale??1);
  const least=small*.7;while(small>least&&measure(artist,small)>width)small-=.5;
  const gap=artist?small*.62:0,line=px*1.12,nameHeight=rows.length*line,credit=clip(artist,small),height=nameHeight+gap+(artist?small*1.2:0),pad=12;
  canvas.width=Math.max(1,Math.ceil((width+2*pad)*density));canvas.height=Math.max(1,Math.ceil((height+2*pad)*density));
  // Just a tint of the artwork: nearly white for the name, a softer wash for the credits.
  const [tr,tg,tb]=glowColor(scene.art.dominant),mix=(w:number)=>`rgb(${[tr,tg,tb].map(c=>Math.round(255*w+c*(1-w))).join(',')})`;
  g.scale(density,density);g.textAlign='center';g.fillStyle=mix(.93);
  g.font=font(px);rows.forEach((row,i)=>g.fillText(row,pad+width/2,pad+line*(i+.84)));
  if(credit){g.globalAlpha=.7;g.fillStyle=mix(.58);g.font=font(small);g.fillText(credit,pad+width/2,pad+nameHeight+gap+small*.88);g.globalAlpha=1;}
  // Shimmer: a band of light, faintly tinted by the artwork, sweeps through the letters.
  const [r,gr,b]=glowColor(scene.art.dominant),light=`rgb(${Math.round(255*.82+r*.18)},${Math.round(255*.82+gr*.18)},${Math.round(255*.82+b*.18)})`;
  const inner=document.createElement('canvas');inner.width=canvas.width;inner.height=canvas.height;const ig=inner.getContext('2d')!;
  const W=width+2*pad,Hh=height+2*pad;
  return {height,paint(target,centre,top,t=0){
    const x=centre-width/2-pad,y=top-pad;
    target.drawImage(canvas,x,y,W,Hh);
    const phase=(t%5)/1.8;if(phase>1)return;
    ig.globalCompositeOperation='copy';ig.drawImage(canvas,0,0);ig.globalCompositeOperation='source-in';
    const cx=(-.2+1.4*phase)*inner.width,band=inner.width*.12;
    const grad=ig.createLinearGradient(cx-band,0,cx+band,inner.height*.6);
    grad.addColorStop(0,'rgba(255,255,255,0)');grad.addColorStop(.5,light);grad.addColorStop(1,'rgba(255,255,255,0)');
    ig.fillStyle=grad;ig.fillRect(0,0,inner.width,inner.height);
    const alpha=target.globalAlpha;target.globalAlpha=alpha*Math.sin(Math.PI*phase);
    target.globalCompositeOperation='lighter';target.drawImage(inner,x,y,W,Hh);
    target.globalCompositeOperation='source-over';target.globalAlpha=alpha;
  }};
}
