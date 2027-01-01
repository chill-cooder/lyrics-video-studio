import { del, list } from "@vercel/blob";

const host = process.env.BLOB_STORE_HOSTNAME;
if (!host || !/^[a-z0-9]+\.private\.blob\.vercel-storage\.com$/.test(host) || !process.env.BLOB_READ_WRITE_TOKEN) {
  throw new Error("Configure the private store hostname and token first.");
}
const shouldDelete = process.argv.includes("--delete");
const cutoff = Date.now() - 24 * 60 * 60 * 1000;
const pathPattern = /^transcription\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/audio\.(mp3|wav|m4a|ogg)$/;
let cursor;
let count = 0;
do {
  const page = await list({ prefix: "transcription/", cursor, limit: 100 });
  for (const blob of page.blobs) {
    if (!pathPattern.test(blob.pathname) || new Date(blob.uploadedAt).getTime() >= cutoff) continue;
    if (blob.url !== `https://${host}/${blob.pathname}`) throw new Error("Store mismatch; cleanup stopped.");
    if (shouldDelete) await del(blob.url);
    count++;
  }
  cursor = page.hasMore ? page.cursor : undefined;
} while (cursor);
console.log(`${shouldDelete ? "Deleted" : "Would delete"} ${count} expired transcription uploads.`);
