import { it, expect } from 'vitest';
import { CompositionCache } from '../../src/core/blitframe/compositionCache';
import { node, tempDir, fakeServer } from './support';
import type { Version } from '../../src/core/blitframe/types';

it('uses exact packaged bytes, isolates working copies and workspaces and downloads new content once', async () => {
  const root = tempDir();
  const cache = new CompositionCache(node, root, 'local/workspace');
  const file = node.path.join(root, 'data.json');
  const signal = new AbortController().signal;
  const base = { id: 'version-1', projectId: 'winter' };
  let content = '{"name":"winter","font":"packaged"}';
  const server = await fakeServer((_, res) => {
    res.writeHead(200);
    res.end(content);
  });
  const version = () =>
    ({ ...base, files: [{ path: 'data.json', sha256: node.crypto.createHash('sha256').update(content).digest('hex') }] }) as Version;
  const api = { getVersion: async () => version(), compositionUrl: async () => server.url + '/data.json' };
  try {
    node.fs.writeFileSync(file, content);
    await cache.remember(file);
    node.fs.unlinkSync(file);
    const first = await cache.workingCopy(api, base, signal);
    expect(first?.hit).toBe(true);
    node.fs.writeFileSync(first!.file, 'changed locally');
    const second = await cache.workingCopy(api, base, signal);
    expect(node.fs.readFileSync(second!.file, 'utf8')).toBe(content);
    await first!.close();
    await second!.close();
    expect(node.fs.existsSync(first!.file)).toBe(false);
    expect(server.requests).toHaveLength(0);
    let folder = '';
    const other = await new CompositionCache(node, root, 'remote/workspace').workingCopy(api, base, signal, (dir) => {
      folder = node.fs.existsSync(node.path.join(dir, 'data.json')) ? '' : dir;
    });
    expect(other?.hit).toBe(false);
    expect(folder).toBe(node.path.dirname(other!.file));
    await other!.close();
    content = '{"name":"updated remotely"}';
    base.id = 'version-2';
    for (const hit of [false, true]) {
      const next = await cache.workingCopy(api, base, signal);
      expect(next?.hit).toBe(hit);
      expect(node.fs.readFileSync(next!.file, 'utf8')).toBe(content);
      await next!.close();
    }
    expect(server.requests).toHaveLength(2);
    expect(await cache.workingCopy({ ...api, getVersion: async () => ({ ...version(), projectId: 'other' }) }, base, signal)).toBeUndefined();
  } finally {
    await server.close();
    node.fs.rmSync(root, { recursive: true, force: true });
  }
});
