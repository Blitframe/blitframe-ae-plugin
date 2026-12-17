import { describe, expect, it } from 'vitest';
import { everyPage, looseProjects } from '../../src/core/blitframe/folders';
import type { Project } from '../../src/core/blitframe/types';

const project = (n: number, folderId: string | null): Project => ({
  id: 'p' + n,
  name: 'Project ' + n,
  createdAt: '',
  headVersionId: null,
  renderable: null,
  copiedFromVersionId: null,
  folderId,
});

const pages = (sizes: (string | null)[][]) => {
  let n = 0;
  const all = sizes.map((page) => page.map((folderId) => project(++n, folderId)));
  return async (query: { before?: string | null }) => {
    const at = Number(query.before ?? 0);
    return { items: all[at], next: at + 1 < all.length ? String(at + 1) : null };
  };
};

const walk = async (sizes: (string | null)[][], limit: number) => {
  const list = pages(sizes);
  const out: string[][] = [];
  let before: string | null = null;
  do {
    const page: { items: Project[]; next: string | null } = await looseProjects(list, { before, limit });
    out.push(page.items.map((p) => p.id));
    before = page.next;
  } while (before);
  return out;
};

describe('compositions outside any project', () => {
  it('fills each page across the server pages and repeats nothing', async () => {
    expect(
      await walk(
        [
          [null, 'f', null],
          ['f', 'f'],
          [null, null, 'f', null],
        ],
        2,
      ),
    ).toEqual([['p1', 'p3'], ['p6', 'p7'], ['p9']]);
  });

  it('ends without an empty page when nothing loose is left', async () => {
    expect(await walk([[null, null], ['f']], 2)).toEqual([['p1', 'p2']]);
    expect(await walk([['f'], ['f']], 2)).toEqual([[]]);
  });

  it('reads every page of a list', async () => {
    const list = pages([['f'], [null], ['f']]);
    expect((await everyPage((before) => list({ before }))).map((p) => p.id)).toEqual(['p1', 'p2', 'p3']);
  });
});
