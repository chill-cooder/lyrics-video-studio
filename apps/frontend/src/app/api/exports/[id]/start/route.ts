import {startCloudExport} from '../../../../../lib/server/cloudExport';
import {RequestError,errorResponse,requireStudioAccess} from '../../../../../lib/server/security';
import {KaggleError} from '../../../../../lib/server/kaggle';
export const runtime='nodejs';export const maxDuration=120;
export async function POST(req:Request,{params}:{params:Promise<{id:string}>}){
  const denied=requireStudioAccess(req);if(denied)return denied;
  try{return Response.json(await startCloudExport((await params).id),{status:202,headers:{'Cache-Control':'no-store'}});}
  catch(error){return errorResponse(error instanceof RequestError||error instanceof KaggleError?error.status:503,error instanceof RequestError||error instanceof KaggleError?error.message:'Cannot submit cloud export. Recover this job before retrying.');}
}
