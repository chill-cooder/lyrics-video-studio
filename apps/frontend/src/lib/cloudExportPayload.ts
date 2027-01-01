// Metadata only. Audio/poster assets continue to use their bounded TUS streams.
export const CLOUD_PROJECT_MAX_BYTES = 32 * 1024 * 1024;
export const CLOUD_REQUEST_MAX_BYTES = 3584 * 1024;
const COMPRESS_ABOVE = 512 * 1024;

export async function encodeCloudExportRequest(value:unknown) {
  const json=JSON.stringify(value);
  if(!json)throw Error('The export project is missing.');
  const bytes=new TextEncoder().encode(json);
  if(bytes.byteLength>CLOUD_PROJECT_MAX_BYTES)throw Error('The project settings and saved analysis exceed the 32 MiB export limit. No audio was uploaded.');
  const plain=()=>({body:json as BodyInit,headers:{'Content-Type':'application/json'} as Record<string,string>,jsonBytes:bytes.byteLength,wireBytes:bytes.byteLength});
  if(bytes.byteLength<=COMPRESS_ABOVE)return plain();
  if(typeof CompressionStream==='undefined'){
    if(bytes.byteLength<=CLOUD_REQUEST_MAX_BYTES)return plain();
    throw Error('This browser cannot compress the large export project. Open the studio in a current browser and retry; no audio was uploaded.');
  }
  // Compress the exact JSON bytes: no analysis values are discarded or rounded.
  const reader=new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip')).getReader();
  const parts:BlobPart[]=[];let wireBytes=0;
  try{for(;;){const next=await reader.read();if(next.done)break;wireBytes+=next.value.byteLength;
    if(wireBytes>CLOUD_REQUEST_MAX_BYTES)throw Error('The compressed project exceeds the 3.5 MiB request limit. No audio was uploaded.');
    parts.push(next.value as BlobPart);
  }}finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  return {body:new Blob(parts,{type:'application/json'}) as BodyInit,headers:{'Content-Type':'application/json','Content-Encoding':'gzip'} as Record<string,string>,jsonBytes:bytes.byteLength,wireBytes};
}
