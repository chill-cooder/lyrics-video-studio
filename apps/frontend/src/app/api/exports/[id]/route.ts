import {cancelCloudExport,publicJob,refreshCloudExport} from '../../../../lib/server/cloudExport';
import {RequestError,errorResponse,requireStudioAccess} from '../../../../lib/server/security';
import {KaggleError} from '../../../../lib/server/kaggle';
export const runtime='nodejs';export const maxDuration=120;
async function action(req:Request,context:{params:Promise<{id:string}>},cancel=false){
  const denied=requireStudioAccess(req);if(denied)return denied;
  try{const {id}=await context.params;return Response.json(cancel?await cancelCloudExport(id):publicJob(await refreshCloudExport(id)),{headers:{'Cache-Control':'no-store'}});}
  catch(error){return errorResponse(error instanceof RequestError||error instanceof KaggleError?error.status:503,error instanceof RequestError||error instanceof KaggleError?error.message:'Cannot reach the export service. The cloud job may still be running.');}
}
export function GET(req:Request,context:{params:Promise<{id:string}>}){return action(req,context);}
export function DELETE(req:Request,context:{params:Promise<{id:string}>}){return action(req,context,true);}
