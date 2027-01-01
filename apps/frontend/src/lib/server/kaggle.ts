// Wire contract: official kagglesdk 0.1.37, kernels.KernelsApiService.
// Keep this module server-side. Tokens never belong in notebook source or logs.
export type KaggleRun = { owner: string; slug: string; version: number };
type Transport = typeof fetch;
const API = 'https://api.kaggle.com/v1/kernels.KernelsApiService/';
const READ_METHODS = new Set(['GetKernel', 'GetKernelSessionStatus', 'ListKernelSessionOutput', 'GetAcceleratorQuotaStatistics']);
const METHODS = new Set([...READ_METHODS, 'SaveKernel', 'CancelKernelSession', 'GetKernelSessionLogsStream', 'DownloadKernelOutput']);
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export class KaggleError extends Error {
  status: number;
  ambiguous: boolean;
  constructor(message: string, status = 502, ambiguous = false) {
    super(message); this.status = status; this.ambiguous = ambiguous;
  }
}

function safeMessage(value: unknown) {
  return String(value || 'Kaggle request failed').replace(/KGAT_[\w-]+/g, '[redacted]').slice(0, 240);
}

async function boundedJSON(response: Response, maximum = 4 * 1024 * 1024): Promise<Record<string, any>> {
  if (!response.headers.get('content-type')?.includes('application/json')) {
    await response.body?.cancel();
    throw new KaggleError('Kaggle returned a non-JSON response', response.ok ? 502 : response.status);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new KaggleError('Kaggle response was empty');
  const parts: Uint8Array[] = []; let bytes = 0;
  try {
    for (;;) {
      const result = await reader.read(); if (result.done) break;
      bytes += result.value.byteLength;
      if (bytes > maximum) throw new KaggleError('Kaggle response exceeded the safety limit');
      parts.push(result.value);
    }
    const text = Buffer.concat(parts).toString('utf8');
    let value;
    try { value = JSON.parse(text); } catch { throw new KaggleError('Kaggle returned invalid JSON'); }
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new KaggleError('Kaggle response shape was invalid');
    return value;
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

export function safeKaggleOutputURL(value: string): URL {
  const url = new URL(value);
  // Signed storage URLs are fetched WITHOUT the Kaggle authorization header.
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !(url.hostname === 'storage.googleapis.com' || url.hostname === 'www.kaggleusercontent.com' || url.hostname.endsWith('.googleusercontent.com'))) {
    throw new KaggleError('Kaggle returned an untrusted output host');
  }
  return url;
}

export class KaggleApi {
  private token: string;
  private owner: string;
  private transport: Transport;
  constructor({ token, owner, transport = fetch }: { token: string; owner: string; transport?: Transport }) {
    if (!/^KGAT_[A-Za-z0-9_-]{20,}$/.test(token || '')) throw new KaggleError('Kaggle API token is not configured', 503);
    if (!/^[a-z0-9][a-z0-9_-]{1,49}$/.test(owner || '')) throw new KaggleError('Kaggle owner is not configured', 503);
    this.token = token; this.owner = owner; this.transport = transport;
  }
  private reference(run: KaggleRun) {
    if (run.owner !== this.owner || !SLUG.test(run.slug) || !Number.isSafeInteger(run.version) || run.version < 1) {
      throw new KaggleError('An owned, exact Kaggle run version is required', 400);
    }
    // Official API expects v7, while submission responses return the number 7.
    // A bare numeric label returns 404; never fall back to the latest run.
    return { userName: run.owner, kernelSlug: run.slug, versionLabel: `v${run.version}` };
  }
  private async response(method: string, payload: Record<string, unknown>, signal?: AbortSignal, redirect: 'error' | 'manual' = 'error') {
    if (!METHODS.has(method)) throw new KaggleError('Unsupported Kaggle operation', 400);
    const abort = signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000);
    try {
      return await this.transport(API + method, {
        method: 'POST', redirect, cache: 'no-store', signal: abort,
        headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json', 'User-Agent': 'LyricsVideoPersonalExport/1' },
        body: JSON.stringify(payload),
      });
    } catch {
      // Save may have succeeded remotely. Never blindly retry a submission.
      throw new KaggleError('Cannot reach Kaggle. Reconcile the owned run before submitting again.', 502, method === 'SaveKernel');
    }
  }
  private async rpc(method: string, payload: Record<string, unknown>, signal?: AbortSignal) {
    const response = await this.response(method, payload, signal);
    if (!response.ok) {
      await response.body?.cancel();
      const label = response.status === 401 ? 'Kaggle authentication failed' : response.status === 403 ? method==='GetKernelSessionStatus'?'Kaggle refused the status check (HTTP 403). This does not confirm the export stopped.':'Kaggle refused access (HTTP 403). Permissions or temporary availability may be responsible.' : response.status === 429 ? 'Kaggle quota or rate limit reached' : `Kaggle returned HTTP ${response.status}`;
      throw new KaggleError(label, response.status, method === 'SaveKernel' && (response.status >= 500 || response.status === 408));
    }
    const value = await boundedJSON(response);
    if (typeof value.code === 'number' && value.code >= 400) throw new KaggleError(safeMessage(value.message), value.code);
    if (value.error || value.errorMessage) {
      const message = safeMessage(value.error || value.errorMessage);
      // SaveKernel returns HTTP 200 with this explicit refusal when all batch slots are occupied.
      const capacity = method === 'SaveKernel' && /^Maximum batch (?:CPU|GPU) session count of \d+ reached\.?$/i.test(message);
      throw new KaggleError(message, capacity ? 429 : 502);
    }
    return value;
  }
  kernel(run: KaggleRun, signal?: AbortSignal) { return this.rpc('GetKernel', this.reference(run), signal); }
  async status(run: KaggleRun, signal?: AbortSignal) {
    const value = await this.rpc('GetKernelSessionStatus', this.reference(run), signal);
    // Protobuf JSON omits the default enum value (QUEUED = 0).
    const status = value.status ?? 'QUEUED';
    if (!['QUEUED', 'RUNNING', 'COMPLETE', 'ERROR', 'CANCEL_REQUESTED', 'CANCEL_ACKNOWLEDGED', 'NEW_SCRIPT'].includes(status)) throw new KaggleError('Kaggle returned an unknown job state');
    return { ...value, status };
  }
  quota(signal?: AbortSignal) { return this.rpc('GetAcceleratorQuotaStatistics', {}, signal); }
  outputs(run: KaggleRun, pageToken?: string, signal?: AbortSignal) {
    if (pageToken && pageToken.length > 4096) throw new KaggleError('Invalid Kaggle page token', 400);
    return this.rpc('ListKernelSessionOutput', { ...this.reference(run), pageSize: 50, ...(pageToken ? { pageToken } : {}) }, signal);
  }
  async logs(run: KaggleRun, signal?: AbortSignal) {
    const response = await this.response('GetKernelSessionLogsStream', { ...this.reference(run), waitForLogsUrlSeconds: 5 }, signal);
    if (!response.ok) { await response.body?.cancel(); throw new KaggleError(`Kaggle logs returned HTTP ${response.status}`, response.status); }
    return response;
  }
  async logsBySession(sessionId: number, signal?: AbortSignal) {
    if (!Number.isSafeInteger(sessionId) || sessionId < 1) throw new KaggleError('Invalid Kaggle session', 400);
    const response = await this.response('GetKernelSessionLogsStream', { kernelSessionId: sessionId, waitForLogsUrlSeconds: 5 }, signal);
    if (!response.ok) { await response.body?.cancel(); throw new KaggleError(`Kaggle logs returned HTTP ${response.status}`, response.status); }
    return response;
  }
  async outputLocation(run: KaggleRun, filePath = '', signal?: AbortSignal) {
    this.reference(run);
    if (filePath.startsWith('/') || filePath.includes('\\') || filePath.split('/').some(p => p === '..' || p === '.')) throw new KaggleError('Invalid output path', 400);
    const response = await this.response('DownloadKernelOutput', { ownerSlug: run.owner, kernelSlug: run.slug, versionNumber: run.version, ...(filePath ? { filePath } : {}) }, signal, 'manual');
    const location = response.headers.get('location'); await response.body?.cancel();
    if (![301, 302, 303, 307, 308].includes(response.status) || !location) throw new KaggleError('Kaggle has not published this version’s output location', response.ok ? 502 : response.status);
    return safeKaggleOutputURL(location);
  }
  async ownedSessionId(run: KaggleRun, signal?: AbortSignal): Promise<number> {
    this.reference(run);
    // Before allocation Kaggle returns its own download_zip redirect, rather
    // than a signed /kf/ output URL. Inspect this owned-version identity only;
    // never follow it or expand the media download host/credential allowlist.
    const response=await this.response('DownloadKernelOutput',{ownerSlug:run.owner,kernelSlug:run.slug,versionNumber:run.version},signal,'manual');
    const location=response.headers.get('location');await response.body?.cancel();
    if(![301,302,303,307,308].includes(response.status)||!location)throw new KaggleError('Kaggle session identity is not ready',502);
    let url:URL;try{url=new URL(location);}catch{throw new KaggleError('Invalid Kaggle session redirect');}
    let match:RegExpExecArray|null=null;
    if(url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&!url.hash){
      if(url.hostname==='api.kaggle.com'&&!url.search)match=/^\/v1\/kernels\/output\/download_zip\/([1-9]\d*)$/.exec(url.pathname);
      else {safeKaggleOutputURL(location);match=/^\/kf\/([1-9]\d*)\//.exec(url.pathname);}
    }
    const id=Number(match?.[1]);if(!Number.isSafeInteger(id)||id<1)throw new KaggleError('Cannot verify the owned Kaggle session redirect');
    return id;
  }
  async submit({ slug, title, notebook, datasetSources, gpu = false, timeout = 900 }: {
    slug: string; title: string; notebook: Record<string, any>; datasetSources: string[]; gpu?: boolean; timeout?: number;
  }, signal?: AbortSignal): Promise<KaggleRun> {
    if (typeof gpu !== 'boolean' || !SLUG.test(slug) || title.length > 50 || !title || !Number.isSafeInteger(timeout) || timeout < 60 || timeout > 43_200) throw new KaggleError('Invalid Kaggle submission', 400);
    if (!Array.isArray(notebook.cells) || datasetSources.some(x => !x.startsWith(this.owner + '/') || x.split('/').length !== 2 || !SLUG.test(x.split('/')[1]))) throw new KaggleError('Only owned private export inputs are allowed', 400);
    const text = JSON.stringify({ ...notebook, cells: notebook.cells.map((cell: Record<string, any>) => ({ ...cell, source: Array.isArray(cell.source) ? cell.source.join('') : cell.source, ...(cell.cell_type === 'code' ? { outputs: [], execution_count: null } : {}) })) });
    if (Buffer.byteLength(text) >= 1_000_000) throw new KaggleError('Notebook exceeds Kaggle\u2019s 1 MB source limit. Rebuild the export renderer.', 400);
    let result;
    try {
      result = await this.rpc('SaveKernel', {
        slug: `${this.owner}/${slug}`, newTitle: title, text, language: 'python', kernelType: 'notebook',
        isPrivate: true, enableInternet: true, enableGpu: gpu, enableTpu: false,
        ...(gpu ? { machineShape: 'NvidiaTeslaT4' } : {}), datasetDataSources: datasetSources,
        sessionTimeoutSeconds: timeout,
      }, signal);
    } catch (error) {
      // An unreadable acknowledgement can follow a successful launch too.
      // Preserve explicit client rejections, but reconcile every uncertain save.
      if (error instanceof KaggleError && error.status >= 400 && error.status < 500 && error.status !== 408) throw error;
      throw new KaggleError(error instanceof KaggleError ? error.message : 'Kaggle submission acknowledgement failed', error instanceof KaggleError ? error.status : 502, true);
    }
    const invalid = ['invalidTags', 'invalidDatasetSources', 'invalidCompetitionSources', 'invalidKernelSources', 'invalidModelSources'].some(k => result[k]?.length);
    const reference = String(result.ref || '').replace(/^\/code\//, '');
    if (invalid || reference !== `${this.owner}/${slug}` || !Number.isSafeInteger(result.versionNumber) || result.versionNumber < 1) {
      throw new KaggleError('Kaggle submission identity or inputs were rejected; reconcile before retrying', 502, true);
    }
    return { owner: this.owner, slug, version: result.versionNumber };
  }
  // The coordinator must obtain this ID from the owned run, never from browser input.
  cancelOwnedSession(sessionId: number, signal?: AbortSignal) {
    if (!Number.isSafeInteger(sessionId) || sessionId < 1) throw new KaggleError('Invalid owned Kaggle session', 400);
    return this.rpc('CancelKernelSession', { kernelSessionId: sessionId }, signal);
  }
  async download(url: string, signal?: AbortSignal, range?: string) {
    let parsed = safeKaggleOutputURL(url);
    for (let hop = 0; hop < 4; hop++) {
      const response = await this.transport(parsed, { redirect: 'manual', cache: 'no-store', signal, ...(range ? { headers: { Range: range } } : {}) });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location'); await response.body?.cancel();
        if (!location) throw new KaggleError('Kaggle output redirect is missing its destination');
        parsed = safeKaggleOutputURL(new URL(location, parsed).href); continue;
      }
      if (!response.ok || !response.body) { await response.body?.cancel(); throw new KaggleError('Kaggle output download failed; refresh the signed link', response.status); }
      return response;
    }
    throw new KaggleError('Too many Kaggle output redirects');
  }
}
