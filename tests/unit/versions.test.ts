import { describe, it, expect } from 'vitest';
import type { Variation, Version } from '../../src/core/blitframe/types';
import { VersionIndex } from '../../src/core/blitframe/versions';

const version = (number: number, parent: number | null): Version => ({
  id: 'v' + number,
  projectId: 'p1',
  parentVersionId: parent === null ? null : 'v' + parent,
  number,
  message: '',
  createdAt: '2026-12-16T08:00:00Z',
  composition: null,
  renderable: true,
  problems: [],
  warnings: [],
  name: null,
});

function project(keptIn?: ConstructorParameters<typeof VersionIndex>[2]) {
  const versions = new Map([version(1, null), version(2, 1), version(3, 2), version(4, 3), version(5, 1)].map((v) => [v.id, v]));
  const heads: Variation[] = [
    { name: 'main', headVersionId: 'v2', createdAt: '2026-12-16T08:00:00Z' },
    { name: 'v1-wide', headVersionId: 'v5', createdAt: '2026-12-16T08:05:00Z' },
    { name: 'v2-1x1', headVersionId: 'v4', createdAt: '2026-12-16T08:04:00Z' },
  ];
  const asked: string[] = [];
  const broken = new Set<string>();
  const source = {
    listVariations: async () => ({ items: heads.map((h) => ({ ...h })), next: null }),
    listVersions: async (_project: string, name: string, _signal?: AbortSignal, query: { before?: string | null } = {}) => {
      asked.push(name);
      if (broken.has(name)) throw new Error('offline');
      let id = query.before ?? heads.find((h) => h.name === name)!.headVersionId;
      const items: Version[] = [];
      while (id && items.length < 2) {
        const v = versions.get(id);
        if (!v) return { items, next: null };
        items.push(v);
        id = v.parentVersionId;
      }
      return { items, next: id };
    },
  };
  return { versions, heads, asked, broken, index: new VersionIndex(source, 'p1', keptIn) };
}

describe('version index', () => {
  it('lists every version once, newest first, with the variation that holds it', async () => {
    const { index } = project();
    const all = await index.refresh();
    expect(all.map((v) => [v.number, v.variation])).toEqual([
      [5, 'v1-wide'],
      [4, 'v2-1x1'],
      [3, 'v2-1x1'],
      [2, 'main'],
      [1, 'main'],
    ]);
    expect(index.latest('main')?.number).toBe(2);
  });

  it('says when only part of the list has been read', async () => {
    const { index, broken } = project();
    expect(index.loaded).toBe('part');
    broken.add('v1-wide');
    await index.refresh();
    expect(index.loaded).toBe('failed');
    broken.clear();
    await index.refresh();
    expect(index.loaded).toBe('all');
  });

  it('reads only the histories that moved', async () => {
    const { index, versions, heads, asked } = project();
    await index.refresh();
    asked.length = 0;
    versions.set('v6', version(6, 4));
    heads[2].headVersionId = 'v6';
    expect((await index.refresh())[0]).toMatchObject({ number: 6, variation: 'v2-1x1' });
    expect(asked).toEqual(['v2-1x1']);
  });

  it('fills the gap behind an added version and keeps the rest when one history fails', async () => {
    const { index, versions, heads, broken } = project();
    await index.refresh();
    versions.set('v6', version(6, 2));
    versions.set('v7', version(7, 6));
    heads[0].headVersionId = 'v7';
    index.add(version(7, 6), 'main');
    versions.set('v8', version(8, 5));
    heads[1].headVersionId = 'v8';
    broken.add('v1-wide');
    const all = await index.refresh();
    expect(all.filter((v) => v.variation === 'main').map((v) => v.number)).toEqual([7, 6, 2, 1]);
    expect(all.some((v) => v.number === 5)).toBe(true);
    expect(index.failed).toBe(1);
    broken.clear();
    expect((await index.refresh())[0].number).toBe(8);
    expect(index.failed).toBe(0);
  });

  it('repairs a gap two versions deep after two quick adds', async () => {
    const { index, versions, heads } = project();
    await index.refresh();
    versions.set('v6', version(6, 2));
    versions.set('v7', version(7, 6));
    versions.set('v8', version(8, 7));
    heads[0].headVersionId = 'v8';
    index.add(version(7, 6), 'main');
    index.add(version(8, 7), 'main');
    const all = await index.refresh();
    expect(all.filter((v) => v.variation === 'main').map((v) => v.number)).toEqual([8, 7, 6, 2, 1]);
  });

  it('reads a history whose first version came from one that can no longer be listed only once', async () => {
    const { versions, heads, asked, index } = project();
    versions.set('v7', version(7, 6));
    heads.push({ name: 'orphan', headVersionId: 'v7', createdAt: '2026-12-16T08:06:00Z' });
    await index.refresh();
    asked.length = 0;
    await index.refresh();
    expect(asked).toEqual([]);
  });

  it('knows that a version it did not read may be older than one just added', async () => {
    const { index, versions, heads } = project();
    await index.refresh();
    index.add(version(6, 2), 'main');
    expect(index.loaded).toBe('all');

    const slow = index.refresh();
    versions.set('v6', version(6, 2));
    versions.set('v7', version(7, 5));
    versions.set('v8', version(8, 6));
    heads[1].headVersionId = 'v7';
    heads[0].headVersionId = 'v8';
    index.add(version(8, 6), 'main');
    expect(index.loaded).toBe('part');
    await slow;
    expect(index.loaded).toBe('part');
    expect((await index.refresh()).map((v) => v.number)).toEqual([8, 7, 6, 5, 4, 3, 2, 1]);
    expect(index.loaded).toBe('all');
  });

  it('counts as read once a whole read ends, even when a later one that stopped came between', async () => {
    const { index, versions, heads } = project();
    for (let n = 10; n < 40; n++) {
      versions.set('v' + n, version(n, 1));
      heads.push({ name: 'size-' + n, headVersionId: 'v' + n, createdAt: '2026-12-16T09:00:00Z' });
    }
    const whole = index.refresh();
    const stop = new AbortController();
    const later = index.refresh(stop.signal, () => stop.abort());
    await expect(later).rejects.toThrow();
    await whole;
    expect(index.loaded).toBe('all');
  });

  it('reads again when somebody saved while it was read', async () => {
    const { index, versions, heads, asked } = project();
    const reads = asked.push.bind(asked);
    asked.push = (name) => {
      if (name === 'v1-wide' && !versions.has('v6')) {
        versions.set('v6', version(6, 2));
        versions.set('v7', version(7, 5));
        heads[0].headVersionId = 'v6';
        heads[1].headVersionId = 'v7';
      }
      return reads(name);
    };
    expect((await index.refresh()).map((v) => v.number)).toEqual([7, 6, 5, 4, 3, 2, 1]);
    expect(index.loaded).toBe('all');
  });

  it('stays unread when a version is added while the list is', () => {
    const { index } = project();
    index.add(version(1, null), 'main');
    expect(index.loaded).toBe('part');
  });

  it('gives each of two variations that start from one draft a version of its own', async () => {
    const { index, versions, heads } = project();
    versions.set('v6', { ...version(6, 2), createdAt: '2026-12-16T08:10:00Z' });
    versions.set('v7', { ...version(7, 6), createdAt: '2026-12-16T08:12:00Z' });
    heads.push({ name: 'red', headVersionId: 'v7', createdAt: '2026-12-16T08:11:00Z' });
    heads.push({ name: 'plain', headVersionId: 'v6', createdAt: '2026-12-16T08:11:30Z' });
    const all = await index.refresh();
    expect(all.slice(0, 2).map((v) => [v.number, v.variation])).toEqual([
      [7, 'red'],
      [6, 'plain'],
    ]);
  });

  it('leaves the version a batch made for a variation there when others start from it', async () => {
    const { index, versions, heads } = project();
    versions.set('v6', { ...version(6, 2), createdAt: '2026-12-16T08:10:00Z' });
    versions.set('v7', { ...version(7, 6), createdAt: '2026-12-16T08:12:00Z' });
    heads.push({ name: 'wide', headVersionId: 'v7', createdAt: '2026-12-16T08:10:00.040Z' });
    heads.push({ name: 'green', headVersionId: 'v6', createdAt: '2026-12-16T08:20:00Z' });
    await index.refresh();
    expect(index.get('v6')!.variation).toBe('wide');
  });

  it('knows a draft two variations start from, and leaves a result where a chat shows it', async () => {
    const kept: Record<string, string> = { v6: '' };
    const { index, versions, heads } = project(() => (id) => kept[id]);
    versions.set('v6', { ...version(6, 2), createdAt: '2026-12-16T08:10:00Z' });
    versions.set('v7', { ...version(7, 6), createdAt: '2026-12-16T08:12:00Z' });
    heads.push({ name: 'red', headVersionId: 'v7', createdAt: '2026-12-16T08:10:01Z' });
    heads.push({ name: 'plain', headVersionId: 'v6', createdAt: '2026-12-16T08:20:00Z' });
    await index.refresh();
    expect(index.get('v6')!.variation).toBe('plain');
    kept.v6 = 'red';
    await index.refresh();
    expect(index.get('v6')!.variation).toBe('red');
    kept.v6 = 'plain';
    await index.refresh();
    expect(index.get('v6')!.variation).toBe('plain');
    versions.set('v8', { ...version(8, 6), createdAt: '2026-12-16T08:22:00Z' });
    heads[heads.length - 1].headVersionId = 'v8';
    await index.refresh();
    expect(index.get('v6')!.variation).toBe('plain');
    expect(index.get('v7')!.variation).toBe('red');
    kept.v6 = '';
    await index.refresh();
    expect(index.get('v6')!.variation).toBe('red');
  });

  it('gives an overtaken refresh the current list, not the one from before it', async () => {
    const { index } = project();
    const slow = index.refresh();
    index.add(version(9, null), 'fresh');
    expect((await slow).map((v) => v.number)).toEqual([9, 5, 4, 3, 2, 1]);
    expect(index.loaded).toBe('part');
  });
});
