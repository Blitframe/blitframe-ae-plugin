import { header, type HttpClient, type HttpResponse } from '../net/http';
import type {
  LibraryFace,
  CompositionCheck,
  Folder,
  Multipart,
  Page,
  Project,
  Render,
  Upload,
  Usage,
  Variation,
  VariationBatch,
  Version,
  VersionExport,
  ZipImport,
} from './types';

// Blitframe's REST API with the signed-in person's access token. A 401 refreshes the token once and repeats the request; a 429 waits as
// the server says, twice at most.

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryAfterSeconds: number | null = null,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface TokenSource {
  accessToken(): Promise<string>;
  // Called after a 401: refresh and answer true to try once more, or false when the person must connect again.
  rejected(): Promise<boolean>;
}

export interface CreatedProject {
  project?: Project;
  import?: ZipImport;
}

export interface EditRequest {
  variation: string;
  message: string;
  files: ({ path: string; content: string } | { path: string; uploadId: string })[];
  expectedHeadVersionId?: string | null;
  restoreFromVersionId?: string | null;
  name?: string | null;
  moveHead?: boolean;
}

export interface ImportedPackage {
  version?: Version;
  import?: ZipImport;
}

const MAX_RATE_LIMIT_WAIT_SECONDS = 30;

export class BlitframeApi {
  constructor(
    private readonly http: HttpClient,
    private readonly apiBase: string,
    private readonly tokens: TokenSource,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  listFonts(q: string, after: string | null, signal?: AbortSignal): Promise<Page<LibraryFace>> {
    return this.json('GET', '/fonts' + queryString({ q, after, limit: 50 }), undefined, { signal });
  }

  async attachmentExtensions(signal?: AbortSignal): Promise<string[]> {
    const { files } = await this.json<{ files: { extension: string; kind: string; fontLicenseRequired?: boolean }[] }>(
      'GET',
      '/files/capabilities',
      undefined,
      { signal },
    );
    return files.filter((f) => f.kind !== 'font' && !f.fontLicenseRequired).map((f) => f.extension.toLowerCase());
  }

  listFolders(after: string | null, signal?: AbortSignal): Promise<Page<Folder>> {
    return this.json('GET', '/folders' + queryString({ after, limit: 1000 }), undefined, { signal });
  }

  createFolder(name: string, idempotencyKey: string): Promise<Folder> {
    return this.json('POST', '/folders', { name }, { idempotencyKey });
  }

  renameFolder(folderId: string, name: string): Promise<Folder> {
    return this.json('PATCH', '/folders/' + folderId, { name }, {});
  }

  deleteFolder(folderId: string): Promise<void> {
    return this.json('DELETE', '/folders/' + folderId, undefined, {});
  }

  listProjects(
    query: { q?: string; exact?: boolean; before?: string | null; limit?: number; folderId?: string } = {},
    signal?: AbortSignal,
  ): Promise<Page<Project>> {
    return this.json(
      'GET',
      '/projects' +
        queryString({ q: query.q, exact: query.exact ? 'true' : undefined, before: query.before, limit: query.limit, folderId: query.folderId }),
      undefined,
      { signal },
    );
  }

  getProject(projectId: string, signal?: AbortSignal): Promise<Project> {
    return this.json('GET', '/projects/' + projectId, undefined, { signal });
  }

  async createProject(
    name: string,
    zipUploadId: string,
    fontLicenseAccepted: boolean,
    idempotencyKey: string,
    signal?: AbortSignal,
    folderId?: string | null,
  ): Promise<CreatedProject> {
    // Get the project id as soon as the import starts, so the gallery can match it to the pending upload.
    const res = await this.send(
      'POST',
      '/projects',
      { name, zipUploadId, fontLicenseAccepted, folderId: folderId ?? undefined },
      { idempotencyKey, signal, wait: 0, timeoutMs: 120_000 },
    );
    return res.status === 202 ? { import: parse(res) } : { project: parse(res) };
  }

  newProject(name: string, folderId: string | null, idempotencyKey: string): Promise<Project> {
    return this.json('POST', '/projects', { name, folderId: folderId ?? undefined }, { idempotencyKey });
  }

  renameProject(projectId: string, name: string): Promise<Project> {
    return this.json('PATCH', '/projects/' + projectId, { name }, {});
  }

  moveProject(projectId: string, folderId: string | null): Promise<Project> {
    return this.json('PATCH', '/projects/' + projectId, { folderId }, {});
  }

  copyProject(name: string, fromVersionId: string, idempotencyKey: string): Promise<Project> {
    return this.json('POST', '/projects', { name, fromVersionId }, { idempotencyKey });
  }

  deleteProject(projectId: string): Promise<void> {
    return this.json('DELETE', '/projects/' + projectId, undefined, {});
  }

  restoreVersion(projectId: string, variation: string, versionId: string, message: string, idempotencyKey: string): Promise<Version> {
    return this.json('POST', '/projects/' + projectId + '/versions', { variation, restoreFromVersionId: versionId, message }, { idempotencyKey });
  }

  listVariations(
    projectId: string,
    signal?: AbortSignal,
    query: { q?: string; after?: string | null; limit?: number } = {},
  ): Promise<Page<Variation>> {
    return this.json('GET', '/projects/' + projectId + '/variations' + queryString({ ...query, limit: query.limit ?? 20 }), undefined, { signal });
  }

  waitVariationBatch(projectId: string, batchId: string, signal?: AbortSignal): Promise<VariationBatch> {
    return this.json('GET', '/projects/' + projectId + '/variations/batch/' + encodeURIComponent(batchId), undefined, { wait: 20, signal });
  }

  listVersions(projectId: string, variation: string, before?: string | null, signal?: AbortSignal, q?: string, limit = 50): Promise<Page<Version>> {
    return this.json('GET', '/projects/' + projectId + '/versions' + queryString({ variation, before, q, limit }), undefined, { signal });
  }

  usage(signal?: AbortSignal): Promise<Usage> {
    return this.json('GET', '/usage', undefined, { signal });
  }

  getVersion(versionId: string, signal?: AbortSignal): Promise<Version> {
    return this.json('GET', '/versions/' + versionId, undefined, { signal });
  }

  compositionUrl(versionId: string, signal?: AbortSignal): Promise<string> {
    return this.fileUrl(versionId, 'data.json', signal);
  }

  async fileUrl(versionId: string, path: string, signal?: AbortSignal): Promise<string> {
    const encoded = path.split('/').map(encodeURIComponent).join('/');
    const response = await this.send('GET', '/versions/' + versionId + '/files/' + encoded, undefined, { signal });
    const url = header(response, 'location');
    if (!url || response.status < 300 || response.status >= 400) throw new Error('Download unavailable for ' + path + '.');
    return url;
  }

  editProject(projectId: string, request: EditRequest, idempotencyKey: string, signal?: AbortSignal): Promise<Version> {
    return this.json('POST', '/projects/' + projectId + '/versions', request, { idempotencyKey, signal, timeoutMs: 120_000 });
  }

  async importPackage(
    projectId: string,
    request: { zipUploadId: string; expectedHeadVersionId: string | null; fontLicenseAccepted: boolean; variation: string },
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<ImportedPackage> {
    const res = await this.send('POST', '/projects/' + projectId + '/package', request, { idempotencyKey, signal, timeoutMs: 120_000 });
    return res.status === 202 ? { import: parse(res) } : { version: parse(res) };
  }

  checkComposition(content: string, files: string[], signal?: AbortSignal): Promise<CompositionCheck> {
    return this.json('POST', '/compositions/check', { content, files }, { signal });
  }

  getImport(projectId: string, importId: string, waitSeconds: number, signal?: AbortSignal): Promise<ZipImport> {
    return this.json('GET', '/projects/' + projectId + '/package/' + importId, undefined, { wait: waitSeconds, signal });
  }

  createUpload(fileName: string, sizeBytes: number, signal?: AbortSignal, sha256?: string): Promise<Upload> {
    return this.json('POST', '/uploads', sha256 ? { fileName, sizeBytes, sha256 } : { fileName, sizeBytes }, { signal });
  }

  uploadPartUrls(uploadId: string, partNumbers: number[], signal?: AbortSignal): Promise<Multipart> {
    return this.json('POST', '/uploads/' + uploadId + '/parts', { partNumbers }, { signal });
  }

  completeUpload(uploadId: string, parts: { partNumber: number; etag: string }[] | null, signal?: AbortSignal): Promise<Upload> {
    return this.json('POST', '/uploads/' + uploadId + '/complete', parts ? { parts } : undefined, { wait: 50, signal, timeoutMs: 120_000 });
  }

  async deleteUpload(uploadId: string): Promise<void> {
    await this.send('DELETE', '/uploads/' + uploadId, undefined, {});
  }

  exportVersion(versionId: string, signal?: AbortSignal): Promise<VersionExport> {
    return this.json('POST', '/versions/' + versionId + '/export', undefined, { signal });
  }

  getExport(versionId: string, exportId: string, waitSeconds: number, signal?: AbortSignal): Promise<VersionExport> {
    return this.json('GET', '/versions/' + versionId + '/export/' + exportId, undefined, { wait: waitSeconds, signal });
  }

  listRenders(projectId: string | undefined, signal?: AbortSignal, versionId?: string, before?: string | null): Promise<Page<Render>> {
    return this.json('GET', '/renders' + queryString({ projectId, versionId, before, limit: 100 }), undefined, { signal });
  }

  createRender(versionId: string, idempotencyKey: string, signal?: AbortSignal): Promise<Render> {
    return this.json('POST', '/renders', { versionId, format: 'mp4' }, { idempotencyKey, signal });
  }

  getRender(renderId: string, waitSeconds: number, signal?: AbortSignal): Promise<Render> {
    return this.json('GET', '/renders/' + renderId, undefined, { wait: waitSeconds, signal });
  }

  private async json<T>(method: string, path: string, body: unknown, options: SendOptions): Promise<T> {
    return parse<T>(await this.send(method, path, body, options));
  }

  private async send(method: string, path: string, body: unknown, options: SendOptions): Promise<HttpResponse> {
    let refreshed = false;
    let rateLimited = 0;
    for (;;) {
      const headers: Record<string, string> = {
        Authorization: 'Bearer ' + (await this.tokens.accessToken()),
        Accept: 'application/json',
      };
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;
      // The server holds the answer for up to wait seconds, so the request may take that long plus the trip.
      if (options.wait !== undefined) headers.Prefer = 'wait=' + options.wait;
      const res = await this.http({
        method,
        url: this.apiBase + path,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: options.signal,
        timeoutMs: options.timeoutMs ?? (options.wait ? (options.wait + 30) * 1000 : 60_000),
      });
      if (res.status === 401 && !refreshed) {
        refreshed = true;
        if (await this.tokens.rejected()) continue;
      }
      if (res.status === 429 && rateLimited < 2) {
        const wait = Number(header(res, 'retry-after'));
        if (isFinite(wait) && wait >= 0 && wait <= MAX_RATE_LIMIT_WAIT_SECONDS) {
          rateLimited += 1;
          await this.sleep(wait * 1000);
          continue;
        }
      }
      if (res.status >= 400) throw toApiError(res);
      return res;
    }
  }
}

interface SendOptions {
  idempotencyKey?: string;
  wait?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
}

function parse<T>(res: HttpResponse): T {
  if (res.body.length === 0) return undefined as T;
  return JSON.parse(res.body.toString('utf8')) as T;
}

function toApiError(res: HttpResponse): ApiError {
  let code = 'http_' + res.status;
  let message = 'Blitframe answered ' + res.status + '.';
  try {
    const body = JSON.parse(res.body.toString('utf8')) as { error?: { code?: string; message?: string } };
    if (body.error?.code) code = body.error.code;
    if (body.error?.message) message = body.error.message;
  } catch {
    // not JSON: keep the status
  }
  const retry = Number(header(res, 'retry-after'));
  return new ApiError(res.status, code, message, isFinite(retry) ? retry : null);
}

function queryString(values: Record<string, string | number | null | undefined>): string {
  const parts = Object.entries(values)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(String(v)));
  return parts.length ? '?' + parts.join('&') : '';
}
