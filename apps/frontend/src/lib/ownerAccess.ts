/** Shown when a visitor uses a feature that runs on the site owner's accounts. */
export const OWNER_ONLY = "Video export and automatic transcription are only for this site's owner. To use them, run your own free copy.";
export const SOURCE_URL = "https://github.com/chill-cooder/lyrics-video-studio";

/** False only when the server says this visitor is not the owner. */
export async function isOwner(): Promise<boolean> {
  const response = await fetch("/api/access", { cache: "no-store" });
  return !response.ok || (await response.json()).owner !== false;
}
