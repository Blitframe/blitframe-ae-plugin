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

function project() {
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
  return { versions, heads, asked, broken, index: new VersionIndex(source, 'p1') };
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

  it('gives an overtaken refresh the current list, not the one from before it', async () => {
    const { index } = project();
    const slow = index.refresh();
    index.add(version(9, null), 'fresh');
    expect((await slow).map((v) => v.number)).toEqual([9, 5, 4, 3, 2, 1]);
  });
});
