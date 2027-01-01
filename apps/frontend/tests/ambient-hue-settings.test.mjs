import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const code = stripTypeScriptTypes(readFileSync(new URL('../src/lib/ambientSettings.ts', import.meta.url), 'utf8'));
const { getAmbientHueShift, DEFAULT_AMBIENT_SETTINGS } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);

test('historical flow and drift retain their independently adjusted hue', () => {
  const settings = { appleHueShift: .24, appleFlowHueShift: -.1, appleFlowAppearance: 0 };
  assert.equal(getAmbientHueShift(settings), .24);
  assert.equal(getAmbientHueShift({ ...settings, appleFlowMode: 'flow', appleFlowAppearance: 0 }), .24);
  assert.equal(getAmbientHueShift({ ...settings, appleFlowMode: 'drift', appleFlowAppearance: 4 }), .24);
});

test('promoted Apple defaults preserve historical drift and original-flow hue', () => {
  assert.equal(DEFAULT_AMBIENT_SETTINGS.appleFlowAppearance, 4);
  assert.equal(DEFAULT_AMBIENT_SETTINGS.appleSmoothness, 1);
  assert.equal(DEFAULT_AMBIENT_SETTINGS.appleVibrance, 1);
  assert.equal(getAmbientHueShift({ ...DEFAULT_AMBIENT_SETTINGS, appleFlowMode: 'flow' }), 0);
  assert.equal(getAmbientHueShift({ ...DEFAULT_AMBIENT_SETTINGS, appleFlowMode: 'drift' }), .18);
  assert.equal(getAmbientHueShift({ ...DEFAULT_AMBIENT_SETTINGS, appleFlowMode: 'flow', appleFlowAppearance: 0 }), .18);
  assert.equal(getAmbientHueShift({ appleHueShift: .24 }), 0);
  assert.equal(getAmbientHueShift({ appleHueShift: .24, appleFlowMode: 'drift' }), .24);
});

test('prepared flow defaults to zero hue and keeps its manual adjustment across A/B switches', () => {
  const base = { appleHueShift: .18, appleFlowAppearance: 4 };
  assert.equal(getAmbientHueShift(base), 0);
  const adjusted = { ...base, appleFlowHueShift: -.12 };
  assert.equal(getAmbientHueShift(adjusted), -.12);
  assert.equal(getAmbientHueShift({ ...adjusted, appleFlowMode: 'drift' }), .18);
  assert.equal(getAmbientHueShift({ ...adjusted, appleFlowAppearance: 0 }), .18);
  assert.equal(getAmbientHueShift({ ...adjusted, appleFlowMode: 'flow' }), -.12);
  assert.equal(getAmbientHueShift({ ...adjusted, appleFlowHueShift: 0 }), 0);
});

test('Current is the default and Cover statistics has an independent zero hue baseline', () => {
  assert.equal(DEFAULT_AMBIENT_SETTINGS.appleColorPipeline, 'current');
  const base = { appleHueShift: .24, appleFlowAppearance: 0 };
  assert.equal(getAmbientHueShift(base), .24);
  assert.equal(getAmbientHueShift({ ...base, appleColorPipeline: 'cover-statistics' }), 0);
  assert.equal(getAmbientHueShift({ ...base, appleColorPipeline: 'cover-statistics', appleFlowHueShift: -.1 }), 0);
  assert.equal(getAmbientHueShift({ ...base, appleColorPipeline: 'cover-statistics', appleFlowMode: 'drift' }), .24);
});
