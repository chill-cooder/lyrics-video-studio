import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

// Use the production pure functions without a second TS build or test dependency.
const source = ['wordTiming', 'ttml', 'lyrics'].map(name => stripTypeScriptTypes(
  readFileSync(new URL(`../src/lib/${name}.ts`, import.meta.url), 'utf8')
).replace(/^import .*;\r?\n/gm, '')).join('\n');
const { holdLastWord, parseLRC, parseSRT, loadLyricsFile, fixWordEnds, detectFormat, hasValidWordTiming, hasWordTiming, shiftLyricTime, wordProgress, parseTTMLTime, bindWordFill, wordWipeDurationMs, wordFillPosition, hasVerticalFill, selectedWordIndices, liftHeightEm, wordVerticalFillPosition, wordLift } =
  await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));

test('saved lyrics JSON round-trips independent Sparkle and existing per-word effects', () => {
  const lines = parseLRC('[00:01]<00:01>Stars <00:02>held <00:03>plain<00:04>');
  lines[0].words[0].effects = { sparkle: true, verticalFill: false, lift: false, liftHeightEm: .06 };
  lines[0].words[1].effects = { sparkle: false, verticalFill: true };
  const restored = loadLyricsFile('synced-lyrics.JSON', JSON.stringify(lines));
  assert.deepEqual(restored, lines);
  assert.notEqual(restored, lines);
  assert.equal(hasValidWordTiming(restored[0]), true);
  const shifted = shiftLyricTime(restored[0], 10);
  assert.deepEqual(shifted.words.map(word => word.effects), lines[0].words.map(word => word.effects));
  assert.equal(lines[0].words[0].start, 1);
  assert.deepEqual(loadLyricsFile('empty.json', '[]'), []);
});

test('invalid saved lyrics JSON produces an import error rather than broken effect values', () => {
  const valid = [{ id: 'x', text: 'Stars', timestamp: 1, words: [{ text: 'Stars', start: 1, end: 2 }] }];
  for (const value of [{}, [{ ...valid[0], timestamp: '1' }], [valid[0], valid[0]],
    [{ ...valid[0], words: [{ ...valid[0].words[0], effects: { sparkle: 'true' } }] }],
    [{ ...valid[0], words: [{ ...valid[0].words[0], effects: { liftHeightEm: '6' } }] }]]) {
    assert.throws(() => loadLyricsFile('saved.json', JSON.stringify(value)), /Invalid lyrics JSON/);
  }
  assert.throws(() => loadLyricsFile('saved.json', '{'));
});

test('ordinary LRC keeps metadata, repeated timestamps, fractions, null lines and punctuation behavior', () => {
  const lines = parseLRC('[ar:Artist]\n[00:01.25][00:05:500]Hello,  world!\nPlain line\n[00:60]invalid seconds');
  assert.deepEqual(lines.map(({ text, timestamp }) => ({ text, timestamp })), [
    { text: 'Hello,  world!', timestamp: 1.25 }, { text: 'Hello,  world!', timestamp: 5.5 },
    { text: 'Plain line', timestamp: null }, { text: 'invalid seconds', timestamp: null },
  ]);
  assert.equal(hasWordTiming(lines), false);
  assert.equal(parseSRT('1\n00:00:01,000 --> 00:00:03,000\nHello world')[0].timestamp, 1);
});

test('enhanced LRC keeps authored intervals, punctuation and exact internal spacing', () => {
  const [line] = parseLRC('[00:01.00]<00:01.00>Hello,  <00:02.50>world!<00:04.00>');
  assert.equal(line.text, 'Hello,  world!');
  assert.deepEqual(line.words, [{ text: 'Hello,  ', start: 1, end: 2.5 }, { text: 'world!', start: 2.5, end: 4 }]);
  assert.equal(hasValidWordTiming(line), true);
});

test('enhanced LRC preserves exact millisecond starts and ends through the renderer', async () => {
  const [line] = parseLRC('[00:10.123]<00:10.123>First <00:10.167>next<00:10.189>');
  const bridge = readFileSync(new URL('../src/components/WordSyncedText.tsx', import.meta.url), 'utf8');
  const code = stripTypeScriptTypes(bridge.slice(bridge.indexOf('export function prepareWordData'), bridge.indexOf('/** Prepared rows')));
  const { prepareWordData } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
  const words = prepareWordData(line.words);
  assert.deepEqual(words.map(w => [w.start, w.end]), [[10.123, 10.167], [10.167, 10.189]]);
  assert.ok(hasValidWordTiming(line), 'short authored intervals must not discard fast lyrics');
  assert.deepEqual(words.map(w => [w.start, w.end]), line.words.map(w => [w.start, w.end]));
});

test('an unbounded final word never borrows the next lyric start for its wipe', () => {
  const lines = parseLRC('[00:01]<00:01>One <00:02>two\n[00:04]<00:04>Last <00:05>word');
  assert.equal(lines[0].words.at(-1).start, 2);
  assert.ok(Math.abs(lines[0].words.at(-1).end - 2.48) < 1e-12);
  assert.equal(lines[0].words.at(-1).endInferred, true);
  assert.equal(lines[1].words.at(-1).endInferred, true);
  assert.equal(hasWordTiming(lines), true);
  const explicit = parseLRC('[00:01]<00:01>One <00:02>two<00:02.375>\n[00:40]Next');
  assert.equal(explicit[0].words.at(-1).end, 2.375);
  const distantBoundary = parseLRC('[00:01]<00:01>One <00:02>two\n[00:04]Next\n[00:10]');
  assert.ok(Math.abs(distantBoundary[0].words.at(-1).end - 2.48) < 1e-12);
});

test('closing last-word tags win exactly; absent tags use only a gap-bounded estimate', () => {
  const prefix = '[00:10.00]<00:10.00>The <00:10.40>Is <00:10.80>my';
  assert.equal(parseLRC(prefix + ' <00:11.20>')[0].words.at(-1).end, 11.2);
  assert.equal(parseLRC(prefix + ' <00:11.20>\n[00:10.900]Next')[0].words.at(-1).end, 11.2, 'closing tag wins even over the next line start');
  assert.equal(parseLRC(prefix)[0].words.at(-1).end, 11.22);
  assert.equal(parseLRC(prefix + '\n[00:10.850]Next')[0].words.at(-1).end, 10.85);
  for (const closing of ['10.850', '10.85', '10.810', '10.801']) {
    const [line] = parseLRC(prefix + `<00:${closing}>\n[00:20]Next`);
    const word = line.words.at(-1), expected = Number(closing);
    assert.equal(line.words.length, 3, 'closing tags do not create empty words');
    assert.equal(word.start, 10.8);
    assert.equal(word.end, expected);
    assert.equal(word.endInferred, undefined);
    const [saved] = loadLyricsFile('saved.json', JSON.stringify([line]));
    assert.equal(saved.words.at(-1).end, expected, 'saved JSON keeps short authored ends');
    for (const mode of ['fast', 'exact']) for (const emphasize of [true, false]) {
      const duration = wordWipeDurationMs(word, emphasize, mode);
      assert.ok(Math.abs(duration - (expected - 10.8) * 1000 * (emphasize || mode === 'exact' ? 1 : .9)) < 1e-9);
    }
  }
  assert.equal(hasWordTiming(parseLRC(prefix + '<00:10.700>')), false, 'invalid closing tags are rejected rather than estimated over');
  assert.equal(parseLRC('[00:01]One <00:02.200>two\n[00:02.100]Next')[0].words, undefined, 'a start after the next line cannot acquire a fabricated positive duration');
});

test('an out-of-order empty row cannot close a later line before its last word starts', () => {
  const lines = parseLRC('[00:01]One <00:02>word\n[00:03]\n[00:02.500]A <00:03.200>new');
  assert.equal(lines.filter(hasValidWordTiming).length, 2);
  assert.equal(lines[0].words.at(-1).end, 2.5);
  assert.equal(lines[1].words.at(-1).end, 3.68);
  assert.equal(lines[1].words.at(-1).endInferred, true);
});

test('real start-only enhanced LRC keeps every word instead of dropping the entire line', () => {
  const lines = parseLRC('[00:02.01]<00:02.01>Hey\r\n[00:04.20]<00:04.20>Morning <00:04.71>radio <00:05.74>song\r\n[00:06.37]<00:06.37>Now');
  assert.equal(lines.filter(hasValidWordTiming).length, 3);
  assert.deepEqual(lines[1].words.slice(0, 2), [
    { text: 'Morning ', start: 4.2, end: 4.71 },
    { text: 'radio ', start: 4.71, end: 5.74 },
  ]);
  const last = lines[1].words.at(-1);
  assert.equal(last.text, 'song');
  assert.equal(last.start, 5.74);
  assert.ok(Math.abs(last.end - 6.28) < 1e-12);
  assert.equal(last.endInferred, true);
});

test('estimated final ends are bounded by the next line, capped at 1.2s and count Unicode characters', () => {
  for (const [text, next, expected] of [['baby', 10, 2.54], ['baby', 2.3, 2.3],
    ['baby', 2.05, 2.05], ['a'.repeat(40), undefined, 3.2], ['😀😀', undefined, 2.42]]) {
    const [word] = fixWordEnds([{ text, start: 2 }], next);
    assert.ok(Math.abs(word.end - expected) < 1e-10);
  }
  const words = fixWordEnds([{ text: 'One ', start: 1 }, { text: 'two', start: 2, end: 2.375 }], 9);
  assert.deepEqual(words.map(word => word.end), [2, 2.375]);
  assert.deepEqual(fixWordEnds(words, 9), words, 'normalization is idempotent');
});

test('saved editor imports repair old instant or missing final ends and retain per-word effects', () => {
  for (const end of [undefined, 2, 2.001]) {
    const line = { id: 'saved', timestamp: 1, text: 'One baby', words: [
      { text: 'One ', start: 1, end: 2 },
      { text: 'baby', start: 2, end, endInferred: true, effects: { lift: false, sparkle: true } },
    ] };
    const [restored] = loadLyricsFile('saved.json', JSON.stringify([line, { id: 'next', timestamp: 2.4, text: 'Next' }]));
    assert.equal(restored.words.at(-1).end, 2.4);
    assert.deepEqual(restored.words.at(-1).effects, line.words.at(-1).effects);
    assert.ok(hasValidWordTiming(restored));
  }
});

test('Fast shortens ordinary wipes while Exact and sustained words retain their duration', () => {
  const word = { text: ' Go ', start: 2, end: 5 };
  assert.equal(wordWipeDurationMs(word, false, 'fast'), 252);
  assert.equal(wordWipeDurationMs(word, false, 'exact'), 3000);
  assert.equal(wordWipeDurationMs(word, true, 'fast'), 3000);
  assert.equal(wordWipeDurationMs(word, true, 'exact'), 3000);
  assert.equal(wordWipeDurationMs({ ...word, text: 'a' }, false, 'fast'), 225);
  assert.equal(wordWipeDurationMs({ ...word, text: '😀😀' }, false, 'fast'), 252);
  assert.ok(Math.abs(wordWipeDurationMs({ ...word, end: 2.1 }, false, 'fast') - 90) < 1e-10);
  assert.equal(word.end, 5, 'wipe mode never changes the stored end-time fix');
});

test('export freezes exactly the repaired preview word data, including effects and trim projection', async () => {
  const code = stripTypeScriptTypes(readFileSync(new URL('../src/lib/cloudExportPolicy.ts', import.meta.url), 'utf8'));
  const { cloudSnapshot } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
  const lines = parseLRC('[00:02]One <00:03>baby\n[00:05]With <00:06>closing<00:06.850>')
    .map(line => shiftLyricTime(line, -1));
  lines[0].words[1].effects = { lift: true, verticalFill: true, sparkle: true, liftHeightEm: .09 };
  const effects = lines[0].words[1].effects;
  const repaired = fixWordEnds([{ ...lines[0].words[1], end: lines[0].words[1].start + .001 }]);
  assert.deepEqual(repaired[0].effects, effects, 'end repair must retain every effect');
  const bridge = readFileSync(new URL('../src/components/WordSyncedText.tsx', import.meta.url), 'utf8');
  const bridgeCode = stripTypeScriptTypes(bridge.slice(bridge.indexOf('export function prepareWordData'), bridge.indexOf('/** Prepared rows')));
  const { prepareWordData } = await import('data:text/javascript;base64,' + Buffer.from(bridgeCode).toString('base64'));
  assert.deepEqual(prepareWordData(repaired)[0].effects, { lift: true, verticalFill: true, sparkle: true, liftHeight: 9 });
  const held = { text: 'oh', start: 0, end: 1.6, sustained: true };
  assert.equal(prepareWordData([held])[0].effects.verticalFill, true);
  assert.equal(prepareWordData([{ ...held, effects: { verticalFill: false } }])[0].effects.verticalFill, false);
  const snapshot = cloudSnapshot({ version: 1, preset: '1080p', fps: 30, depth: 8, quality: 'high',
    duration: 10, seconds: 5, start: 0, trimStart: 1, audioDuration: 11, orientation: 'landscape',
    ambientSettings: { renderer: 'apple' }, imageClips: [], posterColors: ['#123456'],
    analysis: { duration_seconds: 11, bands: { kick: { hits: [] } } }, lines });
  assert.deepEqual(snapshot.lines, lines);
  assert.equal(snapshot.lines[0].words[1].end, 2.54);
  assert.equal(snapshot.lines[1].words[1].end, 5.85);
});

test('enhanced LRC format variants preserve starts, boundaries and authored spacing', () => {
  const cases = [
    ['[00:01.25]<00:01.25>One <00:02.50>two', [1.25, 2.5], 'One two'],
    ['[00:01.123]<00:01.123>One<00:02.456>two<00:02.789>', [1.123, 2.456], 'Onetwo'],
    ['[00:01]<00:01>One <00:02>two<00:03>', [1, 2], 'One two'],
    ['\ufeff[00:01.25]One <00:02.50>two\r\n[00:04.00]', [1.25, 2.5], 'One two'],
    ['[00:01.25]One [00:02.50]two<00:03.25>', [1.25, 2.5], 'One two'],
    ['[00:01.25]<00:01.25>One[00:02.50]two<00:03.25>', [1.25, 2.5], 'Onetwo'],
  ];
  for (const [text, starts, plain] of cases) {
    const [line] = parseLRC(text);
    assert.ok(hasValidWordTiming(line), text);
    assert.equal(line.text, plain);
    assert.deepEqual(line.words.map(word => word.start), starts);
    assert.equal(line.words.map(word => word.text).join(''), plain);
  }
  assert.equal(hasWordTiming(parseLRC('[00:01]<00:01>One<00:99>')), false);
});

test('repeated line markers shift all authored word intervals without changing durations', () => {
  const lines = parseLRC('[00:01][00:11]<00:01>Hello <00:02>there<00:03>');
  assert.deepEqual(lines[1].words, [{ text: 'Hello ', start: 11, end: 12 }, { text: 'there', start: 12, end: 13 }]);
});

test('line timestamp can also be the first word timestamp in enhanced LRC', () => {
  const [line] = parseLRC('[00:08.00]Follow,  <00:08.42>the <00:08.79>music!\n[00:09.58]');
  assert.deepEqual(line.words, [
    { text: 'Follow,  ', start: 8, end: 8.42 },
    { text: 'the ', start: 8.42, end: 8.79 },
    { text: 'music!', start: 8.79, end: 9.58 },
  ]);
});

test('timestamp-only rows bound the final word without adding empty visible lines', () => {
  const lines = parseLRC('[00:01]<00:01>First <00:02>line\n[00:03]\n[00:05]Second <00:06>line\n[00:07]');
  assert.equal(lines.length, 2);
  assert.equal(lines[0].words?.at(-1).end, 3);
  assert.equal(lines[1].words?.at(-1).end, 7);
});

test('repeated implicit-first-word sequences shift together', () => {
  const lines = parseLRC('[00:01][00:11]Hello <00:02>there<00:03>');
  assert.deepEqual(lines[1].words, [{ text: 'Hello ', start: 11, end: 12 }, { text: 'there', start: 12, end: 13 }]);
});

test('an implicit first marker cannot assign timing to an entire unmarked phrase', () => {
  assert.equal(hasWordTiming(parseLRC('[00:01]A whole phrase <00:02>here<00:03>')), false);
  assert.equal(hasWordTiming(parseLRC('[00:01]Hello <00:00.50>world<00:03>')), false);
});

test('exact supplied file enables word highlighting', { skip: !process.env.WORD_LYRIC_FIXTURE }, t => {
  const lines = parseLRC(readFileSync(process.env.WORD_LYRIC_FIXTURE, 'utf8'));
  const timed = lines.filter(hasValidWordTiming);
  t.diagnostic(JSON.stringify({ lines: lines.length, wordTimedLines: timed.length,
    wordSegments: timed.reduce((sum, line) => sum + line.words.length, 0) }));
  t.diagnostic(JSON.stringify({ fallbackLines: lines.flatMap((line, index) => hasValidWordTiming(line) ? [] : [{ line: index + 1, timestamp: line.timestamp }]) }));
  assert.ok(hasWordTiming(lines));
  assert.equal(lines[0].words[0].start, 8);
  assert.equal(lines[0].words[0].end, 8.42);
  assert.equal(lines.at(-1).words.at(-1).end, 223.56);
});

test('invalid, incomplete, phrase-only and out-of-order timing never fabricates word timestamps', () => {
  for (const text of [
    '[00:01]Hello there <00:02>world<00:03>',
    '[00:01]<00:02>Hello <00:01>world<00:03>',
    '[00:01]<00:01>Hello <00:01>world<00:03>',
    '[00:01]<00:99>Hello <00:02>world<00:03>',
    '[00:01]<00:01>Hello world<00:03>',
  ]) assert.equal(hasWordTiming(parseLRC(text)), false, text);
  const [line] = parseLRC('[00:01]<00:01>Hello <00:02>world<00:03>');
  assert.equal(hasValidWordTiming({ ...line, text: 'Edited words' }), false);
  assert.equal(hasValidWordTiming({ ...line, timestamp: null }), false);
  assert.equal(hasValidWordTiming({ ...line, words: [{ text: line.text, start: NaN, end: 2 }] }), false);
});

test('progress is exact and stateless across pause, seek, resume and long timelines at 30/60 fps', () => {
  const word = { start: 3600.25, end: 3601.75 };
  assert.equal(wordProgress(word, 0), 0);
  assert.equal(wordProgress(word, word.start), 0);
  assert.equal(wordProgress(word, 3601), .5);
  assert.equal(wordProgress(word, word.end), 1);
  assert.equal(wordProgress(word, 5000), 1);
  assert.equal(wordProgress(word, 3601), .5);
  assert.equal(wordProgress(word, 3601), .5);
  for (const fps of [30, 60]) {
    for (let frame = 0; frame <= fps; frame++) {
      const time = word.start + (word.end - word.start) * frame / fps;
      assert.ok(Math.abs(wordProgress(word, time) - frame / fps) < 1e-10);
    }
  }
});

function clockHarness(time) {
  const listeners = new Set();
  return {
    get: () => time,
    on: (_event, listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    set: value => { time = value; for (const listener of listeners) listener(value); },
    size: () => listeners.size,
  };
}

test('2 ms words paint synchronously, finish on the next sampled frame, and never hold later words', () => {
  const words = [{ text: 'One ', start: 65.004, end: 65.006 }, { text: 'two', start: 65.006, end: 65.206 }];
  const clock = clockHarness(65.004);
  const nodes = words.map(() => ({ style: { backgroundPositionX: '' } }));
  const stop = bindWordFill(words, nodes, clock, 65, 66);
  assert.equal(clock.size(), 1, 'A row needs one subscription, regardless of word count');
  assert.equal(nodes[0].style.backgroundPositionX, '78%');
  clock.set(65.005);
  assert.ok(Math.abs(parseFloat(nodes[0].style.backgroundPositionX) - 50) < 1e-8);
  clock.set(65.006);
  assert.equal(nodes[0].style.backgroundPositionX, '22%');
  assert.equal(nodes[1].style.backgroundPositionX, '78%');
  for (const fps of [30, 60]) {
    clock.set(65.004 + 1 / fps);
    assert.equal(nodes[0].style.backgroundPositionX, '22%');
    assert.ok(parseFloat(nodes[1].style.backgroundPositionX) < 78);
  }
  clock.set(65.005);
  assert.ok(Math.abs(parseFloat(nodes[0].style.backgroundPositionX) - 50) < 1e-8, 'Backwards seek is immediate');
  stop();
  assert.equal(clock.size(), 0);
});

test('prepared incoming line paints its first word before any React line activation commit', () => {
  const clock = clockHarness(9.99);
  const outgoing = [{ text: 'Previous', start: 9, end: 10, sustained: false }];
  const incoming = [{ text: 'Next', start: 10, end: 10.2 }];
  const oldNode = { style: { backgroundPositionX: '' } }, newNode = { style: { backgroundPositionX: '' } };
  const stopOld = bindWordFill(outgoing, [oldNode], clock, 9, 10);
  const stopNew = bindWordFill(incoming, [newNode], clock, 10, 11);
  assert.equal(newNode.style.backgroundPositionX, '22%', 'Unfocused row keeps its existing white text');
  clock.set(10.1);
  assert.equal(oldNode.style.backgroundPositionX, '22%');
  assert.ok(Math.abs(parseFloat(newNode.style.backgroundPositionX) - 50) < 1e-8);
  stopOld(); stopNew();
});

test('paused or completed words do not generate duplicate style writes', () => {
  const clock = clockHarness(1.5);
  let writes = 0, value = '';
  const node = { style: { get backgroundPositionX() { return value; }, set backgroundPositionX(next) { value = next; writes++; } } };
  const stop = bindWordFill([{ text: 'word', start: 1, end: 2, sustained: false }], [node], clock, 1, 4);
  const initial = writes;
  clock.set(1.5); clock.set(1.5);
  assert.equal(writes, initial);
  clock.set(2.5); const completed = writes;
  clock.set(2.6); clock.set(3); clock.set(NaN);
  assert.equal(writes, completed);
  assert.equal(wordFillPosition({ start: 1, end: 2 }, 1.5), '50%');
  stop(); clock.set(1.5); assert.equal(writes, completed);
});

test('static gradient covers every glyph at both endpoints and retains the original soft edge', () => {
  for (const progress of [0, .25, .5, .75, 1]) {
    const position = parseFloat(wordFillPosition({ start: 0, end: 1 }, progress)) / 100;
    const imageLeft = (1 - 3) * position;
    assert.ok(imageLeft <= 0 && imageLeft + 3 >= 1, 'Background cannot uncover part of a transparent glyph');
    assert.ok(Math.abs((imageLeft + 3 * .48) - (1.12 * progress - .12)) < 1e-10);
    assert.ok(Math.abs((imageLeft + 3 * .52) - 1.12 * progress) < 1e-10);
  }
});

test('trim and retime preserve word durations and relative starts without mutating history', () => {
  const [line] = parseLRC('[00:11]<00:11>Hello <00:12>world<00:13>');
  const trimmed = shiftLyricTime(line, -10);
  assert.equal(trimmed.timestamp, 1);
  assert.equal(trimmed.words[0].start, 1);
  assert.equal(trimmed.words[1].end, 3);
  assert.equal(line.words[0].start, 11);
  assert.equal(hasValidWordTiming(trimmed), true);
});

test('TTML detection and supported expressions are precise; unsupported timing stays invalid', () => {
  assert.equal(detectFormat('song.ttml', ''), 'ttml');
  assert.equal(detectFormat('song.xml', ''), 'ttml');
  assert.equal(detectFormat('unknown', '<tt xmlns="http://www.w3.org/ns/ttml">'), 'ttml');
  for (const [input, expected] of [['01:02:03.250', 3723.25], ['02:03.25', 123.25], ['123.25s', 123.25], ['250ms', .25], ['1.5m', 90]]) {
    assert.equal(parseTTMLTime(input), expected);
  }
  for (const input of ['00:60.0', '1:60:00', '-1s', '30f', '20t', 'bogus']) assert.equal(parseTTMLTime(input), null);
});

test('effects are opt-in regardless of duration or sustained metadata', () => {
  const word = { text: 'held', start: 1, end: 10, sustained: true };
  assert.equal(hasVerticalFill(word), false);
  assert.equal(wordLift(word, 5), 0);
  assert.equal(hasVerticalFill({...word, effects:{verticalFill:true}}), true);
  assert.equal(wordLift({...word,effects:{verticalFill:true}},5),0);
  assert.equal(liftHeightEm(word),.06);
  assert.equal(liftHeightEm({...word,effects:{liftHeightEm:5}}),.15);
});
test('selection identifies occurrences, partial words, whitespace, and ranges by authored offsets', () => {
  const words = [{text:'Go,  '},{text:'go '},{text:'again!'}];
  assert.deepEqual(selectedWordIndices(words,6,7),[1]);
  assert.deepEqual(selectedWordIndices(words,1,11),[0,1,2]);
  assert.deepEqual(selectedWordIndices(words,3,5),[]);
  assert.deepEqual(selectedWordIndices(words,5,5),[]);
});
test('lift rises throughout the interval and returns monotonically without bounce at 30/60 fps', () => {
  const word = {text:'held',start:68.4,end:70,effects:{lift:true}};
  for(const fps of [30,60]) {
    let last=0;
    for(let i=0;i<=fps;i++) {
      const value=wordLift(word,word.start+(word.end-word.start)*i/fps);
      assert.ok(value<=last+1e-12 && value>=-.06000001);last=value;
    }
    for(let i=0;i<=fps;i++) {
      const value=wordLift(word,word.end+i/fps);
      assert.ok(value>=last-1e-12 && value<=0);last=value;
    }
    assert.equal(last,0);
  }
  assert.equal(wordLift(word,69.2),-.03);
  assert.equal(wordLift(word,70),-.06);
  assert.equal(wordLift(word,0),0);
  assert.ok(Math.abs(wordLift(word,70-1e-7)-wordLift(word,70+1e-7))<1e-7);
});
test('manual fill and lift freeze, seek, reset and respect reduced motion independently', () => {
  const word={text:'held',start:68.4,end:70,effects:{lift:true,verticalFill:true}};
  const clock=clockHarness(69.2),node={style:{backgroundPositionX:''}};
  let stop=bindWordFill([word],[node],clock,68,71);
  assert.equal(node.style.backgroundPositionY,'50%');
  assert.equal(node.style.transform,'translateY(-0.030000em)');
  const paused={...node.style};clock.set(69.2);assert.deepEqual(node.style,paused);
  clock.set(68.4);assert.equal(node.style.backgroundPositionY,'22%');
  clock.set(70);assert.equal(node.style.backgroundPositionY,'78%');
  stop(); stop=bindWordFill([word],[node],clock,68,71,{reducedMotion:true});
  clock.set(69.2);assert.equal(node.style.transform,'translateY(0em)');
  assert.equal(node.style.backgroundPositionY,'50%');stop();
  stop=bindWordFill([{...word,effects:undefined}],[node],clock,68,71);
  assert.equal(node.style.backgroundSize,'300% 100%');assert.equal(node.style.transform,'translateY(0.000000em)');
  stop();assert.equal(clock.size(),0);
});
test('retime preserves manual effects and does not mutate history', () => {
  const line={id:'x',text:'held',timestamp:1,words:[{text:'held',start:1,end:3,effects:{lift:true,liftHeightEm:.1}}]};
  const next=shiftLyricTime(line,5);
  assert.equal(next.words[0].start,6);assert.deepEqual(next.words[0].effects,line.words[0].effects);
  assert.equal(line.words[0].start,1);
});

test('one odd stamp in a word-synced file never drops the line to whole-line highlighting', () => {
  const good = '[00:01]<00:01>All <00:01.5>good<00:02>\n', words = line => line.words.map(w => [w.text.trim(), +w.start.toFixed(3)]);
  const second = text => { const lines = parseLRC(good + text); assert.ok(lines.every(hasValidWordTiming), text); return lines; };
  // The next line starts before this line's last word (overlapping vocals).
  const overlap = second('[00:10]One <00:11>two <00:12>three\n[00:11.8]Next <00:12.5>line');
  assert.deepEqual(words(overlap[1]), [['One', 10], ['two', 11], ['three', 12]]);
  assert.ok(overlap[1].words[2].end > 12);
  // Only the stray stamp moves; the authored ones stay exact.
  assert.deepEqual(words(second('[00:10]One <00:11>two <00:10>three <00:13>four<00:14>')[1]), [['One', 10], ['two', 11], ['three', 12], ['four', 13]]);
  assert.deepEqual(words(second('[00:10]One <00:09.9>two <00:12>three<00:13>')[1]), [['One', 10], ['two', 11], ['three', 12]]);
  // Two words sharing a stamp, and a one-word line without its own word tag.
  assert.deepEqual(words(second('[00:10]<00:10>ab cd <00:11>ef<00:12>')[1]), [['ab', 10], ['cd', 10.5], ['ef', 11]]);
  assert.deepEqual(words(second('[00:10]Hey\n[00:12]<00:12>Go <00:13>on<00:14>')[1]), [['Hey', 10]]);
  // Saving and reopening keeps the repaired timing.
  assert.deepEqual(loadLyricsFile('saved.json', JSON.stringify(overlap)), overlap);
});

test('Auto sustain holds an unclosed last word until a nearby next line, never through an instrumental', async () => {
  const source = readFileSync(new URL('../src/components/LyricWord.tsx', import.meta.url), 'utf8');
  const { isAutoSustainWord } = await import('data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(
    source.slice(source.indexOf('export function isAutoSustainWord'), source.indexOf('const clamp01')))).toString('base64'));
  const last = (text, gap) => { const lines = parseLRC(`[00:10]<00:10>Go <00:11>${text}\n[00:${11 + gap}]<00:${11 + gap}>Next <00:20>line<00:21>`);
    return holdLastWord(lines[0].words, lines[1].timestamp).at(-1); };
  for (const [text, gap, expected] of [['yaar', 1.5, true], ['jaaniyaan', 1.4, true], ['yaar', 1.1, false], ['yaar', 6, false], ['jaaniyaanve', 1.5, false]])
    assert.equal(isAutoSustainWord(last(text, gap), 'auto'), expected, `${text} ${gap}s`);
  assert.equal(isAutoSustainWord(last('yaar', 1.5), 'manual'), false);
  // Authored ends are never stretched, and the stored words are never changed.
  const [line] = parseLRC('[00:10]<00:10>Go <00:11>yaar<00:11.4>\n[00:12.5]Next');
  assert.equal(holdLastWord(line.words, 12.5), line.words);
  assert.equal(isAutoSustainWord({ text: 'eightchr', start: 1, end: 2.1 }, 'auto'), false);
  assert.equal(isAutoSustainWord({ text: 'eightchr', start: 1, end: 2.2 }, 'auto'), true);
});
