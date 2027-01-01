import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
const load = async name => import('data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(readFileSync(new URL(`../src/lib/${name}.ts`,import.meta.url),'utf8'))).toString('base64'));
test('a new project starts with the chosen look',async()=>{
 const {DEFAULT_LYRIC_SETTINGS}=await load('lyricSettings'),{DEFAULT_AMBIENT_SETTINGS}=await load('ambientSettings'),{DEFAULT_VISUALIZER_SETTINGS}=await load('visualizerSettings');
 assert.equal(DEFAULT_LYRIC_SETTINGS.fontSize,65);
 assert.equal(DEFAULT_LYRIC_SETTINGS.scrollSpring,.2);
 assert.equal(DEFAULT_LYRIC_SETTINGS.lineStaggerMs,100);
 assert.equal(DEFAULT_AMBIENT_SETTINGS.appleFlowMode,'drift');
 assert.equal(DEFAULT_AMBIENT_SETTINGS.appleBlurIterations,5);
 assert.equal(DEFAULT_VISUALIZER_SETTINGS.enabled,false);
});
