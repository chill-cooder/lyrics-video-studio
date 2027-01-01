# Contributing

Thanks for helping. Bug reports, fixes, docs and ideas are all welcome, and your first contribution can be small.

## Set up

You need [Node.js](https://nodejs.org) 24 or newer.

```bash
git clone https://github.com/redbull990145-blip/lyrics-video-studio.git
cd lyrics-video-studio/apps/frontend
npm ci
npm run dev
```

Open <http://localhost:3000>. Editing and preview need no keys or accounts. Sample songs, covers and lyrics are in `docs/composition-verification/fixtures`.

## Find something to do

Start with the issues labelled [good first issue](https://github.com/redbull990145-blip/lyrics-video-studio/labels/good%20first%20issue). Comment on one before you start, so two people don't do the same work. For a large change, open an issue first and describe your plan.

## Make a change

1. Fork the repo and create a branch.
2. Keep each pull request to one change.
3. Run `npm test` and `npm run build` from `apps/frontend`, and `npm test` from `apps/renderer` if you changed the renderer.
4. Open a pull request that says what changed and how you checked it. Add a screenshot or short clip if it changes how something looks.

GitHub runs the tests and the build on every pull request.

## Good to know

- **Previews and exports must match.** Animations are calculated from the song's time, never from timers, so that pausing, seeking and exporting show the same frame.
- **Beat detection is tuned.** Read [how it works](apps/frontend/docs/beat-analysis.md) before changing it, and compare results on real songs.
- **`cloudWorkerSource.json` is generated.** `npm run build` updates it. Include it if it changes.
- **Never commit** keys, or songs, covers and lyrics you don't have the rights to.

Report security problems privately, as described in [SECURITY.md](SECURITY.md).

By contributing, you agree that your work is released under this project's [AGPL-3.0 license](LICENSE).
