export const ease = (a:number,b:number,v:number) => {const x=Math.max(0,Math.min(1,(v-a)/(b-a)));return x*x*x*(x*(x*6-15)+10);};
export type Color = [number,number,number];
export type ArtworkColors = {base:Color; pools:Color[]};
export function sampleArtwork(image:HTMLImageElement):ArtworkColors {
  const canvas=document.createElement('canvas');canvas.width=canvas.height=48;
  const ctx=canvas.getContext('2d',{willReadFrequently:true})!;ctx.drawImage(image,0,0,48,48);
  const pixels=ctx.getImageData(0,0,48,48).data;
  const mean=(x:number,y:number,r:number):Color=>{
    const sum=[0,0,0];let count=0;
    for(let j=Math.max(0,y-r);j<Math.min(48,y+r);j++)for(let i=Math.max(0,x-r);i<Math.min(48,x+r);i++){
      const at=(j*48+i)*4;for(let c=0;c<3;c++)sum[c]+=pixels[at+c];count++;
    }return sum.map(v=>Math.round(v/count)) as Color;
  };
  return {base:mean(24,24,24),pools:[[9,8],[36,10],[24,24],[8,34],[38,37],[24,40]].map(([x,y])=>mean(x,y,9))};
}
const rgba=(c:Color,a:number)=>`rgba(${c[0]},${c[1]},${c[2]},${a})`;
export function prepareCanvas(canvas:HTMLCanvasElement,w:number,h:number){
  const dpr=Math.min(devicePixelRatio,180/Math.min(w,h)),width=Math.round(w*dpr),height=Math.round(h*dpr);
  if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
  const ctx=canvas.getContext('2d')!;ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,w,h);return ctx;
}
export function paintUnfinished(canvas:HTMLCanvasElement,w:number,h:number,t:number,p:number,colors:ArtworkColors){
  const ctx=prepareCanvas(canvas,w,h),m=Math.min(w,h);
  ctx.fillStyle=rgba(colors.base.map(c=>Math.round(c*.25)) as Color,1);ctx.fillRect(0,0,w,h);
  // Unbalanced, separated pools drawn from different regions of this artwork.
  const positions=[[.12,.18],[.86,.31],[.49,.57],[.13,.88],[.92,.92],[.56,-.08]];
  const resolve=ease(.12,.95,p);
  positions.forEach(([x,y],i)=>{
    const cx=w*(x+Math.sin(t*.16+i*2.2)*.025),cy=h*(y+Math.cos(t*.13+i)*.035);
    const radius=m*(.38+.08*(i%3)+.24*resolve);
    ctx.save();ctx.translate(cx,cy);ctx.rotate(i*.8);ctx.scale(1.25,.76+resolve*.2);
    const gradient=ctx.createRadialGradient(0,0,0,0,0,radius);
    gradient.addColorStop(0,rgba(colors.pools[i],.65));gradient.addColorStop(.4,rgba(colors.pools[i],.27));gradient.addColorStop(1,rgba(colors.pools[i],0));
    ctx.fillStyle=gradient;ctx.fillRect(-radius,-radius,radius*2,radius*2);ctx.restore();
  });
  canvas.style.opacity=String(1-ease(.3,1,p));
}



