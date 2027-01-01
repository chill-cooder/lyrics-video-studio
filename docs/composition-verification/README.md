# Artwork composition

Open **Artwork composition** in the studio after importing an audio track, poster and timed lyrics. Final uses 1920 × 1080 at 60 fps. Draft uses 1080p at 30 fps and caps particles at 45. Other existing resolution and depth choices remain available. The “Artwork composition” checkbox restores the original layout for that song. Older frozen exports without a composition field follow the legacy path.

## Configuration and stages

| Stage | Implementation and controls |
| --- | --- |
| 1. Layout | The original intro runs first. The artwork re-forms out of the wave before it ends (`layout.handoff`), then a closed-form spring (`layout.spring`) carries it into the right column. Lyrics fade in once the intro ends. At 1080p the square measures 640 pixels with a 9% right margin, a 24-pixel radius, a dominant-color shadow and a one-pixel inner edge. The lyric column spans 8–50% of frame width. |
| 2. Metadata | The title and artist fields accept overrides. LRC title and artist headers populate these fields on import. Without a supplied title the editor falls back to the song filename. The title and artist use the bundled lyric typeface, Geist, at the user's request. The title can occupy two lines. An empty artist omits the artist line and its divider. |
| 3. Artwork effects | New songs default to the borderless **living** style. The streak, foil and frame below belong to the **card** style. Light streak, foil sheen and slow push-in have independent switches under Effects and timing. The image is center-cropped for square display. All three image effects stay inside the rounded frame. |
| 4. Sections | Standalone or inline chorus markers take priority, then repeated blocks of two or more lines (single repeated lines only when no block repeats), then RMS energy in one-second windows. Open the section rows to edit project-relative times in seconds and select **Save times**. An empty saved list is a valid override. **Use detected times** restores detection. |
| 5. Live elements | Seeded particle sprites use two depth layers. Choruses have a one-second lead, a 2.5-second entry, and a three-second tail. The last chorus has a 1.4× density multiplier. Leaves, petals, snow and rain enter from the top. A large blurred front layer sits before a small sharp back layer. Long empty intervals can receive a ten-second burst centered in the gap, plus its tail. Intro shower and chorus emphasis start off. |
| 6. Presets | **Auto** displays the suggested preset. Selecting a named preset overrides the suggestion. **none** disables particles. Artwork analysis uses 128 × 128 pixels, seeded-independent color clustering, luminance, saturation, a Laplacian estimate and connected bright spots. No model or remote image analysis is required. |

Per-song overrides persist in this browser under the SHA-256 digest of the audio. The export snapshot freezes the active settings, metadata, sections, artwork analysis and song ID. Copying a source file to another browser does not copy its local preferences. Shared numeric defaults and suggestion thresholds live in `apps/frontend/src/lib/composition.ts`. Sprite style tables live in `compositionParticles.ts`.

## Artwork style

**Living** (the default for songs without a saved choice) has no frame. The picture melts into the ambient background and moves in a 15-second loop. **Card** is the framed layout described above, and frozen projects without a style field keep it.

- `artworkDepth.ts` estimates depth once per image with Depth Anything V2 Small (Apache-2.0) in a browser worker. The 27 MB model is downloaded from a pinned Hugging Face revision, checked against its SHA-256 and kept in the browser cache. Artwork pixels are not uploaded for this. If the model cannot run, a simple built-in depth shape is used and the panel offers **Retry**.
- `compositionLiving.ts` draws a depth-displaced mesh, drifting haze, light glow and sparkles. Every value depends only on project time and song ID, so seeking and export repeat the same frame. Sparkles need at least six small isolated highlights in the picture.
- **Motion** scales the movement from still to 150%. Haze, glow and sparkles have their own switches under Effects and timing.
- The export snapshot carries the depth map and highlight positions, about 90 KB. The worker never loads the model, and reports an error if it cannot draw this style.

`node tools/composition-qa/paint-check.mjs <output folder>` checks both styles.

## Render path

1. The parser constructs lyric cues and optional timed words. Project trim maps their audio timestamps into video time. Existing lyric components handle highlighting, scrolling, blur and typography.
2. The editor renders artwork-derived ambient video, the existing visualizer, the composition layers and the lyric DOM. The approved wave intro appears above this scene. The composition samples the audio playhead on the shared preview scheduler. Section edits and presets feed both fullscreen and inline preview.
3. Export freezes the project, uploads media to private storage and submits a versioned worker. The worker prepares the audio FFT and artwork once, steps the scene to each exact output time, blends every layer on the first GPU and encodes on the second. See `apps/renderer/README.md`. It checks the format, every frame time and sampled decoding before download.
4. The source fixture audio is original instrumental music with timed lyric cues. It is made by `tools/composition-qa/fixtures.py`.

## Reproduce the checks

From the repository root, with Node 24, the existing frontend dependencies, Chromium, FFmpeg/FFprobe and Python with Pillow and NumPy:

```powershell
python tools/composition-qa/fixtures.py
node tools/composition-qa/preview.mjs
node --env-file=apps/frontend/.env.local tools/composition-qa/export.mjs palace palace-final --from-preview
python tools/composition-qa/review_export.py palace-final palace
```

Run the frontend production build before the browser check. Private cloud exports use the existing studio credentials. Exports use the GPU; add `--cpu` for the slow CPU path. Replace the cover and run names for additional fixtures. Pass another run name as the last argument to the Python tool to compare all decoded video frames. The QA browser intercepts the first export request solely to save its exact settings. The export harness submits those settings to the real coordinator and downloads the validated MP4.

Results are written to `frames`, `preview` and `runs` in this folder. Git ignores them, apart from one sample project that the tests use.
