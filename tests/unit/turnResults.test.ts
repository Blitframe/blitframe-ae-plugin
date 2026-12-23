import { describe, it, expect } from 'vitest';
import type { ListedVersion } from '../../src/core/blitframe/versions';
import { giveNumbers, type VersionNumbers } from '../../src/panel/blitframe/versionNumbers';
import { draftsIn, fromLabel, mergeBatch, newestIn, split, TurnResults, variationTitle, versionRows } from '../../src/panel/blitframe/turnResults';

const ad = { projectId: 'p1', name: 'Sale', variation: 'sunset' };

describe('how far a request is', () => {
  const turn = () => {
    let calls = 0;
    const results = new TurnResults(ad);
    const call = (name: string, input: Record<string, unknown>, answer: object = {}) => {
      const id = 't' + ++calls;
      results.start(id, name, input);
      results.done(id, JSON.stringify({ id, number: calls, ...answer }));
    };
    return { results, call, progress: () => results.progress(() => undefined) };
  };

  it('counts drafts, then versions, out of the variations prepared for it', () => {
    const { call, progress } = turn();
    expect(progress()).toBeNull();
    call('create_variation_batch', { variations: [{ name: 'V1-English' }, { name: 'v1-spanish' }] }, { status: 'queued' });
    expect(progress()).toEqual({ what: 'version', done: 0, of: 2 });
    call('save_version', { variation: 'v1-english', moveHead: false });
    call('save_version', { variation: 'v1-english', moveHead: false });
    expect(progress()).toEqual({ what: 'draft', done: 1, of: 2 });
    call('save_version', { variation: 'v1-spanish', moveHead: false });
    call('edit_project', { variation: 'v1-english' });
    expect(progress()).toEqual({ what: 'version', done: 1, of: 2 });
  });

  it('gives no total when it cannot know one', () => {
    const { call, progress } = turn();
    call('create_variation', { name: 'v1-english' });
    call('edit_project', { variation: 'v1-english' });
    call('create_variation', { name: 'v1-spanish' });
    expect(progress()).toEqual({ what: 'version', done: 1 });
    call('edit_project', { variation: 'v1-spanish' });
    expect(progress()).toEqual({ what: 'version', done: 2 });
  });

  it('goes on counting when a follow-up restarts the agent', () => {
    const { results, call } = turn();
    call('create_variation_batch', { variations: [{ name: 'v1-english' }, { name: 'v1-spanish' }] }, { status: 'queued' });
    call('save_version', { variation: 'v1-english', moveHead: false });
    expect(new TurnResults(ad, 0, results.earlier()).progress(() => undefined)).toEqual({ what: 'draft', done: 1, of: 2 });
  });

  it('does not count a save that failed', () => {
    const results = new TurnResults(ad);
    results.start('t1', 'save_version', { variation: 'v1-english', moveHead: false });
    results.failed('t1');
    expect(results.progress(() => undefined)).toBeNull();
  });
});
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
  it('counts a save without a message, to which Blitframe gives one of its own', () => {
    const results = new TurnResults(ad, 13);
    const answer = (id: string, number: number) => JSON.stringify({ id, number, message: 'Edit Headline text', parentVersionId: 'v13' });
    results.start('t1', 'edit_project', { variation: 'main', moveHead: false, replacements: { text: [] } });
    results.done('t1', answer('d14', 14));
    expect([...results.starts]).toEqual([['d14', 'v13']]);
    results.start('t2', 'edit_project', { variation: 'main', replacements: { text: [] } });
    results.done('t2', answer('v15', 15));
    expect(results.group().versions.map((v) => v.id)).toEqual(['v15']);
    results.start('t3', 'edit_project', { variation: 'main', replacements: { text: [] } });
    results.failed('t3', 'Connection failed');
    const all = [{ id: 'v16', number: 16, message: 'Edit Price text', variation: 'main', parentVersionId: 'v15' }] as ListedVersion[];
    expect(results.missed(all, new Set()).map((v) => v.id)).toEqual(['v16']);
  });

  const answered = (turn: TurnResults, input: Record<string, unknown>, id: string, number: number) => {
    turn.start('t', 'save_version', input);
    turn.done('t', JSON.stringify({ id, number }));
  };

  it('does not take a version the user has for a draft when the draft changed nothing', () => {
    const turn = new TurnResults(ad, 3);
    answered(turn, { variation: 'sunset', moveHead: false, expectedHeadVersionId: 'v3' }, 'v3', 3);
    answered(turn, { variation: 'sunset' }, 'v4', 4);
    answered(turn, { variation: 'sunset', moveHead: false, expectedHeadVersionId: 'v4' }, 'v4', 4);
    answered(turn, { variation: 'ocean', moveHead: false, restoreFromVersionId: 'v5' }, 'v5', 5);
    expect([...turn.drafted.values()].filter(Boolean)).toEqual([]);
    expect(turn.group().versions.map((v) => v.id)).toEqual(['v4']);
  });

  it('does not take the version it saved onto for its own when the save changed nothing', () => {
    const turn = new TurnResults(ad, 3);
    answered(turn, { variation: 'sunset', expectedHeadVersionId: 'v4' }, 'v4', 4);
    expect(turn.group().versions).toEqual([]);
  });

  it('counts a variation made from a draft and saved as it is, where the answer is the draft', () => {
    const turn = new TurnResults(ad, 3);
    answered(turn, { variation: 'sunset', moveHead: false }, 'd4', 4);
    turn.start('t', 'create_variation', { name: 'Square', fromVersionId: 'd4' });
    turn.done('t', JSON.stringify({ name: 'square', headVersionId: 'd4' }));
    turn.start('t', 'save_version', { variation: 'square', message: 'Square' });
    turn.done('t', JSON.stringify({ id: 'd4', number: 4, message: 'First try' }));
    expect(turn.group().versions).toEqual([{ id: 'd4', number: 4, message: 'First try', variation: 'square' }]);
  });

  it('finds the versions of this request that no answer named', () => {
    const made = (id: string, number: number | null, variation: string, parentVersionId: string) =>
      ({ ...listed(number ?? 0, variation, null), id, number, parentVersionId }) as ListedVersion;
    const turn = new TurnResults(ad, 3);
    turn.start('t', 'create_variation', { name: 'spanish', fromVersionId: 'own' });
    turn.done('t', JSON.stringify({ name: 'spanish', headVersionId: 'own' }));
    turn.start('t', 'create_variation_batch', { fromVersionId: 'v3', variations: [{ name: 'red', replacements: [] }, { name: 'plain' }] });
    turn.done('t', JSON.stringify({ id: 'b1', status: 'queued' }));
    answered(turn, { variation: 'red' }, 'v5', 5);
    const mate = made('v6', 6, 'spanish', 'own');
    const all = [mate, made('v5', 5, 'red', 'v4'), made('v4', 4, 'red', 'v3'), made('own', null, 'spanish', 'v3')];
    expect(turn.missed(all, new Set()).map((v) => v.id)).toEqual(['v4', 'own']);
  });

  it('is sure that a save Blitframe refused was not made', () => {
    const turn = new TurnResults(ad, 2);
    for (const [variation, text] of [
      ['moved', 'head_moved: The variation has a newer version.'],
      ['typo', 'Error: invalid_request: The message is too long.'],
      ['file', 'No file at C:\\ads\\photo.png.'],
      ['dropped', 'Connection failed'],
      ['broken', 'internal_error: Something went wrong.'],
      ['gateway', 'http_502: Blitframe answered 502.'],
      ['down', 'temporarily_unavailable: Try again.'],
    ]) {
      turn.start('t', 'save_version', { variation });
      turn.failed('t', text);
    }
    expect(turn.lost.map((l) => l.variation)).toEqual(['dropped', 'broken', 'gateway', 'down']);
  });

  it('keeps a finished batch when a follow-up restarts the agent', () => {
    const turn = new TurnResults(ad);
    turn.start('create', 'create_variation_batch', {});
    turn.done('create', JSON.stringify(batch));
    const next = new TurnResults(ad, 0, turn.earlier());
    expect(next.group()).toEqual(turn.group());
    expect(next.group().variations).toHaveLength(2);
  });

  it('stays unsure about a save that reported failure, since it may have gone through', () => {
    const turn = new TurnResults(ad, 2);
    turn.start('t1', 'save_version', { variation: 'Sunset' });
    turn.failed('t1');
    turn.start('t2', 'get_variation_batch', {});
    turn.failed('t2');
    expect(turn.lost.map((l) => l.variation)).toEqual(['sunset']);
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
    expect(draftsIn([saved], find)).toEqual([
      ['v3', 'v5'],
      ['v4', 'v6'],
    ]);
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
    expect(turn.lost.map((l) => l.variation)).toEqual(['sunset', 'ocean']);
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

it('keeps the name of a version whose source was corrected', () => {
  const all = [listed(4, 'main', 2), listed(3, 'square', 2), listed(2, 'main', 1), listed(1, 'main', null)];
  const rows = versionRows(all, new Set(['v2']), new Map(), { base: 1, given: { v2: 2, v3: 3, v4: 2 } });
  expect(rows.map((v) => [v.number, v.title, v.from])).toEqual([
    [3, 'V2-square', 2],
    [2, '', 1],
    [1, '', null],
  ]);
});

it('names a version that an old chat calls made from itself after its parent', () => {
  const rows = versionRows(
    [listed(2, 'main', 1), listed(1, 'main', null)],
    new Set(),
    new Map([
      ['v2', 'gone'],
      ['gone', 'gone'],
    ]),
  );
  expect(rows[0].from).toBe(1);
});

it('lists no version before its number is known', () => {
  const all = [listed(3, 'b', 1), listed(2, 'a', 1), listed(1, 'main', null)];
  const rows = (given: Record<string, number>) => versionRows(all, new Set(), new Map(), { base: 1, given }).map((v) => [v.id, v.number]);
  expect(rows({ v2: 2 })).toEqual([
    ['v2', 2],
    ['v1', 1],
  ]);
  expect(rows({ v2: 2, v3: 3 })).toHaveLength(3);
});

it('lists a variation made from a render, whose version has no number in Blitframe', () => {
  const all = [listed(1, 'main', null), { ...listed(0, 'spanish', 1), id: 'own', number: null as unknown as number }];
  const rows = (numbers: VersionNumbers | null) => versionRows(all, new Set(), new Map(), numbers).map((v) => [v.id, v.number]);
  expect(rows(giveNumbers({ base: 1, given: {} }, all, new Set(), new Map()))).toEqual([
    ['own', 2],
    ['v1', 1],
  ]);
  expect(rows(null)).toEqual([['v1', 1]]);
});

it('knows the newest version of a variation when the list numbers a later one higher', () => {
  const all = [listed(3, 'main', 2), listed(2, 'main', 1), listed(1, 'main', null)];
  const rows = versionRows(all, new Set(), new Map(), { base: 1, given: { v3: 2, v2: 3 } });
  expect(rows.map((v) => v.id)).toEqual(['v2', 'v3', 'v1']);
  expect(newestIn(rows)?.id).toBe('v3');
  expect(newestIn(rows, 'main')?.id).toBe('v3');
  expect(newestIn(rows, 'square')).toBeUndefined();
  const own = { ...listed(0, 'promo', 1), id: 'own', number: null as unknown as number };
  const opened = (createdAt: string) =>
    newestIn(versionRows([...all, { ...own, createdAt }], new Set(), new Map(), { base: 3, given: { own: 4 } }))?.id;
  expect(opened('2020-01-01T00:00:00Z')).toBe('v3');
  expect(opened('2040-01-01T00:00:00Z')).toBe('own');
});
