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
  // head: the version a save must follow when the work starts from a draft made on it.
  base?: { id: string; projectId: string; latest: boolean; head?: string; variation: string; variations?: string[] };
}

export function selectedText({ id, latest, head }: NonNullable<RunRequest['base']>): string {
  const saves = 'Until a finished save to that variation succeeds, pass ';
  const each = ' in every save to it, drafts included';
  const moved = ' On head_moved, read the latest version again.';
  return (
    'Selected version: ' +
    id +
    (latest
      ? ', the latest of its variation. ' +
        saves +
        'it as expectedHeadVersionId' +
        each +
        ', and a draft you continue from as restoreFromVersionId.' +
        moved
      : (head ? ', an unfinished draft of this request. ' : ', not the latest of its variation. ') +
        saves +
        'it, or the draft you continue from, as restoreFromVersionId' +
        (head ? ' and ' + head + ' as expectedHeadVersionId' + each + '.' + moved : each + ', without expectedHeadVersionId.'))
  );
}

// Neither command line takes new instructions for a chat it resumes, so they go in the message.
export const messageOf = ({ session, instructions, prompt }: Pick<RunRequest, 'session' | 'instructions' | 'prompt'>) =>
  session ? 'These instructions replace the earlier ones in this chat.\n' + instructions + '\n\n' + prompt : prompt;

// What the agent does between its steps.
export type Doing = 'working' | 'thinking' | 'writing' | 'scripting';

export type AgentEvent =
  | { kind: 'model'; id: string }
  | { kind: 'workingCopy'; source: 'cache' | 'download' | 'unavailable'; ms: number }
  | { kind: 'session'; id: string }
  | { kind: 'text'; text: string }
  | { kind: 'doing'; what: Doing }
  | { kind: 'tool'; id: string; name: string; input: Record<string, unknown> }
  | { kind: 'toolDone'; id: string; ok: boolean; text: string }
  | { kind: 'error'; message: string };

export interface RunHandle {
  done: Promise<void>;
  cancel(): void;
  // True once the agent has ended its turn, while it may still be closing; a Stop then cuts nothing short.
  answered?(): boolean;
  // Hands the agent a message while it works, which it reads at its next step; false when this agent can't take one.
  steer?(text: string): boolean;
}

const SERVER = 'blitframe';
const LOCAL = 'local';

// Codex gives an MCP tool 60 seconds by default, and Claude Code gives it 60 to start its answer, less than a save that uploads video or a render that is awaited.
const TOOL_TIMEOUT_SEC = 1800;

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
      '--include-partial-messages',
      '--strict-mcp-config',
      '--mcp-config',
      JSON.stringify({
        mcpServers: {
          [SERVER]: { type: 'http', url: r.mcpUrl, timeout: TOOL_TIMEOUT_SEC * 1000 },
          ...(r.localMcpUrl ? { [LOCAL]: { type: 'http', url: r.localMcpUrl, timeout: TOOL_TIMEOUT_SEC * 1000 } } : {}),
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
    '-c',
    `mcp_servers.${SERVER}.tool_timeout_sec=${TOOL_TIMEOUT_SEC}`,
    ...(r.localMcpUrl
      ? [
          '-c',
          `mcp_servers.${LOCAL}.url="${r.localMcpUrl}"`,
          '-c',
          `mcp_servers.${LOCAL}.default_tools_approval_mode="approve"`,
          '-c',
          `mcp_servers.${LOCAL}.tool_timeout_sec=${TOOL_TIMEOUT_SEC}`,
        ]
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

// Claude Code on Windows can have PowerShell in place of Bash, or both.
export const isShell = (name: unknown) => name === 'Bash' || name === 'PowerShell';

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
    if (m.type === 'stream_event' && !m.parent_tool_use_id && m.event?.type === 'content_block_start') {
      const { type, name } = m.event.content_block ?? {};
      out.push({ kind: 'doing', what: isShell(name) ? 'scripting' : type === 'thinking' ? 'thinking' : type === 'text' ? 'writing' : 'working' });
    }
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
  if (m.type === 'turn.started') out.push({ kind: 'doing', what: 'thinking' });
  if (m.type === 'turn.failed') out.push({ kind: 'error', message: friendlyError(m.error?.message) });
  return out;
}

// A message taken in at the last moment gets a turn of its own.
function startsTurn(line: string): boolean {
  try {
    return ['assistant', 'stream_event', 'user', 'turn.started'].includes(JSON.parse(line).type);
  } catch {
    return false;
  }
}

function endsTurn(line: string): boolean {
  try {
    return ['result', 'turn.completed', 'turn.failed'].includes(JSON.parse(line).type);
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
export function openTerminal(node: Pick<NodeApis, 'childProcess' | 'os' | 'fs' | 'path' | 'crypto'>, command: string, args: string[]): void {
  if (node.os.platform() === 'win32') {
    node.childProcess.exec('start "" ' + [command, ...args].map((a) => '"' + a + '"').join(' '), { windowsHide: true });
    return;
  }
  // Terminal runs a .command file it is handed, which needs no permission for After Effects to control Terminal. The file removes itself.
  const file = node.path.join(node.os.tmpdir(), 'blitframe-sign-in-' + node.crypto.randomUUID() + '.command');
  const quote = (a: string) => "'" + a.replace(/'/g, "'\\''") + "'";
  try {
    node.fs.writeFileSync(file, '#!/bin/sh\nrm -f -- "$0"\n' + [command, ...args].map(quote).join(' ') + '\n', { mode: 0o700 });
  } catch {
    return;
  }
  // Were After Effects to mark the files it writes as downloaded, Terminal would refuse to run this one.
  node.childProcess.execFile('/usr/bin/xattr', ['-d', 'com.apple.quarantine', file], () =>
    node.childProcess.execFile('open', ['-a', 'Terminal', file], (err) => {
      if (err) node.fs.rm(file, { force: true }, () => undefined);
    }),
  );
}

// Starts the agent's command line in the project's folder and streams what it does. Cancel ends it and anything it started.
export function runAgent(node: Pick<NodeApis, 'childProcess' | 'os' | 'path'>, request: RunRequest, onEvent: (e: AgentEvent) => void): RunHandle {
  const claude = request.agent === 'claude';
  const child: ChildProcess = node.childProcess.spawn(request.command, agentArgs(request), {
    cwd: request.folder,
    windowsHide: true,
    // A process group of its own on macOS, so cancel reaches what it started; Windows ends the tree with taskkill.
    detached: node.os.platform() !== 'win32',
    stdio: [claude ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    env: agentEnv(node),
  });
  child.stdout?.setEncoding('utf8');
  child.stderr?.setEncoding('utf8');
  let buffer = '';
  let errors = '';
  let failed = false;
  let answered = false;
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
      if (startsTurn(line)) answered = false;
      if (endsTurn(line)) {
        answered = true;
        // Claude waits for more messages until its input closes; the turn is over once it gives its result.
        if (claude) child.stdin?.end();
      }
    }
  });
  child.stderr?.on('data', (d: string) => (errors = (errors + d).slice(-4000)));
  let cancelled = false;
  let exited = false;
  let closed = false;
  const done = new Promise<void>((resolve) => {
    child.on('error', (err) => {
      emit({ kind: 'error', message: err.message });
      resolve();
    });
    child.on('exit', () => (exited = true));
    child.on('close', (code) => {
      closed = true;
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
    answered: () => answered,
    steer: (text) => {
      if (!claude || !child.stdin || child.stdin.writableEnded || child.stdin.destroyed) return false;
      child.stdin.write(userLine(text));
      return true;
    },
    cancel: () => {
      cancelled = true;
      // Once everything it started has let go of its output, its number may already belong to another program.
      if (child.pid === undefined || closed) return;
      // Windows may give an ended agent's number to another program, and leaves what it started out of reach: only the run is left to end.
      if (node.os.platform() === 'win32' && exited) {
        child.stdout?.destroy();
        child.stderr?.destroy();
      } else if (node.os.platform() === 'win32')
        node.childProcess.execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => undefined);
      else
        try {
          process.kill(-child.pid, 'SIGTERM');
        } catch {
          // The group has already ended.
        }
    },
  };
}
