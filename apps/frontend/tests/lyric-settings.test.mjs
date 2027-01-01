import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
const source = stripTypeScriptTypes(readFileSync(new URL('../src/lib/lyricSettings.ts', import.meta.url), 'utf8'));
const { readLyricHighlightMode, LYRIC_HIGHLIGHT_MODE_STORAGE_KEY, LYRIC_WIPE_MODE_STORAGE_KEY, normalizeLyricWipeMode, DEFAULT_LYRIC_SETTINGS } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));

test('highlight preference round-trips without needing newer sustain or sync settings', () => {
  const saved = new Map();
  const storage = { getItem: key => saved.get(key) ?? null };
  assert.equal(readLyricHighlightMode(storage), undefined);
  for (const mode of ['word', 'line']) {
    saved.set(LYRIC_HIGHLIGHT_MODE_STORAGE_KEY, mode);
    assert.equal(readLyricHighlightMode(storage), mode);
  }
  saved.set(LYRIC_HIGHLIGHT_MODE_STORAGE_KEY, 'invalid');
  assert.equal(readLyricHighlightMode(storage), undefined);
  assert.equal(DEFAULT_LYRIC_SETTINGS.highlightMode, 'line');
});

test('missing timing uses AMLL authored intervals while explicit Fast remains available', () => {
  for (const value of [undefined, null, '', 'invalid']) assert.equal(normalizeLyricWipeMode(value), 'exact');
  assert.equal(normalizeLyricWipeMode('exact'), 'exact');
  assert.equal(DEFAULT_LYRIC_SETTINGS.wipeMode, 'exact');
  assert.equal(normalizeLyricWipeMode('fast'), 'fast');
  const saved = new Map([[LYRIC_WIPE_MODE_STORAGE_KEY, 'exact']]);
  assert.equal(normalizeLyricWipeMode(saved.get(LYRIC_WIPE_MODE_STORAGE_KEY)), 'exact');
});
