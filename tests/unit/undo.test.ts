import { afterEach, describe, expect, it, vi } from 'vitest';
import { undoInTextBoxes } from '../../src/platform/undo';

describe('undo in text boxes', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('undoes on Command-Z and redoes on Shift-Command-Z in a text box, and leaves every other key alone', () => {
    const commands: string[] = [];
    vi.stubGlobal('document', { execCommand: (command: string) => commands.push(command) });
    const box = { matches: (selector: string) => selector.includes('textarea') };
    const button = { matches: () => false };
    const press = (key: string, metaKey: boolean, shiftKey = false, target: object = box) => {
      const event = { key, metaKey, shiftKey, target, defaultPrevented: false, preventDefault: () => (event.defaultPrevented = true) };
      undoInTextBoxes(event as unknown as KeyboardEvent);
      return event.defaultPrevented;
    };

    expect(press('z', true)).toBe(true);
    expect(press('Z', true, true)).toBe(true);
    expect(press('z', false)).toBe(false);
    expect(press('a', true)).toBe(false);
    expect(press('z', true, false, button)).toBe(false);
    expect(commands).toEqual(['undo', 'redo']);
  });

  it('undoes on a layout whose Z key types another letter, as Hebrew does', () => {
    const commands: string[] = [];
    vi.stubGlobal('document', { execCommand: (command: string) => commands.push(command) });
    const event = { key: 'ז', keyCode: 90, metaKey: true, shiftKey: false, target: { matches: () => true }, preventDefault: () => undefined };
    undoInTextBoxes(event as unknown as KeyboardEvent);
    expect(commands).toEqual(['undo']);
  });
});
