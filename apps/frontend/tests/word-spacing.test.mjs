import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';

// Exercise the exported production helper without importing React/CSS into Node.
const component=readFileSync(new URL('../src/components/LyricWord.tsx',import.meta.url),'utf8');
const helper=component.slice(component.indexOf('export function computeSpaceAfter('));
const {computeSpaceAfter}=await import('data:text/javascript;base64,'+Buffer.from(stripTypeScriptTypes(helper)).toString('base64'));

test('the original G-Wagon boundary remains glued when separately timed words are rendered',()=>{
 const line="Char G-Wagon'an ni",words=[{text:'Char '},{text:'G-'},{text:"Wagon'an "},{text:'ni'}];
 const spaces=computeSpaceAfter(line,words);
 assert.deepEqual(spaces,[true,false,true,true]);
 const rendered=words.map((word,i)=>word.text.trim()+(spaces[i]?' ':'')).join('').trimEnd();
 assert.equal(rendered,line);
 assert.equal(rendered.indexOf("Wagon'an"),line.indexOf("Wagon'an"));
});

test('repeated syllables, glued punctuation and normal words preserve their authored boundaries',()=>{
 for(const [line,tokens,expected] of [
  ['he-he-he!',['he-','he-','he!'],[false,false,true]],
  ['go go-go!',['go','go-','go!'],[true,false,true]],
  ['Hello, world!',['Hello',',','world','!'],[false,true,false,true]],
  ['One two three',['One','two','three'],[true,true,true]],
 ]){
  const words=tokens.map(text=>({text})),spaces=computeSpaceAfter(line,words);
  assert.deepEqual(spaces,expected);
  assert.equal(words.map((word,i)=>word.text+(spaces[i]?' ':'')).join('').trimEnd(),line);
 }
});

test('unmatched timing tokens keep the requested default separator without mutating words',()=>{
 const words=[{text:'missing'},{text:'word'}],original=structuredClone(words);
 assert.deepEqual(computeSpaceAfter('a word',words),[true,true]);
 assert.deepEqual(words,original);
 assert.deepEqual(computeSpaceAfter('',[]),[]);
});
