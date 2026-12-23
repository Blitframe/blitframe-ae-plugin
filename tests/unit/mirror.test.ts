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
      expect(first?.file).toBe(node.path.join(mirror.projectFolder('sunday'), 'variations', 'main', 'data.json'));
      expect(first?.fetched).toBe(1);
      expect(first?.unresolved).toEqual([]);
      const local = JSON.parse(node.fs.readFileSync(first!.file, 'utf8'));
      expect(local.assets[0]).toEqual({ id: 'image_0', u: '', p: hero.replace(/\\/g, '/') });
      expect(local.assets[1].p).toBe(
        node.path.join(mirror.projectFolder('sunday'), 'assets', sha(cloudOnly).slice(0, 12), 'images', 'genai.png').replace(/\\/g, '/'),
      );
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
    } finally {
      node.fs.rmSync(root, { recursive: true, force: true });
      node.fs.rmSync(footage, { recursive: true, force: true });
    }
  });

  it('gives a new file its own name when the composition still uses a cloud file of the same name', async () => {
    const root = tempDir();
    const footage = tempDir('bf-footage-');
    const mirror = new ProjectMirror(node, root, 'ws', new CompositionCache(node, root, 'ws'));
    const newHero = node.path.join(footage, 'hero.png');
    const newLogo = node.path.join(footage, 'logo.png');
    const cloudHero = node.path.join(mirror.projectFolder('sunday'), 'assets', sha('old hero').slice(0, 12), 'images', 'hero.png');
    node.fs.writeFileSync(newHero, 'new hero');
    node.fs.writeFileSync(newLogo, 'new logo');
    node.fs.mkdirSync(node.path.dirname(cloudHero), { recursive: true });
    node.fs.writeFileSync(cloudHero, 'old hero');
    const working = node.path.join(footage, 'draft.json');
    node.fs.writeFileSync(
      working,
      JSON.stringify({
        assets: [
          { id: 'image_0', u: '', p: newHero },
          { id: 'image_1', u: '', p: cloudHero },
          { id: 'image_2', u: '', p: newLogo },
          { id: 'image_3', u: 'images/', p: 'logo.png' },
        ],
      }),
    );
    const head = version('version-1', 'sunday', { 'data.json': '{}', 'images/hero.png': 'old hero', 'images/logo.png': 'old logo' });
    const edits: { path: string; content?: string; uploadId?: string }[][] = [];
    const api = {
      getVersion: async () => head,
      listVersions: async () => ({ items: [head], next: null }),
      createUpload: async (fileName: string) => ({ id: 'up-' + fileName, status: 'ready' as const, url: null, method: null, expiresAt: '' }),
      uploadPartUrls: async () => {
        throw new Error('not multipart');
      },
      completeUpload: async (uploadId: string) => ({ id: uploadId, status: 'ready' as const, url: null, method: null, expiresAt: '' }),
      deleteUpload: async () => undefined,
      editProject: async (_projectId: string, request: { files: { path: string; content?: string; uploadId?: string }[] }) => {
        edits.push(request.files);
        return version('version-2', 'sunday', {}, 2);
      },
    };
    try {
      await mirror.save(api, (async () => ({ status: 200, headers: {}, body: Buffer.alloc(0) })) as HttpClient, {
        projectId: 'sunday',
        variation: 'main',
        file: working,
        message: 'New hero and logo',
        expectedHeadVersionId: 'version-1',
      });
      expect(edits[0].map((f) => f.path)).toEqual(['data.json', 'images/hero-2.png', 'images/logo-2.png']);
      expect(JSON.parse(edits[0][0].content!).assets.map((a: { u: string; p: string }) => a.u + a.p)).toEqual([
        'images/hero-2.png',
        'images/hero.png',
        'images/logo-2.png',
        'images/logo.png',
      ]);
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
      mirror.learn(projectId, { 'images/img_0.png': hero });
      expect(files(projectId)).toEqual(['paths.json']);
      const prepared = await mirror.prepare(api, { projectId, id: projectId + '-main', variation: 'main', variations: ['main'] }, signal);
      expect(prepared?.unresolved).toEqual([]);
      expect(files(projectId)).toEqual(['assets/' + sha(rendered).slice(0, 12) + '/images/img_1.png', 'paths.json', 'variations/main/data.json']);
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
      expect(files(projectId)).toEqual([
        'assets/' + sha(rendered).slice(0, 12) + '/images/img_1.png',
        'paths.json',
        'variations/main/data.json',
        'variations/v1-rose/data.json',
      ]);
      expect(mirror.readMap(projectId)).toEqual({ 'images/img_0.png': hero.replace(/\\/g, '/'), 'images/rose.jpg': rose.replace(/\\/g, '/') });
    };
    const deleteVariation = async (projectId: string) => {
      delete versions[projectId + '-v1-rose'];
      await mirror.prepare(api, { projectId, id: projectId + '-main', variation: 'main', variations: ['main'] }, signal);
      expect(files(projectId)).toEqual(['assets/' + sha(rendered).slice(0, 12) + '/images/img_1.png', 'paths.json', 'variations/main/data.json']);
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

describe('mirror edge cases', () => {
  const setup = () => {
    const root = tempDir();
    const footage = tempDir('bf-footage-');
    const mirror = new ProjectMirror(node, root, 'ws', new CompositionCache(node, root, 'ws'));
    const file = (name: string, content: string | Buffer) => {
      const full = node.path.join(footage, name);
      node.fs.writeFileSync(full, content);
      return full;
    };
    const clean = () => {
      node.fs.rmSync(root, { recursive: true, force: true });
      node.fs.rmSync(footage, { recursive: true, force: true });
    };
    return { root, mirror, file, clean };
  };
  const saver = (head: Version | null, other: Record<string, Version> = {}) => {
    const edits: { files: { path: string; content?: string; uploadId?: string }[]; expectedHeadVersionId?: string | null }[] = [];
    const api = {
      getVersion: async (id: string) => other[id] ?? head!,
      listVersions: async () => ({ items: head ? [head] : [], next: null }),
      createUpload: async (fileName: string) => ({ id: 'up-' + fileName, status: 'ready' as const, url: null, method: null, expiresAt: '' }),
      uploadPartUrls: async () => {
        throw new Error('not multipart');
      },
      completeUpload: async (uploadId: string) => ({ id: uploadId, status: 'ready' as const, url: null, method: null, expiresAt: '' }),
      deleteUpload: async () => undefined,
      editProject: async (_projectId: string, request: (typeof edits)[number]) => {
        edits.push(request);
        return version('version-9', 'sunday', {}, 9);
      },
    };
    const http = (async () => ({ status: 200, headers: {}, body: Buffer.alloc(0) })) as HttpClient;
    return { api, http, edits };
  };
  const serving = async (files: Record<string, string>) => {
    const server = await fakeServer((req, res) => {
      res.writeHead(200);
      res.end(files[req.url.pathname.slice(1)]);
    });
    const api = (v: Version) => ({
      getVersion: async () => v,
      compositionUrl: async () => server.url + '/data.json',
      fileUrl: async (_id: string, path: string) => server.url + '/' + path,
    });
    return { server, api };
  };
  const signal = new AbortController().signal;

  it('uses a remembered file only when it is the file the version holds', async () => {
    const { mirror, file, clean } = setup();
    const other = file('other.png', 'from another export');
    const data = JSON.stringify({ assets: [{ id: 'image_0', u: 'images/', p: 'img_0.png' }] });
    const v = version('version-1', 'sunday', { 'data.json': data, 'images/img_0.png': 'the right one' });
    const { server, api } = await serving({ 'data.json': data, 'images/img_0.png': 'the right one' });
    try {
      mirror.learn('sunday', { 'images/img_0.png': other });
      const copy = await mirror.prepare(api(v), { projectId: 'sunday', id: 'version-1', variation: 'main' }, signal);
      const local = JSON.parse(node.fs.readFileSync(copy!.file, 'utf8'));
      expect(node.fs.readFileSync(local.assets[0].p, 'utf8')).toBe('the right one');
    } finally {
      await server.close();
      clean();
    }
  });

  it('resolves a path with a leading slash or another case as the server does, and saves it back unchanged', async () => {
    const { mirror, clean } = setup();
    const data = JSON.stringify({
      assets: [
        { id: 'image_0', u: '/images/', p: 'x.png' },
        { id: 'image_1', u: 'IMAGES/', p: 'Y.png' },
        { id: 'image_2', u: '', p: 'D:/elsewhere/gone.png' },
      ],
    });
    const files = { 'data.json': data, 'images/x.png': 'x bytes', 'images/y.png': 'y bytes' };
    const v = version('version-1', 'sunday', files);
    const { server, api } = await serving(files);
    const { api: save, http, edits } = saver(v);
    try {
      const copy = await mirror.prepare(api(v), { projectId: 'sunday', id: 'version-1', variation: 'main' }, signal);
      expect(copy?.fetched).toBe(2);
      const local = JSON.parse(node.fs.readFileSync(copy!.file, 'utf8'));
      expect(node.fs.readFileSync(local.assets[0].p, 'utf8')).toBe('x bytes');
      expect(node.fs.readFileSync(local.assets[1].p, 'utf8')).toBe('y bytes');
      await mirror.save(save, http, { projectId: 'sunday', variation: 'main', file: copy!.file, message: 'm', expectedHeadVersionId: 'version-1' });
      expect(edits[0].files.map((f) => f.path)).toEqual(['data.json']);
      expect(JSON.parse(edits[0].files[0].content!).assets.map((a: { u: string; p: string }) => a.u + a.p)).toEqual([
        'images/x.png',
        'images/y.png',
        'D:/elsewhere/gone.png',
      ]);
    } finally {
      await server.close();
      clean();
    }
  });

  it('still refuses a new asset path that has no file', async () => {
    const { mirror, file, clean } = setup();
    const { api, http } = saver(version('version-1', 'sunday', { 'data.json': '{}' }));
    const working = file('draft.json', JSON.stringify({ assets: [{ id: 'image_0', u: '', p: 'C:/nowhere/typo.png' }] }));
    try {
      await expect(mirror.save(api, http, { projectId: 'sunday', variation: 'main', file: working, message: 'm' })).rejects.toThrow('No file at');
    } finally {
      clean();
    }
  });

  it('reads a working file saved with a byte-order mark or as UTF-16', async () => {
    const { mirror, file, clean } = setup();
    const { api, http, edits } = saver(version('version-1', 'sunday', { 'data.json': '{}' }));
    const text = JSON.stringify({ layers: [{ nm: 'Zoë' }] });
    try {
      for (const bytes of [Buffer.from('\uFEFF' + text, 'utf8'), Buffer.from('\uFEFF' + text, 'utf16le')])
        await mirror.save(api, http, { projectId: 'sunday', variation: 'main', file: file('draft.json', bytes), message: 'm' });
      expect(edits.map((e) => e.files[0].content)).toEqual([text, text]);
    } finally {
      clean();
    }
  });

  it('keeps every variation in a folder of its own, inside the project', () => {
    const { mirror, clean } = setup();
    try {
      const inside = node.path.join(mirror.projectFolder('sunday'), 'variations') + node.path.sep;
      const names = ['main', '..', '.', 'assets', 'paths.json', 'V 1', 'v_1', 'v/1'];
      const folders = names.map((n) => node.path.dirname(mirror.variationFile('sunday', n)));
      for (const folder of folders) expect(node.path.dirname(folder) + node.path.sep).toBe(inside);
      expect(new Set(folders).size).toBe(names.length);
      expect(mirror.variationFile('sunday', 'Main')).toBe(mirror.variationFile('sunday', 'main'));
    } finally {
      clean();
    }
  });

  it('returns the saved version even when it cannot remember where the files live', async () => {
    const { mirror, file, clean } = setup();
    const { api, http } = saver(version('version-1', 'sunday', { 'data.json': '{}' }));
    const working = file('draft.json', JSON.stringify({ assets: [{ id: 'image_0', u: '', p: file('new.png', 'new') }] }));
    node.fs.mkdirSync(node.path.join(mirror.projectFolder('sunday'), 'paths.json'), { recursive: true });
    try {
      const saved = await mirror.save(api, http, { projectId: 'sunday', variation: 'main', file: working, message: 'm' });
      expect(saved.id).toBe('version-9');
    } finally {
      clean();
    }
  });

  it('uploads what the version it starts from lacks, and guards the head it compared with', async () => {
    const { mirror, file, clean } = setup();
    const head = version('head', 'sunday', { 'data.json': '{}', 'images/a.png': 'a bytes' });
    const older = version('older', 'sunday', { 'data.json': '{}' });
    const { api, http, edits } = saver(head, { older });
    const a = file('a.png', 'a bytes');
    mirror.learn('sunday', { 'images/a.png': a });
    const working = file('draft.json', JSON.stringify({ assets: [{ id: 'image_0', u: '', p: a }] }));
    const request = { projectId: 'sunday', variation: 'main', file: working, message: 'm' };
    try {
      await mirror.save(api, http, { ...request, expectedHeadVersionId: 'head', restoreFromVersionId: 'older' });
      expect(edits[0].files.map((f) => f.path)).toEqual(['data.json', 'images/a.png']);
      await mirror.save(api, http, request);
      expect(edits[1].files.map((f) => f.path)).toEqual(['data.json']);
      expect(edits[1].expectedHeadVersionId).toBe('head');
    } finally {
      clean();
    }
  });

  it('replaces a file of the version that nothing uses any more under its own name, and keeps one a layer still uses', async () => {
    const { mirror, file, clean } = setup();
    const head = version('version-1', 'sunday', { 'data.json': '{}', 'images/hero.png': 'old hero', 'images/logo.png': 'old logo' });
    const { api, http, edits } = saver(head);
    const earlier = file('earlier-hero.png', 'old hero');
    mirror.learn('sunday', { 'images/hero.png': earlier });
    const assets = [
      { id: 'image_0', u: '', p: file('Hero.png', 'new hero') },
      { id: 'image_1', u: '', p: file('logo.png', 'new logo') },
      { id: 'image_2', u: 'IMAGES/', p: 'Logo.png' },
    ];
    try {
      await mirror.save(api, http, { projectId: 'sunday', variation: 'main', file: file('draft.json', JSON.stringify({ assets })), message: 'm' });
      expect(edits[0].files.map((f) => f.path)).toEqual(['data.json', 'images/hero.png', 'images/logo-2.png']);
    } finally {
      clean();
    }
  });

  it('keeps the picture of the version and another file of that name apart', async () => {
    const { mirror, file, clean } = setup();
    const data = JSON.stringify({ assets: [{ id: 'image_0', u: 'images/', p: 'logo.png' }] });
    const files = { 'data.json': data, 'images/logo.png': 'old logo' };
    const v = version('version-1', 'sunday', files);
    const { server, api } = await serving(files);
    const { api: save, http, edits } = saver(v);
    const fresh = file('logo.png', 'new logo');
    try {
      const copy = await mirror.prepare(api(v), { projectId: 'sunday', id: 'version-1', variation: 'main' }, signal);
      const { assets } = JSON.parse(node.fs.readFileSync(copy!.file, 'utf8'));
      mirror.learn('sunday', { 'images/logo.png': fresh });
      node.fs.writeFileSync(copy!.file, JSON.stringify({ assets: [...assets, { id: 'image_1', u: '', p: fresh }] }));
      await mirror.save(save, http, { projectId: 'sunday', variation: 'main', file: copy!.file, message: 'm' });
      const saved = JSON.parse(edits[0].files[0].content!).assets.map((a: { u: string; p: string }) => a.u + a.p);
      expect(saved).toEqual(['images/logo.png', 'images/logo-2.png']);
      expect(edits[0].files.map((f) => f.path)).toEqual(['data.json', 'images/logo-2.png']);
    } finally {
      await server.close();
      clean();
    }
  });

  it('keeps asset copies when a working file cannot be read, and forgets projects left untouched for a month', async () => {
    const { mirror, clean } = setup();
    const data = JSON.stringify({ assets: [{ id: 'image_0', u: 'images/', p: 'x.png' }] });
    const files = { 'data.json': data, 'images/x.png': 'x bytes' };
    const v = version('version-1', 'sunday', files);
    const { server, api } = await serving(files);
    const base = { projectId: 'sunday', id: 'version-1', variation: 'main', variations: ['main', 'other'] };
    try {
      const stale = mirror.projectFolder('long-gone');
      node.fs.mkdirSync(stale, { recursive: true });
      const old = new Date(Date.now() - 40 * 86400000);
      node.fs.utimesSync(stale, old, old);
      mirror.learn('sunday', { 'images/remembered.png': 'C:/footage/remembered.png' });
      node.fs.utimesSync(mirror.projectFolder('sunday'), old, old);
      const copy = await mirror.prepare(api(v), base, signal);
      expect(mirror.readMap('sunday')).toEqual({ 'images/remembered.png': 'C:/footage/remembered.png' });
      const asset = JSON.parse(node.fs.readFileSync(copy!.file, 'utf8')).assets[0].p;
      expect(node.fs.existsSync(stale)).toBe(false);
      node.fs.writeFileSync(copy!.file, '{ not json');
      await mirror.prepare(api(v), { ...base, variation: 'other' }, signal);
      expect(node.fs.existsSync(asset)).toBe(true);
    } finally {
      await server.close();
      clean();
    }
  });

  it('keeps the data.json it saved, so the next message does not download it again', async () => {
    const { mirror, file, clean } = setup();
    const { api: save, http, edits } = saver(version('version-1', 'sunday', { 'data.json': '{}' }));
    const { server, api } = await serving({});
    try {
      await mirror.save(save, http, { projectId: 'sunday', variation: 'main', file: file('draft.json', '{"layers":[1]}'), message: 'm' });
      const next = version('version-9', 'sunday', { 'data.json': edits[0].files[0].content! });
      const copy = await mirror.prepare(api(next), { projectId: 'sunday', id: 'version-9', variation: 'main' }, signal);
      expect(copy?.hit).toBe(true);
      expect(server.requests).toEqual([]);
    } finally {
      await server.close();
      clean();
    }
  });
});
