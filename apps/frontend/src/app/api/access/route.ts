import { requireStudioAccess } from "../../../lib/server/security";

/** Tells the editor whether to offer the owner's features. */
export function GET(req: Request): Response {
  return Response.json({ owner: requireStudioAccess(req) === null }, { headers: { "Cache-Control": "no-store" } });
}
