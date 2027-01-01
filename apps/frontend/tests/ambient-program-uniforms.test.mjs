import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const source = readFileSync(new URL('../src/lib/appleAmbient.ts', import.meta.url), 'utf8');
const declaration = source.slice(source.indexOf('class Program {'), source.indexOf('async function loadImageEl('));
const code = stripTypeScriptTypes(declaration, { mode: 'transform' }) + '\nexport { Program };';
const { Program } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);

function context() {
  let nextProgram = 0, current;
  const calls = [], values = new Map();
  const upload = (location, ...data) => {
    assert.equal(location.program, current, 'uniform upload must target the currently bound program');
    calls.push({ location, data });
    values.set(`${current.id}:${location.name}`, data);
  };
  return { calls, values, createShader: () => ({}), shaderSource() {}, compileShader() {}, getShaderParameter: () => true,
    createProgram: () => ({ id: ++nextProgram }), attachShader() {}, linkProgram() {}, getProgramParameter: () => true,
    getUniformLocation: (program, name) => ({ program, name }), useProgram: program => { current = program; },
    uniform1i: upload, uniform1f: upload, uniform3f: upload };
}

test('prepared scalar controls upload on first use and live changes, preserving signed zero', () => {
  const gl = context(), program = new Program(gl, '', '');gl.useProgram(program.prog);
  program.set1f('uHueShift', 0);program.set1f('uHueShift', 0);
  assert.equal(gl.calls.length, 1);
  program.set1f('uHueShift', -.18);program.set1f('uHueShift', -.18);
  assert.equal(gl.calls.length, 2);
  program.set1f('uHueShift', -0);
  assert.equal(gl.calls.length, 3);
  assert.ok(Object.is(gl.values.get('1:uHueShift')[0], -0));
});

test('uniform caches stay independent across program switches and changing mass counts', () => {
  const gl = context(), prepared = new Program(gl, '', ''), other = new Program(gl, '', '');
  gl.useProgram(prepared.prog);prepared.set1i('uCount', 5);
  gl.useProgram(other.prog);other.set1i('uCount', 5);
  gl.useProgram(prepared.prog);prepared.set1i('uCount', 5);
  assert.equal(gl.calls.length, 2);
  prepared.set1i('uCount', 8);
  assert.deepEqual(gl.values.get('1:uCount'), [8]);
  assert.deepEqual(gl.values.get('2:uCount'), [5]);
});

test('grade triples respond independently to darkness and saturation and survive returning to a program', () => {
  const gl = context(), apple = new Program(gl, '', ''), other = new Program(gl, '', '');
  gl.useProgram(apple.prog);apple.set3f('uVibranceGrade', 1.35, .82, 1.4);apple.set3f('uVibranceGrade', 1.35, .82, 1.4);
  assert.equal(gl.calls.length, 1);
  apple.set3f('uVibranceGrade', 1.35, .7, 1.4);
  apple.set3f('uVibranceGrade', 1.35, .7, 1.2);
  gl.useProgram(other.prog);other.set3f('uVibranceGrade', 1.35, .82, 1.4);
  gl.useProgram(apple.prog);apple.set3f('uVibranceGrade', 1.35, .7, 1.2);
  assert.equal(gl.calls.length, 4);
  assert.deepEqual(gl.values.get('1:uVibranceGrade'), [1.35, .7, 1.2]);
});
