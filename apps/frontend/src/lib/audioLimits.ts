/** Finding the beat unpacks the whole song in the browser's memory: about 1 GB for 30 minutes. */
export const MAX_AUDIO_BYTES = 300 * 1024 * 1024;
export const MAX_AUDIO_SECONDS = 30 * 60;
/** Cloud exports upload the song, and the cloud storage and renderer stop here. */
export const CLOUD_AUDIO_BYTES = 50 * 1024 * 1024;
export const CLOUD_AUDIO_SECONDS = 10 * 60;
export const CLOUD_SONG_LIMIT = "Cloud exports take songs up to 50 MB and 10 minutes. Run the studio on your own computer and choose This computer for longer ones.";
