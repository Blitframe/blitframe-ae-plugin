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
  moveHead?: boolean;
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

/** Parses a JSON file an agent wrote: UTF-8 with or without a byte-order mark, or the UTF-16 that Windows PowerShell writes. */
export function parseJson(bytes: Buffer): unknown {
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe;
  return JSON.parse(bytes.toString(utf16 ? 'utf16le' : 'utf8').replace(/^\uFEFF/, ''));
}

const STALE_MS = 30 * 86400000;
const digests = new Map<string, { size: number; at: number; sha: string }>();

function setLocal(a: Asset, path: string) {
  a.u = '';
  a.p = slashes(path);
}

export class ProjectMirror {
  private readonly root: string;
  private readonly foreign = new Set<string>();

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
    const name = variation.toLowerCase() || 'main';
    const safe = name.replace(SAFE_NAME, '_');
    const folder = safe === name && !/^\.+$/.test(safe) ? safe : safe.replace(/^\.+$/, '_') + '-' + this.hash(name).slice(0, 8);
    return this.node.path.join(this.variationsFolder(projectId), folder, 'data.json');
  }

  private hash(text: string): string {
    return this.node.crypto.createHash('sha256').update(text).digest('hex');
  }

  private variationsFolder(projectId: string): string {
    return this.node.path.join(this.projectFolder(projectId), 'variations');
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
    const folder = this.variationsFolder(projectId);
    if (!fs.existsSync(folder)) return;
    const keep = new Set(live.map((v) => path.basename(path.dirname(this.variationFile(projectId, v)))));
    const referenced = new Set<string>();
    let unreadable = false;
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const sub = path.join(folder, entry.name);
      if (!keep.has(entry.name)) {
        fs.rmSync(sub, { recursive: true, force: true });
        continue;
      }
      const file = path.join(sub, 'data.json');
      if (!fs.existsSync(file)) continue;
      try {
        for (const a of fileAssets(parseJson(fs.readFileSync(file)))) {
          const raw = pathOf(a);
          if (isAbsolute(raw)) referenced.add(key(path.normalize(raw)));
        }
      } catch {
        unreadable = true;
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
    if (!unreadable && fs.existsSync(assets) && sweep(assets)) fs.rmdirSync(assets);
  }

  private forgetStale(current: string): void {
    const { fs, path } = this.node;
    const all = path.dirname(this.root);
    for (const workspace of fs.readdirSync(all))
      for (const project of fs.readdirSync(path.join(all, workspace))) {
        const folder = path.join(all, workspace, project);
        if (folder !== current && Date.now() - fs.statSync(folder).mtimeMs > STALE_MS) fs.rmSync(folder, { recursive: true, force: true });
      }
  }

  private async digest(file: string): Promise<string> {
    const { size, mtimeMs: at } = await this.node.fs.promises.stat(file);
    const known = digests.get(file);
    if (known && known.size === size && known.at === at) return known.sha;
    const hash = this.node.crypto.createHash('sha256');
    for await (const chunk of this.node.fs.createReadStream(file)) hash.update(chunk);
    const sha = hash.digest('hex');
    digests.set(file, { size, at, sha });
    return sha;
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
    const isFile = (p: string) => fs.existsSync(p) && fs.statSync(p).isFile();
    const listed = source?.version.files ?? [];
    // The server's own order: the exact path, the same path in another case, then the only file of that name.
    const held = (rel: string) => {
      const named = listed.filter((f) => path.posix.basename(f.path).toLowerCase() === path.posix.basename(rel).toLowerCase());
      return (
        listed.find((f) => normalize(f.path) === rel) ??
        listed.find((f) => normalize(f.path).toLowerCase() === rel.toLowerCase()) ??
        (named.length === 1 ? named[0] : undefined)
      );
    };
    for (const a of fileAssets(data)) {
      const raw = pathOf(a);
      if (isAbsolute(raw) && isFile(path.normalize(raw))) continue;
      const file = held(normalize(raw));
      const rel = file ? normalize(file.path) : normalize(raw);
      const expected = file?.sha256.toLowerCase();
      const known = map[rel];
      const matches = async (p: string) => (await this.digest(p).catch(() => '')) === expected;
      if (known && isFile(known) && (!source || (expected && (await matches(known))))) {
        setLocal(a, known);
        continue;
      }
      if (!expected || !inside(rel)) {
        if (isAbsolute(raw)) this.foreign.add(key(raw));
        else unresolved.push(rel);
        continue;
      }
      const local = path.join(this.assetsFolder(projectId), expected.slice(0, 12), ...rel.split('/'));
      if (isFile(local) && (await matches(local))) {
        setLocal(a, local);
        continue;
      }
      try {
        fs.mkdirSync(path.dirname(local), { recursive: true });
        const temp = local + '.part';
        await download(this.node, await source!.api.fileUrl(source!.version.id, rel, source!.signal), temp, { signal: source!.signal });
        digests.delete(temp);
        if (!(await matches(temp))) throw new Error('hash mismatch');
        fs.renameSync(temp, local);
        setLocal(a, local);
        fetched++;
      } catch {
        fs.rmSync(local + '.part', { force: true });
        if (isAbsolute(raw)) this.foreign.add(key(raw));
        else unresolved.push(rel);
      }
    }
    return { fetched, unresolved };
  }

  async prepare(api: FileApi, base: MirrorBase, signal: AbortSignal): Promise<PreparedCopy | undefined> {
    const copy = await this.cache.workingCopy(api, base, signal);
    if (!copy) return undefined;
    let bytes: Buffer;
    try {
      bytes = await this.node.fs.promises.readFile(copy.file);
    } finally {
      await copy.close();
    }
    const data = parseJson(bytes);
    try {
      if (base.variations) this.prune(base.projectId, [...base.variations, base.variation]);
      this.forgetStale(this.projectFolder(base.projectId));
    } catch {
      /* Housekeeping: a file another program holds open waits for the next message. */
    }
    const { fetched, unresolved } = await this.localize(base.projectId, data, { api, version: copy.version, signal });
    if (signal.aborted) return undefined;
    const file = this.variationFile(base.projectId, base.variation);
    this.node.fs.mkdirSync(this.node.path.dirname(file), { recursive: true });
    this.node.fs.writeFileSync(file, JSON.stringify(data));
    const now = new Date();
    this.node.fs.utimesSync(this.projectFolder(base.projectId), now, now);
    return { file, hit: copy.hit, fetched, unresolved };
  }

  async save(api: SaveApi, http: HttpClient, request: SaveRequest, signal?: AbortSignal): Promise<Version> {
    const { fs, path } = this.node;
    const variation = request.variation.toLowerCase();
    const data = parseJson(await fs.promises.readFile(request.file));
    const map = this.readMap(request.projectId);
    const reverse = new Map(Object.entries(map).map(([rel, pc]) => [key(pc), rel]));
    const assetsRoot = key(this.assetsFolder(request.projectId)) + '/';
    const cloudCopy = (pc: string) => key(pc).startsWith(assetsRoot);
    const used = new Map<string, string>();
    const named = new Map<string, string>();
    const cloudRel = (pc: string) =>
      normalize(path.relative(this.assetsFolder(request.projectId), pc))
        .split('/')
        .slice(1)
        .join('/');
    const listed = async () =>
      (await api.listVersions(request.projectId, variation, null, signal, undefined, 1).catch(() => ({ items: [] as Version[] }))).items[0]?.id;
    const guard = request.expectedHeadVersionId ?? (request.restoreFromVersionId ? null : ((await listed()) ?? null));
    const baseId = request.restoreFromVersionId ?? guard;
    const head = baseId ? await api.getVersion(baseId, signal).catch(() => null) : null;
    const owners = new Map<string, string>();
    // A name is taken only while a layer of this file still uses it. A file of the version that nothing uses is replaced in place.
    for (const a of fileAssets(data)) {
      const raw = pathOf(a);
      const pc = path.normalize(raw);
      const rel = !isAbsolute(raw) ? normalize(raw) : cloudCopy(pc) ? cloudRel(pc) : reverse.get(key(pc));
      if (rel && !owners.has(rel.toLowerCase())) owners.set(rel.toLowerCase(), isAbsolute(raw) ? key(pc) : '');
    }
    for (const a of fileAssets(data)) {
      const raw = pathOf(a);
      if (!isAbsolute(raw)) continue;
      const pc = path.normalize(raw);
      if (!fs.existsSync(pc) || !fs.statSync(pc).isFile()) {
        if (this.foreign.has(key(raw))) continue;
        throw new Error('No file at ' + raw + '.');
      }
      const taken = (r: string) => owners.has(r.toLowerCase()) && owners.get(r.toLowerCase()) !== key(pc);
      let rel = named.get(key(pc)) ?? (cloudCopy(pc) ? cloudRel(pc) : reverse.get(key(pc)));
      if (!rel || taken(rel)) {
        const base = path.basename(pc).replace(SAFE_NAME, '_');
        const dot = base.lastIndexOf('.');
        const stem = dot > 0 ? base.slice(0, dot) : base;
        const ext = dot > 0 ? base.slice(dot) : '';
        rel = 'images/' + base;
        for (let n = 2; taken(rel); n++) rel = 'images/' + stem + '-' + n + ext;
        const held = head?.files?.find((f) => normalize(f.path).toLowerCase() === rel!.toLowerCase());
        if (held) rel = normalize(held.path);
      }
      used.set(rel, pc);
      owners.set(rel.toLowerCase(), key(pc));
      named.set(key(pc), rel);
      const slash = rel.lastIndexOf('/');
      a.u = slash >= 0 ? rel.slice(0, slash + 1) : '';
      a.p = rel.slice(slash + 1);
    }
    const files = [...used.entries()];
    const edits: ({ path: string; content: string } | { path: string; uploadId: string })[] = [];
    for (const [rel, pc] of files) {
      const sha256 = await this.digest(pc);
      if (head?.files?.some((f) => normalize(f.path) === rel && f.sha256.toLowerCase() === sha256)) continue;
      const upload = await uploadFile({ node: this.node, http, api }, pc, path.basename(rel), { signal, sha256 });
      if (upload.status === 'failed') throw new Error(upload.error?.message ?? 'Blitframe refused ' + rel + '.');
      edits.push({ path: rel, uploadId: upload.id });
    }
    const json = JSON.stringify(data);
    const temp = path.join(this.node.os.tmpdir(), 'blitframe-save-' + this.node.crypto.randomUUID() + '.json');
    let version: Version;
    try {
      fs.writeFileSync(temp, json);
      if (Buffer.byteLength(json, 'utf8') <= INLINE_LIMIT) edits.unshift({ path: 'data.json', content: json });
      else {
        const upload = await uploadFile({ node: this.node, http, api }, temp, 'data.json', { signal });
        if (upload.status === 'failed') throw new Error(upload.error?.message ?? 'Blitframe refused data.json.');
        edits.unshift({ path: 'data.json', uploadId: upload.id });
      }
      version = await api.editProject(
        request.projectId,
        {
          variation,
          message: request.message,
          files: edits,
          expectedHeadVersionId: guard,
          restoreFromVersionId: request.restoreFromVersionId ?? null,
          name: request.name ?? null,
          moveHead: request.moveHead ?? true,
        },
        this.node.crypto.randomUUID(),
        signal,
      );
      await this.cache.remember(temp);
    } finally {
      fs.rmSync(temp, { force: true });
    }
    try {
      this.learn(request.projectId, Object.fromEntries(files.filter(([, pc]) => !cloudCopy(pc))));
    } catch {
      /* The version is saved. A path that was not remembered is downloaded next time. */
    }
    return version;
  }
}
