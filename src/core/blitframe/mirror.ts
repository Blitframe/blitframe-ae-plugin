import type { NodeApis } from '../node';
import { download, type HttpClient } from '../net/http';
import type { BlitframeApi } from './api';
import type { CompositionCache } from './compositionCache';
import { uploadFile } from './transfer';
import type { Version } from './types';

export interface MirrorBase {
  projectId: string;
  id: string;
  variation: string;
  variations?: string[];
}

export interface PreparedCopy {
  file: string;
  hit: boolean;
  fetched: number;
  unresolved: string[];
}

export interface SaveRequest {
  projectId: string;
  variation: string;
  file: string;
  message: string;
  expectedHeadVersionId?: string | null;
  restoreFromVersionId?: string | null;
  name?: string | null;
}

type FileApi = Pick<BlitframeApi, 'getVersion' | 'compositionUrl' | 'fileUrl'>;
type SaveApi = Pick<
  BlitframeApi,
  'getVersion' | 'listVersions' | 'editProject' | 'createUpload' | 'uploadPartUrls' | 'completeUpload' | 'deleteUpload'
>;

interface Asset {
  u?: unknown;
  p?: unknown;
  e?: unknown;
  layers?: unknown;
}

const ABSOLUTE = /^(?:[a-zA-Z]:[\\/]|\\\\|\/)/;
const INLINE_LIMIT = 1024 * 1024;
const SAFE_NAME = /[^a-zA-Z0-9._-]+/g;

const slashes = (p: string) => p.replace(/\\/g, '/');
const normalize = (p: string) =>
  slashes(p)
    .replace(/^(?:\.\/)+/, '')
    .replace(/^\/+/, '');
const isAbsolute = (p: string) => ABSOLUTE.test(p);
const key = (p: string) => slashes(p).toLowerCase();
const inside = (rel: string) => rel.length > 0 && rel.split('/').every((s) => s && s !== '..' && s !== '.');

function fileAssets(data: unknown): Asset[] {
  const assets = (data as { assets?: unknown })?.assets;
  if (!Array.isArray(assets)) return [];
  return assets.filter((a: Asset) => a && typeof a.p === 'string' && a.p && !a.layers && a.e !== 1 && !a.p.startsWith('data:'));
}

const pathOf = (a: Asset) => (typeof a.u === 'string' ? a.u : '') + String(a.p);

function setLocal(a: Asset, path: string) {
  a.u = '';
  a.p = slashes(path);
}

export class ProjectMirror {
  private readonly root: string;

  constructor(
    private readonly node: NodeApis,
    folder: string,
    workspace: string,
    private readonly cache: CompositionCache,
  ) {
    this.root = node.path.join(folder, 'projects', node.crypto.createHash('sha256').update(workspace).digest('hex').slice(0, 32));
  }

  projectFolder(projectId: string): string {
    return this.node.path.join(this.root, projectId.replace(SAFE_NAME, '_'));
  }

  variationFile(projectId: string, variation: string): string {
    return this.node.path.join(this.projectFolder(projectId), variation.toLowerCase().replace(SAFE_NAME, '_') || 'main', 'data.json');
  }

  private assetsFolder(projectId: string): string {
    return this.node.path.join(this.projectFolder(projectId), 'assets');
  }

  private mapFile(projectId: string): string {
    return this.node.path.join(this.projectFolder(projectId), 'paths.json');
  }

  readMap(projectId: string): Record<string, string> {
    try {
      const parsed = JSON.parse(this.node.fs.readFileSync(this.mapFile(projectId), 'utf8'));
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  learn(projectId: string, entries: Record<string, string>): void {
    const names = Object.keys(entries);
    if (!names.length) return;
    const map = this.readMap(projectId);
    for (const rel of names) {
      const n = normalize(rel);
      if (inside(n) && entries[rel]) map[n] = slashes(entries[rel]);
    }
    this.node.fs.mkdirSync(this.projectFolder(projectId), { recursive: true });
    this.node.fs.writeFileSync(this.mapFile(projectId), JSON.stringify(map, null, 1));
  }

  remove(projectId: string): void {
    this.node.fs.rmSync(this.projectFolder(projectId), { recursive: true, force: true });
  }

  prune(projectId: string, live: string[]): void {
    const { fs, path } = this.node;
    const folder = this.projectFolder(projectId);
    if (!fs.existsSync(folder)) return;
    const keep = new Set(live.map((v) => path.basename(path.dirname(this.variationFile(projectId, v)))));
    const referenced = new Set<string>();
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === 'assets') continue;
      const sub = path.join(folder, entry.name);
      if (!keep.has(entry.name)) {
        fs.rmSync(sub, { recursive: true, force: true });
        continue;
      }
      try {
        for (const a of fileAssets(JSON.parse(fs.readFileSync(path.join(sub, 'data.json'), 'utf8')))) {
          const raw = pathOf(a);
          if (isAbsolute(raw)) referenced.add(key(path.normalize(raw)));
        }
      } catch {
        /* A variation without a readable file references nothing. */
      }
    }
    const assets = this.assetsFolder(projectId);
    const sweep = (dir: string): boolean => {
      let empty = true;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (sweep(full)) fs.rmdirSync(full);
          else empty = false;
        } else if (!referenced.has(key(full))) fs.rmSync(full, { force: true });
        else empty = false;
      }
      return empty;
    };
    if (fs.existsSync(assets) && sweep(assets)) fs.rmdirSync(assets);
  }

  private async digest(file: string): Promise<string> {
    const hash = this.node.crypto.createHash('sha256');
    for await (const chunk of this.node.fs.createReadStream(file)) hash.update(chunk);
    return hash.digest('hex');
  }

  async localize(
    projectId: string,
    data: unknown,
    source: { api: FileApi; version: Version; signal?: AbortSignal } | null,
  ): Promise<{ fetched: number; unresolved: string[] }> {
    const { fs, path } = this.node;
    const map = this.readMap(projectId);
    let fetched = 0;
    const unresolved: string[] = [];
    for (const a of fileAssets(data)) {
      const raw = pathOf(a);
      if (isAbsolute(raw)) continue;
      const rel = normalize(raw);
      if (!inside(rel)) continue;
      const known = map[rel];
      if (known && fs.existsSync(known)) {
        setLocal(a, known);
        continue;
      }
      const local = path.join(this.assetsFolder(projectId), ...rel.split('/'));
      const expected = source?.version.files?.find((f) => normalize(f.path) === rel)?.sha256.toLowerCase();
      if (fs.existsSync(local) && (!expected || (await this.digest(local)) === expected)) {
        setLocal(a, local);
        continue;
      }
      if (!source || !expected) {
        unresolved.push(rel);
        continue;
      }
      try {
        fs.mkdirSync(path.dirname(local), { recursive: true });
        const temp = local + '.part';
        await download(this.node, await source.api.fileUrl(source.version.id, rel, source.signal), temp, { signal: source.signal });
        if ((await this.digest(temp)) !== expected) throw new Error('hash mismatch');
        fs.renameSync(temp, local);
        setLocal(a, local);
        fetched++;
      } catch {
        fs.rmSync(local + '.part', { force: true });
        unresolved.push(rel);
      }
    }
    return { fetched, unresolved };
  }

  async prepare(api: FileApi, base: MirrorBase, signal: AbortSignal): Promise<PreparedCopy | undefined> {
    const copy = await this.cache.workingCopy(api, base, signal);
    if (!copy) return undefined;
    let text: string;
    try {
      text = await this.node.fs.promises.readFile(copy.file, 'utf8');
    } finally {
      await copy.close();
    }
    const data = JSON.parse(text);
    if (base.variations) this.prune(base.projectId, [...base.variations, base.variation]);
    const { fetched, unresolved } = await this.localize(base.projectId, data, { api, version: copy.version, signal });
    if (signal.aborted) return undefined;
    const file = this.variationFile(base.projectId, base.variation);
    this.node.fs.mkdirSync(this.node.path.dirname(file), { recursive: true });
    this.node.fs.writeFileSync(file, JSON.stringify(data));
    return { file, hit: copy.hit, fetched, unresolved };
  }

  async adopt(projectId: string, variation: string, jsonPath: string, sources: Record<string, string>): Promise<void> {
    this.learn(projectId, sources);
    const data = JSON.parse(await this.node.fs.promises.readFile(jsonPath, 'utf8'));
    await this.localize(projectId, data, null);
    const file = this.variationFile(projectId, variation);
    this.node.fs.mkdirSync(this.node.path.dirname(file), { recursive: true });
    this.node.fs.writeFileSync(file, JSON.stringify(data));
  }

  async save(api: SaveApi, http: HttpClient, request: SaveRequest, signal?: AbortSignal): Promise<Version> {
    const { fs, path } = this.node;
    const variation = request.variation.toLowerCase();
    const text = await fs.promises.readFile(request.file, 'utf8');
    const data = JSON.parse(text);
    const map = this.readMap(request.projectId);
    const reverse = new Map(Object.entries(map).map(([rel, pc]) => [key(pc), rel]));
    const assetsRoot = key(this.assetsFolder(request.projectId)) + '/';
    const cloudCopy = (pc: string) => key(pc).startsWith(assetsRoot);
    const used = new Map<string, string>();
    const named = new Map<string, string>();
    for (const a of fileAssets(data)) {
      const raw = pathOf(a);
      if (!isAbsolute(raw)) continue;
      const pc = path.normalize(raw);
      if (!fs.existsSync(pc) || !fs.statSync(pc).isFile()) throw new Error('No file at ' + raw + '.');
      let rel = cloudCopy(pc) ? normalize(path.relative(this.assetsFolder(request.projectId), pc)) : (reverse.get(key(pc)) ?? named.get(key(pc)));
      if (!rel) {
        const base = path.basename(pc).replace(SAFE_NAME, '_');
        const dot = base.lastIndexOf('.');
        const stem = dot > 0 ? base.slice(0, dot) : base;
        const ext = dot > 0 ? base.slice(dot) : '';
        const taken = (r: string) => (map[r] && key(map[r]) !== key(pc)) || (used.has(r) && key(used.get(r)!) !== key(pc));
        rel = 'images/' + base;
        for (let n = 2; taken(rel); n++) rel = 'images/' + stem + '-' + n + ext;
      }
      used.set(rel, pc);
      named.set(key(pc), rel);
      const slash = rel.lastIndexOf('/');
      a.u = slash >= 0 ? rel.slice(0, slash + 1) : '';
      a.p = rel.slice(slash + 1);
    }
    const files = [...used.entries()];
    const headId =
      request.expectedHeadVersionId ??
      request.restoreFromVersionId ??
      (await api.listVersions(request.projectId, variation, null, signal, undefined, 1).catch(() => ({ items: [] as Version[] }))).items[0]?.id;
    const head = headId ? await api.getVersion(headId, signal).catch(() => null) : null;
    const edits: ({ path: string; content: string } | { path: string; uploadId: string })[] = [];
    for (const [rel, pc] of files) {
      const sha256 = await this.digest(pc);
      if (head?.files?.some((f) => normalize(f.path) === rel && f.sha256.toLowerCase() === sha256)) continue;
      const upload = await uploadFile({ node: this.node, http, api }, pc, path.basename(rel), { signal, sha256 });
      if (upload.status === 'failed') throw new Error(upload.error?.message ?? 'Blitframe refused ' + rel + '.');
      edits.push({ path: rel, uploadId: upload.id });
    }
    const json = JSON.stringify(data);
    if (Buffer.byteLength(json, 'utf8') <= INLINE_LIMIT) edits.unshift({ path: 'data.json', content: json });
    else {
      const temp = path.join(this.node.os.tmpdir(), 'blitframe-save-' + this.node.crypto.randomUUID() + '.json');
      try {
        fs.writeFileSync(temp, json);
        const upload = await uploadFile({ node: this.node, http, api }, temp, 'data.json', { signal });
        if (upload.status === 'failed') throw new Error(upload.error?.message ?? 'Blitframe refused data.json.');
        edits.unshift({ path: 'data.json', uploadId: upload.id });
      } finally {
        fs.rmSync(temp, { force: true });
      }
    }
    const version = await api.editProject(
      request.projectId,
      {
        variation,
        message: request.message,
        files: edits,
        expectedHeadVersionId: request.expectedHeadVersionId ?? null,
        restoreFromVersionId: request.restoreFromVersionId ?? null,
        name: request.name ?? null,
      },
      this.node.crypto.randomUUID(),
      signal,
    );
    this.learn(request.projectId, Object.fromEntries(files.filter(([, pc]) => !cloudCopy(pc))));
    const target = this.variationFile(request.projectId, variation);
    if (path.resolve(request.file) !== path.resolve(target)) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, text);
    }
    return version;
  }
}
