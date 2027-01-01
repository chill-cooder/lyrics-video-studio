/** Flow-only artwork preparation. Equal-area pixels vote; saturation is not a vote weight. */
export type ArtworkSource = { lab: Float32Array; size: number; huePrior: number; dominantHue: number; priorStrength: number; chromaP90: number; meanLightness: number; targetLightness: number };

/** Two-parameter tone rule: chromatic energy reduces the requested lightness;
 * a ceiling handles bright/neutral covers. Black has no energy and stays black.
 * Neither song identities nor reference measurements enter this rule. */
export function artworkTargetLightness(meanLightness: number, chromaP90: number) {
  return meanLightness <= 1e-6 ? 0 : Math.min(.36, .43 * meanLightness / (meanLightness + chromaP90));
}

/** Recover overlap variety around the artwork's own dominant hue. With no
 * coherent hue vote, this is the identity map, including pale cool covers. */
export function artworkHueMapping(source: ArtworkSource): [number, number, number, number] {
  const chromatic = Math.max(0,Math.min(1,(source.chromaP90-.10)/.08));
  const muted = 1-chromatic*chromatic*(3-2*chromatic);
  const angularDifference=(a:number,b:number)=>Math.atan2(Math.sin(a-b),Math.cos(a-b));
  const skew=angularDifference(source.huePrior,source.dominantHue);
  const center=source.dominantHue+skew*(.8-1.7*muted);
  return [source.huePrior,
    source.huePrior+source.priorStrength*angularDifference(center,source.huePrior),
    1+source.priorStrength*(.8+2.4*muted-1),
    .18*(1-muted)*source.priorStrength];
}

const smooth = (lo: number, hi: number, v: number) => { const x=Math.max(0,Math.min(1,(v-lo)/(hi-lo)));return x*x*(3-2*x); };
export function artworkLab(r: number,g: number,b: number): [number,number,number] {
  const linear=(x:number)=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4;
  r=linear(r);g=linear(g);b=linear(b);
  const l=Math.cbrt(.4122214708*r+.5363325363*g+.0514459929*b);
  const m=Math.cbrt(.2119034982*r+.6806995451*g+.1073969566*b);
  const s=Math.cbrt(.0883024619*r+.2817188376*g+.6299787005*b);
  return [.2104542553*l+.793617785*m-.0040720468*s,1.9779984951*l-2.428592205*m+.4505937099*s,.0259040371*l+.7827717662*m-.808675766*s];
}

function lowPass(input: Float32Array,size: number,sigma: number) {
  const radius=Math.ceil(3*sigma), kernel=Array.from({length:radius*2+1},(_,i)=>Math.exp(-.5*((i-radius)/sigma)**2));
  const sum=kernel.reduce((a,b)=>a+b,0);for(let i=0;i<kernel.length;i++)kernel[i]/=sum;
  let source=input;
  for(const axis of [0,1]) {
    const target=new Float32Array(input.length);
    for(let y=0;y<size;y++)for(let x=0;x<size;x++)for(let j=-radius;j<=radius;j++) {
      const sx=axis===0?Math.max(0,Math.min(size-1,x+j)):x;
      const sy=axis===1?Math.max(0,Math.min(size-1,y+j)):y;
      const from=(sy*size+sx)*4,to=(y*size+x)*4,w=kernel[j+radius];
      for(let c=0;c<3;c++)target[to+c]+=source[from+c]*w;
    }
    source=target;
  }
  return source;
}

export function prepareArtworkPixels(rgba: Uint8ClampedArray,size: number,sigmaFraction=.02): ArtworkSource {
  const data=new Float32Array(size*size*4), chroma:number[]=[],hist=new Float64Array(24),histX=new Float64Array(24),histY=new Float64Array(24);
  let votes=0;
  for(let i=0;i<size*size;i++) {
    const offset=i*4,lab=artworkLab(rgba[offset]/255,rgba[offset+1]/255,rgba[offset+2]/255);
    data.set(lab,offset);const c=Math.hypot(lab[1],lab[2]);chroma.push(c);
    // A modest chromatic threshold keeps near-neutral hue noise from voting.
    // Every eligible pixel contributes exactly one vote, including blue/green.
    if(c>=.04){const h=(Math.atan2(lab[2],lab[1])+2*Math.PI)%(2*Math.PI),bin=Math.min(23,Math.floor(h/(2*Math.PI)*24));hist[bin]++;histX[bin]+=Math.cos(h);histY[bin]+=Math.sin(h);votes++;}
  }
  let mode=0;for(let i=1;i<24;i++)if(hist[i]>hist[mode])mode=i;
  let x=0,y=0,localVotes=0;
  // Bins identify the dominant neighborhood; actual pixel angles supply its
  // mean. Bin centers would rotate a uniform source by up to 7.5 degrees,
  // and the overlap-recovery map would amplify that quantization error.
  for(let d=-3;d<=3;d++){const bin=(mode+d+24)%24;x+=histX[bin];y+=histY[bin];localVotes+=hist[bin];}
  const huePrior=Math.atan2(y,x),priorStrength=smooth(.5,.85,localVotes/Math.max(1,votes));
  let dominantX=0,dominantY=0;
  for(let d=-1;d<=1;d++){const bin=(mode+d+24)%24;dominantX+=histX[bin];dominantY+=histY[bin];}
  const dominantHue=Math.atan2(dominantY,dominantX);
  let quietX=0,quietY=0;
  for(let i=0;i<size*size;i++) {
    const offset=i*4,h=Math.atan2(data[offset+2],data[offset+1]);
    if(chroma[i]>.005 && chroma[i]<.04 && Math.cos(h-huePrior)<0) {
      quietX+=Math.cos(h);quietY+=Math.sin(h);
    }
  }
  const offsetHue=Math.atan2(Math.sin(huePrior-Math.atan2(quietY,quietX)),Math.cos(huePrior-Math.atan2(quietY,quietX)));
  for(let i=0;i<size*size;i++) {
    const offset=i*4,c=chroma[i],h=Math.atan2(data[offset+2],data[offset+1]);
    const amount=priorStrength*(1-smooth(.025,.065,c))*smooth(0,.5,-Math.cos(h-huePrior));
    // Rotate the quiet minority as a group rather than collapsing its hues
    // to one direction. The angle comes from two equal-area artwork means.
    const angle=h+offsetHue*amount;
    data[offset+1]=c*Math.cos(angle);data[offset+2]=c*Math.sin(angle);
  }
  // Filter hue direction and chroma separately: an intense small detail must
  // not steer the hue of its entire source neighborhood through Lab averaging.
  const scalars=new Float32Array(data.length);
  for(let i=0;i<size*size;i++) {
    const offset=i*4,c=Math.hypot(data[offset+1],data[offset+2]);
    scalars[offset]=c;
    data[offset+1]/=Math.max(.005,c);data[offset+2]/=Math.max(.005,c);
  }
  const sigma=Math.max(1,size*sigmaFraction);
  const lab=lowPass(data,size,sigma),filteredChroma=lowPass(scalars,size,sigma);
  for(let i=0;i<size*size;i++) {
    const offset=i*4,scale=filteredChroma[offset]/Math.max(.000001,Math.hypot(lab[offset+1],lab[offset+2]));
    lab[offset+1]*=scale;lab[offset+2]*=scale;
  }
  for(let i=3;i<lab.length;i+=4)lab[i]=1;
  chroma.sort((a,b)=>a-b);
  let meanLightness=0;
  for(let i=0;i<lab.length;i+=4)meanLightness+=lab[i]/(size*size);
  const chromaP90=chroma[Math.floor(chroma.length*.9)];
  return {lab,size,huePrior,dominantHue,priorStrength,chromaP90,meanLightness,targetLightness:artworkTargetLightness(meanLightness,chromaP90)};
}

export function prepareArtworkSource(img: HTMLImageElement): ArtworkSource {
  const size=128,canvas=document.createElement('canvas');
  const width=img.naturalWidth,height=img.naturalHeight;
  canvas.width=width;canvas.height=height;
  const ctx=canvas.getContext('2d',{willReadFrequently:true})!;
  ctx.drawImage(img,0,0);
  const full=ctx.getImageData(0,0,width,height).data;
  const pixels=new Uint8ClampedArray(size*size*4);
  // Browser image-resize paths can round differently in an on-screen and an
  // export context. Equal-area CPU integration makes both sources identical.
  for(let y=0;y<size;y++)for(let x=0;x<size;x++) {
    const x0=x*width/size,x1=(x+1)*width/size,y0=y*height/size,y1=(y+1)*height/size;
    const sum=[0,0,0,0];
    for(let sy=Math.floor(y0);sy<Math.ceil(y1);sy++)for(let sx=Math.floor(x0);sx<Math.ceil(x1);sx++) {
      const weight=(Math.min(x1,sx+1)-Math.max(x0,sx))*(Math.min(y1,sy+1)-Math.max(y0,sy));
      const offset=(Math.min(height-1,sy)*width+Math.min(width-1,sx))*4;
      for(let c=0;c<4;c++)sum[c]+=full[offset+c]*weight;
    }
    for(let c=0;c<4;c++)pixels[(y*size+x)*4+c]=Math.round(sum[c]/((x1-x0)*(y1-y0)));
  }
  return prepareArtworkPixels(pixels,size);
}

export type CoverStatistics = { lightness25: number; meanLightness: number; meanChroma: number; chroma90: number; maxLightness: number };
export type CoverStatisticsSource = { lab: Float32Array; size: number; statistics: CoverStatistics };

/** Statistics come from equal-area original pixels, before source filtering.
 * Transparent uploads are deterministically composited over black. */
export function measureCoverStatistics(rgba: Uint8ClampedArray): CoverStatistics {
  const lightness: number[] = [];
  const chroma: number[] = [];
  let meanLightness = 0, meanChroma = 0, maxLightness = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const alpha = rgba[i + 3] / 255;
    const value = artworkLab(Math.round(rgba[i] * alpha) / 255,
      Math.round(rgba[i + 1] * alpha) / 255, Math.round(rgba[i + 2] * alpha) / 255);
    lightness.push(value[0]);
    meanLightness += value[0];
    const c = Math.hypot(value[1], value[2]);
    chroma.push(c); meanChroma += c;
    maxLightness = Math.max(maxLightness, value[0]);
  }
  lightness.sort((a, b) => a - b);
  if (!lightness.length) return { lightness25: 0, meanLightness: 0, meanChroma: 0, chroma90: 0, maxLightness: 0 };
  const index = (lightness.length - 1) * .25, lower = Math.floor(index);
  const lightness25 = lightness[lower] + (lightness[Math.ceil(index)] - lightness[lower]) * (index - lower);
  chroma.sort((a,b) => a-b);
  const cIndex = (chroma.length - 1) * .9, cLower = Math.floor(cIndex);
  const chroma90 = chroma[cLower] + (chroma[Math.ceil(cIndex)] - chroma[cLower]) * (cIndex - cLower);
  return { lightness25, meanLightness: meanLightness / lightness.length,
    meanChroma: meanChroma / lightness.length, chroma90, maxLightness };
}

/** Full L/a/b low-pass and vector mixing; no hue histogram or hue filter. */
export function prepareCoverStatisticsPixels(rgba: Uint8ClampedArray, size: number,
  statistics = measureCoverStatistics(rgba)): CoverStatisticsSource {
  const data = new Float32Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const offset = i * 4, alpha = rgba[offset + 3] / 255;
    const value = artworkLab(Math.round(rgba[offset] * alpha) / 255,
      Math.round(rgba[offset + 1] * alpha) / 255, Math.round(rgba[offset + 2] * alpha) / 255);
    if (statistics.meanChroma < 1e-6) value[1] = value[2] = 0;
    data.set(value, offset);
  }
  const lab = lowPass(data, size, Math.max(1, size * .02));
  for (let i = 3; i < lab.length; i += 4) lab[i] = 1;
  return { lab, size, statistics };
}

const coverStatisticsCache = new WeakMap<HTMLImageElement, CoverStatisticsSource>();
export function prepareCoverStatisticsSource(img: HTMLImageElement): CoverStatisticsSource {
  const cached = coverStatisticsCache.get(img);
  if (cached) return cached;
  const size = 128, width = img.naturalWidth, height = img.naturalHeight;
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0);
  const full = ctx.getImageData(0, 0, width, height).data;
  const statistics = measureCoverStatistics(full);
  const pixels = new Uint8ClampedArray(size * size * 4);
  // Same deterministic equal-area integration as the current source. Native
  // statistics remain separate, so resizing does not change L25 or mean C.
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const x0 = x * width / size, x1 = (x + 1) * width / size;
    const y0 = y * height / size, y1 = (y + 1) * height / size;
    const sum = [0, 0, 0];
    for (let sy = Math.floor(y0); sy < Math.ceil(y1); sy++) for (let sx = Math.floor(x0); sx < Math.ceil(x1); sx++) {
      const weight = (Math.min(x1, sx + 1) - Math.max(x0, sx)) * (Math.min(y1, sy + 1) - Math.max(y0, sy));
      const offset = (Math.min(height - 1, sy) * width + Math.min(width - 1, sx)) * 4;
      for (let c = 0; c < 3; c++) sum[c] += Math.round(full[offset + c] * full[offset + 3] / 255) * weight;
    }
    const offset = (y * size + x) * 4, area = (x1 - x0) * (y1 - y0);
    for (let c = 0; c < 3; c++) pixels[offset + c] = Math.round(sum[c] / area);
    pixels[offset + 3] = 255;
  }
  const source = prepareCoverStatisticsPixels(pixels, size, statistics);
  coverStatisticsCache.set(img, source);
  return source;
}
