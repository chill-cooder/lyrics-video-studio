import { NextRequest, NextResponse } from "next/server";
import { errorResponse, isPublicStudio, isSignInPath, requireStudioAccess } from "./lib/server/security";

export function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname;
  // Blob's signed completion webhook cannot send browser Basic credentials.
  // The route itself authenticates token issuance and lets the SDK verify callbacks.
  if (path === "/api/blob-upload") return NextResponse.next();
  // Opens the browser's password box, then returns to the studio.
  if (isSignInPath(path)) return requireStudioAccess(req) ?? NextResponse.redirect(new URL("/", req.url), 303);
  // This only reports whether the visitor is the owner.
  if (path === "/api/access") return NextResponse.next();
  // A public studio opens the editor and its own files. Everything else,
  // including every other API and the developer pages, still needs the owner.
  if (isPublicStudio() && ["GET", "HEAD"].includes(req.method) &&
      (path === "/" || path.startsWith("/fonts/") || path.startsWith("/licenses/"))) return NextResponse.next();
  // Temporary, opt-in local page access for the embedded proof browser.
  // Never apply this exception to processing APIs or non-loopback hosts.
  const localProofPage = process.env.STUDIO_LOCAL_PROOF_NO_LOGIN === "1" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(req.nextUrl.hostname) &&
    ["GET", "HEAD"].includes(req.method) &&
    (path === "/" || path === "/ambient-proof" ||
      path === "/ambient-proof-kicks.json" ||
      path.startsWith("/dev-posters/") || path.startsWith("/dev-beats/"));
  const denied = localProofPage ? null : requireStudioAccess(req);
  if (denied) return denied;
  if (path === '/api/exports' || /^\/api\/exports\/[a-f\d-]{36}(?:\/(?:start|download|diagnostics))?$/.test(path)) return NextResponse.next();
  if (process.env.NODE_ENV === "production" && path.startsWith("/dev/")) {
    return errorResponse(404, "Not found.");
  }
  if (path.startsWith("/api/") && path !== "/api/transcribe" && path !== "/api/local-export") return errorResponse(404, "Not found.");
  return NextResponse.next();
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
