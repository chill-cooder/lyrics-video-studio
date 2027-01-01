import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import {execFileSync} from 'node:child_process';
import './ts-modules.mjs';
const {cloudNotebook}=await import('../src/lib/server/cloudNotebook.ts'),{resolveCloudExecution}=await import('../src/lib/server/cloudExecution.ts');
const source=(await import('../src/lib/server/cloudWorkerSource.json')).default,sha=data=>crypto.createHash('sha256').update(data).digest('hex');
const project={name:'ਪੰਜਾਬ "test" \\n \u2028 😀',preset:'2k',fps:60,depth:10,quality:'max'};

test('Auto always means the GPU, and only an explicit choice uses the CPU',()=>{
  for(const execution of [undefined,'auto','gpu']){
    const e=resolveCloudExecution({...project,execution},'any-renderer-version');
    assert.deepEqual([e.mode,e.encoder,e.accelerator,e.video.maxKbps,e.video.tier],['gpu','hevc_nvenc','NvidiaTeslaT4',100000,'high']);
  }
  assert.equal(resolveCloudExecution({...project,execution:'cpu'},'x').encoder,'libx265');
  assert.throws(()=>resolveCloudExecution({...project,execution:'tpu'},'x'));
});

test('the notebook fits Kaggle’s limit and carries this exact job and renderer',()=>{
  const row={id:'00000000-0000-4000-8000-000000000000',nonce:'nonce',snapshot:project,progress:{execution:resolveCloudExecution(project,source.sourceSHA256)}};
  const assets=Object.fromEntries(['audio','poster','project'].map(name=>[name,'https://example.invalid/'+name+'?token='+'x'.repeat(600)]));
  const notebook=cloudNotebook(row,assets);
  // Kaggle refuses anything over 1,000,000 bytes; that silently broke every export once.
  assert.ok(Buffer.byteLength(JSON.stringify(notebook))<900_000);
  const python=`import ast,json,sys
tree=ast.parse(json.load(sys.stdin)['cells'][0]['source'])
job=next(json.loads(n.value.args[0].value) for n in tree.body if isinstance(n,ast.Assign) and getattr(n.targets[0],'id','')=='JOB' and isinstance(n.value,ast.Call))
texts={n.func.value.right.value:n.args[0].value for n in ast.walk(tree) if isinstance(n,ast.Call) and getattr(n.func,'attr','')=='write_text' and isinstance(n.args[0],ast.Constant)}
ast.parse(texts['launch.py'])
print(json.dumps({'job':job,**texts}))`;
  const {job,...files}=JSON.parse(execFileSync('python',['-c',python],{input:JSON.stringify(notebook),encoding:'utf8',windowsHide:true,maxBuffer:4e6,env:{...process.env,PYTHONUTF8:'1'}}));
  assert.deepEqual(job.execution,row.progress.execution);assert.deepEqual(job.assets,assets);assert.equal(job.projectSHA256,sha(JSON.stringify(project)));
  const bytes=zlib.brotliDecompressSync(Buffer.from(files['pack.txt'],'base64')),names=JSON.parse(bytes).map(([name])=>name);
  assert.equal(sha(bytes),job.packSHA256);assert.equal(files['launch.py'],source.launcher);
  for(const name of ['worker/job.mjs','worker/feeder.py','runtime/engine.js','runtime/clock.js'])assert.ok(names.includes(name),name);
});

test('any change to the packed renderer changes its version',()=>{
  assert.equal(source.sourceSHA256,sha(JSON.stringify({launcher:source.launcher,dependencies:source.dependencies,packSHA256:source.packSHA256})));
});
