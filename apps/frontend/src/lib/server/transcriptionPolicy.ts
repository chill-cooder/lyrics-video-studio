export const MAX_TRANSCRIPTION_BYTES = 25 * 1024 * 1024;
export const AUDIO_CONTENT_TYPES = [
  "audio/mpeg", "audio/wav", "audio/x-wav", "audio/wave", "audio/mp4",
  "audio/x-m4a", "audio/mp4a-latm", "audio/ogg", "audio/x-ogg",
];

/** A dedicated, non-overwritable namespace; never accept arbitrary store paths. */
export function isTranscriptionPath(path: unknown): path is string {
  return typeof path === "string" &&
    /^transcription\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/audio\.(mp3|wav|m4a|ogg)$/.test(path);
}

export function configuredBlobHost(): string | null {
  const host = process.env.BLOB_STORE_HOSTNAME;
  if (host && /^[a-z0-9]+\.private\.blob\.vercel-storage\.com$/.test(host)) return host;

  // Vercel env pulls may provide BLOB_STORE_ID without the derived hostname.
  // The read/write token also embeds the same store ID as a fallback.
  const configuredStoreId = process.env.BLOB_STORE_ID;
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  const tokenStoreId = token?.startsWith("vercel_blob_rw_") ? token.split("_")[3] : null;
  const storeIds = [tokenStoreId, configuredStoreId?.replace(/^store_/, "")];
  const storeId = storeIds.find(
    (candidate): candidate is string => !!candidate && /^[a-z0-9]+$/i.test(candidate)
  );
  if (!storeId) return null;
  return `${storeId.toLowerCase()}.private.blob.vercel-storage.com`;
}

export function isAllowedAudioUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 512) return false;
  const host = configuredBlobHost();
  if (!host) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === host &&
      !url.port && !url.username && !url.password && !url.search && !url.hash &&
      // Reject encoded slashes/dot traversal and URL canonicalization tricks.
      value === `https://${host}${url.pathname}` &&
      isTranscriptionPath(url.pathname.slice(1));
  } catch { return false; }
}
