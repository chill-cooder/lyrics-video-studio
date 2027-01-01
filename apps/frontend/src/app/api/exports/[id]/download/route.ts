import {cloudDownload} from '../../../../../lib/server/cloudExport';
import {RequestError,errorResponse,requireStudioAccess} from '../../../../../lib/server/security';
import {KaggleError} from '../../../../../lib/server/kaggle';
export const runtime='nodejs';export const maxDuration=300;
export async function GET(req:Request,{params}:{params:Promise<{id:string}>}){
  const denied=requireStudioAccess(req);if(denied)return denied;
  try{return await cloudDownload((await params).id,{signal:req.signal,range:req.headers.get('range'),ifRange:req.headers.get('if-range'),direct:new URL(req.url).searchParams.has('direct')});}
  catch(error){return errorResponse(error instanceof RequestError||error instanceof KaggleError?error.status:503,error instanceof RequestError||error instanceof KaggleError?error.message:'Download interrupted. Use Download MP4 to retry.');}
}
