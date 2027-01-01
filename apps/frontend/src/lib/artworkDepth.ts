import {DEPTH_SIZE,encodeDepth} from './compositionLiving';

/** Model output (larger is nearer) to the frozen 8-bit map. Near objects grow and
 * their borders soften, so the stretch beside them falls on the background, not the outline. */
export function depthBytes(values:ArrayLike<number>,width:number,height:number){
  const n=DEPTH_SIZE,sorted=Float32Array.from(values).sort(),low=sorted[Math.floor(sorted.length*.02)],high=sorted[Math.floor((sorted.length-1)*.98)];
  const scaled=new Float32Array(n*n),out=new Uint8Array(n*n),range=high-low;
  if(!Number.isFinite(range))throw Error('The depth model returned invalid values.');
  if(range<1e-6)return out.fill(90);
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const u=Math.max(0,(x+.5)*width/n-.5),v=Math.max(0,(y+.5)*height/n-.5),x0=Math.floor(u),y0=Math.floor(v);
    const x1=Math.min(width-1,x0+1),y1=Math.min(height-1,y0+1),fx=u-x0,fy=v-y0;
    const value=(values[y0*width+x0]*(1-fx)+values[y0*width+x1]*fx)*(1-fy)+(values[y1*width+x0]*(1-fx)+values[y1*width+x1]*fx)*fy;
    scaled[y*n+x]=Math.max(0,Math.min(1,(value-low)/range));
  }
  const pass=(source:Float32Array,step:number,other:number,reach:number,mode:'near'|'far'|'mean')=>{
    const next=new Float32Array(n*n);
    for(let a=0;a<n;a++)for(let b=0;b<n;b++){
      let value=mode==='far'?1:0;
      for(let k=-reach;k<=reach;k++){
        const v=source[a*other+Math.max(0,Math.min(n-1,b+k))*step];
        value=mode==='near'?Math.max(value,v):mode==='far'?Math.min(value,v):value+v/(2*reach+1);
      }
      next[a*other+b*step]=value;
    }
    return next;
  };
  const both=(source:Float32Array,reach:number,mode:'near'|'far'|'mean')=>pass(pass(source,1,n,reach,mode),n,1,reach,mode);
  // Drop near details thinner than about 5% of the picture: isolated letter strokes would bend.
  // Then regrow, a short way only, whatever stands on a near surface, so a figure moves with its
  // ground while a long microphone stand does not drag the face behind it.
  let map=both(scaled,6,'far');
  for(let i=0;i<34;i++)map=both(map,1,'near').map((v,k)=>Math.min(v,scaled[k]));
  for(const [reach,mode] of [[5,'near'],[3,'mean'],[3,'mean']] as const)map=both(map,reach,mode);
  map.forEach((v,i)=>{out[i]=Math.round(255*Math.min(1,v));});
  return out;
}

const INPUT=518;
/** Depth of the centred square of an artwork, computed on this device. */
export async function estimateDepth(url:string,signal:AbortSignal):Promise<string>{
  const image=new Image();image.src=url;await image.decode();signal.throwIfAborted();
  const canvas=document.createElement('canvas');canvas.width=canvas.height=INPUT;
  const g=canvas.getContext('2d',{willReadFrequently:true})!,side=Math.min(image.naturalWidth,image.naturalHeight);
  g.imageSmoothingQuality='high';
  g.drawImage(image,(image.naturalWidth-side)/2,(image.naturalHeight-side)/2,side,side,0,0,INPUT,INPUT);
  const pixels=g.getImageData(0,0,INPUT,INPUT).data;
  const worker=new Worker(new URL('./artworkDepth.worker.ts',import.meta.url),{type:'module'});
  let stop=()=>{},timer:ReturnType<typeof setTimeout>|undefined;
  try{
    const result=await new Promise<{values:Float32Array;width:number;height:number}>((resolve,reject)=>{
      stop=()=>reject(signal.reason);signal.addEventListener('abort',stop);
      timer=setTimeout(()=>reject(Error('Reading the artwork depth took too long.')),180000);
      worker.onmessage=({data})=>data.error?reject(Error(data.error)):resolve(data);
      worker.onerror=event=>reject(Error(event.message||'The depth worker could not start.'));
      worker.postMessage({pixels,size:INPUT},[pixels.buffer]);
    });
    return encodeDepth(depthBytes(result.values,result.width,result.height));
  }finally{clearTimeout(timer);signal.removeEventListener('abort',stop);worker.terminate();}
}
