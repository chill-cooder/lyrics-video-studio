import test from 'node:test';
import assert from 'node:assert/strict';
import {KaggleApi, safeKaggleOutputURL} from '../src/lib/server/kaggle.ts';
const token='KGAT_'+'a'.repeat(40), owner='exporttester';
const run={owner,slug:'private-hevc-test',version:7};
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});

test('an explicit batch capacity refusal lets a user retry without an unknown submission',async()=>{
  const api=new KaggleApi({token,owner,transport:async()=>json({errorMessage:'Maximum batch GPU session count of 2 reached.'})});
  await assert.rejects(api.submit({slug:run.slug,title:'Capacity check',datasetSources:[],notebook:{cells:[]},gpu:true}),
    error=>error.status===429 && !error.ambiguous);
});

test('a refused status read is not described as a stopped job and the same run can recover',async()=>{
  let calls=0;const api=new KaggleApi({token,owner,transport:async()=>++calls===1?json({},403):json({status:'RUNNING'})});
  await assert.rejects(api.status(run),e=>e.status===403&&/does not confirm the export stopped/.test(e.message)&&!/eligibility/.test(e.message));
  assert.equal((await api.status(run)).status,'RUNNING');assert.equal(calls,2);
});

test('owned version is mandatory and credentials only reach the fixed HTTPS API',async()=>{
  const requests=[];
  const api=new KaggleApi({token,owner,transport:async(url,options)=>{requests.push({url,options});return json({status:'COMPLETE'});}});
  await api.status(run);
  const {url,options}=requests[0];assert.equal(url,'https://api.kaggle.com/v1/kernels.KernelsApiService/GetKernelSessionStatus');
  assert.equal(options.redirect,'error');assert.equal(options.headers.Authorization,'Bearer '+token);
  assert.deepEqual(JSON.parse(options.body),{userName:owner,kernelSlug:run.slug,versionLabel:'v7'});
  await assert.rejects(api.status({...run,version:undefined}),/exact/);
  await assert.rejects(api.status({...run,owner:'someone-else'}),/owned/);
  assert.equal(requests.length,1);
});

test('submission strips notebook outputs, stays private and returns the exact version',async()=>{
  let payload;
  const api=new KaggleApi({token,owner,transport:async(url,o)=>{payload=JSON.parse(o.body);return json({ref:owner+'/'+run.slug,versionNumber:8});}});
  const result=await api.submit({slug:run.slug,title:'Private HEVC test',datasetSources:[owner+'/private-input'],notebook:{cells:[{cell_type:'code',source:['print(1)\n','print(2)'],execution_count:5,outputs:[{secret:'not-uploaded'}]}]}});
  assert.deepEqual(result,{...run,version:8});assert.equal(payload.isPrivate,true);assert.equal(payload.enableGpu,false);
  assert.equal(payload.sessionTimeoutSeconds,900);assert.equal(payload.machineShape,undefined);
  const cell=JSON.parse(payload.text).cells[0];assert.equal(cell.source,'print(1)\nprint(2)');assert.deepEqual(cell.outputs,[]);assert.equal(cell.execution_count,null);
});

test('actual Kaggle /code/ submission references normalize to the same owned run',async()=>{
  const api=new KaggleApi({token,owner,transport:async()=>json({ref:'/code/'+owner+'/'+run.slug,versionNumber:1})});
  assert.deepEqual(await api.submit({slug:run.slug,title:'Test',datasetSources:[],notebook:{cells:[]}}),{...run,version:1});
});

test('oversized notebook source fails locally before any Kaggle request',async()=>{
  let calls=0;
  const api=new KaggleApi({token,owner,transport:async()=>{calls++;return json({ref:owner+'/'+run.slug,versionNumber:1});}});
  const notebook={cells:[{cell_type:'code',source:'x'.repeat(1_000_000)}]};
  await assert.rejects(api.submit({slug:run.slug,title:'Test',datasetSources:[],notebook}),/1 MB source limit/);
  assert.equal(calls,0);
});

test('GPU submission requests the documented T4 allocation explicitly and rejects coercion',async()=>{
  let payload;
  const api=new KaggleApi({token,owner,transport:async(_url,o)=>{payload=JSON.parse(o.body);return json({ref:owner+'/'+run.slug,versionNumber:1});}});
  await api.submit({slug:run.slug,title:'GPU probe',datasetSources:[],notebook:{cells:[]},gpu:true});
  assert.equal(payload.enableGpu,true);assert.equal(payload.machineShape,'NvidiaTeslaT4');
  await assert.rejects(api.submit({slug:run.slug,title:'Bad',datasetSources:[],notebook:{cells:[]},gpu:'true'}),/Invalid/);
});

test('queued cancellation resolves the exact owned API redirect without following or authenticating to a new URL',async()=>{
  for(const location of ['https://api.kaggle.com/v1/kernels/output/download_zip/360118904','https://www.kaggleusercontent.com/kf/360118904/opaque/output.zip']){
    const requests=[];const api=new KaggleApi({token,owner,transport:async(url,o)=>{requests.push({url,o});return new Response(null,{status:302,headers:{Location:location}});}});
    assert.equal(await api.ownedSessionId(run),360118904);assert.equal(requests.length,1);assert.equal(requests[0].o.redirect,'manual');assert.deepEqual(JSON.parse(requests[0].o.body),{ownerSlug:owner,kernelSlug:run.slug,versionNumber:7});
  }
  for(const location of ['http://api.kaggle.com/v1/kernels/output/download_zip/360118904','https://api.kaggle.com/another/360118904','https://api.kaggle.com/v1/kernels/output/download_zip/360118904?else=1','https://evil.invalid/kf/360118904/output.zip','https://api.kaggle.com/v1/kernels/output/download_zip/9007199254740992']){
    const api=new KaggleApi({token,owner,transport:async()=>new Response(null,{status:302,headers:{Location:location}})});await assert.rejects(api.ownedSessionId(run));
  }
  assert.throws(()=>safeKaggleOutputURL('https://api.kaggle.com/v1/kernels/output/download_zip/360118904'),/untrusted/);
});

test('protobuf default QUEUED and acknowledged cancellation retain their real meanings',async()=>{
  for(const [value,expected] of [[{},'QUEUED'],[{status:'CANCEL_ACKNOWLEDGED'},'CANCEL_ACKNOWLEDGED']]){
    const api=new KaggleApi({token,owner,transport:async()=>json(value)});
    assert.equal((await api.status(run)).status,expected);
  }
  const api=new KaggleApi({token,owner,transport:async()=>json({status:'unexpected'})});
  await assert.rejects(api.status(run),/unknown/);
});

test('ambiguous submission failures never automatically launch a second job',async()=>{
  let count=0;const api=new KaggleApi({token,owner,transport:async()=>{count++;throw Error('network reset');}});
  await assert.rejects(api.submit({slug:run.slug,title:'Test',datasetSources:[],notebook:{cells:[]}}),e=>e.ambiguous===true);
  assert.equal(count,1);
});

test('malformed or timed-out save acknowledgements require reconciliation; explicit rejection does not',async()=>{
  for(const response of [new Response('<html>proxy error</html>'),json({},408),json({},503)]){
    let count=0;const api=new KaggleApi({token,owner,transport:async()=>{count++;return response;}});
    await assert.rejects(api.submit({slug:run.slug,title:'Test',datasetSources:[],notebook:{cells:[]}}),e=>e.ambiguous===true);
    assert.equal(count,1);
  }
  const rejected=new KaggleApi({token,owner,transport:async()=>json({},403)});
  await assert.rejects(rejected.submit({slug:run.slug,title:'Test',datasetSources:[],notebook:{cells:[]}}),e=>e.ambiguous===false&&e.status===403);
});

test('output location stays on an owned exact version and refuses path traversal',async()=>{
  let count=0;
  const api=new KaggleApi({token,owner,transport:async(url,o)=>{
    count++;assert.ok(url.endsWith('/DownloadKernelOutput'));assert.equal(o.redirect,'manual');
    assert.deepEqual(JSON.parse(o.body),{ownerSlug:owner,kernelSlug:run.slug,versionNumber:7,filePath:'hevc-results/output.mp4'});
    return new Response(null,{status:302,headers:{Location:'https://www.kaggleusercontent.com/kf/123/output.mp4'}});
  }});
  assert.equal((await api.outputLocation(run,'hevc-results/output.mp4')).pathname,'/kf/123/output.mp4');
  for(const file of ['../elsewhere','a/../b','/root','a\\b','./output'])await assert.rejects(api.outputLocation(run,file),/Invalid/);
  await assert.rejects(api.outputLocation({...run,version:0}),/exact/);assert.equal(count,1);
});

test('Kaggle rejection and mismatched submission identities do not count as success',async()=>{
  for(const value of [{ref:owner+'/'+run.slug,versionNumber:8,invalidDatasetSources:['missing']},{ref:'wrong/job',versionNumber:8}]){
    const api=new KaggleApi({token,owner,transport:async()=>json(value)});
    await assert.rejects(api.submit({slug:run.slug,title:'Test',datasetSources:[],notebook:{cells:[]}}),e=>e.ambiguous===true);
  }
});

test('output bytes stream without credentials and redirects or untrusted hosts are blocked',async()=>{
  for(const url of ['http://storage.googleapis.com/a','https://127.0.0.1/a','https://storage.googleapis.com.evil.example/a','https://user:pass@storage.googleapis.com/a'])assert.throws(()=>safeKaggleOutputURL(url));
  const api=new KaggleApi({token,owner,transport:async(url,o)=>{assert.equal(o.headers,undefined);assert.equal(o.redirect,'manual');return new Response(new Uint8Array([1,2,3]));}});
  const response=await api.download('https://storage.googleapis.com/kaggle-test/file?signature=private');
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()),new Uint8Array([1,2,3]));
});

test('every signed-output redirect is validated before any request is sent',async()=>{
  let calls=0;
  const api=new KaggleApi({token,owner,transport:async()=>{calls++;return new Response(null,{status:302,headers:{Location:'http://127.0.0.1/private'}});}});
  await assert.rejects(api.download('https://www.kaggleusercontent.com/owned-output'),/untrusted/);assert.equal(calls,1);
});

test('cancel uses the session cancellation operation and never deletes the notebook',async()=>{
  const api=new KaggleApi({token,owner,transport:async(url,o)=>{assert.ok(url.endsWith('/CancelKernelSession'));assert.deepEqual(JSON.parse(o.body),{kernelSessionId:123});return json({});}});
  assert.throws(()=>api.cancelOwnedSession(-1),/Invalid/);await api.cancelOwnedSession(123);
});

test('quota errors are readable and returned credential strings are redacted',async()=>{
  const api=new KaggleApi({token,owner,transport:async()=>json({error:'Invalid '+token})});
  await assert.rejects(api.quota(),e=>!e.message.includes(token)&&e.message.includes('[redacted]'));
  const limited=new KaggleApi({token,owner,transport:async()=>json({},429)});
  await assert.rejects(limited.quota(),e=>e.status===429&&/quota/.test(e.message));
});

test('unexpected response formats and oversized bodies cannot become successful jobs',async()=>{
  for(const response of [new Response('<html>Sign in</html>'),json('not an object'),json({padding:'x'.repeat(4*1024*1024)})]){
    const api=new KaggleApi({token,owner,transport:async()=>response});await assert.rejects(api.quota());
  }
});
