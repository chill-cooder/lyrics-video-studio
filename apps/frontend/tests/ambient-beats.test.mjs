import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
const source = readFileSync(new URL('../src/lib/ambientBeatTracks.ts', import.meta.url), 'utf8');
const { buildAmbientBeatTracks, kickBreath, KICK_ATTACK_S, KICK_RELEASE_S, KICK_REFRACTORY_S } = await import('data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(source)).toString('base64'));
const band = (hits = [], values = [0, 1, 0, 1]) => ({ hits, ambient_envelope: { fps: 2, values }, pulse_envelope: { fps: 2, values } });
const analysis = (hits = []) => ({ duration_seconds: 6, bands: { kick: band(hits), snare: band([{ time: 1, strength: 1 }]), hats: band([{ time: 1.5, strength: 1 }]), mid: band() } });
test('non-kick hits and ungated continuous energy produce exactly zero reaction', () => {
  const tracks = buildAmbientBeatTracks(analysis());
  for (let t = 0; t < 6; t += 1 / 60) {
    const s = tracks.sample(t);
    assert.deepEqual(s.kickPulseByOwner, [0, 0, 0, 0]);
    assert.deepEqual(s.kickPhaseByOwner, [0, 0, 0, 0]);
    assert.equal(s.rms, 0); assert.equal(s.hat, 0); assert.equal(s.driftPhase, t);
  }
});
test('50ms attack starts continuously at zero and 400ms release never overshoots', () => {
  assert.equal(KICK_ATTACK_S, .05);
  assert.equal(KICK_RELEASE_S, .4);
  assert.equal(kickBreath(-.000001), 0);
  assert.equal(kickBreath(0), 0);
  assert.ok(kickBreath(.000001) < 1e-8, 'no onset jump');
  assert.equal(kickBreath(.025), .5);
  let prev = 0;
  for (let i = 0; i <= 50; i++) { const v = kickBreath(i / 1000); assert.ok(v >= prev && v <= 1); prev = v; }
  assert.equal(kickBreath(.05), 1);
  assert.ok(kickBreath(.05 - 1e-6) > .999999);
  assert.ok(kickBreath(.05 + 1e-6) > .9999);
  for (let i = 51; i < 2000; i++) { const v = kickBreath(i / 1000); assert.ok(v <= prev && v >= 0); prev = v; }
  assert.equal(kickBreath(.45), 0, 'release ends exactly at rest');
  assert.equal(kickBreath(1), 0, 'no residual reaction from an earlier kick');
});
test('an off-grid real kick has no anticipatory signal in exact samples or its stored track', () => {
  const hitTime = 1.001;
  const tracks = buildAmbientBeatTracks(analysis([{ time: hitTime, strength: 1 }]));
  for (const t of [0, hitTime - .1, hitTime - .01, hitTime - 1e-6, hitTime]) {
    assert.equal(tracks.sample(t).kickPulseByOwner[0], 0);
  }
  for (let i = 0; i / tracks.fps <= hitTime; i++) {
    assert.equal(tracks.kickPulseByOwner[0][i], 0);
  }
  assert.ok(tracks.sample(hitTime + 1e-6).kickPulseByOwner[0] < 1e-8);
  assert.ok(Math.abs(tracks.sample(hitTime + .05).kickPulseByOwner[0] - 1) < 1e-12);
});
test('rapid hits stay bounded and seeks reproduce playback samples', () => {
  const tracks = buildAmbientBeatTracks(analysis(Array.from({ length: 25 }, (_, i) => ({ time: 1 + i * .02, strength: 2 }))));
  const forward = Array.from({ length: 360 }, (_, i) => tracks.sample(i / 60));
  for (let i = 359; i >= 0; i--) { assert.deepEqual(tracks.sample(i / 60), forward[i]); assert.ok(forward[i].kickPulseByOwner[0] <= 1); }
  assert.equal(tracks.sample(.9).kickPulseByOwner[0], 0);
  assert.ok(Math.abs(tracks.sample(1.03).kickPulseByOwner[0] - .648) < 1e-12);
  assert.equal(tracks.sample(5).kickPulseByOwner[0], 0);
});
test('90ms refractory suppresses a duplicate kick and exact-time sampling remains continuous', () => {
  assert.equal(KICK_REFRACTORY_S, .09);
  const single = buildAmbientBeatTracks(analysis([{ time: 1, strength: .8 }]));
  const doubled = buildAmbientBeatTracks(analysis([{ time: 1, strength: .8 }, { time: 1.04, strength: 1 }]));
  for (let t = 1; t < 1.45; t += .005) assert.equal(doubled.sample(t).kickPulseByOwner[0], single.sample(t).kickPulseByOwner[0]);
  const a = single.sample(1.02).kickPulseByOwner[0], b = single.sample(1.03).kickPulseByOwner[0];
  const middle = single.sample(1.025).kickPulseByOwner[0];
  assert.ok(middle > Math.min(a, b) && middle < Math.max(a, b));
  const edge = buildAmbientBeatTracks(analysis([{ time: 1, strength: .8 }, { time: 1.089999, strength: 1 }, { time: 1.09, strength: 1 }]));
  assert.equal(edge.sample(1.089999).kickTime, 1);
  assert.equal(edge.sample(1.09).kickTime, 1.09);
  assert.ok(Math.abs(edge.sample(1.14).kickPulseByOwner[0] - 1) < 1e-12);
});
test('cached song intro has non-kick hits but zero reaction', { skip: !existsSync(new URL('../public/dev-beats/song.json', import.meta.url)) }, () => {
  const fixture = JSON.parse(readFileSync(new URL('../public/dev-beats/song.json', import.meta.url), 'utf8'));
  assert.equal(fixture.bands.kick.hits.filter(h => h.time < 13.5).length, 0);
  assert.ok(fixture.bands.hats.hits.some(h => h.time < 13.5) || fixture.bands.snare.hits.some(h => h.time < 13.5));
  const tracks = buildAmbientBeatTracks(fixture);
  for (let t = 0; t < 13.4; t += 1 / 60) assert.deepEqual(tracks.sample(t).kickPulseByOwner, [0, 0, 0, 0]);
});

for (const [name, expectedKicks] of [['without-kick', 0], ['with-kick', 24]]) {
  const path = new URL(`../public/dev-beats/${name}.json`, import.meta.url);
  test(`supplied ${name} clip: isolated kick response`, { skip: !existsSync(path) }, () => {
    const fixture = JSON.parse(readFileSync(path, 'utf8'));
    assert.equal(fixture.bands.kick.hits.length, expectedKicks);
    assert.ok(fixture.bands.snare.hits.length > 0 && fixture.bands.hats.hits.length > 0);
    const tracks = buildAmbientBeatTracks(fixture);
    let maxBreath = 0;
    for (let t = 0; t < fixture.duration_seconds; t += 1 / 60) {
      const sample = tracks.sample(t);
      assert.equal(sample.hat, 0); assert.equal(sample.rms, 0);
      maxBreath = Math.max(maxBreath, ...sample.kickPulseByOwner);
    }
    if (expectedKicks === 0) assert.equal(maxBreath, 0);
    else assert.ok(maxBreath > .95 && maxBreath <= 1);
  });
}

const colorsSource = readFileSync(new URL('../src/lib/oklab.ts', import.meta.url), 'utf8');
const { darkenOklabToRgb, oklabToRgb, rgbToOklab } = await import('data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(colorsSource)).toString('base64'));
test('dark breathing keeps displayed hue, reduces L, never boosts chroma', () => {
  for (const color of [[.6, .15, .1], [.3, .4, -.4], [.8, -.2, .3], [.02, 0, 0]]) {
    const base = rgbToOklab(...oklabToRgb(...color));
    assert.deepEqual(darkenOklabToRgb(...color, 0), oklabToRgb(...color));
    for (const breath of [.00001, .1, .5, 1]) {
      const dark = rgbToOklab(...darkenOklabToRgb(...color, breath));
      assert.ok(dark.L <= base.L + 1e-6);
      assert.ok(Math.hypot(dark.a, dark.b) <= Math.hypot(base.a, base.b) + 1e-6);
      if (Math.hypot(base.a, base.b) > .01) assert.ok(Math.abs(Math.atan2(dark.b, dark.a) - Math.atan2(base.b, base.a)) < .0001);
    }
  }
});
