import { rgbToOklab, oklabToRgb } from './oklab';

/** Broad raw-artwork averages retain neutral regions the UI swatches reject. */
export function sampleRawArtworkPalette(image: HTMLImageElement): number[][] {
  const canvas=document.createElement('canvas'); canvas.width=canvas.height=64;
  const ctx=canvas.getContext('2d',{willReadFrequently:true})!;
  ctx.drawImage(image,0,0,64,64);
  const pixels=ctx.getImageData(0,0,64,64).data;
  return [[.2,.18],[.78,.18],[.18,.8],[.8,.8],[.5,.52]].map(([cx,cy]) => {
    const sum=[0,0,0]; let total=0;
    for(let y=0;y<64;y++) for(let x=0;x<64;x++) {
      const w=Math.exp(-((x/63-cx)**2+(y/63-cy)**2)/(2*.14**2))*pixels[(y*64+x)*4+3]/255;
      for(let c=0;c<3;c++) sum[c]+=pixels[(y*64+x)*4+c]/255*w;
      total+=w;
    }
    return sum.map(v=>v/Math.max(total,1e-9));
  });
}

/** Lower-only tone. No minimum L/C, invented hue, neutral rejection or boost. */
export function toneArtworkPalette(raw:number[][], darkness:number, saturation:number):number[][] {
  return raw.map(c=>{
    const lab=rgbToOklab(c[0],c[1],c[2]);
    const L=lab.L*(1-Math.max(0,Math.min(.95,darkness)));
    // Muting occurs once at the source. The field and final pass stay faithful
    // to this delivered palette; the legacy swatch extractor is untouched.
    return oklabToRgb(L,lab.a*Math.max(0,Math.min(1,saturation)),lab.b*Math.max(0,Math.min(1,saturation)));
  });
}
export const paletteHex=(colors:number[][])=>colors.map(c=>'#'+c.map(v=>Math.round(v*255).toString(16).padStart(2,'0')).join(''));
