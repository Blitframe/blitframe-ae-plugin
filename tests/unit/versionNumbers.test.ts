import { describe, expect, it } from 'vitest';
import type { ListedVersion } from '../../src/core/blitframe/versions';
import { giveNumbers, replaced, shownNumber, type VersionNumbers } from '../../src/panel/blitframe/versionNumbers';

const v = (number: number, variation: string) => ({ id: 'v' + number, number, variation }) as ListedVersion;
const none = new Set<string>();
const nothing = new Map<string, string>();
const shown = (numbers: VersionNumbers, all: ListedVersion[], hidden = none) =>
  Object.fromEntries(all.filter((x) => !hidden.has(x.id)).map((x) => [x.variation, shownNumber(numbers, x)]));

describe('the numbers of the Versions list', () => {
  it('keeps the number of a result through every correction, and leaves no gaps', () => {
    const first = [v(1, 'main')];
    let numbers = giveNumbers({ base: 1, given: {} }, first, none, nothing);
    const drafts = [v(3, 'arabic'), v(2, 'english'), ...first];
    numbers = giveNumbers(numbers, drafts, none, nothing);
    expect(shown(numbers, drafts)).toEqual({ main: 1, english: 2, arabic: 3 });

    const corrected = new Map([
      ['v2', 'v4'],
      ['v3', 'v5'],
    ]);
    const hidden = new Set(corrected.keys());
    const all = [v(6, 'spanish'), v(5, 'arabic'), v(4, 'english'), ...drafts];
    numbers = giveNumbers(numbers, all, hidden, corrected);
    expect(shown(numbers, all, hidden)).toEqual({ main: 1, english: 2, arabic: 3, spanish: 4 });
    expect(shownNumber(numbers, { id: 'v3', number: 3 })).toBe(3);
  });

  it('gives a later request for the same variation a number of its own', () => {
    const numbers = giveNumbers({ base: 1, given: { v2: 2 } }, [v(3, 'square'), v(2, 'square'), v(1, 'main')], none, nothing);
    expect(numbers.given).toEqual({ v2: 2, v3: 3 });
  });

  it('numbers by the first save of each result when several arrive together', () => {
    const all = [v(4, 'a'), v(3, 'b'), v(2, 'a'), v(1, 'main')];
    const numbers = giveNumbers({ base: 1, given: {} }, all, new Set(['v2']), new Map([['v2', 'v4']]));
    expect(numbers.given).toEqual({ v2: 2, v4: 2, v3: 3 });
  });

  it('gives a version somebody else saved before a correction a number of its own', () => {
    const all = [v(6, 'main'), v(5, 'main'), v(4, 'main'), v(3, 'main')];
    const numbers = giveNumbers({ base: 3, given: { v4: 4 } }, all, new Set(['v4']), new Map([['v4', 'v6']]));
    expect(numbers.given).toEqual({ v4: 4, v5: 5, v6: 4 });
  });

  it('keeps the numbers a composition already had and never reuses one', () => {
    const old = [v(27, 'spanish'), v(7, 'english'), v(1, 'main')];
    const numbers = giveNumbers({ base: 27, given: { v30: 28 } }, [v(31, 'main'), ...old], none, nothing);
    expect(shown(numbers, old)).toEqual({ spanish: 27, english: 7, main: 1 });
    expect(shownNumber(numbers, { id: 'v31', number: 31 })).toBe(29);
  });

  it('knows a correction by its number alone, even once its variation is deleted', () => {
    const numbers = { base: 1, given: { v2: 2, v3: 3, v4: 2 } };
    const all = [v(4, 'a'), v(3, 'b'), v(2, 'a'), v(1, 'main')];
    const find = (list: ListedVersion[]) => (id: string) => list.find((x) => x.id === id);
    expect(replaced(numbers, find(all))).toEqual([['v2', 'v4']]);
    expect(replaced(numbers, find(all.slice(1)))).toEqual([['v2', 'v4']]);
    expect(replaced(numbers, find(all.filter((x) => x.id !== 'v2')))).toEqual([]);
  });

  it('waits to number a version whose turn has not reported it', () => {
    const withheld = new Set(['v2']);
    const numbers = giveNumbers({ base: 1, given: {} }, [v(3, 'main'), v(2, 'main'), v(1, 'main')], withheld, nothing);
    expect(numbers.given).toEqual({ v3: 2 });
  });
});
