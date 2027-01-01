import {gunzip} from 'node:zlib';
import {promisify} from 'node:util';
import {CLOUD_PROJECT_MAX_BYTES,CLOUD_REQUEST_MAX_BYTES} from '../cloudExportPayload';
import {RequestError,readBoundedBody} from './security';
const decompress=promisify(gunzip);

export async function readCloudExportRequest(req:Request) {
  const encoding=(req.headers.get('content-encoding')||'identity').trim().toLowerCase();
  if(!['identity','gzip'].includes(encoding))throw new RequestError(415,'Export project encoding must be JSON or gzip.');
  let bytes:Buffer;
  try{bytes=await readBoundedBody(req,CLOUD_REQUEST_MAX_BYTES,20000);}
  catch(error){if(error instanceof RequestError&&error.status===413)throw new RequestError(413,'The project request is too large. Reload the studio to use compressed project uploads. This limit applies to settings and saved analysis, not the audio file.');throw error;}
  if(encoding==='gzip'){
    try{bytes=await decompress(bytes,{maxOutputLength:CLOUD_PROJECT_MAX_BYTES});}
    catch(error){if((error as NodeJS.ErrnoException).code==='ERR_BUFFER_TOO_LARGE')throw new RequestError(413,'The decompressed project exceeds the 32 MiB export limit.');throw new RequestError(400,'The compressed export project is damaged. Retry the upload.');}
  }
  try{return JSON.parse(bytes.toString('utf8'));}
  catch{throw new RequestError(400,'The export project is not valid JSON.');}
}
