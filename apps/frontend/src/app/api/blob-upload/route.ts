import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { errorResponse, rateLimit, readJsonBody, RequestError, requireStudioAccess } from "../../../lib/server/security";
import { AUDIO_CONTENT_TYPES, isTranscriptionPath, MAX_TRANSCRIPTION_BYTES } from "../../../lib/server/transcriptionPolicy";

export const runtime = "nodejs";

export async function POST(req: Request): Promise<Response> {
  try {
    const body = await readJsonBody(req) as HandleUploadBody;
    // The SDK verifies completion signatures before invoking onUploadCompleted.
    if (body?.type !== "blob.upload-completed") {
      const denied = requireStudioAccess(req);
      if (denied) return denied;
      const limited = rateLimit("blob-upload", 6);
      if (limited) return limited;
    }
    // The Blob SDK derives its upload endpoint from the read/write token.
    // Requiring a separate hostname here incorrectly rejects valid local
    // Vercel env pulls where BLOB_STORE_HOSTNAME is not included.
    if (!process.env.BLOB_READ_WRITE_TOKEN) {
      return errorResponse(503, "Audio storage is not configured.");
    }
    const json = await handleUpload({
      body,
      request: req,
      onBeforeGenerateToken: async (pathname) => {
        if (!isTranscriptionPath(pathname)) throw new Error("Invalid upload path");
        return {
          allowedContentTypes: AUDIO_CONTENT_TYPES,
          maximumSizeInBytes: MAX_TRANSCRIPTION_BYTES,
          validUntil: Date.now() + 10 * 60 * 1000,
          addRandomSuffix: false,
          allowOverwrite: false,
        };
      },
    });
    return Response.json(json, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error instanceof RequestError ? error.status : 400,
      error instanceof RequestError ? error.message : "Upload request rejected.");
  }
}
