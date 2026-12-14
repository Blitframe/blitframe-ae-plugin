import { describe, it, expect } from 'vitest';
import { TurnResults, mergeBatch } from '../../src/panel/blitframe/turnResults';

const ad = { projectId: 'p1', name: 'Sale', variation: 'sunset' };
const batch = {
  id: 'b1',
  projectId: 'p1',
  sourceVersionId: 'source',
  status: 'finished',
  total: 3,
  failed: 1,
  variations: [
    { name: 'blue', status: 'succeeded', headVersionId: 'v4' },
    { name: 'red', status: 'failed', headVersionId: null },
    { name: 'green', status: 'succeeded', headVersionId: 'v5' },
  ],
};
describe('chat results', () => {
  it('keeps all the versions in one turn, including changes to separate variations', () => {
    const turn = new TurnResults(ad);
    for (const [number, variation] of [
      [3, 'SUNSET'],
      [4, 'ocean'],
      [4, 'ocean'],
    ] as const) {
      turn.start('edit', 'mcp__blitframe__edit_project', { variation });
      turn.done('edit', JSON.stringify({ id: 'v' + number, number, projectId: 'p1' }));
    }
    turn.start('other', 'edit_project', { projectId: 'p2' });
    turn.done('other', '{"id":"v6","number":6}');
    turn.start('read', 'get_version', {});
    turn.done('read', '{"id":"v7","number":7}');
    expect(turn.group().versions).toEqual([
      { id: 'v3', number: 3, message: '', variation: 'sunset' },
      { id: 'v4', number: 4, message: '', variation: 'ocean' },
    ]);
  });
  it('groups a new variation and its first edit into one tile', () => {
    const turn = new TurnResults(ad);
    turn.start('new', 'blitframe_create_variation', { projectId: 'p1' });
    turn.done('new', '{"name":"lime","headVersionId":"source"}');
    turn.start('edit', 'edit_project', { variation: 'lime' });
    turn.done('edit', '{"id":"v4","number":4}');
    expect(turn.group()).toMatchObject({ versions: [], variations: [{ name: 'lime', headVersionId: 'v4' }] });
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
    expect(turn.group()).toMatchObject({
      pending: [],
      failed: 1,
      variations: [
        { name: 'blue', headVersionId: 'v4' },
        { name: 'green', headVersionId: 'v5' },
      ],
    });
  });
  it('can resume a truncated batch from its ID and handles a missing edit reply', () => {
    const turn = new TurnResults(ad);
    turn.start('create', 'create_variation_batch', {});
    turn.done('create', '{"id":"b1","projectId":"p1","variations":[');
    expect(turn.group().pending).toEqual(['b1']);
    expect(mergeBatch(turn.group(), batch)).toMatchObject({ pending: [], failed: 1 });
    turn.start('edit', 'edit_project', { variation: 'sunset' });
    turn.done('edit', '');
    expect(turn.missing).toBe(true);
  });
});
