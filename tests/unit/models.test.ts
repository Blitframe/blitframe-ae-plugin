import { describe, expect, it } from 'vitest';
import { claudeCatalog, claudeDiscovery, codexCatalog, codexDiscovery, discoverModels } from '../../src/core/agent/models';
import { agentArgs, parseLine } from '../../src/core/agent/run';
import { supportText } from '../../src/panel/blitframe/support';
import { node } from './support';

describe('explicit models', () => {
  it('offers Opus and Sonnet from 5.5 and Fable from 5.2, by resolved version, and never Haiku', () => {
    const rows = claudeCatalog([
      { value: 'default', displayName: 'Default', resolvedModel: 'claude-opus-4-6' },
      { value: 'opus', displayName: 'Opus', resolvedModel: 'claude-opus-5-10', supportedEffortLevels: ['high'] },
      { value: 'claude-opus-5-9', displayName: 'Opus 5.9' },
      { value: 'fable', displayName: 'Fable', resolvedModel: 'claude-fable-5-2' },
      { value: 'claude-fable-5-1', displayName: 'Fable 5.1' },
      { value: 'claude-haiku-4-5-20251001', displayName: 'Haiku 4.5' },
      { value: 'haiku', displayName: 'Haiku', resolvedModel: 'claude-haiku-5-5' },
      { value: 'sonnet', displayName: 'Sonnet', resolvedModel: 'claude-sonnet-5-5' },
      { value: 'claude-sonnet-5', displayName: 'Sonnet 5' },
    ]);
    expect(rows.map((r) => r.name)).toEqual(['Opus 5.10', 'Fable 5.2', 'Sonnet 5.5']);
    expect(rows[0]).toMatchObject({ family: 'opus', id: 'claude-opus-5-10', efforts: ['high'] });
  });
  it('drops releases older than their line allows and aliases without IDs', () => {
    const ids = (values: string[]) => claudeCatalog(values.map((value) => ({ value, displayName: value }))).map((m) => m.id);
    const old = ['claude-opus-4-8', 'claude-opus-5', 'claude-opus-5-4', 'claude-opus-4-5-20251101', 'claude-sonnet-5', 'claude-sonnet-4-6'];
    expect(
      ids(['opus', 'fable', ...old, 'claude-haiku-4-5-20251001', 'claude-fable-5', 'claude-fable-5-1', 'claude-haiku-5-6', 'claude-haiku-7']),
    ).toEqual([]);
    for (const id of ['claude-opus-5-5', 'claude-opus-6', 'claude-sonnet-5-5', 'claude-fable-5-2', 'claude-fable-6']) expect(ids([id])).toEqual([id]);
  });
  it('offers a Claude line it has never seen, whatever its version', () => {
    expect(claudeCatalog([{ value: 'claude-aurora-1', displayName: 'Aurora' }]).map((m) => m.name)).toEqual(['Aurora 1']);
  });
  it('tells an outdated Claude CLI from one that gave no list', () => {
    const old = claudeDiscovery([
      { value: 'default', displayName: 'Default (recommended)', description: 'Opus 4.6 · Most capable for complex work' },
      { value: 'sonnet', displayName: 'Sonnet', description: 'Sonnet 4.6 · Best for everyday tasks' },
      { value: 'haiku', displayName: 'Haiku', description: 'Haiku 4.5 · Fastest for quick answers' },
      { value: 'opus', displayName: 'opus', description: 'Custom model' },
    ]);
    expect(old).toEqual({ models: [], outdated: true });
    expect(claudeDiscovery([])).toEqual({ models: [], outdated: false });
    expect(claudeDiscovery([{ value: 'opus', displayName: 'Opus', resolvedModel: 'claude-opus-5-5' }]).outdated).toBe(false);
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
  it('hides ChatGPT models older than GPT-6 and the Luna and Terra lines, and keeps lines it has never seen', () => {
    const entries = [
      'gpt-5.6-luna',
      'gpt-5.5',
      'gpt-5.4-mini',
      'gpt-4o',
      'gpt-6-luna',
      'gpt-7-terra',
      'gpt-6-sol',
      'gpt-6.1-sol',
      'gpt-6-astra',
      'gpt-7-vega',
      'nova-2',
    ].map((slug) => ({
      slug,
      display_name: slug,
      visibility: 'list',
    }));
    expect(codexCatalog(entries).map((m) => m.id)).toEqual(['gpt-6.1-sol', 'gpt-6-astra', 'gpt-7-vega', 'nova-2']);
  });
  it('tells an outdated ChatGPT from one that gave no list', () => {
    const listed = (slugs: string[]) => slugs.map((slug) => ({ slug, display_name: slug, visibility: 'list' }));
    expect(codexDiscovery(listed(['gpt-5.5', 'gpt-5.4-mini']))).toEqual({ models: [], outdated: true });
    expect(codexDiscovery([])).toEqual({ models: [], outdated: false });
    expect(codexDiscovery(listed(['gpt-6-sol'])).outdated).toBe(false);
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
    ).toEqual({ models: [], outdated: false });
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
  const numbers = { base: 1, given: { v: 2 } };
  const chat = { sessions: {}, messages: [{ role: 'version' as const, version: { id: 'v', number: 5, message: 'changed' } }] };
  expect(supportText(chat, 'Winter', 'AE', numbers)).toMatch(/Version 2 · .*\b5\b/);
  expect(supportText(chat, 'Winter', 'AE', { base: 1, given: {} })).not.toContain('Version 5');
  expect(report).toContain('Make red');
  expect(report).toContain('edit_project · failed');
  expect(report).toContain('Version 5');
  expect(report).not.toMatch(/private|Users|https|token=/i);
});
