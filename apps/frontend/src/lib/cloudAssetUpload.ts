// Signed Supabase TUS upload. One 6 MiB buffer; no whole-audio-file read.
export async function uploadCloudAsset(sourceURL:string,ticket:any,signal:AbortSignal,onProgress:(percent:number)=>void) {
  const source=await fetch(sourceURL,{signal});if(!source.ok||!source.body)throw Error('The imported source asset is no longer available.');
  let length=Number(source.headers.get('content-length'));
  if(!length&&sourceURL.startsWith('data:')){const comma=sourceURL.indexOf(',');if(sourceURL.slice(0,comma).endsWith(';base64')){const base64=sourceURL.slice(comma+1);length=base64.length*3/4-(base64.endsWith('==')?2:base64.endsWith('=')?1:0);}}
  if(!Number.isSafeInteger(length)||length<=0||length>ticket.maximumBytes){await source.body.cancel();throw Error('Cannot upload this asset: missing size or file exceeds the export limit.');}
  const signed=new URL(ticket.signedUrl),endpoint=new URL('/storage/v1/upload/resumable/sign',signed.origin);
  const headers={'Tus-Resumable':'1.0.0','x-signature':ticket.token,...(ticket.apiKey?{apikey:ticket.apiKey}:{})};
  const created=await fetch(endpoint,{method:'POST',headers:{...headers,'Upload-Length':String(length),'Upload-Metadata':`bucketName ${btoa('lyric-video-exports')},objectName ${btoa(ticket.path)},contentType ${btoa(source.headers.get('content-type')||'application/octet-stream')},cacheControl ${btoa('0')}`},signal});
  if(!created.ok)throw Error('Private upload could not start (HTTP '+created.status+').');
  const location=created.headers.get('location');if(!location)throw Error('Private upload location missing.');
  const url=new URL(location,endpoint);if(url.origin!==endpoint.origin||!url.pathname.startsWith('/storage/v1/upload/resumable/'))throw Error('Unexpected private upload destination.');
  const reader=source.body.getReader(),chunk=new Uint8Array(6*1024*1024);let used=0,offset=0;
  const send=async()=>{const response=await fetch(url,{method:'PATCH',headers:{...headers,'Content-Type':'application/offset+octet-stream','Upload-Offset':String(offset)},body:chunk.subarray(0,used) as BodyInit,signal});if(!response.ok||Number(response.headers.get('upload-offset'))!==offset+used)throw Error('Private upload interrupted (HTTP '+response.status+'). Retry or cancel.');offset+=used;used=0;onProgress(Math.round(100*offset/length));};
  try{
    for(;;){signal.throwIfAborted();const item=await reader.read();if(item.done)break;let at=0;while(at<item.value.length){const count=Math.min(chunk.length-used,item.value.length-at);chunk.set(item.value.subarray(at,at+count),used);used+=count;at+=count;if(offset+used>length)throw Error('The source asset size changed.');if(used===chunk.length)await send();}}
    if(used)await send();if(offset!==length)throw Error('The source asset was truncated.');
  }catch(error){await fetch(url,{method:'DELETE',headers,signal:AbortSignal.timeout(5000)}).catch(()=>{});throw error;}
  finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
