import { describe, expect, it } from 'vitest';
import { claudeCatalog, codexCatalog, discoverModels } from '../../src/core/agent/models';
import { agentArgs, parseLine } from '../../src/core/agent/run';
import { supportText } from '../../src/panel/blitframe/support';
import { node } from './support';

describe('explicit models', () => {
  it('uses resolved versions, drops aliases without IDs, legacy duplicates and automatic choices', () => {
    const rows = claudeCatalog([
      { value: 'default', displayName: 'Default', resolvedModel: 'claude-opus-4-6' },
      { value: 'opus', displayName: 'Opus', resolvedModel: 'claude-opus-5-10', supportedEffortLevels: ['high'] },
      { value: 'claude-opus-5-9', displayName: 'Opus 5.9' },
      { value: 'fable', displayName: 'Fable' },
      { value: 'claude-haiku-4-5-20251001', displayName: 'Haiku 4.5' },
      { value: 'sonnet', displayName: 'Sonnet', resolvedModel: 'claude-sonnet-5-5' },
    ]);
    expect(rows.map((r) => r.name)).toEqual(['Opus 5.10', 'Haiku 4.5', 'Sonnet 5.5']);
    expect(rows[0]).toMatchObject({ family: 'opus', id: 'claude-opus-5-10', efforts: ['high'] });
  });
  it('keeps one version per visible Codex family', () => {
    const entries = ['gpt-6-astra', 'gpt-6.1-sol', 'gpt-6.2-astra', 'gpt-6.10-astra', 'gpt-6.3-sol', 'default'].map((slug) => ({
      slug,
      display_name: slug,
      visibility: 'list',
    }));
    entries[4].visibility = 'hide';
    expect(codexCatalog(entries).map((m) => m.id)).toEqual(['gpt-6.10-astra', 'gpt-6.1-sol']);
  });
  it('requires explicit models on new and resumed turns', () => {
    for (const agent of ['codex', 'claude'] as const) {
      for (const session of [null, 'earlier']) {
        const model = agent === 'claude' ? 'claude-opus-5-5' : 'gpt-6.3-astra';
        const r = { agent, command: 'cli', prompt: 'Edit', folder: 'folder', mcpUrl: 'url', instructions: '', session, effort: '', model };
        expect(agentArgs(r)).toContain(model);
        for (const invalid of ['default', 'auto', '', 'opus']) expect(() => agentArgs({ ...r, model: invalid })).toThrow();
      }
    }
  });
  it('reports the actual model and keeps CLI errors out of assistant text', () => {
    expect(parseLine('claude', JSON.stringify({ type: 'assistant', message: { model: 'claude-opus-5-5', content: [] } }))).toEqual([
      { kind: 'model', id: 'claude-opus-5-5' },
    ]);
    const failure = parseLine(
      'claude',
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: "There's an issue with the selected model (fable)." }] } }),
    );
    expect(failure.map((e) => e.kind)).toEqual(['error']);
  });
  it('never supplies a default when a catalog cannot be loaded', async () => {
    expect(
      await discoverModels(node, {
        found: true,
        signedIn: true,
        id: 'claude',
        command: 'no-such-bf-cli',
        name: 'Claude',
        plan: '',
        installUrl: '',
        login: [],
      }),
    ).toEqual([]);
  });
});
it('exports reviewable messages without session, tool payload, paths, signed links or secrets', () => {
  const report = supportText(
    {
      sessions: { claude: 'session-private' },
      messages: [
        {
          role: 'user',
          text: 'Make red\nC:\\Users\\Private User\\X.png\n/Users/me/file.png\nhttps://server/file?token=test-private',
          files: ['private-name.png'],
        },
        { role: 'agent', text: 'Authorization: Bearer abc-private' },
        { role: 'steps', steps: [{ id: 's', name: 'edit_project', detail: 'private-payload', state: 'failed' }] },
        { role: 'version', version: { id: 'v', number: 5, message: 'changed' } },
      ],
    },
    'Winter',
    'AE',
  );
  expect(report).toContain('Make red');
  expect(report).toContain('edit_project · failed');
  expect(report).toContain('Version 5');
  expect(report).not.toMatch(/private|Users|https|token=/i);
});
