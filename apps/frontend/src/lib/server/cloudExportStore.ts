import {createClient} from '@supabase/supabase-js';
import {RequestError} from './security';
import {EXPORT_UUID} from '../cloudExportPolicy';
import {CLOUD_PROJECT_MAX_BYTES} from '../cloudExportPayload';

export const EXPORT_BUCKET='lyric-video-exports';
export const EXPORT_TABLE='lyric_video_exports';
export function exportStore() {
  const url=process.env.EXPORT_SUPABASE_URL,key=process.env.EXPORT_SUPABASE_SERVICE_ROLE_KEY;
  if(!url||!key)throw new RequestError(503,'Cloud export storage is not configured on this server.');
  return createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false},global:{fetch:(input,init)=>fetch(input,{...init,cache:'no-store',signal:AbortSignal.timeout(20000)})}});
}
export function exportId(id:string){if(!EXPORT_UUID.test(id))throw new RequestError(400,'Invalid export job.');return id;}
export async function storedJob(id:string) {
  const {data,error}=await exportStore().from(EXPORT_TABLE).select('*').eq('id',exportId(id)).maybeSingle();
  if(error)throw new RequestError(503,'Cannot read the cloud export queue.');
  if(!data)throw new RequestError(404,'Export job not found.');return data;
}
export async function updateJob(row:any,changes:Record<string,unknown>) {
  // Optimistic compare-and-swap prevents an older poll from overwriting a
  // newer terminal/cancellation state in a different server process.
  const {data,error}=await exportStore().from(EXPORT_TABLE).update({...changes,updated_at:new Date().toISOString()}).eq('id',row.id).eq('updated_at',row.updated_at).select('*').maybeSingle();
  if(error)throw new RequestError(503,'Cannot update the cloud export queue.');
  return data||await storedJob(row.id);
}
export async function ensureExportBucket() {
  const store=exportStore();const found=await store.storage.getBucket(EXPORT_BUCKET);
  if(found.data){if(found.data.public)throw new RequestError(503,'Export storage must be private.');return;}
  const made=await store.storage.createBucket(EXPORT_BUCKET,{public:false,fileSizeLimit:50*1024*1024});
  if(made.error&&!/already exists/i.test(made.error.message))throw new RequestError(503,'Cannot prepare private export storage.');
}
export async function uploadTickets(id:string) {
  await ensureExportBucket();const bucket=exportStore().storage.from(EXPORT_BUCKET);const result:any={};
  const files=await bucket.list(exportId(id),{limit:10});
  if(files.error)throw new RequestError(503,'Cannot inspect existing private uploads.');
  for(const slot of ['audio','poster']){
    if(files.data?.some(x=>x.name===slot)){result[slot]={alreadyUploaded:true};continue;}
    const path=`${exportId(id)}/${slot}`,{data,error}=await bucket.createSignedUploadUrl(path,{upsert:false});
    if(error||!data)throw new RequestError(503,'Cannot prepare private asset upload.');
    result[slot]={...data,apiKey:process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,alreadyUploaded:false,maximumBytes:slot==='audio'?50*1024*1024:20*1024*1024};
  }
  return result;
}
export async function assetLinks(id:string,snapshot:any) {
  const bucket=exportStore().storage.from(EXPORT_BUCKET),result:Record<string,string>={};
  const listed=await bucket.list(exportId(id),{limit:10});
  if(listed.error)throw new RequestError(503,'Cannot inspect uploaded assets.');
  for(const slot of ['audio','poster']){
    const item=listed.data?.find(x=>x.name===slot);const size=Number(item?.metadata?.size);
    if(!item||!Number.isFinite(size)||size<=0||size>(slot==='audio'?50:20)*1024*1024)throw new RequestError(400,'Upload the audio and poster before starting.');
    const {data,error}=await bucket.createSignedUrl(`${id}/${slot}`,24*60*60);
    if(error||!data)throw new RequestError(503,'Cannot prepare the private cloud input.');result[slot]=data.signedUrl;
  }
  const projectJSON=JSON.stringify(snapshot);
  if(Buffer.byteLength(projectJSON)>CLOUD_PROJECT_MAX_BYTES)throw new RequestError(413,'The frozen project exceeds the 32 MiB export limit.');
  const project=await bucket.upload(`${id}/project.json`,projectJSON,{contentType:'application/json',upsert:false});
  if(project.error&&!/already exists|duplicate/i.test(project.error.message))throw new RequestError(503,'Cannot save the frozen project snapshot.');
  const signed=await bucket.createSignedUrl(`${id}/project.json`,24*60*60);
  if(signed.error||!signed.data)throw new RequestError(503,'Cannot prepare the frozen project link.');result.project=signed.data.signedUrl;
  return result;
}
/** The Colab helper downloads this and runs it, so it always matches the deployed renderer. */
export async function saveColabCell(id:string,source:string) {
  const {error}=await exportStore().storage.from(EXPORT_BUCKET).upload(`${exportId(id)}/cell.py`,source,{contentType:'text/x-python',upsert:true});
  if(error)throw new RequestError(503,'Cannot save the Colab job.');
}
export async function removeExportAssets(id:string) {
  const {error}=await exportStore().storage.from(EXPORT_BUCKET).remove([`${exportId(id)}/audio`,`${id}/poster`,`${id}/project.json`,`${id}/cell.py`]);
  return error?'Private input cleanup is pending.':null;
}
