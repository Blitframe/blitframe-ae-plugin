import type { Page, Project } from './types';

export async function everyPage<T>(load: (cursor: string | null) => Promise<Page<T>>): Promise<T[]> {
  const all: T[] = [];
  let cursor: string | null = null;
  do {
    const page: Page<T> = await load(cursor);
    all.push(...page.items);
    cursor = page.next;
  } while (cursor);
  return all;
}

type ListProjects = (query: { q?: string; before?: string | null; limit?: number }, signal?: AbortSignal) => Promise<Page<Project>>;

export async function looseProjects(
  list: ListProjects,
  query: { q?: string; before?: string | null; limit?: number },
  signal?: AbortSignal,
): Promise<Page<Project>> {
  const limit = query.limit ?? 50;
  let [before, skip] = query.before ? (JSON.parse(query.before) as [string | null, number]) : [null, 0];
  const items: Project[] = [];
  for (;;) {
    const page = await list({ q: query.q, before, limit: 1000 }, signal);
    const loose = page.items.filter((p) => !p.folderId).slice(skip);
    const room = limit - items.length;
    items.push(...loose.slice(0, room));
    if (loose.length > room) return { items, next: JSON.stringify([before, skip + room]) };
    if (!page.next) return { items, next: null };
    before = page.next;
    skip = 0;
  }
}
