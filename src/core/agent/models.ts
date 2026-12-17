import type { NodeApis } from '../node';
import { agentEnv, type AgentInfo } from './detect';

export interface AgentModel {
  id: string;
  family: string;
  name: string;
  note: string;
  efforts: string[];
}

export interface ModelDiscovery {
  models: AgentModel[];
  outdated: boolean;
}

type ClaudeEntry = {
  value: string;
  resolvedModel?: string;
  displayName: string;
  description?: string;
  supportedEffortLevels?: string[];
};

type CodexEntry = {
  slug: string;
  display_name: string;
  description?: string;
  visibility?: string;
  supported_reasoning_levels?: { effort: string }[];
};

// A catalog can contain both a moving alias and several pinned releases of the same family.
// Rank numeric versions, but keep separate lines such as Astra, Sol and Terra distinct.
function latest(models: AgentModel[]) {
  const families = new Map<string, AgentModel>();
  const compare = new Intl.Collator('en', { numeric: true });
  for (const m of models) {
    const old = families.get(m.family);
    if (!old || compare.compare(m.id, old.id) > 0) families.set(m.family, m);
  }
  return [...families.values()];
}

// The oldest release offered of each line the panel knows. A line that is not here is new, and offered whatever its version.
const OLDEST = new Map<string, [major: number, minor: number]>([
  ['opus', [5, 5]],
  ['sonnet', [5, 5]],
  ['fable', [5, 2]],
  ['gpt', [6, 0]],
]);
// Lines below Sonnet and below Sol, never offered whatever their version.
const TOO_SMALL = /^(haiku|luna|terra)$/;

function offered(line: string, major: number, minor: number): boolean {
  const oldest = OLDEST.get(line);
  return !oldest || major > oldest[0] || (major === oldest[0] && minor >= oldest[1]);
}

export function claudeCatalog(entries: ClaudeEntry[]): AgentModel[] {
  return latest(
    entries.flatMap((m) => {
      if (!m.value || /^(auto|default|opusplan)$/i.test(m.value)) return [];
      const id = m.resolvedModel || m.value;
      const match = /^claude-([a-z][a-z0-9-]*?)-(\d+)(?:-(\d{1,3}))?(?:-\d{8})?$/i.exec(id);
      if (!match) return [];
      const family = match[1].toLowerCase();
      if (TOO_SMALL.test(family) || !offered(family, Number(match[2]), Number(match[3] ?? 0))) return [];
      const name = family[0].toUpperCase() + family.slice(1) + ' ' + match[2] + (match[3] ? '.' + match[3] : '');
      return [{ id, family, name, note: m.description ?? '', efforts: m.supportedEffortLevels ?? [] }];
    }),
  );
}

export function claudeDiscovery(entries: ClaudeEntry[]): ModelDiscovery {
  const models = claudeCatalog(entries);
  return { models, outdated: entries.length > 0 && !models.length };
}

export function codexCatalog(entries: CodexEntry[]): AgentModel[] {
  return latest(
    entries.flatMap((m) => {
      if (m.visibility !== 'list' || !m.slug || /^(auto|default)$/i.test(m.slug)) return [];
      const version = /^gpt-(\d+)(?:\.(\d+))?/.exec(m.slug);
      if (m.slug.split('-').some((part) => TOO_SMALL.test(part)) || (version && !offered('gpt', Number(version[1]), Number(version[2] ?? 0))))
        return [];
      return [
        {
          id: m.slug,
          family: m.slug.replace(/^gpt-\d+(?:\.\d+)?(?=-|$)/, 'gpt'),
          name: m.display_name || m.slug,
          note: m.description ?? '',
          efforts: (m.supported_reasoning_levels ?? []).map((l) => l.effort),
        },
      ];
    }),
  );
}

export function codexDiscovery(entries: CodexEntry[]): ModelDiscovery {
  const models = codexCatalog(entries);
  return { models, outdated: entries.length > 0 && !models.length };
}

type Runtime = Pick<NodeApis, 'childProcess' | 'os' | 'path'>;
export async function discoverModels(node: Runtime, agent: AgentInfo): Promise<ModelDiscovery> {
  const none: ModelDiscovery = { models: [], outdated: false };
  if (!agent.command || !agent.signedIn || agent.id === 'gemini') return none;
  const claude = agent.id === 'claude';
  // Ask the installed CLI for its initialization metadata. No user message, project hooks or inference.
  const args = claude
    ? [
        '-p',
        '--input-format',
        'stream-json',
        '--output-format',
        'stream-json',
        '--verbose',
        '--no-session-persistence',
        '--strict-mcp-config',
        '--tools',
        '',
        '--settings',
        '{"disableAllHooks":true}',
      ]
    : ['debug', 'models'];
  const command = agent.command;
  return new Promise<ModelDiscovery>((resolve) => {
    const child = node.childProcess.execFile(
      command,
      args,
      { timeout: 20000, windowsHide: true, maxBuffer: 32 * 1024 * 1024, env: agentEnv(node) },
      (err, stdout) => {
        if (err) return resolve(none);
        try {
          if (!claude) {
            const data = JSON.parse(String(stdout));
            return resolve(codexDiscovery(data.models ?? data));
          }
          for (const line of String(stdout).split('\n')) {
            if (!line.startsWith('{')) continue;
            const msg = JSON.parse(line);
            if (msg.type === 'control_response' && msg.response?.request_id === 'models')
              return resolve(claudeDiscovery(msg.response.response?.models ?? []));
          }
        } catch {
          /* An incompatible client must never run using its default. */
        }
        resolve(none);
      },
    );
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(claude ? JSON.stringify({ type: 'control_request', request_id: 'models', request: { subtype: 'initialize' } }) + '\n' : '');
  }).catch(() => none);
}
