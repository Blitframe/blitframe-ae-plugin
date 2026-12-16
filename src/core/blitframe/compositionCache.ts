import type { NodeApis } from '../node';
import type { BlitframeApi } from './api';
import { download } from '../net/http';

// Only data.json is needed for structural edits. Scope by service and workspace, then
// by the server's file digest. Two versions can safely share identical bytes.
export class CompositionCache {
  private readonly root: string;
  constructor(
    private readonly node: NodeApis,
    folder: string,
    workspace: string,
  ) {
    this.root = node.path.join(folder, 'compositions', node.crypto.createHash('sha256').update(workspace).digest('hex'));
  }

  private async digest(file: string) {
    const hash = this.node.crypto.createHash('sha256');
    const stat = await this.node.fs.promises.lstat(file);
    if (!stat.isFile()) throw new Error('Expected a composition file.');
    for await (const chunk of this.node.fs.createReadStream(file)) hash.update(chunk);
    return hash.digest('hex');
  }

  async remember(file: string) {
    const { fs, path, crypto } = this.node;
    const temp = path.join(this.root, crypto.randomUUID() + '.tmp');
    try {
      await fs.promises.mkdir(this.root, { recursive: true, mode: 0o700 });
      if (!(await fs.promises.lstat(file)).isFile()) return;
      await fs.promises.copyFile(file, temp, fs.constants.COPYFILE_EXCL);
      const hash = await this.digest(temp);
      await fs.promises.rename(temp, path.join(this.root, hash + '.json'));
      await this.trim();
    } catch {
      /* A full disk or a cache cleanup must not interrupt a save. */
    } finally {
      await fs.promises.unlink(temp).catch(() => undefined);
    }
  }

  private async trim() {
    const { fs, path } = this.node;
    const names = (await fs.promises.readdir(this.root)).filter((n) => /^[a-f0-9]{64}\.json$/.test(n));
    const entries = await Promise.all(
      names.map(async (name) => {
        const file = path.join(this.root, name);
        const info = await fs.promises.stat(file);
        return { file, at: info.mtimeMs, bytes: info.size };
      }),
    );
    let used = 0;
    for (const e of entries.sort((a, b) => b.at - a.at)) {
      used += e.bytes;
      if (used > 256 * 1024 * 1024 || Date.now() - e.at > 30 * 86400000) await fs.promises.unlink(e.file).catch(() => undefined);
    }
  }

  async workingCopy(
    api: Pick<BlitframeApi, 'getVersion' | 'compositionUrl'>,
    base: { projectId: string; id: string },
    signal: AbortSignal,
    onFolder?: (dir: string) => void,
  ) {
    const version = await api.getVersion(base.id, signal);
    const hash = version.files?.find((f) => f.path === 'data.json')?.sha256.toLowerCase();
    if (!hash || !/^[a-f0-9]{64}$/.test(hash) || version.id !== base.id || version.projectId !== base.projectId || signal.aborted) return;
    const { fs, path, os } = this.node;
    const saved = path.join(this.root, hash + '.json');
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'blitframe-edit-'));
    onFolder?.(dir);
    const file = path.join(dir, 'data.json');
    const cleanup = () => fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    try {
      const hit = (await this.digest(saved).catch(() => null)) === hash;
      if (hit) await fs.promises.copyFile(saved, file);
      else await download(this.node, await api.compositionUrl(base.id, signal), file, { signal });
      if ((await this.digest(file)) !== hash || signal.aborted) throw new Error('Could not verify the working copy.');
      if (!hit) await this.remember(file);
      return {
        file,
        hit,
        close: async () => {
          try {
            if (!signal.aborted && (await this.digest(file)) !== hash) await this.remember(file);
          } catch {
            /* The agent may remove its working file. */
          } finally {
            await cleanup();
          }
        },
      };
    } catch (err) {
      await cleanup();
      throw err;
    }
  }
}
