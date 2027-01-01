import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

// Evaluate the actual shader declarations without creating a DOM/GL context.
const source = readFileSync(new URL('../src/lib/appleAmbient.ts', import.meta.url), 'utf8');
const declarations = source.slice(source.indexOf('const FRAG_LAYER ='), source.indexOf('// Only this cheap pass'));
const code = stripTypeScriptTypes(declarations) + '\nexport { FRAG_FINAL, FRAG_FLOW, FRAG_FLOW_PREPARED, FRAG_FLOW_RESOLVE, FRAG_FLOW_FINAL, FRAG_FLOW_FINAL_APPLE, fuseFlowGradeShaders };';
const { FRAG_FINAL, FRAG_FLOW, FRAG_FLOW_PREPARED, FRAG_FLOW_RESOLVE, FRAG_FLOW_FINAL, FRAG_FLOW_FINAL_APPLE, fuseFlowGradeShaders } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);

test('fused prepared grade retains the historical dark, saturation, manual hue, and clipping operations verbatim', () => {
  const gradeBody = FRAG_FINAL.slice(FRAG_FINAL.indexOf('  lab.x *='));
  assert.ok(FRAG_FLOW_FINAL.endsWith(gradeBody));
  for (const name of ['uSaturation', 'uDarkness', 'uHueShift'])
    assert.equal(FRAG_FLOW_FINAL.split(`uniform float ${name};`).length - 1, 1);
});

test('prepared fused shader has one input conversion and one output, with no grade-time texture round trip', () => {
  assert.equal(FRAG_FLOW_FINAL.match(/void main\(\)/g)?.length, 1);
  assert.equal(FRAG_FLOW_FINAL.match(/frag\s*=/g)?.length, 1);
  assert.equal(FRAG_FLOW_FINAL.match(/linear_to_oklab\(srgb_to_linear\(texture/g)?.length, 1);
  const gradeStart = FRAG_FLOW_FINAL.lastIndexOf('  lab.x *=');
  assert.doesNotMatch(FRAG_FLOW_FINAL.slice(gradeStart), /texture\(|linear_to_oklab\(|srgb_to_linear\(/);
  assert.match(FRAG_FLOW_FINAL.slice(0, gradeStart), /lab\.x = preGradeL;\s+lab\.yz \/= max\(\.000001,uVibranceGrade\.z\);/);
});

test('shader assembly fails explicitly when a source no longer has its required grade or output boundary', () => {
  assert.throws(() => fuseFlowGradeShaders(FRAG_FLOW_RESOLVE, FRAG_FINAL.replace('  lab.x *=', '  lab.x =')), /source markers/);
  assert.throws(() => fuseFlowGradeShaders('', FRAG_FINAL), /source markers/);
});

test('prepared and Apple specializations preserve reaction and manual-grade bodies with only constant controls', () => {
  const reactionBody = shader => {
    const start = shader.indexOf('vec3 reactLab('), endMarker = 'return lab;\n}';
    return shader.slice(start, shader.indexOf(endMarker, start) + endMarker.length);
  };
  assert.equal(reactionBody(FRAG_FLOW_PREPARED), reactionBody(FRAG_FLOW));
  assert.equal(FRAG_FLOW_PREPARED.slice(FRAG_FLOW_PREPARED.indexOf('vec2 flowIntrinsicRatios(')), FRAG_FLOW.slice(FRAG_FLOW.indexOf('vec2 flowIntrinsicRatios(')));
  assert.match(FRAG_FLOW_PREPARED, /const float uAppearanceStage = 4\.0;/);
  assert.match(FRAG_FLOW_FINAL_APPLE, /const float uAppearanceStage = 4\.0;/);
  assert.doesNotMatch(FRAG_FLOW_FINAL_APPLE, /uniform float uAppearanceStage|uVibranceShoulder\.y/);
  assert.match(FRAG_FLOW_FINAL_APPLE, /if \(1\.0 > 1\.0 && displayChroma/);
  assert.ok(FRAG_FLOW_FINAL_APPLE.endsWith(FRAG_FINAL.slice(FRAG_FINAL.indexOf('  lab.x *='))));
});
