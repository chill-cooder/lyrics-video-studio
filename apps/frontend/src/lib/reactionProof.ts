/** Linear-sRGB luminance and OKLab L; keep the two measurements distinct. */
export function pixelLightness(p: ArrayLike<number>, i: number) {
  const linear = (v: number) => { const c=v/255; return c<=.04045?c/12.92:((c+.055)/1.055)**2.4; };
  const r=linear(p[i]),g=linear(p[i+1]),b=linear(p[i+2]);
  const l=Math.cbrt(.4122214708*r+.5363325363*g+.0514459929*b);
  const m=Math.cbrt(.2119034982*r+.6806995451*g+.1073969566*b);
  const s=Math.cbrt(.0883024619*r+.2817188376*g+.6299787005*b);
  return {L:.2104542553*l+.793617785*m-.0040720468*s,Y:.2126*r+.7152*g+.0722*b,C:Math.hypot(1.9779984951*l-2.428592205*m+.4505937099*s,.0259040371*l+.7827717662*m-.808675766*s)};
}
export function reactionFrameProof(before: ArrayLike<number>, after: ArrayLike<number>) {
  const dips:number[]=[];let minRatio=1,baseY=0,afterY=0,baseL=0,afterL=0,saturatedDip=0,maxC=-1;
  for(let i=0;i<before.length;i+=4){
    const a=pixelLightness(before,i),b=pixelLightness(after,i);
    if(a.L>.001){const ratio=b.L/a.L;minRatio=Math.min(minRatio,ratio);dips.push(Math.max(0,1-ratio));if(a.C>maxC){maxC=a.C;saturatedDip=(1-ratio)*100;}}
    baseY+=a.Y;afterY+=b.Y;baseL+=a.L;afterL+=b.L;
  }
  dips.sort((a,b)=>a-b);const median=dips[Math.floor(dips.length/2)]??0;
  return {strongestLocalLightnessDipPct:100*(1-minRatio),frameAverageLightnessChangePct:100*(afterL-baseL)/Math.max(1e-9,baseL),strongestToMedianDip:median>0?dips[dips.length-1]/median:null,lowestPixelLightnessRatio:minRatio,frameAverageLuminanceChangePct:100*(afterY-baseY)/Math.max(1e-9,baseY),mostSaturatedPixelDipPct:saturatedDip};
}
