import test from 'node:test';
import assert from 'node:assert/strict';
import {gzipSync,gunzipSync,gunzip} from 'node:zlib';
import {promisify} from 'node:util';
import {readFile} from 'node:fs/promises';
import {stripTypeScriptTypes} from 'node:module';
import {encodeCloudExportRequest,CLOUD_PROJECT_MAX_BYTES,CLOUD_REQUEST_MAX_BYTES} from '../src/lib/cloudExportPayload.ts';
import {RequestError,readBoundedBody} from '../src/lib/server/security.ts';
const code=stripTypeScriptTypes(await readFile(new URL('../src/lib/server/cloudExportRequest.ts',import.meta.url),'utf8')).replace(/^import .*;\r?\n/gm,'').replace('const decompress=promisify(gunzip);','').replace('export async function','async function');
const readCloudExportRequest=Function('decompress','CLOUD_PROJECT_MAX_BYTES','CLOUD_REQUEST_MAX_BYTES','RequestError','readBoundedBody',code+'\nreturn readCloudExportRequest;')(promisify(gunzip),CLOUD_PROJECT_MAX_BYTES,CLOUD_REQUEST_MAX_BYTES,RequestError,readBoundedBody);

const request=(body,headers={})=>new Request('https://studio.example/api/exports',{method:'POST',headers:{'Content-Type':'application/json',...headers},body});

test('large saved analysis and multilingual lyrics survive lossless browser/server transport exactly',async()=>{
  const analysis={duration_seconds:600,bands:Object.fromEntries(['kick','mid','snare','hats'].map((name,b)=>[name,{hits:[{time:17.004,strength:.12345678912345678}],...Object.fromEntries(['pulse_envelope','ambient_envelope'].map((kind,k)=>[kind,{fps:60,values:Array.from({length:36000},(_,i)=>Math.sin(i*.01+b+k)*.12345678912345678)}]))}]))};
  const value={id:'00000000-0000-4000-8000-000000000000',snapshot:{analysis,lines:[{text:'ਪੰਜਾਬ हिंदी العربية',timestamp:17.004}],preset:'2k',fps:60,depth:10}};
  const original=JSON.stringify(value),encoded=await encodeCloudExportRequest(value);
  assert.ok(encoded.jsonBytes>1536*1024);assert.equal(encoded.headers['Content-Encoding'],'gzip');assert.ok(encoded.wireBytes<CLOUD_REQUEST_MAX_BYTES);
  assert.equal(gunzipSync(Buffer.from(await encoded.body.arrayBuffer())).toString('utf8'),original);
  assert.deepEqual(await readCloudExportRequest(request(encoded.body,encoded.headers)),value);
});

test('already-open clients can send plain project JSON above the previous 1.5 MiB limit',async()=>{
  const value={snapshot:{analysis:{original:'x'.repeat(2*1024*1024)}}};
  assert.deepEqual(await readCloudExportRequest(request(JSON.stringify(value))),value);
  const small=await encodeCloudExportRequest({hello:'world'});assert.equal(small.headers['Content-Encoding'],undefined);
  assert.deepEqual(await readCloudExportRequest(request(small.body,small.headers)),{hello:'world'});
});

test('browser without compression retains the plain fallback only while it fits the wire limit',async()=>{
  const previous=globalThis.CompressionStream;
  try{globalThis.CompressionStream=undefined;const value={original:'x'.repeat(2*1024*1024)},encoded=await encodeCloudExportRequest(value);
    assert.equal(encoded.headers['Content-Encoding'],undefined);assert.deepEqual(await readCloudExportRequest(request(encoded.body)),value);
    await assert.rejects(encodeCloudExportRequest({large:'x'.repeat(CLOUD_REQUEST_MAX_BYTES)}),/cannot compress/);
  }finally{globalThis.CompressionStream=previous;}
});

test('wire and decompression caps stop oversized metadata and gzip bombs with project-specific errors',async()=>{
  await assert.rejects(readCloudExportRequest(request('x',{'Content-Length':String(CLOUD_REQUEST_MAX_BYTES+1)})),e=>e.status===413&&/saved analysis, not the audio/.test(e.message));
  const bomb=gzipSync(Buffer.alloc(CLOUD_PROJECT_MAX_BYTES+1,120));
  await assert.rejects(readCloudExportRequest(request(bomb,{'Content-Encoding':'gzip'})),e=>e.status===413&&/decompressed project/.test(e.message));
  await assert.rejects(encodeCloudExportRequest({huge:'x'.repeat(CLOUD_PROJECT_MAX_BYTES)}),/32 MiB/);
});

test('corrupt gzip, malformed JSON and unknown encodings never become accepted projects',async()=>{
  for(const [body,headers,status] of [['broken',{'Content-Encoding':'gzip'},400],['{',{},400],['{}',{'Content-Encoding':'br'},415]]){
    await assert.rejects(readCloudExportRequest(request(body,headers)),e=>e.status===status);
  }
});
