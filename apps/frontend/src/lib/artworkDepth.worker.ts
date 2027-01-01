// Runs the depth model away from the editor's main thread. Only the model file is
// fetched; the artwork pixels stay in this browser.
import * as ort from 'onnxruntime-web/wasm';

const MODEL={ // Depth Anything V2 Small, 8-bit, Apache-2.0. Pinned revision and content.
  url:'https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/4472b7362082ad9968fee890ca0f1e5aca36b93d/onnx/model_quantized.onnx',
  sha256:'fcf51f1b230362b28690bb9d1809bf0431f29cad20534e3f589bd7285547f20d',
};
const hex=(b:ArrayBuffer)=>Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('');
async function model(){
  const cache=await caches.open('lyrics-video.depth-model.v1').catch(()=>null),saved=await cache?.match(MODEL.url);
  const verify=async(data:ArrayBuffer)=>hex(await crypto.subtle.digest('SHA-256',data))===MODEL.sha256;
  if(saved){const data=await saved.arrayBuffer();if(await verify(data))return data;await cache!.delete(MODEL.url);}
  const response=await fetch(MODEL.url,{credentials:'omit',referrerPolicy:'no-referrer'});
  if(!response.ok)throw Error('The depth model download returned '+response.status+'.');
  const data=await response.arrayBuffer();
  if(!await verify(data))throw Error('The downloaded depth model did not match its expected contents.');
  await cache?.put(MODEL.url,new Response(data)).catch(()=>{});
  return data;
}
addEventListener('message',async({data:{pixels,size}}:MessageEvent<{pixels:Uint8ClampedArray;size:number}>)=>{
  try{
    const runtime=await fetch(new URL('onnxruntime-web/ort-wasm-simd-threaded.wasm',import.meta.url));
    if(!runtime.ok)throw Error('The depth runtime could not be loaded.');
    ort.env.wasm.wasmBinary=await runtime.arrayBuffer();ort.env.wasm.numThreads=1;
    const session=await ort.InferenceSession.create(await model(),{executionProviders:['wasm']});
    const input=new Float32Array(3*size*size),mean=[.485,.456,.406],deviation=[.229,.224,.225];
    for(let i=0;i<size*size;i++)for(let c=0;c<3;c++)input[c*size*size+i]=(pixels[4*i+c]/255-mean[c])/deviation[c];
    const result=await session.run({[session.inputNames[0]]:new ort.Tensor('float32',input,[1,3,size,size])});
    const depth=result[session.outputNames[0]],[height,width]=depth.dims.slice(-2);
    postMessage({values:depth.data,width,height});
  }catch(error){postMessage({error:error instanceof Error?error.message:String(error)});}
});
