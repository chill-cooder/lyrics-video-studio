import {canRenderHere,cancelLocalExport,fromStudio,localJob,startLocalExport} from '../../../lib/server/localExport';
import {errorResponse,RequestError,requireStudioAccess} from '../../../lib/server/security';
export const runtime='nodejs';
const reply=(value:unknown,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'no-store'}});
const refuse=(req:Request)=>requireStudioAccess(req)??(!canRenderHere(req)?errorResponse(404,'Not found.'):!fromStudio(req)?errorResponse(403,'Open the studio on this computer to export.'):null);

export function GET(req:Request) {
  const denied=requireStudioAccess(req);if(denied)return denied;
  return reply(canRenderHere(req)?{available:true,job:localJob()}:{available:false,job:null});
}
export async function POST(req:Request) {
  const denied=refuse(req);if(denied)return denied;
  try{
    const form=await req.formData(),audio=form.get('audio'),poster=form.get('poster'),snapshot=form.get('snapshot');
    if(!(audio instanceof Blob)||!(poster instanceof Blob)||!(snapshot instanceof Blob)||snapshot.size>32*1024*1024)throw new RequestError(400,'The export request is incomplete.');
    return reply({job:await startLocalExport(String(form.get('id')),JSON.parse(await snapshot.text()),audio,poster)},201);
  }catch(error){return errorResponse(error instanceof RequestError?error.status:400,error instanceof RequestError?error.message:'The export could not be prepared on this computer.');}
}
export function DELETE(req:Request) {const denied=refuse(req);return denied??reply(cancelLocalExport());}
