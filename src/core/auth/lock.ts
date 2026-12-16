import type { NodeApis } from '../node';

// One refresh at a time across every After Effects open on this computer: the server rotates the refresh token on every use and treats
// a second use of an old one as theft, ending the connection for all of them. A lock older than staleMs belongs to a process that died.

const held = new Set<string>();

// A lock held past staleMs may already belong to another After Effects, which took it over.
function release(node: Pick<NodeApis, 'fs'>, lockPath: string): void {
  held.delete(lockPath);
  try {
    if (node.fs.readFileSync(lockPath, 'utf8') === String(process.pid)) node.fs.rmSync(lockPath, { force: true });
  } catch {
    // Already gone.
  }
}

// A page that reloads or closes never reaches the finally below, and its lock would hold every After Effects back until it turns stale.
export function releaseLocks(node: Pick<NodeApis, 'fs'>): void {
  for (const lockPath of held) release(node, lockPath);
}

export async function withFileLock<T>(
  node: Pick<NodeApis, 'fs' | 'path'>,
  lockPath: string,
  work: () => Promise<T>,
  options: { waitMs?: number; staleMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<T> {
  const waitMs = options.waitMs ?? 20_000;
  const staleMs = options.staleMs ?? 30_000;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const started = Date.now();
  node.fs.mkdirSync(node.path.dirname(lockPath), { recursive: true });
  for (;;) {
    try {
      const fd = node.fs.openSync(lockPath, 'wx');
      node.fs.writeSync(fd, String(process.pid));
      node.fs.closeSync(fd);
      held.add(lockPath);
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      try {
        if (Date.now() - node.fs.statSync(lockPath).mtimeMs > staleMs) {
          node.fs.rmSync(lockPath, { force: true });
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() - started > waitMs) throw new Error('Another After Effects is still refreshing the Blitframe connection.');
      await sleep(50);
    }
  }
  try {
    return await work();
  } finally {
    release(node, lockPath);
  }
}
