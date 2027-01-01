import { createHash, timingSafeEqual } from "node:crypto";
import { OWNER_ONLY } from "../ownerAccess.ts";

export class RequestError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function errorResponse(status: number, message: string): Response {
  return Response.json({ error: message }, {
    status, headers: { "Cache-Control": "no-store" },
  });
}

function equalSecret(actual: string, expected: string): boolean {
  return timingSafeEqual(
    createHash("sha256").update(actual).digest(),
    createHash("sha256").update(expected).digest(),
  );
}

/** Opt-in: anyone may open the editor, while every API still needs the owner. */
export const isPublicStudio = () => process.env.STUDIO_PUBLIC === "1";

/** The owner's own sign-in address on a public studio. It must sit under /api/,
 * because browsers send a saved login only to that folder. Hiding it is a
 * convenience; the password is what protects the studio. */
export function isSignInPath(path: string): boolean {
  const secret = process.env.STUDIO_SIGN_IN_PATH;
  return !!secret && /^\/api\/[a-z0-9-]{8,64}$/.test(secret) && path === secret;
}

/** Shared operator login for this personal studio. No development bypass. */
export function requireStudioAccess(req: Request): Response | null {
  // The embedded development browser cannot complete HTTP Basic challenges.
  // Keep local development usable while limiting the exception to loopback;
  // production always requires the configured operator password.
  const requestUrl = new URL(req.url);
  if (
    process.env.NODE_ENV === "development" &&
    ["localhost", "127.0.0.1", "[::1]", "::1"].includes(requestUrl.hostname)
  ) {
    return null;
  }
  const password = process.env.STUDIO_PASSWORD;
  const user = process.env.STUDIO_USER || "studio";
  if (!password || password.length < 7) {
    return errorResponse(503, "Studio access is not configured.");
  }
  const header = req.headers.get("authorization") || "";
  const match = /^Basic ([A-Za-z0-9+/]+={0,2})$/i.exec(header);
  const credentials = match && header.length <= 4096
    ? Buffer.from(match[1], "base64").toString("utf8") : "";
  if (!equalSecret(credentials, `${user}:${password}`)) {
    // On a public studio only the sign-in address may open the browser's password
    // box. Visitors who press a locked button get a message instead.
    const quiet = isPublicStudio() && !isSignInPath(requestUrl.pathname);
    const response = errorResponse(401, quiet ? OWNER_ONLY : "Studio sign-in required.");
    if (!quiet) response.headers.set("WWW-Authenticate", 'Basic realm="Lyrics Video", charset="UTF-8"');
    return response;
  }
  // Basic credentials are ambient browser credentials, so protect writes
  // against cross-origin form submissions as well as fetch requests.
  if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    const origin = req.headers.get("origin");
    if (req.headers.get("sec-fetch-site") === "cross-site" ||
        (origin !== null && origin !== new URL(req.url).origin)) {
      return errorResponse(403, "Cross-origin requests are not allowed.");
    }
  }
  return null;
}

// Fixed set of operation names, not attacker-controlled IPs. These are
// per-process burst guards; deployment-wide quotas belong at the gateway.
const windows = new Map<string, { start: number; count: number }>();
export function rateLimit(operation: string, limit: number, now = Date.now()): Response | null {
  let window = windows.get(operation);
  if (!window || now - window.start >= 60_000) {
    window = { start: now, count: 0 };
    windows.set(operation, window);
  }
  if (++window.count <= limit) return null;
  const response = errorResponse(429, "Too many requests. Please wait a minute.");
  response.headers.set("Retry-After", String(Math.ceil((window.start + 60_000 - now) / 1000)));
  return response;
}

/** Bound actual streamed bytes, including requests without Content-Length. */
export async function readBoundedBody(
  input: Request | Response, limit: number, timeoutMs = 10_000,
): Promise<Buffer> {
  const declared = Number(input.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) {
    void input.body?.cancel().catch(() => {});
    throw new RequestError(413, "Request or audio file is too large.");
  }
  const reader = input.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new RequestError(408, "Request timed out."));
      void reader.cancel().catch(() => {});
    }, timeoutMs);
  });
  try {
    while (true) {
      const { done, value } = await Promise.race([reader.read(), timeout]);
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new RequestError(413, "Request or audio file is too large.");
      chunks.push(value);
    }
    return Buffer.concat(chunks, size);
  } finally {
    clearTimeout(timer!);
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function readJsonBody(req: Request): Promise<unknown> {
  if (!req.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    throw new RequestError(415, "Expected JSON.");
  }
  const data = await readBoundedBody(req, 16 * 1024);
  try { return JSON.parse(data.toString("utf8")); }
  catch { throw new RequestError(400, "Invalid JSON request."); }
}
