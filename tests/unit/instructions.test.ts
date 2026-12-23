import { expect, it } from 'vitest';
import { instructions } from '../../src/panel/blitframe/ChatView';
import type { VersionRow } from '../../src/panel/blitframe/turnResults';

const ad = { projectId: 'p-1', variation: 'main', name: 'Winter' };
const rows = (count: number) => Array.from({ length: count }, (_, i) => ({ id: 'id-' + i, number: 500 - i, variation: 'main' }) as VersionRow);

it('tells the agent how many versions there are when it lists only the newest', () => {
  expect(instructions(ad, { empty: false, here: null, rows: rows(45) })).toMatch(/\b45\b/);
});

it('tells the agent the number its next result gets in the list the user sees', () => {
  const told = (count: number, base: number) => instructions(ad, { empty: !count, here: null, rows: rows(count), numbers: { base, given: {} } });
  expect(told(3, 500)).toMatch(/\bV501\b/);
  expect(told(0, 0)).toMatch(/\bV1\b/);
});

it('promises no number while versions it has not read may come before the next one', () => {
  const numbers = { base: 500, given: {} };
  expect(instructions(ad, { empty: false, here: null, rows: rows(3), numbers: null })).not.toMatch(/\bV501\b/);
  expect(instructions(ad, { empty: false, here: null, rows: rows(3), numbers, partial: true })).not.toMatch(/\bV501\b/);
});

it('never promises a number the list gave to a version that was deleted', () => {
  const numbers = { base: 499, given: { 'id-0': 500, deleted: 501 } };
  expect(instructions(ad, { empty: false, here: null, rows: rows(3), numbers })).toMatch(/\bV502\b/);
});

it('names the versions it does not list whose numbers the tools do not share', () => {
  const told = (base: number) => instructions(ad, { empty: false, here: null, rows: rows(45), numbers: { base, given: {} } });
  expect(told(457)).toMatch(/\bV458 to V460\b/);
  expect(told(460)).not.toMatch(/\bV460\b/);
});
