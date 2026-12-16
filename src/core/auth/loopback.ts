import type { IncomingMessage, Server, ServerResponse } from 'http';
import type { NodeApis } from '../node';

// The sign-in's way back into the panel (RFC 8252 §7.3): a listener on 127.0.0.1 only, on a port the system picks, for one request at
// /callback, open only while a sign-in is waiting.

export interface Callback {
  code: string | null;
  state: string | null;
  iss: string | null;
  error: string | null;
  errorDescription: string | null;
}

export interface Loopback {
  redirectUri: string;
  result: Promise<Callback>;
  close(): void;
}

const PAGE_DONE =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<title>Blitframe for After Effects</title><style>body{font:16px/1.5 system-ui,sans-serif;margin:0;display:grid;place-items:center;' +
  'min-height:100vh;background:#f5f5f2;color:#1d1d1b}main{max-width:28rem;padding:2rem;text-align:center}h1{font-size:1.25rem;margin:0 0 .5rem}' +
  '@media (prefers-color-scheme:dark){body{background:#1d1d1b;color:#ecece8}}</style></head><body><main><h1>%TITLE%</h1><p>%TEXT%</p></main>' +
  '</body></html>';

function page(title: string, text: string): string {
  return PAGE_DONE.replace('%TITLE%', title).replace('%TEXT%', text);
}

export function listenForCallback(node: Pick<NodeApis, 'http'>): Promise<Loopback> {
  return new Promise((resolveListener, rejectListener) => {
    let finish: (value: Callback) => void = () => undefined;
    let fail: (err: Error) => void = () => undefined;
    const result = new Promise<Callback>((resolve, reject) => {
      finish = resolve;
      fail = reject;
    });
    let server: Server | null = null;
    let settled = false;
    let port = 0;
    const close = () => {
      // Node 18.2 and later can drop open keep-alive connections at once; older ones close each as its response ends.
      (server as (Server & { closeAllConnections?: () => void }) | null)?.closeAllConnections?.();
      server?.close();
      server = null;
    };
    server = node.http.createServer((req: IncomingMessage, res: ServerResponse) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1:' + port);
      // Only this exact address answers: a page elsewhere cannot guess it, and a request for another host name is not ours.
      if (settled || req.method !== 'GET' || url.pathname !== '/callback' || req.headers.host !== '127.0.0.1:' + port) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'close' });
        res.end('Not found');
        return;
      }
      settled = true;
      const callback: Callback = {
        code: url.searchParams.get('code'),
        state: url.searchParams.get('state'),
        iss: url.searchParams.get('iss'),
        error: url.searchParams.get('error'),
        errorDescription: url.searchParams.get('error_description'),
      };
      const ok = !!callback.code && !callback.error;
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
        'Referrer-Policy': 'no-referrer',
        Connection: 'close',
      });
      res.end(
        ok
          ? page('Return to After Effects', 'Blitframe for After Effects is finishing the connection. You can close this tab.')
          : page('Not connected', 'Nothing was shared with After Effects. Return to it to try again.'),
      );
      close();
      finish(callback);
    });
    server.on('error', (err) => {
      if (!settled) {
        settled = true;
        close();
        rejectListener(err);
      }
    });
    server.listen(0, '127.0.0.1', () => {
      const address = server?.address();
      port = typeof address === 'object' && address ? address.port : 0;
      resolveListener({
        redirectUri: 'http://127.0.0.1:' + port + '/callback',
        result,
        close: () => {
          if (!settled) {
            settled = true;
            fail(new Error('Cancelled.'));
          }
          close();
        },
      });
    });
  });
}
