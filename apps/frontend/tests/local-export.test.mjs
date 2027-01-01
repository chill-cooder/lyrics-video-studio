import './ts-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
const {canRenderHere,fromStudio,localJob,startLocalExport}=await import('../src/lib/server/localExport.ts');
const {GET,POST,DELETE}=await import('../src/app/api/local-export/route.ts');
const ask=(url,headers={},init={})=>new Request(url,{...init,headers:{host:new URL(url).host,...headers}});
const here='http://localhost:3000/api/local-export',own={origin:'http://localhost:3000','sec-fetch-site':'same-origin'};
const inDevelopment=async work=>{const mode=process.env.NODE_ENV;process.env.NODE_ENV='development';try{await work();}finally{if(mode===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=mode;}};

test('only a studio opened on this computer may render on it',()=>{
  for(const url of [here,'http://127.0.0.1:3000/x','http://[::1]:3000/x'])assert.equal(canRenderHere(ask(url)),true,url);
  for(const url of ['https://studio.example/x','http://192.168.1.5:3000/x','http://localhost.evil.example/x'])assert.equal(canRenderHere(ask(url)),false,url);
  assert.equal(canRenderHere(ask(here,{host:'evil.example'})),false,'a site that points its own name at this computer');
  process.env.VERCEL='1';try{assert.equal(canRenderHere(ask(here)),false,'never on the deployed site');}finally{delete process.env.VERCEL;}
});
test('other websites cannot start or cancel an export through localhost',()=>inDevelopment(async()=>{
  assert.equal(fromStudio(ask(here,own)),true);
  for(const headers of [{},{origin:'https://evil.example'},{origin:'null'},{origin:'http://localhost:4000'},{...own,'sec-fetch-site':'cross-site'},{...own,'sec-fetch-site':'same-site'}]){
    assert.equal((await POST(ask(here,headers,{method:'POST',body:new FormData()}))).status,403,JSON.stringify(headers));
    assert.equal(DELETE(ask(here,headers,{method:'DELETE'})).status,403);
  }
  assert.equal(localJob(),null);
  assert.deepEqual(await GET(ask(here)).json(),{available:true,job:null});
}));
test('a studio on the internet does not offer it and still needs the password',async()=>{
  process.env.STUDIO_PASSWORD='test-studio-password-long';
  const site='https://studio.example/api/local-export',authorization='Basic '+Buffer.from('studio:test-studio-password-long').toString('base64');
  assert.equal(GET(ask(site)).status,401);
  assert.deepEqual(await GET(ask(site,{authorization})).json(),{available:false,job:null});
  assert.equal((await POST(ask(site,{authorization,origin:'https://studio.example'},{method:'POST',body:new FormData()}))).status,404);
});
test('broken requests are refused before anything starts',()=>inDevelopment(async()=>{
  assert.equal((await POST(ask(here,own,{method:'POST',body:new FormData()}))).status,400);
  const id='db7c4a2a-0787-4bbc-8745-e9af99a5dfb5',file=new Blob(['x']);
  await assert.rejects(startLocalExport('../../escape',{},file,file),/Invalid export job/);
  await assert.rejects(startLocalExport(id,{},new Blob([]),file),/missing or too large/);
  await assert.rejects(startLocalExport(id,{version:1,preset:'8k'},file,file),/valid resolution/);
  assert.equal(localJob(),null);
}));
