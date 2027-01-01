import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
const source = stripTypeScriptTypes(readFileSync(new URL('../src/lib/introSettings.ts', import.meta.url), 'utf8'));
const { INTRO_DURATIONS, DEFAULT_INTRO_DURATION, normalizeIntroDuration, artworkIntroFrame } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));

test('2, 3 and 4 second choices round-trip and invalid stored values default to 3', () => {
  assert.deepEqual(INTRO_DURATIONS, [2, 3, 4]);
  assert.equal(DEFAULT_INTRO_DURATION, 3);
  for (const duration of INTRO_DURATIONS) {
    assert.equal(normalizeIntroDuration(duration), duration);
    assert.equal(normalizeIntroDuration(String(duration)), duration);
  }
  for (const value of [null, undefined, '', 'invalid', 0, 5, NaN]) assert.equal(normalizeIntroDuration(value), 3);
});

test('all durations sample identical motion at identical relative progress', () => {
  for (const progress of [0, .2, .4, .5, .68, .75, 1]) {
    const reference = artworkIntroFrame(progress * 2, 2, 1280, 720);
    for (const duration of [3, 4]) {
      const actual = artworkIntroFrame(progress * duration, duration, 1280, 720);
      for (const key of Object.keys(reference)) assert.ok(Math.abs(actual[key] - reference[key]) < 1e-9, key);
    }
  }
});

test('the cover comes out of the dark, is sharp and still before the handover, and clears before the lyrics', () => {
  for (const duration of INTRO_DURATIONS) {
    for (const [width, height] of [[1280, 720], [720, 1280]]) {
      const start = artworkIntroFrame(0, duration, width, height);
      assert.equal(start.opacity, 1); assert.ok(start.appear < .5 && start.blur > 0);
      const landed = artworkIntroFrame(.24 * duration, duration, width, height);
      assert.equal(landed.appear, 1); assert.equal(landed.blur, 0);
      assert.ok(Math.abs(artworkIntroFrame(.47 * duration, duration, width, height).scale - 1) < 1e-9, 'same size as the living picture that replaces it');
      assert.ok(start.artWidth <= width && start.artHeight <= height);
      for (const progress of [.68, .75, 1]) {
        const frame = artworkIntroFrame(progress * duration, duration, width, height);
        assert.equal(frame.opacity, 0);
      }
      assert.equal(artworkIntroFrame(-1, duration, width, height).progress, 0);
      assert.equal(artworkIntroFrame(99, duration, width, height).progress, 1);
    }
  }
});


test('export uses project time including ranges starting inside or after the intro', () => {
  for (const duration of INTRO_DURATIONS) {
    const at = t => artworkIntroFrame(t, duration, 1920, 1080);
    const expected = at(duration * .5);
    at(duration * .1); at(duration * .9);
    assert.deepEqual(at(duration * .5), expected, 'Seek order cannot change a ripple frame');
    assert.equal(at(duration + 12).progress, 1, 'Later export ranges cannot restart the intro');
    assert.equal(at(duration + 12).opacity, 0);
  }
});
