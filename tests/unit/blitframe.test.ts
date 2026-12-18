import * as fs from 'node:fs';
import * as path from 'node:path';
import yazl from 'yazl';
import { unzip } from '../../src/core/files/package';
import { afterEach, assert, describe, expect, it } from 'vitest';
import { ApiError, BlitframeApi, type TokenSource } from '../../src/core/blitframe/api';
import { fetchVersion } from '../../src/core/blitframe/fetch';
import { checkComposition, FontLicenseRequired, ImportInterrupted, publish } from '../../src/core/blitframe/publish';
import { uploadFile } from '../../src/core/blitframe/transfer';
import { createHttp, HttpCancelled, NetworkError } from '../../src/core/net/http';
import { fakeServer, json, node, tempDir, zip, type FakeServer } from './support';

const http = createHttp(node, 'test');
const servers: FakeServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
});

function tokens(sequence: string[] = ['t1', 't2']): TokenSource & { rejections: number } {
  let i = 0;
  return {
    rejections: 0,
    accessToken: async () => sequence[Math.min(i, sequence.length - 1)],
    async rejected() {
      this.rejections += 1;
      i += 1;
      return i < sequence.length;
    },
  };
}

function version(id: string, projectId: string, number: number) {
  return {
    id,
    projectId,
    number,
    parentVersionId: null,
    message: '',
    createdAt: new Date().toISOString(),
    composition: null,
    renderable: true,
    problems: [],
    warnings: ['w'],
    name: null,
  };
}

// Blitframe's /v1 and its storage, faked: uploads (single and multipart), imports, exports.
async function fakeBlitframe(options: { partSize?: number; expireFirstPart?: boolean; importAsync?: boolean } = {}) {
  const stored = new Map<string, Buffer[]>();
  let partsExpired = false;
  let uploadedZip: Buffer | null = null;
  const server: FakeServer = await fakeServer(async (req, res) => {
    const p = req.url.pathname;
    if (p.startsWith('/v1/') && req.headers.authorization !== 'Bearer t1') {
      json(res, 401, { error: { code: 'unauthorized', message: 'No.' } });
      return;
    }
    if (p === '/v1/uploads' && req.method === 'POST') {
      const { sizeBytes } = JSON.parse(req.body.toString());
      const partSize = options.partSize ?? 0;
      if (partSize && sizeBytes > partSize) {
        const count = Math.ceil(sizeBytes / partSize);
        stored.set('u1', new Array(count));
        json(res, 201, {
          id: 'u1',
          status: 'open',
          url: null,
          method: null,
          expiresAt: '',
          multipart: {
            partSize,
            partCount: count,
            urlsExpireAt: '',
            parts: Array.from({ length: count }, (_, i) => ({ partNumber: i + 1, url: server.url + '/storage/u1/' + (i + 1) })),
          },
        });
      } else {
        stored.set('u1', []);
        json(res, 201, { id: 'u1', status: 'open', url: server.url + '/storage/u1/1', method: 'PUT', expiresAt: '' });
      }
      return;
    }
    if (p.startsWith('/storage/') && req.method === 'PUT') {
      const [, , id, part] = p.split('/');
      if (options.expireFirstPart && part === '1' && !partsExpired && !req.url.search.includes('fresh')) {
        partsExpired = true;
        res.writeHead(403);
        res.end();
        return;
      }
      stored.get(id)![Number(part) - 1] = req.body;
      res.writeHead(200, { ETag: '"etag-' + part + '"' });
      res.end();
      return;
    }
    if (p === '/v1/uploads/u1/parts') {
      const { partNumbers } = JSON.parse(req.body.toString());
      json(res, 200, {
        partSize: 0,
        partCount: 0,
        urlsExpireAt: '',
        parts: partNumbers.map((n: number) => ({ partNumber: n, url: server.url + '/storage/u1/' + n + '?fresh=1' })),
      });
      return;
    }
    if (p === '/v1/uploads/u1/complete') {
      const body = req.body.length ? JSON.parse(req.body.toString()) : null;
      if (body?.parts)
        expect(body.parts.map((x: { etag: string }) => x.etag)).toEqual(body.parts.map((x: { partNumber: number }) => '"etag-' + x.partNumber + '"'));
      uploadedZip = Buffer.concat(stored.get('u1')!);
      json(res, 200, { id: 'u1', status: 'ready', url: null, method: null, expiresAt: '' });
      return;
    }
    if (p === '/v1/uploads/u1' && req.method === 'DELETE') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (p === '/v1/projects' && req.method === 'POST') {
      const body = JSON.parse(req.body.toString());
      expect(req.headers['idempotency-key']).toMatch(/^[0-9a-f]{32}$/);
      if (options.importAsync) {
        json(res, 202, { id: 'i1', projectId: 'p1', status: 'importing', versionId: null, error: null, createdAt: '', finishedAt: null });
        return;
      }
      json(res, 201, { id: 'p1', name: body.name, createdAt: '', headVersionId: 'v1', renderable: true, copiedFromVersionId: null });
      return;
    }
    if (p === '/v1/projects/p1/package/i1') {
      expect(req.headers.prefer).toBe('wait=50');
      json(res, 200, { id: 'i1', projectId: 'p1', status: 'succeeded', versionId: 'v1', error: null, createdAt: '', finishedAt: '' });
      return;
    }
    if (p === '/v1/projects/p1/package' && req.method === 'POST') {
      const body = JSON.parse(req.body.toString());
      if (body.expectedHeadVersionId === 'stale') {
        json(res, 409, { error: { code: 'head_moved', message: 'The head moved.' } });
        return;
      }
      json(res, 201, version('v2', 'p1', 2));
      return;
    }
    if (p === '/v1/versions/v1') {
      json(res, 200, version('v1', 'p1', 1));
      return;
    }
    if (p === '/v1/versions/v1/export' && req.method === 'POST') {
      json(res, 202, {
        id: 'e1',
        versionId: 'v1',
        status: 'building',
        fileName: 'p.zip',
        url: null,
        sizeBytes: null,
        error: null,
        createdAt: '',
        finishedAt: null,
        expiresAt: '',
      });
      return;
    }
    if (p === '/v1/versions/v1/export/e1') {
      json(res, 200, {
        id: 'e1',
        versionId: 'v1',
        status: 'ready',
        fileName: 'p.zip',
        url: server.url + '/files/p.zip',
        sizeBytes: null,
        error: null,
        createdAt: '',
        finishedAt: '',
        expiresAt: '',
      });
      return;
    }
    if (p === '/files/p.zip') {
      const archive = new yazl.ZipFile();
      archive.addBuffer(Buffer.from('{"nm":"From Blitframe","layers":[]}'), 'data.json');
      archive.addBuffer(Buffer.alloc(5000, 1), 'images/a.png');
      archive.end();
      const chunks: Buffer[] = [];
      for await (const c of archive.outputStream) chunks.push(c as Buffer);
      const body = Buffer.concat(chunks);
      res.writeHead(200, { 'Content-Length': String(body.length) });
      res.end(body);
      return;
    }
    if (p === '/v1/compositions/check' && req.method === 'POST') {
      const files: string[] = JSON.parse(req.body.toString()).files;
      const missing = [
        { name: 'Brand-Bold', family: 'Brand', style: 'Bold', path: 'fonts/Brand-Bold.ttf' },
        { name: 'Gone', family: 'Gone', style: 'Regular', path: 'fonts/Gone-Regular.ttf' },
      ].filter((f) => !files.includes('fonts/Brand-Bold.otf') || f.name !== 'Brand-Bold');
      json(res, 200, { renderable: false, problems: ['p'], warnings: ['w'], composition: null, missingFonts: missing });
      return;
    }
    if (p === '/v1/projects' && req.method === 'GET') {
      json(res, 429, { error: { code: 'rate_limited', message: 'Slow down.' } }, { 'Retry-After': '0' });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  servers.push(server);
  return { server, uploaded: () => uploadedZip, api: (t = tokens(['t1'])) => new BlitframeApi(http, server.url + '/v1', t, async () => undefined) };
}

function exportFolder(withFonts = false): string {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'data.json'), '{"nm":"Sale","layers":[]}');
  fs.mkdirSync(path.join(dir, 'images'));
  fs.writeFileSync(path.join(dir, 'images', 'img_0.png'), Buffer.alloc(300_000, 3));
  if (withFonts) {
    fs.mkdirSync(path.join(dir, 'fonts'));
    fs.writeFileSync(path.join(dir, 'fonts', 'Inter.ttf'), 'font');
  }
  return path.join(dir, 'data.json');
}

describe('Blitframe API', () => {
  it('sends search and cursor parameters without following later pages in the background', async () => {
    const server = await fakeServer(async (_req, res) => json(res, 200, { items: [], next: 'more' }));
    servers.push(server);
    const api = new BlitframeApi(http, server.url + '/v1', tokens(), async () => undefined);
    const q = 'A & B #2';
    const before = 'older+/=';
    await api.listProjects({ q, exact: true, limit: 20, before });
    await api.listFonts(q, before);
    expect((await api.listVariations('p1', undefined, { q, after: before })).next).toBe('more');
    await api.waitVariationBatch('p1', 'batch1');
    await api.listVersions('p1', 'main', before, undefined, q);
    await api.listRenders('p1', undefined, 'v1', before);
    expect(
      server.requests.map((r) => {
        const url = new URL(r.url, server.url);
        return [url.pathname, Object.fromEntries(url.searchParams)];
      }),
    ).toEqual([
      ['/v1/projects', { q, exact: 'true', limit: '20', before }],
      ['/v1/fonts', { q, after: before, limit: '50' }],
      ['/v1/projects/p1/variations', { q, after: before, limit: '20' }],
      ['/v1/projects/p1/variations/batch/batch1', {}],
      ['/v1/projects/p1/versions', { variation: 'main', before, q, limit: '50' }],
      ['/v1/renders', { projectId: 'p1', versionId: 'v1', before, limit: '100' }],
    ]);
  });

  it('files projects in folders and takes them out', async () => {
    const server = await fakeServer(async (_req, res) => json(res, 200, { items: [], next: null }));
    servers.push(server);
    const api = new BlitframeApi(http, server.url + '/v1', tokens(), async () => undefined);
    await api.listFolders('cursor');
    await api.createFolder('Summer', 'k1');
    await api.renameFolder('f1', 'Winter');
    await api.deleteFolder('f1');
    await api.listProjects({ folderId: 'f1' });
    await api.newProject('Sale', 'f1', 'k2');
    await api.newProject('Sale', null, 'k3');
    await api.createProject('Sale', 'u1', false, 'k4', undefined, 'f1');
    await api.moveProject('p1', 'f1');
    await api.moveProject('p1', null);
    expect(server.requests.map((r) => [r.method, r.url, r.body.length ? JSON.parse(r.body.toString()) : null])).toEqual([
      ['GET', '/v1/folders?after=cursor&limit=1000', null],
      ['POST', '/v1/folders', { name: 'Summer' }],
      ['PATCH', '/v1/folders/f1', { name: 'Winter' }],
      ['DELETE', '/v1/folders/f1', null],
      ['GET', '/v1/projects?folderId=f1', null],
      ['POST', '/v1/projects', { name: 'Sale', folderId: 'f1' }],
      ['POST', '/v1/projects', { name: 'Sale' }],
      ['POST', '/v1/projects', { name: 'Sale', zipUploadId: 'u1', fontLicenseAccepted: false, folderId: 'f1' }],
      ['PATCH', '/v1/projects/p1', { folderId: 'f1' }],
      ['PATCH', '/v1/projects/p1', { folderId: null }],
    ]);
  });

  it('refreshes once on a 401 and repeats the request', async () => {
    const fake = await fakeBlitframe();
    const t = tokens(['stale', 't1']);
    const v = await fake.api(t).getVersion('v1');
    expect(v.number).toBe(1);
    expect(t.rejections).toBe(1);
  });

  it('waits as told on a 429, then reports the error code', async () => {
    const fake = await fakeBlitframe();
    const err = await fake
      .api()
      .listProjects()
      .catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 429, code: 'rate_limited', message: 'Slow down.' });
    expect(fake.server.requests.filter((r) => r.url.startsWith('/v1/projects')).length).toBe(3);
  });

  it('reports the server error code and message', async () => {
    const fake = await fakeBlitframe();
    await expect(
      fake.api().importPackage('p1', { zipUploadId: 'u1', expectedHeadVersionId: 'stale', fontLicenseAccepted: false, variation: 'main' }, 'k'),
    ).rejects.toMatchObject({ status: 409, code: 'head_moved' });
  });
});

describe('transfers', () => {
  it('uploads in parts, renews an expired part link, and completes with every ETag', async () => {
    const fake = await fakeBlitframe({ partSize: 1000, expireFirstPart: true });
    const file = path.join(tempDir(), 'big.bin');
    const bytes = Buffer.from(Array.from({ length: 2500 }, (_, i) => i % 251));
    fs.writeFileSync(file, bytes);
    const progress: number[] = [];
    const upload = await uploadFile({ node, http, api: fake.api() }, file, 'big.bin', { onProgress: (p) => progress.push(p.sent) });
    expect(upload.status).toBe('ready');
    expect(fake.uploaded()).toEqual(bytes);
    expect(progress).toEqual([1000, 2000, 2500]);
    expect(fake.server.requests.some((r) => r.url === '/v1/uploads/u1/parts')).toBe(true);
  });

  it('stops when cancelled and discards the open upload', async () => {
    const fake = await fakeBlitframe({ partSize: 1000 });
    const file = path.join(tempDir(), 'big.bin');
    fs.writeFileSync(file, Buffer.alloc(3000));
    const controller = new AbortController();
    await expect(
      uploadFile({ node, http, api: fake.api() }, file, 'big.bin', { signal: controller.signal, onProgress: () => controller.abort() }),
    ).rejects.toBeInstanceOf(HttpCancelled);
    await new Promise((r) => setTimeout(r, 50));
    expect(fake.server.requests.some((r) => r.method === 'DELETE' && r.url === '/v1/uploads/u1')).toBe(true);
  });
});

describe('publish', () => {
  it('pins a replacement only in the uploaded copy, keeping the AE declaration and local file', async () => {
    const fake = await fakeBlitframe();
    const file = exportFolder();
    const original = { fName: 'Brand-Bold', fFamily: 'Brand', fStyle: 'Bold' };
    const content = JSON.stringify({ fonts: { list: [original] } });
    fs.writeFileSync(file, content);
    await publish(
      { node, zip, http, api: fake.api() },
      file,
      { kind: 'new', name: 'Sale' },
      { fontLicenseAccepted: false, replacements: new Map([['Brand-Bold', 'inter-bold']]) },
    );
    const folder = tempDir();
    const packed = path.join(folder, 'download.zip');
    fs.writeFileSync(packed, fake.uploaded()!);
    const unpacked = await unzip(node, zip, packed, path.join(folder, 'new'));
    expect(JSON.parse(fs.readFileSync(path.join(unpacked, 'data.json'), 'utf8')).fonts.list).toEqual([
      { ...original, blitframeReplacement: 'inter-bold' },
    ]);
    expect(fs.readFileSync(file, 'utf8')).toBe(content);
  });

  it('sends an export as a new project and reads back its version', async () => {
    const fake = await fakeBlitframe();
    const steps: string[] = [];
    const published = await publish(
      { node, zip, http, api: fake.api() },
      exportFolder(),
      { kind: 'new', name: 'Sale' },
      {
        fontLicenseAccepted: false,
        onProgress: (p) => steps.push(p.step),
      },
    );
    expect(published).toMatchObject({ projectId: 'p1', version: { id: 'v1', number: 1 } });
    expect([...new Set(steps)]).toEqual(['zipping', 'uploading', 'importing']);
    const entries: string[] = [];
    const zipFile = path.join(tempDir(), 'check.zip');
    fs.writeFileSync(zipFile, fake.uploaded()!);
    await new Promise<void>((resolve) =>
      zip.yauzl.open(zipFile, { lazyEntries: false }, (_err, z) => {
        z!.on('entry', (e) => entries.push(e.fileName));
        z!.on('end', () => resolve());
      }),
    );
    expect(entries.sort()).toEqual(['data.json', 'images/img_0.png', 'version.blitframe']);
  });

  it('waits for an import that answered 202', async () => {
    const fake = await fakeBlitframe({ importAsync: true });
    const published = await publish(
      { node, zip, http, api: fake.api() },
      exportFolder(),
      { kind: 'new', name: 'Sale' },
      { fontLicenseAccepted: false },
    );
    expect(published.version.id).toBe('v1');
  });

  it('recovers a lost creation response and interrupted import without repeating the upload', async () => {
    const fake = await fakeBlitframe({ importAsync: true });
    const lost = new Set(['/v1/projects', '/v1/projects/p1/package/i1']);
    const api = new BlitframeApi(
      async (request) => {
        const response = await http(request);
        if (lost.delete(new URL(request.url).pathname)) throw new NetworkError('Lost response');
        return response;
      },
      fake.server.url + '/v1',
      tokens(),
    );
    const options = { fontLicenseAccepted: false };
    const first = await publish({ node, zip, http, api }, exportFolder(), { kind: 'new', name: 'Sale' }, options).catch((err: unknown) => err);
    assert(first instanceof ImportInterrupted);
    const second = await first.resume().catch((err: unknown) => err);
    assert(second instanceof ImportInterrupted);
    await expect(second.resume()).resolves.toMatchObject({ projectId: 'p1', version: { id: 'v1' } });
    const creates = fake.server.requests.filter((r) => r.url === '/v1/projects');
    expect(creates).toHaveLength(2);
    expect(creates[0].headers.prefer).toBe('wait=0');
    expect(creates[0].headers['idempotency-key']).toEqual(creates[1].headers['idempotency-key']);
    expect(creates[0].body).toEqual(creates[1].body);
    expect(fake.server.requests.filter((r) => r.url === '/v1/uploads')).toHaveLength(1);
  });

  it('updates an existing project', async () => {
    const fake = await fakeBlitframe();
    const published = await publish(
      { node, zip, http, api: fake.api() },
      exportFolder(),
      { kind: 'existing', projectId: 'p1', variation: 'main', expectedHeadVersionId: 'v1' },
      { fontLicenseAccepted: false },
    );
    expect(published.version.number).toBe(2);
  });

  it('leaves out a fonts folder an earlier export left beside data.json', async () => {
    const fake = await fakeBlitframe();
    await publish({ node, zip, http, api: fake.api() }, exportFolder(true), { kind: 'new', name: 'Sale' }, { fontLicenseAccepted: false });
    const entries: string[] = [];
    const zipFile = path.join(tempDir(), 'stale.zip');
    fs.writeFileSync(zipFile, fake.uploaded()!);
    await new Promise<void>((resolve) =>
      zip.yauzl.open(zipFile, { lazyEntries: false }, (_err, z) => {
        z!.on('entry', (e) => entries.push(e.fileName));
        z!.on('end', () => resolve());
      }),
    );
    expect(entries.sort()).toEqual(['data.json', 'images/img_0.png', 'version.blitframe']);
  });
});

describe('check', () => {
  it('sends data.json with the paths of the files beside it, and uploads nothing', async () => {
    const fake = await fakeBlitframe();

    const { check, fonts } = await checkComposition({ node, api: fake.api() }, exportFolder(true), []);

    expect(check).toMatchObject({ renderable: false, problems: ['p'], warnings: ['w'] });
    expect(fonts).toEqual([]);
    const sent = fake.server.requests.filter((r) => r.url === '/v1/compositions/check');
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0].body.toString())).toEqual({ content: '{"nm":"Sale","layers":[]}', files: ['images/img_0.png'] });
    expect(fake.server.requests.some((r) => r.url.startsWith('/v1/uploads') || r.url.startsWith('/storage'))).toBe(false);
  });

  it('sends along the fonts Blitframe lacks that this computer has, under the names Blitframe gives them', async () => {
    const fake = await fakeBlitframe();
    const brand = path.join(tempDir(), 'brand.OTF');
    fs.writeFileSync(brand, 'font');
    const other = path.join(tempDir(), 'black.otf');
    fs.writeFileSync(other, 'other font');
    const local = [
      { name: 'Brand-Bold', family: 'Brand', style: 'Black', path: other },
      { name: 'Brand-Bold', family: 'Brand', style: 'Bold', path: brand },
      { name: 'Inter-Regular', family: 'Inter', style: 'Regular', path: brand },
    ];

    const { check, fonts } = await checkComposition({ node, api: fake.api() }, exportFolder(), local);

    expect(fonts).toEqual([{ name: 'Brand-Bold', label: 'Brand Bold', full: brand, rel: 'fonts/Brand-Bold.otf', size: 4 }]);
    expect(check.missingFonts.map((f) => f.name)).toEqual(['Gone']);
    const sent = fake.server.requests.filter((r) => r.url === '/v1/compositions/check').map((r) => JSON.parse(r.body.toString()).files);
    expect(sent).toEqual([['images/img_0.png'], ['images/img_0.png', 'fonts/Brand-Bold.otf']]);
  });

  it('still answers when a font file After Effects named is gone', async () => {
    const fake = await fakeBlitframe();
    const local = [{ name: 'Brand-Bold', family: 'Brand', style: 'Bold', path: path.join(tempDir(), 'uninstalled.otf') }];

    const { check, fonts } = await checkComposition({ node, api: fake.api() }, exportFolder(), local);

    expect(fonts).toEqual([]);
    expect(check.missingFonts.map((f) => f.name)).toEqual(['Brand-Bold', 'Gone']);
  });

  it('keeps the first answer, without fonts, when the second check fails or the server names no missing fonts', async () => {
    const brand = path.join(tempDir(), 'brand.otf');
    fs.writeFileSync(brand, 'font');
    const local = [{ name: 'Brand-Bold', family: 'Brand', style: 'Bold', path: brand }];
    const missing = [{ name: 'Brand-Bold', family: 'Brand', style: 'Bold', path: 'fonts/Brand-Bold.ttf' }];
    let calls = 0;
    const failsSecond = {
      checkComposition: async () => {
        calls += 1;
        if (calls > 1) throw new Error('Blitframe could not be reached.');
        return { renderable: false, problems: ['font'], warnings: [], missingFonts: missing };
      },
    } as unknown as BlitframeApi;
    const older = {
      checkComposition: async () => ({ renderable: true, problems: [], warnings: [] }),
    } as unknown as BlitframeApi;

    const first = await checkComposition({ node, api: failsSecond }, exportFolder(), local);
    const old = await checkComposition({ node, api: older }, exportFolder(), local);

    expect(first).toEqual({ check: { renderable: false, problems: ['font'], warnings: [], missingFonts: missing }, fonts: [] });
    expect(old.fonts).toEqual([]);
  });

  it('puts the fonts in the upload once the licence is accepted', async () => {
    const fake = await fakeBlitframe();
    const brand = path.join(tempDir(), 'brand.otf');
    fs.writeFileSync(brand, 'font');
    const fonts = [{ name: 'Brand-Bold', label: 'Brand Bold', full: brand, rel: 'fonts/Brand-Bold.otf', size: 4 }];

    await expect(
      publish({ node, zip, http, api: fake.api() }, exportFolder(), { kind: 'new', name: 'Sale' }, { fontLicenseAccepted: false, fonts }),
    ).rejects.toBeInstanceOf(FontLicenseRequired);
    await publish({ node, zip, http, api: fake.api() }, exportFolder(), { kind: 'new', name: 'Sale' }, { fontLicenseAccepted: true, fonts });

    const entries: string[] = [];
    const zipFile = path.join(tempDir(), 'fonts.zip');
    fs.writeFileSync(zipFile, fake.uploaded()!);
    await new Promise<void>((resolve) =>
      zip.yauzl.open(zipFile, { lazyEntries: false }, (_err, z) => {
        z!.on('entry', (e) => entries.push(e.fileName));
        z!.on('end', () => resolve());
      }),
    );
    expect(entries.sort()).toEqual(['data.json', 'fonts/Brand-Bold.otf', 'images/img_0.png', 'version.blitframe']);
  });
});

describe('fetch', () => {
  it('downloads a version into a folder that stays', async () => {
    const fake = await fakeBlitframe();
    const target = path.join(tempDir(), 'Blitframe imports', 'Sale');
    const root = await fetchVersion({ node, zip, api: fake.api() }, 'v1', target);
    expect(root).toBe(path.resolve(target));
    expect(fs.readFileSync(path.join(root, 'data.json'), 'utf8')).toContain('From Blitframe');
    expect(fs.statSync(path.join(root, 'images', 'a.png')).size).toBe(5000);
  });
});
