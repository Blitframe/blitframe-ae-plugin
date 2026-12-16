import type { ChildProcess } from 'child_process';
import type { NodeApis } from '../node';
import { agentEnv, type AgentId } from './detect';

export interface RunRequest {
  command: string;
  agent: AgentId;
  prompt: string;
  instructions: string;
  session: string | null;
  model: string;
  effort: string;
  folder: string;
  mcpUrl: string;
  localMcpUrl?: string;
  target?: { projectId: string; variation: string };
  base?: { id: string; projectId: string; latest: boolean; variation: string; variations?: string[] };
}

export type AgentEvent =
  | { kind: 'model'; id: string }
  | { kind: 'workingCopy'; source: 'cache' | 'download' | 'unavailable'; ms: number }
  | { kind: 'session'; id: string }
  | { kind: 'text'; text: string }
  | { kind: 'tool'; id: string; name: string; input: Record<string, unknown> }
  | { kind: 'toolDone'; id: string; ok: boolean; text: string }
  | { kind: 'error'; message: string };

export interface RunHandle {
  done: Promise<void>;
  cancel(): void;
  // Hands the agent a message while it works, which it reads at its next step; false when this agent can't take one.
  steer?(text: string): boolean;
}

const SERVER = 'blitframe';
const LOCAL = 'local';

export function agentArgs(r: RunRequest): string[] {
  if (!r.model.trim() || /^(default|auto|opus|fable|haiku|sonnet)$/i.test(r.model)) throw new Error('Choose a model before sending.');
  if (r.agent === 'claude') {
    return [
      '-p',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--verbose',
      '--strict-mcp-config',
      '--mcp-config',
      JSON.stringify({
        mcpServers: {
          [SERVER]: { type: 'http', url: r.mcpUrl },
          ...(r.localMcpUrl ? { [LOCAL]: { type: 'http', url: r.localMcpUrl } } : {}),
        },
      }),
      '--permission-mode',
      'bypassPermissions',
      '--append-system-prompt',
      r.instructions,
      '--model',
      r.model,
      ...(r.effort ? ['--effort', r.effort] : []),
      ...(r.session ? ['--resume', r.session] : []),
    ];
  }
  const options = [
    '--json',
    '--skip-git-repo-check',
    '--ignore-user-config',
    '-c',
    `mcp_servers.${SERVER}.url="${r.mcpUrl}"`,
    '-c',
    `mcp_servers.${SERVER}.default_tools_approval_mode="approve"`,
    ...(r.localMcpUrl
      ? ['-c', `mcp_servers.${LOCAL}.url="${r.localMcpUrl}"`, '-c', `mcp_servers.${LOCAL}.default_tools_approval_mode="approve"`]
      : []),
    '-m',
    r.model,
    ...(r.effort ? ['-c', `model_reasoning_effort="${r.effort}"`] : []),
  ];
  const sandbox = ['--dangerously-bypass-approvals-and-sandbox', '-C', r.folder];
  // Codex takes no separate instructions in exec, so a new chat starts with them.
  return r.session
    ? ['exec', ...sandbox, 'resume', ...options, '--', r.session, r.prompt]
    : ['exec', ...sandbox, ...options, '--', r.instructions + '\n\n' + r.prompt];
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content))
    return content
      .map((c: { type?: string; text?: string }) => (c.type === 'text' ? (c.text ?? '') : c.type === 'image' ? '[image]' : ''))
      .join('\n');
  return '';
}

// One line of a CLI's JSON output, as zero or more chat events.
export function parseLine(agent: AgentId, line: string): AgentEvent[] {
  let m: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    m = JSON.parse(line);
  } catch {
    return [];
  }
  const out: AgentEvent[] = [];
  if (agent === 'claude') {
    if (m.type === 'system' && m.subtype === 'init' && m.session_id) out.push({ kind: 'session', id: m.session_id });
    if (m.type === 'system' && m.subtype === 'init' && m.model) out.push({ kind: 'model', id: m.model });
    if (m.type === 'assistant' && !m.parent_tool_use_id && m.message?.model && !m.message.model.startsWith('<'))
      out.push({ kind: 'model', id: m.message.model });
    if (m.type === 'assistant')
      for (const c of m.message?.content ?? []) {
        if (c.type === 'text' && c.text) {
          if (m.error || /issue with the selected model|run --model to pick/i.test(c.text)) out.push({ kind: 'error', message: c.text });
          else out.push({ kind: 'text', text: c.text });
        }
        if (c.type === 'tool_use' && c.name !== 'ToolSearch') out.push({ kind: 'tool', id: c.id, name: shortName(c.name), input: c.input ?? {} });
      }
    if (m.type === 'user')
      for (const c of m.message?.content ?? [])
        if (c.type === 'tool_result') out.push({ kind: 'toolDone', id: c.tool_use_id, ok: !c.is_error, text: contentText(c.content) });
    if (m.type === 'result' && m.is_error) out.push({ kind: 'error', message: String(m.result ?? m.subtype ?? 'The agent stopped.') });
    return out;
  }
  if (m.type === 'turn.started' && typeof m.model === 'string') out.push({ kind: 'model', id: m.model });
  if (m.type === 'thread.started') out.push({ kind: 'session', id: m.thread_id });
  const item = m.item;
  if (item?.type === 'agent_message' && m.type === 'item.completed') out.push({ kind: 'text', text: item.text });
  if (item?.type === 'mcp_tool_call' && m.type === 'item.started')
    out.push({ kind: 'tool', id: item.id, name: item.tool, input: item.arguments ?? {} });
  if (item?.type === 'mcp_tool_call' && m.type === 'item.completed')
    out.push({ kind: 'toolDone', id: item.id, ok: item.status === 'completed', text: item.error?.message ?? contentText(item.result?.content) });
  if (item?.type === 'command_execution' && m.type === 'item.started')
    out.push({ kind: 'tool', id: item.id, name: 'command', input: { command: item.command } });
  if (item?.type === 'command_execution' && m.type === 'item.completed')
    out.push({ kind: 'toolDone', id: item.id, ok: item.exit_code === 0, text: String(item.aggregated_output ?? '') });
  if (item?.type === 'file_change' && m.type === 'item.completed')
    out.push(
      { kind: 'tool', id: item.id, name: 'file change', input: { changes: item.changes } },
      { kind: 'toolDone', id: item.id, ok: true, text: '' },
    );
  if (m.type === 'turn.failed') out.push({ kind: 'error', message: friendlyError(m.error?.message) });
  return out;
}

function isResult(line: string): boolean {
  try {
    return JSON.parse(line).type === 'result';
  } catch {
    return false;
  }
}

export const isModelError = (text: string) =>
  /selected model|model.{0,100}(?:not supported|not available|unavailable|not found|does not exist|do not have access)|model_not_found/i.test(text);

const shortName = (name: string) => name.replace(new RegExp('^mcp__(?:' + SERVER + '|' + LOCAL + ')__'), '');

function friendlyError(message: unknown): string {
  const text = String(message ?? 'The agent stopped.');
  try {
    const inner = JSON.parse(text);
    return String(inner.error?.message ?? text);
  } catch {
    return text;
  }
}

// Claude reads the message, and any sent while it works, from its input rather than its command line.
export const userLine = (text: string) => JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } }) + '\n';

// Signing in asks questions and opens the browser, so it runs where the person can answer: a terminal of its own.
export function openTerminal(node: Pick<NodeApis, 'childProcess' | 'os'>, command: string, args: string[]): void {
  const line = [command, ...args].map((a) => '"' + a + '"').join(' ');
  if (node.os.platform() === 'win32') node.childProcess.exec('start "" ' + line, { windowsHide: true });
  else
    node.childProcess.execFile('osascript', [
      '-e',
      'tell application "Terminal" to do script "' + line.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"',
      '-e',
      'tell application "Terminal" to activate',
    ]);
}

// Starts the agent's command line in the project's folder and streams what it does. Cancel ends it and anything it started.
export function runAgent(node: Pick<NodeApis, 'childProcess' | 'os' | 'path'>, request: RunRequest, onEvent: (e: AgentEvent) => void): RunHandle {
  const claude = request.agent === 'claude';
  const child: ChildProcess = node.childProcess.spawn(request.command, agentArgs(request), {
    cwd: request.folder,
    windowsHide: true,
    stdio: [claude ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    env: agentEnv(node),
  });
  child.stdout?.setEncoding('utf8');
  child.stderr?.setEncoding('utf8');
  let buffer = '';
  let errors = '';
  let failed = false;
  const emit = (e: AgentEvent) => {
    if (e.kind === 'error') {
      if (failed) return;
      failed = true;
      if (isModelError(e.message))
        e = { kind: 'error', message: 'This model is unavailable. Check your account access or update the app, then choose another model to retry.' };
    }
    onEvent(e);
  };
  child.stdout?.on('data', (d: string) => {
    buffer += d;
    let at: number;
    while ((at = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      if (!line) continue;
      parseLine(request.agent, line).forEach(emit);
      // Claude waits for more messages until its input closes; the turn is over once it gives its result.
      if (claude && isResult(line)) child.stdin?.end();
    }
  });
  child.stderr?.on('data', (d: string) => (errors = (errors + d).slice(-4000)));
  let cancelled = false;
  const done = new Promise<void>((resolve) => {
    child.on('error', (err) => {
      emit({ kind: 'error', message: err.message });
      resolve();
    });
    child.on('close', (code) => {
      if (code && !cancelled) {
        const last = errors
          .trim()
          .split('\n')
          .filter((l) => !/^\S+Z\s+(WARN|INFO|DEBUG)/.test(l) && !l.includes('Reading additional input'))
          .pop();
        emit({ kind: 'error', message: last || 'The agent stopped with code ' + code + '.' });
      }
      resolve();
    });
  });
  // An agent that exits before reading its message breaks the pipe; its close reports why.
  child.stdin?.on('error', () => undefined);
  if (claude) child.stdin?.write(userLine(request.prompt));
  return {
    done,
    steer: (text) => {
      if (!claude || !child.stdin || child.stdin.writableEnded || child.stdin.destroyed) return false;
      child.stdin.write(userLine(text));
      return true;
    },
    cancel: () => {
      cancelled = true;
      if (child.pid === undefined) return;
      if (node.os.platform() === 'win32')
        node.childProcess.execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => undefined);
      else child.kill('SIGTERM');
    },
  };
}
