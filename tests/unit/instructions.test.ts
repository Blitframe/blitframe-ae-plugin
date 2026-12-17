import { expect, it } from 'vitest';
import { instructions } from '../../src/panel/blitframe/ChatView';
import type { VersionRow } from '../../src/panel/blitframe/turnResults';

const ad = { projectId: 'p-1', variation: 'main', name: 'Winter' };
const rows = (count: number) => Array.from({ length: count }, (_, i) => ({ id: 'id-' + i, number: 500 - i, variation: 'main' }) as VersionRow);

it('tells the agent how many versions there are when it lists only the newest', () => {
  expect(instructions(ad, { empty: false, here: null, rows: rows(45) })).toMatch(/\b45\b/);
});
