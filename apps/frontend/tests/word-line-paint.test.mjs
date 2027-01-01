import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const motionSource = stripTypeScriptTypes(readFileSync(new URL('../src/lib/lyricMotion.ts', import.meta.url), 'utf8'));
const { cylinderStyle, lyricOmega, retargetRowSpring, evaluateDisplayedRowSpring } = await import('data:text/javascript;base64,' + Buffer.from(motionSource).toString('base64'));
const display = readFileSync(new URL('../src/components/AscendLyricDisplay.tsx', import.meta.url), 'utf8');
const block = display.slice(display.indexOf('      const positionDistance ='), display.indexOf('      if (process.env.NODE_ENV !== "production") stats.current.rowsUpdated++;'));
// Execute the production style-write block; don't duplicate its projection in a mock renderer.
const apply = new Function('cylinderStyle', 'i', 'activeRef', 'fontSize', 'half', 'reduced', 'recorder', 'g', 'spring', 'drawnY', 'wordMode', 'rowData', 'row', 'write', 'polished', block);
function paint(active, spring, y, { wordMode = true, timed = true, reduced = false, i = 1, polished = false } = {}) {
  const row = { visual: { style: {} }, sharp: { style: {} }, blur: { style: {} } };
  apply(cylinderStyle, i, { current: active }, 32, 290, reduced, { current: null }, { centers: [0, 80, 160] }, spring, y, wordMode,
    [0, 1, 2].map(() => ({ wordTimed: timed })), row, (_row, _key, _value, write) => write(), polished);
  return row;
}

test('active-index retarget cannot flash word-row opacity or remove its existing blur before it moves', () => {
  const old = { from: 0, to: 0, restTo: 0, t0: 0, v0: 0, omega: lyricOmega() };
  const next = retargetRowSpring(old, -80, 1.05, lyricOmega()); next.restTo = -80;
  const before = paint(0, old, 0), after = paint(1, next, 0);
  assert.equal(after.visual.style.opacity, before.visual.style.opacity);
  assert.equal(after.sharp.style.filter, before.sharp.style.filter);
  assert.notEqual(after.sharp.style.filter, 'none');
});

test('Polished depth, opacity and quarter-pixel blur follow position, not the active-index switch', () => {
  const spring = { from: 0, to: -80, restTo: -80, t0: 0, v0: 0, omega: lyricOmega() };
  for (let y = 0; y >= -80; y -= 5) {
    const before = paint(0, spring, y, { polished: true }), after = paint(1, spring, y, { polished: true });
    assert.deepEqual(before, after);
    const blur = after.sharp.style.filter;
    if (blur !== 'none') assert.equal(Number(blur.match(/[\d.]+/)[0]) * 4 % 1, 0);
  }
  const rest = paint(1, spring, -80, { polished: true });
  assert.equal(rest.visual.style.opacity, '1');
  assert.equal(rest.sharp.style.filter, 'none');
  const reduced = paint(0, spring, 0, { polished: true, reduced: true });
  assert.equal(reduced.visual.style.opacity, '1');
  assert.equal(reduced.sharp.style.filter, 'none');
});

test('word blur and dimming follow original displayed spring position continuously at 30/60fps', () => {
  for (const fps of [30, 60]) {
    const spring = retargetRowSpring({ from: 0, to: 0, t0: 0, v0: 0, omega: lyricOmega() }, -80, .05, lyricOmega());
    spring.restTo = -80;
    let previous = 0;
    for (let frame = 0; frame <= fps; frame++) {
      const state = evaluateDisplayedRowSpring(spring, () => frame / fps);
      const row = paint(1, spring, state.y), opacity = Number(row.visual.style.opacity);
      const expected = cylinderStyle((80 + state.y) / 290, false);
      assert.ok(Math.abs(opacity - expected.opacity) < 1e-12);
      assert.ok(opacity >= previous); previous = opacity;
      assert.equal(row.sharp.style.filter, expected.blur === 0 ? 'none' : `blur(${expected.blur * 2}px)`);
      assert.equal(row.blur.style.opacity, '0');
      if (state.settled) { assert.equal(opacity, 1); assert.equal(row.sharp.style.filter, 'none'); }
    }
  }
});

test('line mode and word mode without valid timestamps retain their historical styling', () => {
  const spring = { from: 0, to: 0, t0: 0, v0: 0, omega: lyricOmega() };
  const line = paint(0, spring, 0, { wordMode: false });
  assert.equal(line.visual.style.opacity, '0.515');
  assert.equal(line.sharp.style.opacity, '0.5');
  assert.equal(line.blur.style.opacity, '0.5');
  const fallback = paint(0, spring, 0, { timed: false });
  assert.equal(fallback.visual.style.opacity, '0.52');
  assert.equal(fallback.sharp.style.filter, 'blur(1px)');
  // The highlight follows the scroll, so the row must be centred to be fully lit.
  const current = paint(1, spring, -80, { wordMode: false });
  assert.equal(current.visual.style.opacity, '1');
  assert.equal(current.sharp.style.opacity, '1');
  assert.equal(current.blur.style.opacity, '0');
});
