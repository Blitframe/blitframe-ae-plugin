import type { ProjectItems } from '../shared/bridge';

const BATCH = 100;

// AE's project indices include folders and footage and are one-based. Yield the host thread between batches.
export async function readProjectItems<T>(read: (first: number, count: number) => Promise<ProjectItems<T>>): Promise<ProjectItems<T>> {
  const first = await read(1, BATCH);
  const items = [...first.items];
  for (let i = BATCH + 1; i <= first.itemCount; i += BATCH) {
    const next = await read(i, BATCH);
    if (
      next.documentId !== first.documentId ||
      next.project !== first.project ||
      next.projectFolder !== first.projectFolder ||
      next.itemCount !== first.itemCount
    ) {
      throw new Error('The After Effects project changed. Refresh the list.');
    }
    items.push(...next.items);
  }
  return { ...first, items };
}
