import { describe, expect, it } from 'vitest';
import { CompositionCache } from '../../src/core/blitframe/compositionCache';
import { ProjectMirror } from '../../src/core/blitframe/mirror';
import type { Version } from '../../src/core/blitframe/types';
import type { HttpClient } from '../../src/core/net/http';
import { fakeServer, node, tempDir } from './support';

const sha = (content: string | Buffer) => node.crypto.createHash('sha256').update(content).digest('hex');

function version(id: string, projectId: string, files: Record<string, string | Buffer>, number = 1): Version {
  return {
    id,
    projectId,
    parentVersionId: null,
    number,
    message: '',
    createdAt: '2026-12-16T00:00:00Z',
    composition: null,
    renderable: true,
    problems: [],
    warnings: [],
    name: null,
    files: Object.entries(files).map(([path, content]) => ({ path, sha256: sha(content) })),
  };
}

describe('project mirror', () => {
  it('keeps one data.json per variation pointing at files on this computer, downloads only cloud-only assets, and deletes with the project', async () => {
    const root = tempDir();
    const footage = tempDir('bf-footage-');
    const hero = node.path.join(footage, 'hero.png');
    node.fs.writeFileSync(hero, 'hero bytes');
    const cloudOnly = Buffer.from('made in the cloud');
    const data = JSON.stringify({
      assets: [
        { id: 'image_0', u: 'images/', p: 'img_0.png' },
        { id: 'image_1', u: 'images/', p: 'genai.png' },
        { id: 'comp_0', layers: [] },
      ],
      layers: [],
    });
    const v1 = version('version-1', 'sunday', { 'data.json': data, 'images/img_0.png': 'hero bytes', 'images/genai.png': cloudOnly });
    const server = await fakeServer((req, res) => {
      res.writeHead(200);
      res.end(req.url.pathname.endsWith('genai.png') ? cloudOnly : data);
    });
    const cache = new CompositionCache(node, root, 'ws');
    const mirror = new ProjectMirror(node, root, 'ws', cache);
    const api = {
      getVersion: async () => v1,
      compositionUrl: async () => server.url + '/data.json',
      fileUrl: async (_id: string, path: string) => server.url + '/' + path,
    };
    try {
      mirror.learn('sunday', { 'images/img_0.png': hero });
      const signal = new AbortController().signal;
      const first = await mirror.prepare(api, { projectId: 'sunday', id: 'version-1', variation: 'main' }, signal);
      expect(first?.file).toBe(node.path.join(mirror.projectFolder('sunday'), 'main', 'data.json'));
      expect(first?.fetched).toBe(1);
      expect(first?.unresolved).toEqual([]);
      const local = JSON.parse(node.fs.readFileSync(first!.file, 'utf8'));
      expect(local.assets[0]).toEqual({ id: 'image_0', u: '', p: hero.replace(/\\/g, '/') });
      expect(local.assets[1].p).toBe(node.path.join(mirror.projectFolder('sunday'), 'assets', 'images', 'genai.png').replace(/\\/g, '/'));
      expect(node.fs.readFileSync(local.assets[1].p)).toEqual(cloudOnly);
      expect(server.requests.map((r) => r.url)).toEqual(['/data.json', '/images/genai.png']);

      const second = await mirror.prepare(api, { projectId: 'sunday', id: 'version-1', variation: 'v1-1x1' }, signal);
      expect(second?.hit).toBe(true);
      expect(second?.fetched).toBe(0);
      expect(server.requests).toHaveLength(2);
      expect(node.fs.existsSync(first!.file)).toBe(true);

      mirror.remove('sunday');
      expect(node.fs.existsSync(mirror.projectFolder('sunday'))).toBe(false);
    } finally {
      await server.close();
      node.fs.rmSync(root, { recursive: true, force: true });
      node.fs.rmSync(footage, { recursive: true, force: true });
    }
  });

  it('saves with relative paths, uploads only the files the variation lacks, and remembers where each one lives', async () => {
    const root = tempDir();
    const footage = tempDir('bf-footage-');
    const hero = node.path.join(footage, 'hero.png');
    const extra = node.path.join(footage, 'perfume rose.jpg');
    node.fs.writeFileSync(hero, 'hero bytes');
    node.fs.writeFileSync(extra, 'rose bytes');
    const cache = new CompositionCache(node, root, 'ws');
    const mirror = new ProjectMirror(node, root, 'ws', cache);
    mirror.learn('sunday', { 'images/img_0.png': hero });
    const working = node.path.join(footage, 'draft.json');
    node.fs.writeFileSync(
      working,
      JSON.stringify({
        assets: [
          { id: 'image_0', u: '', p: hero.replace(/\\/g, '/') },
          { id: 'image_1', u: '', p: extra },
          { id: 'image_2', u: 'images/', p: 'cloud.png' },
        ],
        layers: [],
      }),
    );
    const head = version('version-1', 'sunday', { 'data.json': '{}', 'images/img_0.png': 'hero bytes', 'images/cloud.png': 'cloud' });
    const calls: unknown[] = [];
    const puts: string[] = [];
    const http: HttpClient = async (req) => {
      puts.push(req.url);
      return { status: 200, headers: {}, body: Buffer.alloc(0) };
    };
    const api = {
      getVersion: async (id: string) => {
        expect(id).toBe('version-1');
        return head;
      },
      listVersions: async () => ({ items: [head], next: null }),
      createUpload: async (fileName: string, sizeBytes: number, _signal?: AbortSignal, sha256?: string) => {
        calls.push({ createUpload: fileName, sizeBytes, sha256 });
        return { id: 'up-' + fileName, status: 'open' as const, url: 'https://storage.test/' + fileName, method: 'PUT', expiresAt: '' };
      },
      uploadPartUrls: async () => {
        throw new Error('not multipart');
      },
      completeUpload: async (uploadId: string) => ({ id: uploadId, status: 'ready' as const, url: null, method: null, expiresAt: '' }),
      deleteUpload: async () => undefined,
      editProject: async (projectId: string, request: unknown) => {
        calls.push({ editProject: projectId, request });
        return version('version-2', 'sunday', {}, 2);
      },
    };
    try {
      const saved = await mirror.save(api, http, {
        projectId: 'sunday',
        variation: 'V2-Rose',
        file: working,
        message: 'Rose added',
        expectedHeadVersionId: 'version-1',
      });
      expect(saved.id).toBe('version-2');
      expect(calls).toHaveLength(2);
      expect(calls[0]).toEqual({ createUpload: 'perfume_rose.jpg', sizeBytes: 10, sha256: sha('rose bytes') });
      expect(puts).toEqual(['https://storage.test/perfume_rose.jpg']);
      const edit = (calls[1] as { request: { variation: string; files: { path: string; content?: string; uploadId?: string }[] } }).request;
      expect(edit.variation).toBe('v2-rose');
      expect(edit.files.map((f) => f.path)).toEqual(['data.json', 'images/perfume_rose.jpg']);
      expect(edit.files[1].uploadId).toBe('up-perfume_rose.jpg');
      const uploaded = JSON.parse(edit.files[0].content!);
      expect(uploaded.assets).toEqual([
        { id: 'image_0', u: 'images/', p: 'img_0.png' },
        { id: 'image_1', u: 'images/', p: 'perfume_rose.jpg' },
        { id: 'image_2', u: 'images/', p: 'cloud.png' },
      ]);
      expect(mirror.readMap('sunday')).toEqual({
        'images/img_0.png': hero.replace(/\\/g, '/'),
        'images/perfume_rose.jpg': extra.replace(/\\/g, '/'),
      });
      const kept = JSON.parse(node.fs.readFileSync(mirror.variationFile('sunday', 'v2-rose'), 'utf8'));
      expect(kept.assets[1].p).toBe(extra);
    } finally {
      node.fs.rmSync(root, { recursive: true, force: true });
      node.fs.rmSync(footage, { recursive: true, force: true });
    }
  });

  it('adopts an upload from After Effects with the footage it came from', async () => {
    const root = tempDir();
    const footage = tempDir('bf-footage-');
    const original = node.path.join(footage, 'Logo.png');
    node.fs.writeFileSync(original, 'logo');
    const exported = node.path.join(footage, 'data.json');
    node.fs.writeFileSync(exported, JSON.stringify({ assets: [{ id: 'image_0', u: 'images/', p: 'img_0.png' }] }));
    const mirror = new ProjectMirror(node, root, 'ws', new CompositionCache(node, root, 'ws'));
    try {
      await mirror.adopt('p-9', 'main', exported, { 'images/img_0.png': original });
      const local = JSON.parse(node.fs.readFileSync(mirror.variationFile('p-9', 'main'), 'utf8'));
      expect(local.assets[0]).toEqual({ id: 'image_0', u: '', p: original.replace(/\\/g, '/') });
    } finally {
      node.fs.rmSync(root, { recursive: true, force: true });
      node.fs.rmSync(footage, { recursive: true, force: true });
    }
  });
});

describe('mirror lifecycle', () => {
  it('keeps the local files whole through creating, deleting and re-creating variations and the project, without extra copies', async () => {
    const root = tempDir();
    const footage = tempDir('bf-footage-');
    const hero = node.path.join(footage, 'hero.png');
    const rose = node.path.join(footage, 'rose.jpg');
    node.fs.writeFileSync(hero, 'hero bytes');
    node.fs.writeFileSync(rose, 'rose bytes');
    const rendered = Buffer.from('rendered by After Effects');
    const exported = node.path.join(footage, 'data.json');
    const mainData = JSON.stringify({
      assets: [
        { id: 'image_0', u: 'images/', p: 'img_0.png' },
        { id: 'image_1', u: 'images/', p: 'img_1.png' },
      ],
    });
    node.fs.writeFileSync(exported, mainData);
    const roseData = JSON.stringify({
      assets: [
        { id: 'image_0', u: 'images/', p: 'img_0.png' },
        { id: 'image_1', u: 'images/', p: 'img_1.png' },
        { id: 'image_2', u: 'images/', p: 'rose.jpg' },
      ],
    });
    const versions: Record<string, Version> = {};
    const served: Record<string, string | Buffer> = {
      'images/img_1.png': rendered,
      'images/rose.jpg': 'rose bytes',
      'images/img_0.png': 'hero bytes',
    };
    const server = await fakeServer((req, res) => {
      const [, id, ...rest] = req.url.pathname.split('/');
      const path = rest.join('/');
      res.writeHead(200);
      res.end(path === 'data.json' ? (versions[id].files!.length === 3 ? mainData : roseData) : served[path]);
    });
    const puts: string[] = [];
    const http: HttpClient = async (req) => {
      puts.push(req.url);
      return { status: 200, headers: {}, body: Buffer.alloc(0) };
    };
    const api = {
      getVersion: async (id: string) => versions[id],
      compositionUrl: async (id: string) => server.url + '/' + id + '/data.json',
      fileUrl: async (id: string, path: string) => server.url + '/' + id + '/' + path,
      listVersions: async () => ({ items: [] as Version[], next: null }),
      createUpload: async (fileName: string) => ({
        id: 'up-' + fileName,
        status: 'open' as const,
        url: 'https://storage.test/' + fileName,
        method: 'PUT',
        expiresAt: '',
      }),
      uploadPartUrls: async () => {
        throw new Error('not multipart');
      },
      completeUpload: async (uploadId: string) => ({ id: uploadId, status: 'ready' as const, url: null, method: null, expiresAt: '' }),
      deleteUpload: async () => undefined,
      editProject: async (projectId: string, request: { variation: string }) => {
        const id = projectId + '-' + request.variation;
        versions[id] = version(
          id,
          projectId,
          { 'data.json': roseData, 'images/img_0.png': 'hero bytes', 'images/img_1.png': rendered, 'images/rose.jpg': 'rose bytes' },
          2,
        );
        return versions[id];
      },
    };
    const mirror = new ProjectMirror(node, root, 'ws', new CompositionCache(node, root, 'ws'));
    const signal = new AbortController().signal;
    const list = (root: string, dir = root): string[] =>
      node.fs.existsSync(dir)
        ? node.fs
            .readdirSync(dir, { withFileTypes: true })
            .flatMap((e) => (e.isDirectory() ? list(root, node.path.join(dir, e.name)) : [node.path.relative(root, node.path.join(dir, e.name))]))
            .map((p) => p.replace(/\\/g, '/'))
            .sort()
        : [];
    const files = (projectId: string) => list(mirror.projectFolder(projectId));
    const create = async (projectId: string) => {
      versions[projectId + '-main'] = version(projectId + '-main', projectId, {
        'data.json': mainData,
        'images/img_0.png': 'hero bytes',
        'images/img_1.png': rendered,
      });
      await mirror.adopt(projectId, 'main', exported, { 'images/img_0.png': hero });
      expect(files(projectId)).toEqual(['main/data.json', 'paths.json']);
      const prepared = await mirror.prepare(api, { projectId, id: projectId + '-main', variation: 'main', variations: ['main'] }, signal);
      expect(prepared?.unresolved).toEqual([]);
      expect(files(projectId)).toEqual(['assets/images/img_1.png', 'main/data.json', 'paths.json']);
      const main = JSON.parse(node.fs.readFileSync(mirror.variationFile(projectId, 'main'), 'utf8'));
      expect(main.assets[0].p).toBe(hero.replace(/\\/g, '/'));
      expect(node.fs.readFileSync(main.assets[1].p)).toEqual(rendered);
    };
    const makeVariation = async (projectId: string) => {
      const draft = node.path.join(footage, projectId + '-rose.json');
      const main = JSON.parse(node.fs.readFileSync(mirror.variationFile(projectId, 'main'), 'utf8'));
      main.assets.push({ id: 'image_2', u: '', p: rose });
      node.fs.writeFileSync(draft, JSON.stringify(main));
      const before = puts.length;
      await mirror.save(api, http, { projectId, variation: 'v1-rose', file: draft, message: 'Rose', expectedHeadVersionId: projectId + '-main' });
      expect(puts.slice(before)).toEqual(['https://storage.test/rose.jpg']);
      const count = server.requests.length;
      await mirror.prepare(api, { projectId, id: projectId + '-v1-rose', variation: 'v1-rose', variations: ['main', 'v1-rose'] }, signal);
      expect(server.requests.slice(count).filter((r) => !r.url.endsWith('/data.json'))).toEqual([]);
      expect(files(projectId)).toEqual(['assets/images/img_1.png', 'main/data.json', 'paths.json', 'v1-rose/data.json']);
      expect(mirror.readMap(projectId)).toEqual({ 'images/img_0.png': hero.replace(/\\/g, '/'), 'images/rose.jpg': rose.replace(/\\/g, '/') });
    };
    const deleteVariation = async (projectId: string) => {
      delete versions[projectId + '-v1-rose'];
      await mirror.prepare(api, { projectId, id: projectId + '-main', variation: 'main', variations: ['main'] }, signal);
      expect(files(projectId)).toEqual(['assets/images/img_1.png', 'main/data.json', 'paths.json']);
    };
    try {
      await create('p-1');
      await makeVariation('p-1');
      await deleteVariation('p-1');
      await makeVariation('p-1');
      mirror.remove('p-1');
      expect(files('p-1')).toEqual([]);
      expect(node.fs.readdirSync(node.path.dirname(mirror.projectFolder('p-1')))).toEqual([]);
      await create('p-2');
      await makeVariation('p-2');
      expect(node.fs.readdirSync(node.path.dirname(mirror.projectFolder('p-2')))).toEqual([node.path.basename(mirror.projectFolder('p-2'))]);
      mirror.prune('p-2', []);
      expect(files('p-2')).toEqual(['paths.json']);
    } finally {
      await server.close();
      node.fs.rmSync(root, { recursive: true, force: true });
      node.fs.rmSync(footage, { recursive: true, force: true });
    }
  });
});
