import { lastFirst, type ListedVersion } from '../../core/blitframe/versions';

// The numbers of the Versions list. Blitframe numbers every save, corrections included; here a result keeps the number of its first
// save. Versions up to base were listed before the panel kept numbers and go by Blitframe's.
export interface VersionNumbers {
  base: number;
  given: Record<string, number>;
}

// Blitframe gives no number to a version made for a render, which a variation can start from.
const listedBefore = (numbers: VersionNumbers, number?: number | null) => number != null && number <= numbers.base;

export function shownNumber(numbers: VersionNumbers | null, v: { id: string; number?: number }): number | undefined {
  if (!numbers || listedBefore(numbers, v.number)) return v.number;
  return numbers.given[v.id];
}

export const lastNumber = (numbers: VersionNumbers | null) => (numbers ? Math.max(numbers.base, ...Object.values(numbers.given)) : 0);

// The versions a later one took the number of, each with that one: its corrections, known even when the request that made them was cut
// off or their variation was deleted.
export function replaced(numbers: VersionNumbers | null, find: (id: string) => ListedVersion | undefined): [string, string][] {
  const newest = new Map<number, ListedVersion>();
  const old: [string, string][] = [];
  for (const [id, number] of Object.entries(numbers?.given ?? {})) {
    const v = find(id);
    const known = newest.get(number);
    if (!v) {
      if (known) old.push([known.id, id]);
      newest.delete(number);
      continue;
    }
    const later = !known || lastFirst(known, v) > 0;
    if (known) old.push(later ? [known.id, v.id] : [v.id, known.id]);
    if (later) newest.set(number, v);
  }
  return old;
}

export function giveNumbers(
  numbers: VersionNumbers,
  all: ListedVersion[],
  hidden: ReadonlySet<string>,
  corrected: ReadonlyMap<string, string>,
): VersionNumbers {
  const results = new Map<string, string[]>();
  for (const { id, number } of [...all].sort(lastFirst).reverse()) {
    if (listedBefore(numbers, number) || (hidden.has(id) && !corrected.has(id))) continue;
    const kept = corrected.get(id) ?? id;
    results.set(kept, [...(results.get(kept) ?? []), id]);
  }
  const given = { ...numbers.given };
  let last = lastNumber(numbers);
  let changed = false;
  for (const ids of results.values()) {
    if (ids.every((id) => id in given)) continue;
    const number = ids.map((id) => given[id]).find(Boolean) ?? ++last;
    for (const id of ids) given[id] ??= number;
    changed = true;
  }
  return changed ? { ...numbers, given } : numbers;
}
