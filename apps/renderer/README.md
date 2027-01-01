# Renderer

Turns a frozen project into an HEVC MP4 in one of three places: this computer, Google Colab (one T4) or a private Kaggle notebook (two T4s).

## This computer

Needs the latest Chrome and [FFmpeg](https://ffmpeg.org/download.html), and no accounts. Run the studio on your own computer, open it at `localhost`, press **Export video** and choose **This computer**. The [system requirements](../../README.md#system-requirements) list what each quality needs.

`worker/local.mjs` draws the frames in Chrome with the same page as the cloud exports, and sends them to FFmpeg. It uses the first encoder that works: NVIDIA, Intel, AMD, Apple, then the processor, which is much slower. The finished file is checked before it is saved. This option is never offered on a deployed site.

If your graphics driver crashes or restarts during an export, use a cloud option instead.

## Set up cloud export once

1. Create a free [Supabase](https://supabase.com) project. Open its SQL editor and run [`schema.sql`](schema.sql).
2. In `apps/frontend`, copy `.env.example` to `.env.local`. Fill in `EXPORT_SUPABASE_URL`, `EXPORT_SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` from the project's API settings. Keep the service-role key private.
3. Choose where videos are made:
   - **Google Colab** needs Windows with WSL (Ubuntu) and Google's `colab` tool. See [Google Colab](#google-colab) below.
   - **Kaggle** works on any system. Add `KAGGLE_USERNAME` and `KAGGLE_API_TOKEN` to `.env.local`, then pick **Kaggle GPU** when you export. Its free queue can be long.
4. Restart `npm run dev`, then press **Export video**.

## How one cloud export runs

1. The web app freezes the project, uploads its audio, artwork and settings to private storage, and submits one notebook. The notebook carries this renderer inside it (`cloudWorkerSource.json`).
2. `worker/launch.py` downloads the pinned Node and Chrome builds and the inputs, all at the same time.
3. `worker/job.mjs` opens the scene in headless Chrome on GPU 0. `page/engine.js` steps it to each exact frame time, draws the lyrics straight into the canvas, blends every layer, and converts to the encoder's own pixel format on the GPU.
4. Finished frames land in a shared file. `worker/feeder.py` passes them to FFmpeg without copying them, and NVENC encodes on the second GPU when there is one.
5. `worker/verify.mjs` checks size, frame rate, bit depth, every frame time and sampled decoding. The app offers the download only after that passes.

A GPU export never falls back to the CPU. If Kaggle gives the run no working GPU, it stops and says so.

## Google Colab

Just export with **Google Colab** selected. A small helper on your Windows PC does the rest. The studio on localhost starts it by itself. For the deployed site, `colab/background.vbs` keeps it running from Windows sign-in, through a file in the Startup folder; without that, open `Colab helper.cmd`. Only one helper ever runs at a time, and its log is `%TEMP%\lyrics-colab-helper.log`.

The helper starts a free T4 with Google's own command-line tool, shows progress in the app, and saves the MP4 in your Downloads folder. It releases the GPU after each video.

- It needs the `colab` tool inside WSL (Ubuntu), signed in once with `wsl -d Ubuntu -- colab sessions`.
- Google can end a free session at any time. The helper starts the video over once, then stops with a message.
- Closing the helper during a render does not lose it, as long as you open it again before Colab ends the idle session.

## Kaggle

Chosen with **Kaggle GPU**. In December 2026 its free GPU queue often never started, for many users.

## Folders

| Path | What it holds |
|---|---|
| `page/` | Code that runs inside Chrome: the clock, the scene and the frame engine |
| `worker/` | Code that runs on the cloud machine |
| `colab/` | The helper that runs exports on Google Colab |
| `build.mjs` | Bundles the app's own preview components into the export page |
| `pack.mjs` | Packs everything into `apps/frontend/src/lib/server/cloudWorkerSource.json` |
| `schema.sql` | The export queue table |

Bitrates for each size and quality live in `apps/frontend/src/lib/exportVideo.ts`.

## Rebuilding

`npm run build` in `apps/frontend` packs the renderer as part of the normal build, and skips the work when nothing changed. To pack only the renderer after a build, run `node apps/renderer/pack.mjs`.

Kaggle refuses notebooks over 1,000,000 bytes. A test fails before that limit is reached.
