import { describe, expect, it, vi } from 'vitest';
import { readProjectItems } from '../../src/platform/compositions';
import type { CompositionList } from '../../src/shared/bridge';

function batch(first: number): CompositionList {
  return {
    project: 'Project.aep',
    projectFolder: '/work',
    activeId: 201,
    itemCount: 201,
    // The middle batch contains only footage. Its size cannot tell us when to stop.
    items: first === 101 ? [] : [{ id: first, name: 'Comp ' + first, width: 1920, height: 1080, frameRate: 24, duration: 30, layers: 1, folder: '' }],
  };
}

describe('After Effects project index', () => {
  it('checks the previous AE folder handle before reusing it after a project switch', async () => {
    // Load the JSX entry points without mixing Adobe's global types into the panel's TypeScript program.
    const host = await vi.importActual<{
      compositions(first: number, count: number): CompositionList;
      projectFiles(first: number, count: number): { documentId?: string };
    }>('../../src/host/project');
    const project = { rootFolder: {}, numItems: 0, file: null, activeItem: null };
    const valid = vi.fn((handle: object) => handle === project.rootFolder);
    vi.stubGlobal('app', { project });
    vi.stubGlobal('CompItem', class {});
    vi.stubGlobal('isValid', valid);
    try {
      const previousRoot = project.rootFolder;
      const first = host.compositions(1, 0);
      project.rootFolder = {};
      const next = host.projectFiles(1, 100);
      expect(valid.mock.calls[0][0]).toBe(previousRoot);
      expect(next.documentId).not.toBe(first.documentId);
      expect(host.compositions(1, 100).documentId).toBe(next.documentId);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('requests bounded, one-based batches even across folders and footage', async () => {
    const reads: number[][] = [];
    const project = await readProjectItems(async (start, count) => {
      reads.push([start, count]);
      return batch(start);
    });
    expect(reads).toEqual([
      [1, 100],
      [101, 100],
      [201, 100],
    ]);
    expect(project.items.map((c) => c.id)).toEqual([1, 201]);
    expect(project.activeId).toBe(201);
  });

  it.each([{ documentId: 'other' }, { project: 'Other.aep' }, { projectFolder: '/other' }, { itemCount: 200 }])(
    'refuses to mix project data after a change to %o',
    async (change) => {
      await expect(readProjectItems(async (start) => (start === 1 ? batch(start) : { ...batch(start), ...change }))).rejects.toThrow(
        'project changed',
      );
    },
  );
});
