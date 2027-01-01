# Lyrics Video

[![Tests](https://github.com/chill-cooder/lyrics-video-studio/actions/workflows/test.yml/badge.svg)](https://github.com/chill-cooder/lyrics-video-studio/actions/workflows/test.yml)

A web studio that turns a song, its cover art and its lyrics into an animated lyric video. Preview it live in the browser, then export it in up to 4K at 60 fps.

**[Try it in your browser](https://lyrics-drab.vercel.app)**, no account needed. The demo is for editing and previewing. To export videos, run your own copy.

![A 20-second lyric video: the cover moves into place, then the lyrics light up word by word](docs/images/demo.webp)

*This preview has no sound. We removed the song on purpose, for copyright reasons. Videos you make in the studio keep their audio.*

![Another lyric video, in the colors of its own cover](docs/images/preview.jpg)

## What it does

- **Moving background** made from the cover's own colors, which pulses with the kick drum
- **Beat detection in your browser.** The song is analyzed on your device and is not uploaded for it
- **Lyrics** line by line or word by word, from LRC, TTML, SRT, TXT or PDF files, tapped in by hand, or transcribed with Whisper
- **Animated artwork** with depth, particles and an opening sequence
- **Timeline editor** with trimming, image clips and undo
- **Cloud export** to HEVC on a free Google Colab or Kaggle GPU

## Quick start

You need [Node.js](https://nodejs.org) 24 or newer.

```bash
git clone https://github.com/chill-cooder/lyrics-video-studio.git
cd lyrics-video-studio/apps/frontend
npm ci
npm run dev
```

Open <http://localhost:3000>, then add a song, a cover and lyrics. Editing and preview need no accounts or keys, and localhost needs no login.

Songs can be MP3, WAV, M4A or OGG, up to 50 MB and 10 minutes.

## Optional services

Copy `apps/frontend/.env.example` to `apps/frontend/.env.local` and fill in only what you want to use. Every service runs on **your own** account.

| Feature | Needs |
|---|---|
| Automatic transcription | A [Groq](https://console.groq.com) key and a private [Vercel Blob](https://vercel.com/docs/vercel-blob) store |
| Cloud export | A [Supabase](https://supabase.com) project, plus Google Colab or a Kaggle token |
| Running it on the internet | `STUDIO_PASSWORD`, which protects the whole site |

For cloud export, run [`apps/renderer/schema.sql`](apps/renderer/schema.sql) in your Supabase project, then follow the [renderer guide](apps/renderer/README.md). The Colab helper currently needs Windows with WSL.

## Deploying

The app runs on Vercel with `apps/frontend` as the root directory. Set `STUDIO_PASSWORD` and the variables for the services you use. Without a password, a deployed studio refuses every request.

To let anyone try the editor, also set `STUDIO_PUBLIC=1`. Visitors can edit and preview. Transcription and export still ask for the password, because they run on your accounts and save videos to your computer. Choose a private address for your own sign-in with `STUDIO_SIGN_IN_PATH`.

This is a studio for one person: everyone with the password shares the same access. Read the [security notes](docs/security.md) before putting it online.

## Project layout

| Path | What it holds |
|---|---|
| `apps/frontend` | The studio: Next.js, React and TypeScript |
| `apps/renderer` | The export renderer that runs on a cloud GPU |
| `tools/composition-qa` | Scripts that check previews against exports |
| `docs` | Guides and the sample songs used by the tests |

Good places to start reading:

- [How beat detection works](apps/frontend/docs/beat-analysis.md)
- [Word-by-word lyrics](docs/word-lyrics/README.md)
- [Artwork composition](docs/composition-verification/README.md)

## Development

Run these from `apps/frontend`:

```bash
npm test               # all tests
npm run test:security  # login, upload and API checks only
npm run build          # production build, including the export renderer
```

## Contributing

Help is welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains the setup, and [good first issues](https://github.com/chill-cooder/lyrics-video-studio/labels/good%20first%20issue) are a good place to start.

## Reporting a security problem

Please report it privately. See [SECURITY.md](SECURITY.md).

## License

[GNU AGPL v3.0](LICENSE). The word animation and lyric mask are adapted from [AMLL](https://github.com/amll-dev/applemusic-like-lyrics), which uses this license. If you run a modified version as a public website, you must offer its source code to your users.

Bundled fonts keep their own licenses: [Geist](apps/frontend/src/fonts/geist/LICENSE.txt), [Poppins](apps/frontend/public/fonts/poppins/OFL.txt) and [DM Serif Display](apps/frontend/public/fonts/dm-serif-display/OFL.txt).

Use only songs, artwork and lyrics you have the right to use. This project is not affiliated with Apple.
