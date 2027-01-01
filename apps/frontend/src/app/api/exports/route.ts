import {createCloudExport,recentCloudExport} from '../../../lib/server/cloudExport';
import {errorResponse,requireStudioAccess,RequestError,rateLimit} from '../../../lib/server/security';
import {readCloudExportRequest} from '../../../lib/server/cloudExportRequest';
import {KaggleError} from '../../../lib/server/kaggle';
import rendererSource from '../../../lib/server/cloudWorkerSource.json';
export const runtime='nodejs';
export const maxDuration=120;
export async function GET(req:Request) {
  const denied=requireStudioAccess(req);if(denied)return denied;
  try{
    return Response.json({job:await recentCloudExport(),rendererSourceSHA256:rendererSource.sourceSHA256},{headers:{'Cache-Control':'no-store'}});
  }
  catch(error){return errorResponse(error instanceof RequestError||error instanceof KaggleError?error.status:503,error instanceof RequestError||error instanceof KaggleError?error.message:'Cloud export is unavailable.');}
}
export async function POST(req:Request) {
  const denied=requireStudioAccess(req);if(denied)return denied;const limited=rateLimit('cloud-export-create',6);if(limited)return limited;
  try{
    if(!req.headers.get('content-type')?.startsWith('application/json'))throw new RequestError(415,'Expected a JSON project snapshot.');
    const body=await readCloudExportRequest(req);
    let value;try{value=await createCloudExport(body);}catch(error){if(error instanceof RequestError||error instanceof KaggleError)throw error;throw new RequestError(400,(error as Error).message);}
    return Response.json(value,{status:201,headers:{'Cache-Control':'no-store'}});
  }catch(error){return errorResponse(error instanceof RequestError||error instanceof KaggleError?error.status:400,error instanceof RequestError||error instanceof KaggleError?error.message:'Invalid cloud export request.');}
}
