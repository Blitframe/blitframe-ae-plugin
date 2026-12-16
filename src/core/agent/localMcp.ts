import type { IncomingMessage, ServerResponse } from 'http';
import type { NodeApis } from '../node';
import type { Relay } from './relay';

export interface LocalTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  call(args: Record<string, unknown>): Promise<string>;
}

interface Rpc {
  jsonrpc?: string;
  id?: unknown;
  method?: string;
  params?: Record<string, unknown>;
}

const PROTOCOL = '2025-03-26';

async function answer(tools: LocalTool[], message: Rpc): Promise<Record<string, unknown> | null> {
  const reply = (result: unknown) => ({ jsonrpc: '2.0', id: message.id, result });
  const failure = (code: number, text: string) => ({ jsonrpc: '2.0', id: message.id, error: { code, message: text } });
  if (message.id === undefined || message.id === null) return null;
  switch (message.method) {
    case 'initialize':
      return reply({
        protocolVersion: typeof message.params?.protocolVersion === 'string' ? message.params.protocolVersion : PROTOCOL,
        capabilities: { tools: {} },
        serverInfo: { name: 'blitframe-local', version: '1.0.0' },
      });
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case 'tools/call': {
      const tool = tools.find((t) => t.name === message.params?.name);
      if (!tool) return failure(-32602, 'Unknown tool ' + String(message.params?.name));
      const args = message.params?.arguments;
      try {
        const text = await tool.call(args && typeof args === 'object' ? (args as Record<string, unknown>) : {});
        return reply({ content: [{ type: 'text', text }] });
      } catch (err) {
        return reply({ content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }], isError: true });
      }
    }
    default:
      return failure(-32601, 'Method not found');
  }
}

// Tools that run on this computer, for the agent, next to Blitframe's own: an MCP server on a loopback address with a secret path.
export function startLocalMcp(node: Pick<NodeApis, 'http' | 'crypto'>, tools: LocalTool[]): Promise<Relay> {
  const secret = '/' + node.crypto.randomBytes(24).toString('hex');
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    if (!req.url || (req.url !== secret && !req.url.startsWith(secret + '?'))) {
      res.writeHead(404).end();
      return;
    }
    if (req.method === 'DELETE') {
      res.writeHead(200).end();
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST, DELETE' }).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
      return;
    }
    const messages = (Array.isArray(parsed) ? parsed : [parsed]) as Rpc[];
    const replies = (await Promise.all(messages.map((m) => answer(tools, m ?? {})))).filter((r): r is Record<string, unknown> => r !== null);
    if (!replies.length) {
      res.writeHead(202).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(Array.isArray(parsed) ? replies : replies[0]));
  };
  const server = node.http.createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  const sockets = new Set<import('net').Socket>();
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolve({
        url: 'http://127.0.0.1:' + port + secret,
        close: () => {
          server.close();
          for (const s of sockets) s.destroy();
        },
      });
    });
  });
}
