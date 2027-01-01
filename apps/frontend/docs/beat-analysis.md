# Beat detection

Beat detection runs entirely in the browser. The song is not uploaded for it, and no server is involved.

1. `audioImport.ts` hashes the file and looks for a saved result in IndexedDB. The same audio is never analyzed twice, even after a rename.
2. `beatAnalyzer.ts` decodes the song to mono at 44.1 kHz and starts a worker.
3. `beatAnalysis.ts` does the maths. It has no browser dependencies, so the tests run it in Node.

## Method

Each song is split into four bands: kick (40–150 Hz), mid (120–2000 Hz), snare (150–4000 Hz) and hats (4–16 kHz).

- **Hits** are sudden rises in a band's mel spectrum that stand out from their surroundings.
- **Kicks** must pass two more checks: enough real low-frequency energy, and a kick band that dominates the sound at that moment. This keeps vocals and bass notes from moving the background. Each kick is then moved to the steepest part of its attack.
- **Envelopes** follow each band's loudness with a fast rise and a slow fall.
- **Tempo** is the strongest repeating period, leaning toward 120 BPM.

## Accuracy and speed

This replaced a Python service built on librosa. On three commercial songs, tempo matched and all 15,890 of the service's hits were found at the same times, with one extra kick.

A two-minute song took about 14 seconds on a desktop PC. Songs can be up to 30 minutes long, because the whole song is unpacked in memory.

## Changing it

The thresholds are tuned, so a small change moves hits in every song. Compare before and after on real music. If the results should differ, also raise the version in the `DATABASE` name in `audioAnalysisCache.ts`, or browsers will keep showing saved results.

To save a song's analysis as JSON for the development pages, run `node scripts/analyze-song.mjs <song> <output.json>`. It needs FFmpeg.
