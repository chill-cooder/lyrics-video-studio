import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve, dirname, extname } from "node:path";
import { stripTypeScriptTypes, createRequire } from "node:module";
import { SourceTextModule, SyntheticModule } from "node:vm";
import { gzipSync } from "node:zlib";

const require = createRequire(import.meta.url);
const PASSWORD = "test-studio-password-long";
const HOST = "abc123.private.blob.vercel-storage.com";
const PATH = "transcription/12345678-1234-4123-8123-123456789abc/audio.mp3";
const URL = `https://${HOST}/${PATH}`;
process.env.STUDIO_PASSWORD = PASSWORD;
process.env.STUDIO_USER = "studio";
process.env.BLOB_STORE_HOSTNAME = HOST;
process.env.BLOB_READ_WRITE_TOKEN = "vercel_blob_rw_abc123_fake-test-only";
process.env.GROQ_API_KEY = "test-only";

// Load actual TypeScript route/proxy code; substitute cloud side effects only.
async function load(entry, overrides = {}) {
  const cache = new Map();
  // Files that share a dependency ask for it at the same time, so each module is
  // created once and nothing is linked until the whole graph can be linked together.
  const module = id => cache.get(id) ?? cache.set(id, create(id)).get(id);
  async function create(id) {
    if (id.endsWith(".ts") && !overrides[id]) return new SourceTextModule(stripTypeScriptTypes(await readFile(id, "utf8")), { identifier: id });
    const exports = overrides[id] || (id.endsWith('.json')?{default:JSON.parse(await readFile(id,'utf8'))}:id === "next/server" ? require(id) : await import(id));
    return new SyntheticModule(Object.keys(exports), function () {
      for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
    });
  }
  const result = await module(resolve(entry));
  await result.link((specifier, parent) => module(specifier.startsWith(".")
    ? resolve(dirname(parent.identifier), extname(specifier)?specifier:`${specifier}.ts`) : specifier));
  await result.evaluate();
  return result.namespace;
}

function request(body, { auth = true, method = "POST", headers = {}, path = "/api/transcribe" } = {}) {
  return new Request(`https://studio.example${path}`, {
    method, headers: {
      "content-type": "application/json",
      ...(auth ? { authorization: `Basic ${Buffer.from(`studio:${PASSWORD}`).toString("base64")}` } : {}),
      ...headers,
    }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

test("studio authentication fails closed and rejects cross-origin writes", async () => {
  const security = await load("src/lib/server/security.ts");
  assert.equal(security.requireStudioAccess(request({}, { auth: false })).status, 401);
  assert.equal(security.requireStudioAccess(request({})), null);
  assert.equal(security.requireStudioAccess(request({}, { headers: { origin: "https://evil.example" } })).status, 403);
  assert.equal(security.requireStudioAccess(request({}, { headers: { "sec-fetch-site": "cross-site" } })).status, 403);
  process.env.STUDIO_PASSWORD = "";
  try { assert.equal(security.requireStudioAccess(request({})).status, 503); }
  finally { process.env.STUDIO_PASSWORD = PASSWORD; }
});

test("development bypass is restricted to loopback origins", async () => {
  const security = await load("src/lib/server/security.ts");
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = "development";
  try {
    assert.equal(security.requireStudioAccess(new Request("http://localhost:3000/")), null);
    assert.equal(security.requireStudioAccess(new Request("http://127.0.0.1:3000/")), null);
    assert.equal(security.requireStudioAccess(new Request("http://192.168.1.5:3000/", { headers: { "sec-fetch-site": "same-origin" } })).status, 401);
  } finally {
    process.env.NODE_ENV = previous;
  }
});

test("temporary local proof login exception is opt-in and leaves APIs protected", async () => {
  const { NextRequest } = require("next/server");
  const { proxy } = await load("src/proxy.ts");
  const previousMode = process.env.NODE_ENV;
  const previousFlag = process.env.STUDIO_LOCAL_PROOF_NO_LOGIN;
  process.env.NODE_ENV = "production";
  try {
    delete process.env.STUDIO_LOCAL_PROOF_NO_LOGIN;
    assert.equal(proxy(new NextRequest("http://127.0.0.1:3001/ambient-proof")).status, 401);
    process.env.STUDIO_LOCAL_PROOF_NO_LOGIN = "1";
    for (const path of ["/", "/ambient-proof", "/dev-posters/cover.jpg", "/dev-beats/song.json", "/ambient-proof-kicks.json"]) {
      assert.equal(proxy(new NextRequest(`http://127.0.0.1:3001${path}`)).headers.get("x-middleware-next"), "1");
    }
    assert.equal(proxy(new NextRequest("http://[::1]:3001/ambient-proof")).headers.get("x-middleware-next"), "1");
    for (const url of ["https://studio.example/ambient-proof", "http://192.168.1.5:3001/ambient-proof", "http://127.0.0.1.evil.example:3001/ambient-proof", "http://127.0.0.1:3001/api/health", "http://127.0.0.1:3001/dev/ambient-lab"]) {
      assert.equal(proxy(new NextRequest(url)).status, 401, url);
    }
    assert.equal(proxy(new NextRequest("http://127.0.0.1:3001/ambient-proof", { method: "POST" })).status, 401);
    const security = await load("src/lib/server/security.ts");
    assert.equal(security.requireStudioAccess(new Request("http://127.0.0.1:3001/api/transcribe")).status, 401);
  } finally {
    if (previousMode === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousMode;
    if (previousFlag === undefined) delete process.env.STUDIO_LOCAL_PROOF_NO_LOGIN;
    else process.env.STUDIO_LOCAL_PROOF_NO_LOGIN = previousFlag;
  }
});

test("only exact private-store UUID audio URLs are accepted", async () => {
  const policy = await load("src/lib/server/transcriptionPolicy.ts");
  assert.equal(policy.isAllowedAudioUrl(URL), true);
  for (const value of [
    URL.replace(HOST, "other.private.blob.vercel-storage.com"),
    URL.replace("https:", "http:"), URL.replace(HOST, `${HOST}.evil.example`),
    URL.replace(HOST, `user:pass@${HOST}`), `${URL}?x=1`, `${URL}#x`,
    URL.replace("transcription/", "assets/"), URL.replace("transcription/", "beat-analysis/"), URL.replace("/audio.mp3", "/../audio.mp3"),
    URL.replace("/audio.mp3", "%2faudio.mp3"), "http://127.0.0.1/", null,
  ]) assert.equal(policy.isAllowedAudioUrl(value), false, String(value));
});

test("stream bounds apply with absent or forged lengths and reads time out", async () => {
  const security = await load("src/lib/server/security.ts");
  for (const headers of [{}, { "content-length": "1" }, { "content-length": "100" }]) {
    await assert.rejects(security.readBoundedBody(new Response("123456", { headers }), 5), { status: 413 });
  }
  await assert.rejects(security.readBoundedBody(new Response(new ReadableStream({ start() {} })), 5, 10), { status: 408 });
  assert.equal((await security.readBoundedBody(new Response("123"), 5)).toString(), "123");
  await assert.rejects(security.readJsonBody(request("x".repeat(17000))), { status: 413 });
});

test("burst guard returns 429 and resets", async () => {
  const { rateLimit } = await load("src/lib/server/security.ts");
  assert.equal(rateLimit("test", 1, 1), null);
  assert.equal(rateLimit("test", 1, 2).status, 429);
  assert.equal(rateLimit("test", 1, 60001), null);
});

test("unauthorized and unrelated blob requests have no cloud side effects", async (t) => {
  const deleted = [];
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("must not fetch"); });
  const route = await load("src/app/api/transcribe/route.ts", { "@vercel/blob": { del: async url => deleted.push(url) } });
  assert.equal((await route.POST(request({ audioUrl: URL }, { auth: false }))).status, 401);
  assert.equal((await route.POST(request({ audioUrl: "https://other.private.blob.vercel-storage.com/secret" }))).status, 400);
  assert.equal((await route.DELETE(request({ audioUrl: URL.replace("transcription/", "assets/") }, { method: "DELETE" }))).status, 400);
  assert.equal(fetch.mock.callCount(), 0);
  assert.deepEqual(deleted, []);
});

test("successful transcription disables redirects, uses credentials server-side, and cleans up", async (t) => {
  const deleted = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(options.redirect, "error");
    assert.ok(options.signal);
    if (url === URL) {
      assert.equal(options.headers.Authorization, `Bearer ${process.env.BLOB_READ_WRITE_TOKEN}`);
      return new Response("audio");
    }
    assert.equal(options.body.get("file").name, "audio.mp3");
    return Response.json({ segments: [{ start: 0, end: 1, text: "hello" }, { start: -1, end: 0, text: "bad" }] });
  });
  const route = await load("src/app/api/transcribe/route.ts", { "@vercel/blob": { del: async url => deleted.push(url) } });
  const response = await route.POST(request({ audioUrl: URL }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { segments: [{ start: 0, end: 1, text: "hello" }] });
  assert.deepEqual(deleted, [URL]);
});

test("configuration and upstream failures clean up and do not disclose provider errors", async (t) => {
  const deleted = [];
  const route = await load("src/app/api/transcribe/route.ts", { "@vercel/blob": { del: async url => deleted.push(url) } });
  process.env.GROQ_API_KEY = "";
  try { assert.equal((await route.POST(request({ audioUrl: URL }))).status, 503); }
  finally { process.env.GROQ_API_KEY = "test-only"; }
  t.mock.method(globalThis, "fetch", async url => url === URL ? new Response("audio") : new Response("SECRET", { status: 500 }));
  const response = await route.POST(request({ audioUrl: URL }));
  assert.equal(response.status, 502);
  assert.equal((await response.text()).includes("SECRET"), false);
  assert.deepEqual(deleted, [URL, URL]);
});

test("upload token requires authentication and validates path and scope", async () => {
  let issued = 0;
  const route = await load("src/app/api/blob-upload/route.ts", { "@vercel/blob/client": { handleUpload: async options => {
    const policy = await options.onBeforeGenerateToken(options.body.payload.pathname);
    assert.equal(policy.allowOverwrite, false);
    assert.equal(policy.addRandomSuffix, false);
    assert.equal(policy.maximumSizeInBytes, 25 * 1024 * 1024);
    issued++;
    return { clientToken: "test" };
  } } });
  const payload = pathname => ({ type: "blob.generate-client-token", payload: { pathname } });
  assert.equal((await route.POST(request(payload(PATH), { auth: false }))).status, 401);
  assert.equal((await route.POST(request(payload("assets/private.mp3")))).status, 400);
  const configuredHost = process.env.BLOB_STORE_HOSTNAME;
  process.env.BLOB_STORE_HOSTNAME = "";
  try {
    assert.equal((await route.POST(request(payload(PATH)))).status, 200);
  } finally {
    process.env.BLOB_STORE_HOSTNAME = configuredHost;
  }
  assert.equal(issued, 1);
});

test("Blob host can be derived from Vercel env-pull store settings", async () => {
  const policy = await load("src/lib/server/transcriptionPolicy.ts");
  const originalHost = process.env.BLOB_STORE_HOSTNAME;
  const originalStoreId = process.env.BLOB_STORE_ID;
  const originalToken = process.env.BLOB_READ_WRITE_TOKEN;
  try {
    process.env.BLOB_STORE_HOSTNAME = "";
    process.env.BLOB_STORE_ID = "store_123-not-a-host-id";
    assert.equal(policy.configuredBlobHost(), "abc123.private.blob.vercel-storage.com");

    process.env.BLOB_READ_WRITE_TOKEN = "vercel_blob_rw_AbC123_fake-test-only";
    delete process.env.BLOB_STORE_ID;
    assert.equal(policy.configuredBlobHost(), "abc123.private.blob.vercel-storage.com");

    process.env.BLOB_STORE_ID = "store_PulledStore123";
    process.env.BLOB_READ_WRITE_TOKEN = "";
    assert.equal(policy.configuredBlobHost(), "pulledstore123.private.blob.vercel-storage.com");

    delete process.env.BLOB_STORE_ID;
    process.env.BLOB_READ_WRITE_TOKEN = originalToken;
    assert.equal(policy.configuredBlobHost(), "abc123.private.blob.vercel-storage.com");
  } finally {
    process.env.BLOB_STORE_HOSTNAME = originalHost;
    if (originalStoreId === undefined) delete process.env.BLOB_STORE_ID;
    else process.env.BLOB_STORE_ID = originalStoreId;
    process.env.BLOB_READ_WRITE_TOKEN = originalToken;
  }
});

test("actual Blob SDK rejects unsigned completion callbacks", async () => {
  const route = await load("src/app/api/blob-upload/route.ts");
  const response = await route.POST(request({ type: "blob.upload-completed", payload: {} }, { auth: false }));
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: "Upload request rejected." });
});

test("proxy requires login and only exposes known API routes", async () => {
  const { NextRequest } = require("next/server");
  const { proxy } = await load("src/proxy.ts");
  const headers = { authorization: `Basic ${Buffer.from(`studio:${PASSWORD}`).toString("base64")}` };
  assert.equal(proxy(new NextRequest("https://studio.example/")).status, 401);
  assert.equal(proxy(new NextRequest("https://studio.example/", { headers })).headers.get("x-middleware-next"), "1");
  for (const path of ["/api/debug/env-presence", "/api/health", "/api/analyze/beats"]) {
    assert.equal(proxy(new NextRequest("https://studio.example" + path, { headers })).status, 404, path);
  }
});

test("a public studio opens the editor but keeps every private feature locked", async () => {
  const { NextRequest } = require("next/server");
  const { proxy } = await load("src/proxy.ts");
  const open = (path, init) => proxy(new NextRequest("https://studio.example" + path, init));
  const passes = response => response.headers.get("x-middleware-next") === "1";
  const headers = { authorization: `Basic ${Buffer.from(`studio:${PASSWORD}`).toString("base64")}` };
  const locked = ["/api/exports", "/api/exports/db7c4a2a-0787-4bbc-8745-e9af99a5dfb5/download", "/api/transcribe", "/ambient-proof", "/beat-proof", "/dev/ambient-lab", "/dev-posters/cover.jpg"];
  assert.equal(open("/").status, 401, "private unless STUDIO_PUBLIC is set");
  assert.match(open("/").headers.get("www-authenticate"), /Basic/);
  for (const value of ["", "0", "true"]) { process.env.STUDIO_PUBLIC = value; assert.equal(open("/").status, 401, value); }
  process.env.STUDIO_PUBLIC = "1";
  try {
    for (const path of ["/", "/fonts/poppins/OFL.txt", "/licenses/AMLL-AGPL-3.0.txt"]) assert.ok(passes(open(path)), path);
    assert.equal(open("/", { method: "POST" }).status, 401);
    for (const path of locked) {
      const response = open(path);
      assert.equal(response.status, 401, path);
      assert.equal(response.headers.get("www-authenticate"), null, "visitors never see a password box");
      assert.match((await response.json()).error, /only for this site's owner/);
    }
    assert.ok(passes(open("/api/exports", { headers })), "the owner keeps full access");
    const transcribe = await load("src/app/api/transcribe/route.ts", { "@vercel/blob": { del: async () => assert.fail("no side effects") } });
    assert.equal((await transcribe.POST(request({ audioUrl: URL }, { auth: false }))).status, 401);
    const upload = await load("src/app/api/blob-upload/route.ts", { "@vercel/blob/client": { handleUpload: async () => assert.fail("no side effects") } });
    assert.equal((await upload.POST(request({ type: "blob.generate-client-token", payload: { pathname: PATH } }, { auth: false }))).status, 401);

    const access = await load("src/app/api/access/route.ts");
    const get = (path, auth) => request(undefined, { method: "GET", path, auth });
    assert.ok(passes(open("/api/access")));
    const secret = "/api/test-only-address";
    for (const value of [undefined, "", "/api/short", "/", "/api/../x", "/signin-outside-api"]) {
      if (value === undefined) delete process.env.STUDIO_SIGN_IN_PATH; else process.env.STUDIO_SIGN_IN_PATH = value;
      for (const path of ["/api/wrong-address", secret, value || "/api/short"].filter(p => p !== "/")) assert.equal(open(path).headers.get("www-authenticate"), null, `${value}: ${path}`);
    }
    process.env.STUDIO_SIGN_IN_PATH = secret;
    assert.match(open(secret).headers.get("www-authenticate"), /Basic/);
    assert.equal(open("/api/wrong-address").headers.get("www-authenticate"), null);
    const signedIn = open(secret, { headers });
    assert.equal(signedIn.status, 303); assert.equal(signedIn.headers.get("location"), "https://studio.example/");
    assert.deepEqual(await access.GET(get("/api/access", false)).json(), { owner: false });
    assert.deepEqual(await access.GET(get("/api/access", true)).json(), { owner: true });
  } finally { delete process.env.STUDIO_PUBLIC; delete process.env.STUDIO_SIGN_IN_PATH; }
});

test("cloud export routes reject unauthorized and cross-origin requests before cloud side effects", async () => {
  let effects = 0;
  const cloud = Object.fromEntries(['createCloudExport','recentCloudExport','cancelCloudExport','publicJob','refreshCloudExport','startCloudExport','cloudDownload'].map(name=>[name,async()=>{effects++;return {id:'test'};}]));
  const overrides = {[resolve('src/lib/server/cloudExport.ts')]:cloud};
  const cases = [
    ['src/app/api/exports/route.ts','GET','/api/exports'],
    ['src/app/api/exports/route.ts','POST','/api/exports'],
    ['src/app/api/exports/[id]/route.ts','GET','/api/exports/id'],
    ['src/app/api/exports/[id]/route.ts','DELETE','/api/exports/id'],
    ['src/app/api/exports/[id]/start/route.ts','POST','/api/exports/id/start'],
    ['src/app/api/exports/[id]/download/route.ts','GET','/api/exports/id/download'],
  ];
  for(const [entry,method,path] of cases){
    const route=await load(entry,overrides),context={params:Promise.resolve({id:'id'})};
    assert.equal((await route[method](request(method==='POST'?{}:undefined,{auth:false,method,path}),context)).status,401,entry);
    if(['POST','DELETE'].includes(method))assert.equal((await route[method](request(method==='POST'?{}:undefined,{method,path,headers:{origin:'https://evil.example'}}),context)).status,403,entry);
  }
  assert.equal(effects,0);
});

test("export creation accepts large plain/gzip metadata while rejecting broken payloads before cloud side effects",async()=>{
  const accepted=[],cloud={createCloudExport:async value=>{accepted.push(value);return {job:{id:value.id}};},recentCloudExport:async()=>null};
  const route=await load('src/app/api/exports/route.ts',{[resolve('src/lib/server/cloudExport.ts')]:cloud});
  const data={id:'00000000-0000-4000-8000-000000000000',snapshot:{analysis:{original:'x'.repeat(2*1024*1024)},lyrics:'ਪੰਜਾਬ हिंदी العربية'}};
  const ordinary=request(data,{path:'/api/exports'}),gzipped=new Request(ordinary.url,{method:'POST',headers:{...Object.fromEntries(ordinary.headers),'content-encoding':'gzip'},body:gzipSync(JSON.stringify(data))});
  for(const input of [ordinary,gzipped])assert.equal((await route.POST(input)).status,201);
  assert.deepEqual(JSON.parse(JSON.stringify(accepted)),[data,data]);
  const corrupt=new Request(ordinary.url,{method:'POST',headers:gzipped.headers,body:'broken gzip'});
  assert.equal((await route.POST(corrupt)).status,400);assert.equal(accepted.length,2);
});

test("export proxy allowlist exposes only authenticated known job endpoints",async()=>{
  const {NextRequest}=require('next/server'),{proxy}=await load('src/proxy.ts');
  const headers={authorization:`Basic ${Buffer.from(`studio:${PASSWORD}`).toString('base64')}`};
  const id='db7c4a2a-0787-4bbc-8745-e9af99a5dfb5';
  for(const suffix of ['',`/${id}`,`/${id}/start`,`/${id}/download`,`/${id}/diagnostics`]){
    const url='https://studio.example/api/exports'+suffix;
    assert.equal(proxy(new NextRequest(url)).status,401);
    assert.equal(proxy(new NextRequest(url,{headers})).headers.get('x-middleware-next'),'1');
  }
  for(const suffix of ['/arbitrary','/'+id+'/secrets','/'+id+'/start/extra'])assert.equal(proxy(new NextRequest('https://studio.example/api/exports'+suffix,{headers})).status,404);
});
