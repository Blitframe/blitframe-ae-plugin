import { expect, it } from 'vitest';
import { startLocalMcp } from '../../src/core/agent/localMcp';
import { node } from './support';

interface Reply {
  result?: {
    protocolVersion?: string;
    capabilities?: unknown;
    tools?: { name: string }[];
    isError?: boolean;
    content?: { type: string; text: string }[];
  };
  error?: { code: number };
}

async function rpc(url: string, body: unknown, method = 'POST'): Promise<{ status: number; json: Reply }> {
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: method === 'POST' ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

it('serves the local tools over MCP on a secret loopback address', async () => {
  const seen: Record<string, unknown>[] = [];
  const server = await startLocalMcp(node, [
    {
      name: 'save_version',
      description: 'Saves',
      inputSchema: { type: 'object', properties: { file: { type: 'string' } }, required: ['file'] },
      call: async (args) => {
        seen.push(args);
        if (args.file === 'missing.json') throw new Error('No file at missing.json.');
        return JSON.stringify({ id: 'version-2', number: 2 });
      },
    },
  ]);
  try {
    const init = await rpc(server.url, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {} } });
    expect(init.status).toBe(200);
    expect(init.json.result!.protocolVersion).toBe('2025-06-18');
    expect(init.json.result!.capabilities).toEqual({ tools: {} });
    expect((await rpc(server.url, { jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202);
    const list = await rpc(server.url, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect(list.json.result!.tools!.map((t: { name: string }) => t.name)).toEqual(['save_version']);
    const ok = await rpc(server.url, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'save_version', arguments: { file: 'a.json' } },
    });
    expect(ok.json.result).toEqual({ content: [{ type: 'text', text: '{"id":"version-2","number":2}' }] });
    const failed = await rpc(server.url, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'save_version', arguments: { file: 'missing.json' } },
    });
    expect(failed.json.result!.isError).toBe(true);
    expect(failed.json.result!.content![0].text).toBe('No file at missing.json.');
    expect(seen).toEqual([{ file: 'a.json' }, { file: 'missing.json' }]);
    const unknown = await rpc(server.url, { jsonrpc: '2.0', id: 5, method: 'resources/list' });
    expect(unknown.json.error!.code).toBe(-32601);
    expect((await rpc(server.url, null, 'GET')).status).toBe(405);
    expect((await fetch(server.url.replace(/\/[0-9a-f]+$/, '/other'), { method: 'POST', body: '{}' })).status).toBe(404);
  } finally {
    server.close();
  }
});
