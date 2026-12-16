import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import * as crypto from 'node:crypto';
import * as http from 'node:http';
import * as https from 'node:https';
import * as childProcess from 'node:child_process';
import yazl from 'yazl';
import yauzl from 'yauzl';
import type { NodeApis, ZipModules } from '../../src/core/node';

export const node: NodeApis = { fs, path, os, crypto, http, https, childProcess };
export const zip: ZipModules = { yazl, yauzl };

export function tempDir(prefix = 'bf-test-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export interface FakeServer {
  url: string;
  close(): Promise<void>;
  requests: { method: string; url: string; headers: http.IncomingHttpHeaders; body: Buffer }[];
}

// A small HTTP server on 127.0.0.1 for the panel's network code: the handler sees each request with its whole body.
export async function fakeServer(
  handler: (req: { method: string; url: URL; headers: http.IncomingHttpHeaders; body: Buffer }, res: http.ServerResponse) => void | Promise<void>,
): Promise<FakeServer> {
  const requests: FakeServer['requests'] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      requests.push({ method: req.method ?? '', url: url.pathname + url.search, headers: req.headers, body });
      Promise.resolve(handler({ method: req.method ?? '', url, headers: req.headers, body }, res)).catch((err) => {
        res.writeHead(500);
        res.end(String(err));
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    url: 'http://127.0.0.1:' + port,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export function json(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}
