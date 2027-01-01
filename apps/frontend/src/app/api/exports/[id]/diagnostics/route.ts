import {publicJob} from '../../../../../lib/server/cloudExport';
import {storedJob} from '../../../../../lib/server/cloudExportStore';
import {RequestError,errorResponse,requireStudioAccess} from '../../../../../lib/server/security';
import source from '../../../../../lib/server/cloudWorkerSource.json';
export const runtime='nodejs';
export async function GET(req:Request,{params}:{params:Promise<{id:string}>}){
  const denied=requireStudioAccess(req);if(denied)return denied;
  try{const row=await storedJob((await params).id);return Response.json({...publicJob(row),run:{slug:row.slug,version:row.version},inputCleanup:row.progress?.inputCleanup,rendererSourceSHA256:row.progress?.rendererSourceSHA256||row.report?.cloudJob?.rendererSourceSHA256||null,configuredRendererSourceSHA256:source.sourceSHA256},{headers:{'Cache-Control':'no-store'}});}
  catch(error){return errorResponse(error instanceof RequestError?error.status:503,error instanceof RequestError?error.message:'Diagnostics unavailable.');}
}
