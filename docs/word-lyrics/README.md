# Word-by-word lyrics

Choose **Line-by-Line** or **Word-by-Word** highlighting in the lyric settings. Line mode is the default. Word mode needs a file with word timings; lines without them keep line highlighting.

## Supported files

- **Enhanced LRC:** `[00:01.000]<00:01.000>Hello, <00:02.000>world!<00:03.000>`. The first word may use the line's own time: `[00:01.000]Hello, <00:02.000>world!<00:03.000>`. A word ends where the next one starts, at a closing marker, or at the next line. See [example.lrc](example.lrc).
- **TTML/XML:** spans timed with `begin` plus `end` or `dur`, in clock times or offsets. Standard files use times relative to their parent. Files marked `itunes:timing="Word"` use absolute song times. Translations, romanization and background vocals are left out of the main text.

Word timings must be finite, in order and not overlap, and must cover the whole line. Files with broken XML, document type declarations or unsupported time bases show an import error.

If the last word of a line has no end time, the app estimates one from its length, and never past the next line.

Format references: [W3C TTML2](https://www.w3.org/TR/2021/CR-ttml2-20210309/) and the [AMLL lyric specification](https://github.com/amll-dev/amll-ttml-db/blob/main/instructions/ttml-specification-en.md).

## Word effects

In the timeline editor's Inspector, select words to give them a lift or a vertical fill. Shift selects a range, and Ctrl or Command adds single words. Effects are saved with each word and can be undone.

## How it stays in time

Every position is calculated from the song's current time, so pausing, seeking and export all show the same frame. Only the active line and its neighbours are prepared for word painting, which keeps long songs fast.

## Checks

From `apps/frontend`, run `npm test`. For a check in real Chrome on Windows, start a production build on port 3211 (`npx next start -p 3211`), then run `node scripts/verify-word-lyrics.mjs` in a second terminal.
