import { describe, it, expect } from 'vitest';
import type { ListedVersion } from '../../src/core/blitframe/versions';
import { draftsIn, fromLabel, mergeBatch, split, TurnResults, variationTitle, versionRows } from '../../src/panel/blitframe/turnResults';

const ad = { projectId: 'p1', name: 'Sale', variation: 'sunset' };
const batch = {
  id: 'b1',
  projectId: 'p1',
  sourceVersionId: 'source',
  status: 'finished',
  total: 4,
  failed: 1,
  variations: [
    { name: 'blue', status: 'succeeded', headVersionId: 'v4' },
    { name: 'red', status: 'failed', headVersionId: null },
    { name: 'green', status: 'succeeded', headVersionId: 'v5' },
    { name: 'same', status: 'succeeded', headVersionId: 'source' },
  ],
};
const listed = (number: number, variation: string, parent: number | null): ListedVersion => ({
  id: 'v' + number,
  projectId: 'p1',
  parentVersionId: parent === null ? null : 'v' + parent,
  number,
  message: 'm' + number,
  createdAt: '2026-12-16T08:00:00Z',
  composition: null,
  renderable: true,
  problems: [],
  warnings: [],
  name: null,
  variation,
});
const all = [
  listed(8, 'v1-9x16', 1),
  listed(7, 'v1-1x1', 1),
  listed(6, 'v2-9x16', 4),
  listed(5, 'v2-1x1', 3),
  listed(4, 'v2-9x16', 2),
  listed(3, 'v2-1x1', 2),
  listed(2, 'main', 1),
  listed(1, 'main', null),
];
const find = (id: string) => all.find((v) => v.id === id);
const saved = {
  role: 'results' as const,
  variations: [
    { name: 'v2-1x1', headVersionId: 'v5' },
    { name: 'v2-9x16', headVersionId: 'v6' },
    { name: 'v1-1x1', headVersionId: 'v7' },
    { name: 'v1-9x16', headVersionId: 'v8' },
  ],
  versions: [
    { id: 'v3', number: 3, message: '', variation: 'v2-1x1' },
    { id: 'v4', number: 4, message: '', variation: 'v2-9x16' },
  ],
  pending: [],
  failed: 0,
};

describe('chat results', () => {
  it('stays unsure about a save that reported failure, since it may have gone through', () => {
    const turn = new TurnResults(ad, 2);
    turn.start('t1', 'save_version', { variation: 'Sunset' });
    turn.failed('t1');
    turn.start('t2', 'get_variation_batch', {});
    turn.failed('t2');
    expect(turn.unsure).toEqual(['sunset']);
  });

  it('records the saves of one turn and nothing it only read, drafted or left unchanged', () => {
    const turn = new TurnResults(ad, 2);
    for (const [number, variation] of [
      [2, 'sunset'],
      [3, 'SUNSET'],
      [4, 'ocean'],
      [4, 'ocean'],
    ] as const) {
      turn.start('edit', 'mcp__blitframe__edit_project', { variation });
      turn.done('edit', JSON.stringify({ id: 'v' + number, number, projectId: 'p1' }));
    }
    turn.start('draft', 'edit_project', { moveHead: false });
    turn.done('draft', '{"id":"v5","number":5}');
    turn.start('other', 'edit_project', { projectId: 'p2' });
    turn.done('other', '{"id":"v6","number":6}');
    turn.start('read', 'get_version', {});
    turn.done('read', '{"id":"v7","number":7}');
    expect(turn.group().versions).toEqual([
      { id: 'v3', number: 3, message: '', variation: 'sunset' },
      { id: 'v4', number: 4, message: '', variation: 'ocean' },
    ]);
  });
  it('keeps the last save of each variation and calls the earlier ones drafts', () => {
    const turn = new TurnResults(ad, 2);
    for (const [number, variation] of [
      [3, 'v2-1x1'],
      [4, 'v2-9x16'],
      [5, 'v2-1x1'],
    ] as const) {
      turn.start('edit', 'edit_project', { variation });
      turn.done('edit', JSON.stringify({ id: 'v' + number, number }));
    }
    const { finals, drafts } = split(turn.group(), () => undefined);
    expect(finals.map((v) => v.id)).toEqual(['v4', 'v5']);
    expect(drafts).toEqual(['v3']);
  });
  it('hides the corrected saves of a chat stored by an earlier release', () => {
    const { finals } = split(saved, find);
    expect(finals.map((v) => v.number)).toEqual([5, 6, 7, 8]);
    expect(draftsIn([saved], find)).toEqual(['v3', 'v4']);
  });
  it('only reports completed rows for a batch created in this turn, once', () => {
    const turn = new TurnResults(ad);
    turn.start('read', 'get_variation_batch', {});
    turn.done('read', JSON.stringify(batch));
    expect(turn.group().variations).toEqual([]);
    turn.start('create', 'create_variation_batch', {});
    turn.done('create', JSON.stringify({ ...batch, status: 'running' }));
    expect(turn.group().pending).toEqual(['b1']);
    for (const id of ['read1', 'read2']) {
      turn.start(id, 'get_variation_batch', {});
      turn.done(id, JSON.stringify(batch));
    }
    expect(turn.group()).toMatchObject({ pending: [], failed: 1 });
    expect(turn.group().variations).toEqual([
      { name: 'blue', headVersionId: 'v4' },
      { name: 'green', headVersionId: 'v5' },
    ]);
  });
  it('can resume a truncated batch from its ID and remembers edits whose reply was lost', () => {
    const turn = new TurnResults(ad);
    turn.start('create', 'create_variation_batch', {});
    turn.done('create', '{"id":"b1","projectId":"p1","variations":[');
    expect(turn.group().pending).toEqual(['b1']);
    expect(mergeBatch(turn.group(), batch)).toMatchObject({ pending: [], failed: 1 });
    turn.start('edit', 'edit_project', { variation: 'sunset' });
    turn.done('edit', '');
    turn.start('cut', 'edit_project', { variation: 'ocean' });
    expect(turn.unsure).toEqual(['sunset', 'ocean']);
  });
});

describe('the version list', () => {
  it('names each version after the one it was made from, past hidden drafts', () => {
    const rows = versionRows(all, new Set(['v3', 'v4']), new Map());
    expect(rows.map((v) => [v.number, v.title, v.from])).toEqual([
      [8, 'V1-9x16', 1],
      [7, 'V1-1x1', 1],
      [6, 'V2-9x16', 2],
      [5, 'V2-1x1', 2],
      [2, '', 1],
      [1, '', null],
    ]);
    expect(rows.map(fromLabel)).toEqual(['', '', '', '', 'from V1', '']);
  });
  it('adds the source when the name lacks it and follows a version that restarted from an older one', () => {
    const rows = versionRows(
      [listed(5, 'main', 3), listed(4, 'square', 2), listed(3, 'main', 2), listed(2, 'main', 1), listed(1, 'main', null)],
      new Set(),
      new Map([['v5', 'v1']]),
    );
    expect(rows.slice(0, 2).map((v) => [v.title, v.from])).toEqual([
      ['', 1],
      ['V2-square', 2],
    ]);
    expect(variationTitle('v12-red')).toBe('V12-red');
    expect(variationTitle('main')).toBe('');
  });
});
