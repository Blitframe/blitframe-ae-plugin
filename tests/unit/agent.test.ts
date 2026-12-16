import { describe, expect, it } from 'vitest';
import { agentArgs, parseLine, userLine, type RunRequest } from '../../src/core/agent/run';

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
    expect(config.mcpServers.local).toEqual({ type: 'http', url: 'http://127.0.0.1:5001/local-secret' });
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
