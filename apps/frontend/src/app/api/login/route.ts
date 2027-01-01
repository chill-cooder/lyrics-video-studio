import { requireStudioAccess } from "../../../lib/server/security";

/** Opens the browser's password box, then returns to the studio. */
export function GET(req: Request): Response {
  return requireStudioAccess(req) ?? new Response(null, { status: 303, headers: { Location: "/", "Cache-Control": "no-store" } });
}
