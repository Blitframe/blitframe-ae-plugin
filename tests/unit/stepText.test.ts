import { describe, expect, it } from 'vitest';
import type { Step } from '../../src/panel/blitframe/chats';
import { stepText, wentWrong } from '../../src/panel/blitframe/stepText';

const listed = { v14: { number: 14, title: 'V13-1x1' } } as Record<string, { number: number; title: string }>;
const selection = { find: (id: string) => listed[id] as never, number: ({ id }: { id: string }) => listed[id]?.number };
const text = (step: Partial<Step>) => stepText({ id: 't', name: '', state: 'done', detail: '', ...step }, selection);

describe('the words of a step', () => {
  it('names a version by its place in the list, and a draft as one', () => {
    expect(text({ name: 'edit_project', of: { variation: 'v13-1x1', versionId: 'v14' } })).toBe('Saved V14 · V13-1x1');
    expect(text({ name: 'save_version', state: 'running', of: { variation: 'v13-1x1', draft: true } })).toBe('Saving a draft of V13-1x1');
  });

  it('does not say that a save which failed or was cut off is done', () => {
    expect(text({ name: 'save_version', state: 'failed', of: { variation: 'v13-1x1' } })).toBe('Tried to save V13-1x1');
    expect(text({ name: 'create_variation_batch', state: 'failed', about: '6 versions' })).toBe('Tried to prepare 6 versions');
  });

  it('says how many a batch holds', () => {
    expect(text({ name: 'create_render_batch', about: '6 renders' })).toBe('Started 6 renders');
    expect(text({ name: 'create_render_batch', state: 'running', about: '6 renders' })).toBe('Starting 6 renders');
  });

  it('says what is going on while a step runs', () => {
    const running = (name: string, about?: string) => text({ name, about, state: 'running' });
    expect(running('get_variation_batch')).toBe('Checking the versions');
    expect(running('Read', 'data.json')).toBe('Reading data.json');
    expect(running('list_fonts')).toBe('Looking up fonts');
    expect(running('blitframe_delete_render_link')).toBe('Deleting render link');
    expect(running('command', 'make the clip green')).toBe('Make the clip green');
  });

  it('marks steps as failed only until the same step goes right', () => {
    const steps = (...states: Step['state'][]) => states.map((state, i) => ({ id: 't' + i, name: 'save_version', state, detail: '' }));
    expect(wentWrong(steps('done', 'failed'))).toBe(true);
    expect(wentWrong(steps('failed', 'done'))).toBe(false);
    expect(wentWrong([{ id: 't', name: 'read_file', state: 'failed', detail: '' }])).toBe(false);
    const saves = (name: string, variation: string): Step[] => [
      { id: 'a', name: 'save_version', state: 'failed', detail: '', of: { variation: 'story' } },
      { id: 'b', name, state: 'done', detail: '', of: { variation } },
    ];
    expect(wentWrong(saves('save_version', 'square'))).toBe(true);
    expect(wentWrong(saves('blitframe_edit_project', 'story'))).toBe(false);
  });

  it('reads as something done for a tool it does not know', () => {
    expect(text({ name: 'blitframe_delete_render_link' })).toBe('Deleted render link');
    expect(text({ name: 'polish_audio' })).toBe('Polish audio');
  });
});
