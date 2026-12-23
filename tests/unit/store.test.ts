import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, it, vi } from 'vitest';
import { fileStore } from '../../src/core/store';
import { node, tempDir } from './support';

it('keeps what it is given in files, for the next panel to read', () => {
  const folder = path.join(tempDir(), 'versions');
  const store = fileStore(node, folder);
  expect(store.get('numbers.w-1/p-1/main', null)).toBeNull();
  store.set('numbers.w-1/p-1/main', { base: 1 });
  store.set('numbers.w-1/p-10/main', { base: 10 });
  expect(store.get('numbers.w-1/p-1/main', null)).toEqual({ base: 1 });

  const reopened = fileStore(node, folder);
  expect(reopened.get('numbers.w-1/p-1/main', null)).toEqual({ base: 1 });
  reopened.removeAll('numbers.w-1/p-1/');
  expect(reopened.get('numbers.w-1/p-1/main', null)).toBeNull();
  expect(fileStore(node, folder).get('numbers.w-1/p-1/main', null)).toBeNull();
  expect(fileStore(node, folder).get('numbers.w-1/p-10/main', null)).toEqual({ base: 10 });
});

// What Windows answers while another program holds a file.
const busy = () => Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });

it('does not take a file it cannot read now for one that is not there', () => {
  const folder = path.join(tempDir(), 'versions');
  fileStore(node, folder).set('drafts.a', ['d1']);
  let held = true;
  const readFileSync = ((...args: Parameters<typeof fs.readFileSync>) => {
    if (held) throw busy();
    return fs.readFileSync(...args);
  }) as typeof fs.readFileSync;
  const store = fileStore({ ...node, fs: { ...fs, readFileSync } }, folder);
  expect(store.get('drafts.a', [])).toEqual([]);
  expect(store.locked?.('drafts.a')).toBe(true);
  held = false;
  expect(store.get('drafts.a', [])).toEqual(['d1']);
  expect(store.locked?.('drafts.a')).toBe(false);
  expect(store.get('drafts.b', null)).toBeNull();
  expect(store.locked?.('drafts.b')).toBe(false);
});

it('writes again what could not be written, and adds it to what it could not read', () => {
  vi.useFakeTimers();
  try {
    const folder = path.join(tempDir(), 'versions');
    fileStore(node, folder).set('drafts.a', { d1: 'v1' });
    let held = true;
    const hold = <T extends (...args: never[]) => unknown>(fn: T) =>
      ((...args: never[]) => {
        if (held) throw busy();
        return fn(...args);
      }) as unknown as T;
    const store = fileStore({ ...node, fs: { ...fs, readFileSync: hold(fs.readFileSync), renameSync: hold(fs.renameSync) } }, folder);
    store.set('numbers.a', { base: 1 });
    store.set('drafts.a', { ...store.get<Record<string, string>>('drafts.a', {}), d2: 'v2' });
    vi.advanceTimersByTime(3000);
    held = false;
    vi.advanceTimersByTime(3000);
    const reopened = fileStore(node, folder);
    expect(reopened.get('numbers.a', null)).toEqual({ base: 1 });
    expect(reopened.get('drafts.a', null)).toEqual({ d1: 'v1', d2: 'v2' });
    expect(store.get('drafts.a', null)).toEqual({ d1: 'v1', d2: 'v2' });
  } finally {
    vi.useRealTimers();
  }
});

it('sees what another After Effects wrote since it read the file', () => {
  const folder = path.join(tempDir(), 'versions');
  const [one, two] = [fileStore(node, folder), fileStore(node, folder)];
  one.set('numbers.a', { base: 1 });
  expect(two.get('numbers.a', null)).toEqual({ base: 1 });
  one.set('numbers.a', { base: 1, given: { v2: 2 } });
  expect(two.get('numbers.a', null)).toEqual({ base: 1, given: { v2: 2 } });
});

it('goes on with what it has when the disk refuses a write or a file cannot be read', () => {
  const folder = path.join(tempDir(), 'versions');
  fs.writeFileSync(folder, 'a file where the folder should be');
  const store = fileStore(node, folder);
  store.set('numbers.a', [1]);
  expect(store.get('numbers.a', null)).toEqual([1]);
  store.removeAll('numbers.');
  expect(store.get('numbers.a', null)).toBeNull();
});
