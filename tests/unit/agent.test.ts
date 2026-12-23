import * as childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { agentArgs, messageOf, openTerminal, parseLine, runAgent, selectedText, userLine, type RunRequest } from '../../src/core/agent/run';
import { alive, node, tempDir } from './support';

const request: RunRequest = {
  command: 'x',
  agent: 'claude',
  prompt: 'Make the can red',
  instructions: 'Work on Summer Sale',
  session: null,
  model: 'claude-opus-5-5',
  effort: 'high',
  folder: 'C:/Work',
  mcpUrl: 'http://127.0.0.1:5000/relay-secret',
};

describe('agent runs', () => {
  it('adds the local tools as a second MCP server for both agents when the panel starts one', () => {
    const claude = agentArgs({ ...request, localMcpUrl: 'http://127.0.0.1:5001/local-secret' });
    const config = JSON.parse(claude[claude.indexOf('--mcp-config') + 1]);
    expect(Object.keys(config.mcpServers)).toEqual(['blitframe', 'local']);
    expect(config.mcpServers.local).toMatchObject({ type: 'http', url: 'http://127.0.0.1:5001/local-secret' });
    // Claude Code's own limit is 60 seconds, less than a save of a large composition takes.
    for (const { timeout } of Object.values<{ timeout: number }>(config.mcpServers)) expect(timeout).toBeGreaterThan(60_000);
    expect(Object.keys(JSON.parse(agentArgs(request)[agentArgs(request).indexOf('--mcp-config') + 1]).mcpServers)).toEqual(['blitframe']);
    const codex = agentArgs({ ...request, agent: 'codex', localMcpUrl: 'http://127.0.0.1:5001/local-secret' });
    expect(codex).toContain('mcp_servers.local.url="http://127.0.0.1:5001/local-secret"');
    expect(codex).toContain('mcp_servers.local.default_tools_approval_mode="approve"');
    expect(
      parseLine('claude', '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t3","name":"mcp__local__save_version","input":{}}]}}'),
    ).toEqual([{ kind: 'tool', id: 't3', name: 'save_version', input: {} }]);
  });

  it("gives Claude Code Blitframe's MCP and every tool without asking, and resumes its conversation", () => {
    const args = agentArgs({ ...request, session: 's-1' });
    expect(args.slice(args.indexOf('--permission-mode'), args.indexOf('--permission-mode') + 2)).toEqual(['--permission-mode', 'bypassPermissions']);
    expect(args).not.toContain('--allowedTools');
    expect(args.slice(args.indexOf('--resume'), args.indexOf('--resume') + 2)).toEqual(['--resume', 's-1']);
    expect(args).toContain('--strict-mcp-config');
  });

  it('starts Codex unsandboxed in the project folder and resumes by thread', () => {
    const fresh = agentArgs({ ...request, agent: 'codex' });
    expect(fresh.slice(0, 4)).toEqual(['exec', '--dangerously-bypass-approvals-and-sandbox', '-C', 'C:/Work']);
    expect(fresh[fresh.length - 1]).toBe('Work on Summer Sale\n\nMake the can red');
    const again = agentArgs({ ...request, agent: 'codex', session: 't-1' });
    expect(again.slice(0, 5)).toEqual(['exec', '--dangerously-bypass-approvals-and-sandbox', '-C', 'C:/Work', 'resume']);
    expect(again.slice(-2)).toEqual(['t-1', 'Make the can red']);
  });

  it('repeats the instructions in a later message of a chat, since a resumed one keeps those it began with', () => {
    expect(messageOf(request)).toBe('Make the can red');
    expect(messageOf({ ...request, session: 's-1' })).toMatch(/Work on Summer Sale\n\nMake the can red$/);
  });

  it('names the version a save must follow, also when the work goes on from a draft', () => {
    const base = { id: 'the-draft', projectId: 'p-1', latest: false, variation: 'main' };
    expect(selectedText({ ...base, id: 'the-head', latest: true })).toMatch(/the-head.*expectedHeadVersionId/s);
    expect(selectedText({ ...base, head: 'the-head' })).toMatch(/the-draft.*restoreFromVersionId.*the-head as expectedHeadVersionId/s);
    expect(selectedText(base)).toMatch(/without expectedHeadVersionId/);
  });

  it('gives Claude the message on its input, not its command line', () => {
    const args = agentArgs({ ...request, prompt: '-50% everywhere' });
    expect(args.join(' ')).not.toContain('-50% everywhere');
    expect(args.slice(args.indexOf('--input-format'), args.indexOf('--input-format') + 2)).toEqual(['--input-format', 'stream-json']);
    expect(JSON.parse(userLine('-50% everywhere')).message.content[0].text).toBe('-50% everywhere');
  });

  it('passes a message that starts with a dash as the message, not an option', () => {
    for (const agent of ['codex'] as const)
      for (const session of [null, 's-1']) {
        const args = agentArgs({ ...request, agent, session, prompt: '-50% everywhere' });
        expect(args[args.length - 1].endsWith('-50% everywhere')).toBe(true);
        expect(args.indexOf('--')).toBeLessThan(args.length - 1);
        expect(args.indexOf('--')).toBeGreaterThan(args.lastIndexOf('--resume'));
      }
  });

  it('tells what an agent does between its steps, and not what its helpers do', () => {
    const starts = (content_block: object, parent_tool_use_id: string | null = null) =>
      parseLine(
        'claude',
        JSON.stringify({ type: 'stream_event', parent_tool_use_id, event: { type: 'content_block_start', index: 0, content_block } }),
      );
    expect(agentArgs(request)).toContain('--include-partial-messages');
    expect(starts({ type: 'thinking', thinking: '' })).toEqual([{ kind: 'doing', what: 'thinking' }]);
    expect(starts({ type: 'tool_use', id: 't1', name: 'Bash', input: {} })).toEqual([{ kind: 'doing', what: 'scripting' }]);
    expect(starts({ type: 'tool_use', id: 't1', name: 'PowerShell', input: {} })).toEqual([{ kind: 'doing', what: 'scripting' }]);
    expect(starts({ type: 'tool_use', id: 't2', name: 'mcp__local__save_version', input: {} })).toEqual([{ kind: 'doing', what: 'working' }]);
    expect(starts({ type: 'text', text: '' })).toEqual([{ kind: 'doing', what: 'writing' }]);
    expect(starts({ type: 'thinking', thinking: '' }, 't9')).toEqual([]);
    expect(
      parseLine('claude', JSON.stringify({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0 } })),
    ).toEqual([]);
    expect(parseLine('codex', '{"type":"turn.started"}')).toEqual([{ kind: 'doing', what: 'thinking' }]);
  });

  it("reads Claude Code's stream into chat events", () => {
    expect(parseLine('claude', '{"type":"system","subtype":"init","session_id":"s-1"}')).toEqual([{ kind: 'session', id: 's-1' }]);
    expect(
      parseLine(
        'claude',
        '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"ToolSearch","input":{}},{"type":"tool_use","id":"t2","name":"mcp__blitframe__run_extendscript","input":{"summary":"Can red"}}]}}',
      ),
    ).toEqual([{ kind: 'tool', id: 't2', name: 'run_extendscript', input: { summary: 'Can red' } }]);
    expect(
      parseLine(
        'claude',
        '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t2","content":[{"type":"text","text":"ok"}]}]}}',
      ),
    ).toEqual([{ kind: 'toolDone', id: 't2', ok: true, text: 'ok' }]);
    expect(parseLine('claude', 'not json')).toEqual([]);
  });

  it("reads Codex's stream into chat events, with its errors in plain words", () => {
    expect(parseLine('codex', '{"type":"thread.started","thread_id":"th-1"}')).toEqual([{ kind: 'session', id: 'th-1' }]);
    expect(
      parseLine(
        'codex',
        '{"type":"item.completed","item":{"id":"i1","type":"mcp_tool_call","tool":"preview_frame","status":"failed","error":{"message":"no frame"}}}',
      ),
    ).toEqual([{ kind: 'toolDone', id: 'i1', ok: false, text: 'no frame' }]);
    expect(parseLine('codex', '{"type":"item.completed","item":{"id":"i2","type":"agent_message","text":"Done."}}')).toEqual([
      { kind: 'text', text: 'Done.' },
    ]);
    expect(
      parseLine('codex', JSON.stringify({ type: 'turn.failed', error: { message: JSON.stringify({ error: { message: 'Model not supported' } }) } })),
    ).toEqual([{ kind: 'error', message: 'Model not supported' }]);
  });
});

describe('cancelling a run on macOS', () => {
  it("ends the agent's process group, and leaves its number alone once the agent has closed", async () => {
    const child = Object.assign(new EventEmitter(), {
      pid: 4242,
      stdout: Object.assign(new EventEmitter(), { setEncoding: () => undefined }),
      stderr: Object.assign(new EventEmitter(), { setEncoding: () => undefined }),
    });
    const mac = { os: { platform: () => 'darwin', homedir: () => '/Users/p' }, path: path.posix, childProcess: { spawn: () => child } };
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    try {
      const run = runAgent(mac as unknown as typeof node, { ...request, agent: 'codex' }, () => undefined);
      run.cancel();
      expect(kill).toHaveBeenCalledWith(-4242, 'SIGTERM');
      child.emit('close', null);
      await run.done;
      kill.mockClear();
      run.cancel();
      expect(kill).not.toHaveBeenCalled();
    } finally {
      kill.mockRestore();
    }
  });
});

it("leaves an ended agent's number alone on Windows, where another program may have it, and still ends the run", async () => {
  const fake = () => {
    const stream = () => Object.assign(new EventEmitter(), { setEncoding: () => undefined, destroy: vi.fn() });
    return Object.assign(new EventEmitter(), { pid: 4244, stdout: stream(), stderr: stream() });
  };
  let child = fake();
  const execFile = vi.fn();
  const win = { os: { platform: () => 'win32', homedir: () => 'C:/Users/p' }, path: path.win32, childProcess: { spawn: () => child, execFile } };
  runAgent(win as unknown as typeof node, { ...request, agent: 'codex' }, () => undefined).cancel();
  expect(execFile).toHaveBeenCalledWith('taskkill', ['/pid', '4244', '/T', '/F'], expect.anything(), expect.any(Function));
  execFile.mockClear();
  child = fake();
  const run = runAgent(win as unknown as typeof node, { ...request, agent: 'codex' }, () => undefined);
  child.emit('exit', 0);
  run.cancel();
  expect(execFile).not.toHaveBeenCalled();
  expect(child.stdout.destroy).toHaveBeenCalled();
  expect(child.stderr.destroy).toHaveBeenCalled();
});

it('says it answered once Codex ends its turn, while it is still closing', async () => {
  const child = Object.assign(new EventEmitter(), {
    pid: 4243,
    stdout: Object.assign(new EventEmitter(), { setEncoding: () => undefined }),
    stderr: Object.assign(new EventEmitter(), { setEncoding: () => undefined }),
  });
  const mac = { os: { platform: () => 'darwin', homedir: () => '/Users/p' }, path: path.posix, childProcess: { spawn: () => child } };
  const run = runAgent(mac as unknown as typeof node, { ...request, agent: 'codex' }, () => undefined);
  child.stdout.emit('data', '{"type":"item.completed","item":{"id":"i2","type":"agent_message","text":"Done."}}\n');
  expect(run.answered?.()).toBe(false);
  child.stdout.emit('data', '{"type":"turn.completed"}\n');
  expect(run.answered?.()).toBe(true);
  child.stdout.emit('data', '{"type":"turn.started"}\n');
  expect(run.answered?.()).toBe(false);
  child.emit('close', 0);
  await run.done;
});

describe.runIf(process.platform !== 'win32')('agent runs on macOS', () => {
  it('cancel ends what the agent started as well as the agent', async () => {
    const folder = tempDir();
    const pidFile = path.join(folder, 'started.pid');
    const agent = path.join(folder, 'agent.sh');
    fs.writeFileSync(agent, '#!/bin/sh\nsleep 60 &\necho $! > ' + JSON.stringify(pidFile) + '\nwait\n', { mode: 0o755 });
    const run = runAgent(node, { ...request, agent: 'codex', command: agent, folder }, () => undefined);
    await expect.poll(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8').trim()).toBeTruthy();
    const started = Number(fs.readFileSync(pidFile, 'utf8'));
    run.cancel();
    await run.done;
    await expect.poll(() => alive(started)).toBe(false);
  });

  it('signs in in Terminal with the command and its arguments exactly as given', () => {
    const folder = tempDir();
    const got = path.join(folder, 'args.json');
    const agent = path.join(folder, "it's an agent.sh");
    fs.writeFileSync(
      agent,
      '#!/bin/sh\nnode -e "require(\'fs\').writeFileSync(process.argv[1], JSON.stringify(process.argv.slice(2)))" ' + JSON.stringify(got) + ' "$@"\n',
      {
        mode: 0o755,
      },
    );
    let opened: string[] = [];
    const execFile = (file: string, args: string[], cb: () => void) => (file === 'open' ? (opened = args) : cb());
    openTerminal({ ...node, childProcess: { execFile } as unknown as typeof childProcess }, agent, ['auth', 'login $HOME "x"']);
    expect(opened.slice(0, 2)).toEqual(['-a', 'Terminal']);
    childProcess.execFileSync(opened[2]);
    expect(JSON.parse(fs.readFileSync(got, 'utf8'))).toEqual(['auth', 'login $HOME "x"']);
    expect(fs.existsSync(opened[2])).toBe(false);
  });
});
