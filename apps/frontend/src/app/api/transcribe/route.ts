import { del } from "@vercel/blob";
import { errorResponse, rateLimit, readBoundedBody, readJsonBody, RequestError, requireStudioAccess } from "../../../lib/server/security";
import { configuredBlobHost, isAllowedAudioUrl, MAX_TRANSCRIPTION_BYTES } from "../../../lib/server/transcriptionPolicy";

export const runtime = "nodejs";
export const maxDuration = 60;

async function deleteBlob(audioUrl: string): Promise<void> {
  try { await del(audioUrl, { abortSignal: AbortSignal.timeout(5000) }); }
  catch { console.warn("[transcribe] temporary blob cleanup failed"); }
}

async function handle(req: Request, cleanupOnly: boolean): Promise<Response> {
  const denied = requireStudioAccess(req);
  if (denied) return denied;
  const limited = rateLimit(cleanupOnly ? "blob-cleanup" : "transcribe", cleanupOnly ? 12 : 6);
  if (limited) return limited;
  let audioUrl: string | undefined;
  try {
    if (!configuredBlobHost() || !process.env.BLOB_READ_WRITE_TOKEN) {
      throw new RequestError(503, "Audio storage is not configured.");
    }
    const body = await readJsonBody(req);
    const value = (body as { audioUrl?: unknown } | null)?.audioUrl;
    if (!isAllowedAudioUrl(value)) throw new RequestError(400, "Invalid audio URL.");
    audioUrl = value;
    if (cleanupOnly) return new Response(null, { status: 204 });
    const apiKey = process.env.GROQ_API_KEY;
    if (!apiKey) throw new RequestError(503, "Transcription is not configured on the server.");

    const audio = await fetch(audioUrl, {
      headers: { Authorization: `Bearer ${process.env.BLOB_READ_WRITE_TOKEN}` },
      redirect: "error", signal: AbortSignal.timeout(10000), cache: "no-store",
    });
    if (!audio.ok) {
      await audio.body?.cancel();
      throw new RequestError(502, "Could not fetch the uploaded audio.");
    }
    const bytes = await readBoundedBody(audio, MAX_TRANSCRIPTION_BYTES, 10000);
    if (!bytes.length) throw new RequestError(400, "No audio file provided.");
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(bytes)]), new URL(audioUrl).pathname.split("/").pop()!);
    form.append("model", "whisper-large-v3-turbo");
    form.append("response_format", "verbose_json");
    form.append("timestamp_granularities[]", "segment");
    const upstream = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
      method: "POST", headers: { Authorization: `Bearer ${apiKey}` }, body: form,
      redirect: "error", signal: AbortSignal.timeout(30000),
    });
    if (!upstream.ok) {
      await upstream.body?.cancel();
      throw new RequestError(502, "Transcription service rejected the audio. Please try again.");
    }
    const data = JSON.parse((await readBoundedBody(upstream, 2 * 1024 * 1024, 5000)).toString("utf8"));
    const segments = Array.isArray(data?.segments) ? data.segments.filter((s: { start?: unknown; end?: unknown; text?: unknown }) =>
      typeof s?.start === "number" && Number.isFinite(s.start) && s.start >= 0 &&
      typeof s.end === "number" && Number.isFinite(s.end) && s.end >= s.start &&
      typeof s.text === "string" && s.text.trim().length > 0
    ).map((s: { text: string; start: number; end: number }) => ({ text: s.text, start: s.start, end: s.end })) : [];
    return Response.json({ segments }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error instanceof RequestError ? error.status : 502,
      error instanceof RequestError ? error.message : "Transcription failed. Please try again.");
  } finally {
    // Only authenticated, validated URLs reach deletion, including fetch failures.
    if (audioUrl) await deleteBlob(audioUrl);
  }
}

export function POST(req: Request): Promise<Response> { return handle(req, false); }
export function DELETE(req: Request): Promise<Response> { return handle(req, true); }
