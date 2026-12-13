import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LEGACY, PRODUCTION, type ServiceConfig } from '../../src/core/auth/config';
import { withFileLock } from '../../src/core/auth/lock';
import { listenForCallback } from '../../src/core/auth/loopback';
import { discover, readIdToken } from '../../src/core/auth/oidc';
import { panelSession } from '../../src/core/auth/panelSession';
import { codeChallenge, randomToken } from '../../src/core/auth/pkce';
import { connectionFolder, memorySecretStore, windowsSecretStore } from '../../src/core/auth/secretStore';
import { Connection, type ConnectionState } from '../../src/core/auth/session';
import { createHttp } from '../../src/core/net/http';
import { fakeServer, json, node, tempDir, type FakeServer } from './support';

function get(url: string, host?: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = http.request(
      { hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: 'GET', headers: host ? { Host: host } : {} },
      (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

function idToken(claims: Record<string, unknown>): string {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return enc({ alg: 'RS256' }) + '.' + enc(claims) + '.sig';
}

describe('production domain transition', () => {
  const metadata = (issuer: string, tokenEndpoint = issuer + 'connect/token') => ({
    status: 200,
    headers: {},
    body: Buffer.from(JSON.stringify({ issuer, authorization_endpoint: issuer + 'connect/authorize', token_endpoint: tokenEndpoint })),
  });

  it('uses Blitframe discovery and API endpoints for new sign-ins', async () => {
    const doc = await discover(async (request) => {
      expect(request.url).toBe('https://app.blitframe.com/.well-known/openid-configuration');
      expect(request.body).toBeUndefined();
      return metadata(PRODUCTION.issuer);
    }, PRODUCTION);
    expect(doc.issuer).toBe(PRODUCTION.issuer);
    expect(PRODUCTION.apiBase).toBe('https://api.blitframe.com/v1');
    expect(PRODUCTION.consoleBase).toBe('https://app.blitframe.com/blitframe');
  });

  it('rejects a legacy issuer during a new sign-in', async () => {
    await expect(discover(async () => metadata(LEGACY.issuer), PRODUCTION)).rejects.toThrow('another issuer');
  });

  it('keeps a new profile on Blitframe when an older panel is installed later', () => {
    const root = tempDir();
    const folder = path.join(root, 'Blitframe', 'Blitframe for After Effects');
    expect(connectionFolder(node, root)).toBe(folder);
    fs.mkdirSync(folder, { recursive: true });
    fs.mkdirSync(path.join(root, 'CodeArtworks', 'Blitframe for After Effects'), { recursive: true });
    expect(connectionFolder(node, root)).toBe(folder);
  });

  it('keeps existing locks and disconnect markers in place for upgraded profiles', () => {
    const root = tempDir();
    const folder = path.join(root, 'CodeArtworks', 'Blitframe for After Effects');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'connection.blitframe.dat.used'), '');
    expect(connectionFolder(node, root)).toBe(folder);
    expect(fs.readdirSync(root)).toEqual(['CodeArtworks']);
  });

  it('rejects a discovery document that sends a legacy token to the new domain', async () => {
    await expect(discover(async () => metadata(LEGACY.issuer, PRODUCTION.issuer + 'connect/token'), LEGACY)).rejects.toThrow('another origin');
  });
});

describe('PKCE', () => {
  it('makes a 43-character verifier and its S256 challenge (RFC 7636 appendix B)', () => {
    const verifier = randomToken(node);
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(codeChallenge(node, 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });
});

describe('loopback listener', () => {
  it('answers only GET /callback on 127.0.0.1 at its own port, once', async () => {
    const loop = await listenForCallback(node);
    expect(loop.redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    const base = loop.redirectUri.replace('/callback', '');
    expect((await get(base + '/other')).status).toBe(404);
    expect((await get(loop.redirectUri + '?code=x&state=y', 'localhost')).status).toBe(404);
    const ok = await get(loop.redirectUri + '?code=abc&state=s1&iss=' + encodeURIComponent('https://issuer.test/'));
    expect(ok.status).toBe(200);
    expect(ok.body).toContain('Return to After Effects');
    await expect(loop.result).resolves.toMatchObject({ code: 'abc', state: 's1', iss: 'https://issuer.test/', error: null });
    await expect(get(loop.redirectUri + '?code=again')).rejects.toThrow();
  });

  it('gives up after its time', async () => {
    const loop = await listenForCallback(node, 50);
    await expect(loop.result).rejects.toThrow('five minutes');
  });
});

describe('id token', () => {
  const config: ServiceConfig = {
    issuer: 'https://issuer.test/',
    clientId: 'blitframe-after-effects',
    scopes: [],
    apiBase: 'https://api.test/v1',
    consoleBase: '',
  };
  const good = {
    iss: config.issuer,
    aud: config.clientId,
    nonce: 'n1',
    exp: 2000,
    email: 'a@b.test',
    org_id: 'w',
    org_name: 'Studio',
    org_role: 'owner',
  };

  it('reads who signed in and where', () => {
    expect(readIdToken(idToken(good), config, 'n1', 1000)).toEqual({ email: 'a@b.test', workspaceId: 'w', workspaceName: 'Studio', role: 'owner' });
  });

  it.each([
    ['another issuer', { iss: 'https://evil.test/' }],
    ['another client', { aud: 'other' }],
    ['another sign-in', { nonce: 'n2' }],
    ['an expired token', { exp: 100 }],
  ])('refuses %s', (_what, change) => {
    expect(() => readIdToken(idToken({ ...good, ...change }), config, 'n1', 1000)).toThrow();
  });
});

describe('file lock', () => {
  it('lets one holder in at a time', async () => {
    const lock = path.join(tempDir(), 'x.lock');
    const order: string[] = [];
    const slow = withFileLock(node, lock, async () => {
      order.push('a-in');
      await new Promise((r) => setTimeout(r, 150));
      order.push('a-out');
    });
    await new Promise((r) => setTimeout(r, 20));
    const fast = withFileLock(node, lock, async () => {
      order.push('b-in');
    });
    await Promise.all([slow, fast]);
    expect(order).toEqual(['a-in', 'a-out', 'b-in']);
    expect(fs.existsSync(lock)).toBe(false);
  });

  it('takes over a lock left by a process that died', async () => {
    const lock = path.join(tempDir(), 'x.lock');
    fs.writeFileSync(lock, '12345');
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(lock, past, past);
    await expect(withFileLock(node, lock, async () => 'done')).resolves.toBe('done');
  });

  it('works on the first run, before its folder exists', async () => {
    const lock = path.join(tempDir(), 'not-yet', 'x.lock');
    await expect(withFileLock(node, lock, async () => 'done')).resolves.toBe('done');
  });
});

describe.runIf(process.platform === 'win32')('Windows secret store', () => {
  it('seals with DPAPI and reads back; nothing readable is written', async () => {
    const file = path.join(tempDir(), 'connection.dat');
    const store = windowsSecretStore(node, file);
    await store.write('{"refreshToken":"secret-value-123"}');
    expect(fs.readFileSync(file, 'utf8')).not.toContain('secret-value-123');
    await expect(store.read()).resolves.toBe('{"refreshToken":"secret-value-123"}');
    await store.clear();
    await expect(store.read()).resolves.toBeNull();
  });

  it('drops a file it cannot unseal', async () => {
    const file = path.join(tempDir(), 'connection.dat');
    fs.writeFileSync(file, Buffer.from('not sealed').toString('base64'));
    await expect(windowsSecretStore(node, file).read()).resolves.toBeNull();
    expect(fs.existsSync(file)).toBe(false);
  });
});

// The platform's sign-in, faked: discovery, authorize (answered by "the browser" below), token and revocation.
interface Issued {
  code: string;
  challenge: string;
  nonce: string;
  redirect: string;
}

async function fakeIssuer(options: { refreshFails?: boolean } = {}) {
  const issued: Issued[] = [];
  const refreshTokens = new Set<string>();
  const revoked: string[] = [];
  let counter = 0;
  const server: FakeServer = await fakeServer(async (req, res) => {
    const issuer = server.url + '/';
    if (req.url.pathname === '/.well-known/openid-configuration') {
      json(res, 200, {
        issuer,
        authorization_endpoint: server.url + '/connect/authorize',
        token_endpoint: server.url + '/connect/token',
        revocation_endpoint: server.url + '/connect/revoke',
      });
      return;
    }
    if (req.url.pathname === '/connect/token') {
      const form = new URLSearchParams(req.body.toString());
      if (form.get('client_id') !== 'blitframe-after-effects' || form.get('resource') !== 'http://127.0.0.1/api/v1') {
        json(res, 400, { error: 'invalid_request' });
        return;
      }
      if (form.get('grant_type') === 'authorization_code') {
        const grant = issued.find((g) => g.code === form.get('code'));
        if (!grant || grant.redirect !== form.get('redirect_uri') || codeChallenge(node, form.get('code_verifier') ?? '') !== grant.challenge) {
          json(res, 400, { error: 'invalid_grant' });
          return;
        }
        const refreshToken = 'rt-' + ++counter;
        refreshTokens.add(refreshToken);
        json(res, 200, {
          access_token: 'at-' + counter,
          token_type: 'Bearer',
          expires_in: 600,
          refresh_token: refreshToken,
          id_token: idToken({
            iss: issuer,
            aud: 'blitframe-after-effects',
            nonce: grant.nonce,
            exp: Math.floor(Date.now() / 1000) + 1200,
            email: 'dana@studio.test',
            org_id: 'w-1',
            org_name: 'Northwind',
            org_role: 'owner',
          }),
        });
        return;
      }
      if (form.get('grant_type') === 'refresh_token') {
        const old = form.get('refresh_token') ?? '';
        if (options.refreshFails || !refreshTokens.delete(old)) {
          json(res, 400, { error: 'invalid_grant', error_description: 'The token is no longer valid.' });
          return;
        }
        const refreshToken = 'rt-' + ++counter;
        refreshTokens.add(refreshToken);
        json(res, 200, { access_token: 'at-' + counter, token_type: 'Bearer', expires_in: 600, refresh_token: refreshToken });
        return;
      }
    }
    if (req.url.pathname === '/connect/revoke') {
      const form = new URLSearchParams(req.body.toString());
      revoked.push(form.get('token') ?? '');
      refreshTokens.delete(form.get('token') ?? '');
      res.writeHead(200);
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });
  // Plays the browser: the person signs in and allows, and the platform sends the browser back to the loopback address.
  const browser =
    (answer: 'allow' | 'deny' | 'wrong-state' = 'allow') =>
    (url: string) => {
      const u = new URL(url);
      const p = u.searchParams;
      expect(p.get('code_challenge_method')).toBe('S256');
      expect(p.get('scope')).toContain('blitframe.projects');
      expect(p.get('resource')).toBe('http://127.0.0.1/api/v1');
      const code = 'code-' + issued.length;
      issued.push({ code, challenge: p.get('code_challenge')!, nonce: p.get('nonce')!, redirect: p.get('redirect_uri')! });
      const back = new URL(p.get('redirect_uri')!);
      if (answer === 'deny') back.searchParams.set('error', 'access_denied');
      else back.searchParams.set('code', code);
      back.searchParams.set('state', answer === 'wrong-state' ? 'forged' : p.get('state')!);
      back.searchParams.set('iss', server.url + '/');
      setTimeout(() => void get(back.toString()), 10);
    };
  return { server, browser, revoked, refreshTokens };
}

describe('connection', () => {
  const servers: FakeServer[] = [];
  afterEach(async () => {
    while (servers.length) await servers.pop()!.close();
  });

  async function setup(options: { refreshFails?: boolean; browser?: 'allow' | 'deny' | 'wrong-state' } = {}) {
    const issuer = await fakeIssuer(options);
    servers.push(issuer.server);
    const config: ServiceConfig = {
      issuer: issuer.server.url + '/',
      clientId: 'blitframe-after-effects',
      scopes: ['openid', 'email', 'profile', 'offline_access', 'blitframe.projects'],
      apiBase: 'http://127.0.0.1/api/v1',
      consoleBase: '',
    };
    const secrets = memorySecretStore();
    const dir = tempDir();
    const make = () =>
      new Connection({
        node,
        http: createHttp(node, 'test'),
        config,
        secrets,
        lockPath: path.join(dir, 'c.lock'),
        openBrowser: issuer.browser(options.browser),
      });
    return { issuer, secrets, make };
  }

  it('can cancel during discovery and immediately retry without the first connection taking over', async () => {
    const { make, issuer } = await setup();
    const connection = make();
    const first = connection.connect();
    connection.cancelConnect();
    expect(connection.current.status).toBe('signedOut');
    await Promise.all([first, connection.connect()]);
    expect(connection.current.status).toBe('signedIn');
    expect([...issuer.refreshTokens]).toEqual(['rt-1']);
  });

  it('signs in through the browser, keeps the refresh token and hands out access tokens', async () => {
    const { secrets, make, issuer } = await setup();
    const connection = make();
    const states: ConnectionState['status'][] = [];
    connection.subscribe((s) => states.push(s.status));
    await connection.connect();
    expect(connection.current).toMatchObject({ status: 'signedIn', identity: { email: 'dana@studio.test', workspaceName: 'Northwind' } });
    expect(states).toEqual(['connecting', 'connecting', 'signedIn']);
    expect(JSON.parse((await secrets.read())!).refreshToken).toBe('rt-1');
    await expect(connection.accessToken()).resolves.toBe('at-1');
    // A 401 refreshes: the old refresh token is spent and a new one kept.
    await expect(connection.rejected()).resolves.toBe(true);
    await expect(connection.accessToken()).resolves.toBe('at-2');
    expect([...issuer.refreshTokens]).toEqual(['rt-2']);
  });

  it('shares one rotating refresh token between two After Effects without tripping replay detection', async () => {
    const { make } = await setup();
    const first = make();
    await first.connect();
    const second = make();
    await second.restore();
    expect(second.current.status).toBe('signedIn');
    const tokens = await Promise.all([first.rejected(), second.rejected(), first.rejected(), second.rejected()]);
    expect(tokens.every(Boolean)).toBe(true);
  });

  it('refreshes a saved panel grant only with its original issuer and connects to the new issuer after disconnect', async () => {
    const old = await setup();
    const current = await setup();
    await old.make().connect();
    const session = await panelSession({ auth: current.make() }, async () => ({ auth: old.make() }));
    const states: string[] = [];
    session.subscribe((s) => states.push(s.status));
    expect(session.current.status).toBe('signedIn');
    await expect(session.active.auth.accessToken()).resolves.toBe('at-2');
    expect([...old.issuer.refreshTokens]).toEqual(['rt-2']);
    expect([...current.issuer.refreshTokens]).toEqual([]);
    await expect(session.disconnect()).resolves.toEqual({ revoked: true });
    expect(old.issuer.revoked).toEqual(['rt-2']);
    await session.connect();
    expect([...current.issuer.refreshTokens]).toEqual(['rt-1']);
    expect([...old.issuer.refreshTokens]).toEqual([]);
    expect(states).toEqual(['signedOut', 'connecting', 'connecting', 'signedIn']);
  });

  it('keeps a current panel session without opening the previous credential store', async () => {
    const current = await setup();
    await current.make().connect();
    const session = await panelSession({ auth: current.make() }, async () => {
      throw new Error('Previous credential store opened');
    });
    await expect(session.active.auth.accessToken()).resolves.toBe('at-2');
  });

  it('refuses an answer meant for another sign-in', async () => {
    const { make } = await setup({ browser: 'wrong-state' });
    const connection = make();
    await connection.connect();
    expect(connection.current).toMatchObject({ status: 'error', message: 'The sign-in answer did not match this sign-in.' });
  });

  it('revokes a token it was given but could not keep', async () => {
    const { make, secrets, issuer } = await setup();
    secrets.write = async () => {
      throw new Error('The disk is full.');
    };
    const connection = make();
    await connection.connect();
    expect(connection.current.status).toBe('error');
    await new Promise((r) => setTimeout(r, 50));
    expect(issuer.revoked).toEqual(['rt-1']);
  });

  it('says so when the person declines', async () => {
    const { make } = await setup({ browser: 'deny' });
    const connection = make();
    await connection.connect();
    expect(connection.current).toMatchObject({ status: 'error', message: 'You declined the connection.' });
  });

  it('forgets a connection the platform ended', async () => {
    const { make, secrets } = await setup({ refreshFails: true });
    const connection = make();
    await connection.connect();
    await expect(connection.rejected()).resolves.toBe(false);
    expect(connection.current.status).toBe('signedOut');
    await expect(secrets.read()).resolves.toBeNull();
  });

  it('revokes on disconnect, and when switching workspace revokes the old grant', async () => {
    const { make, issuer } = await setup();
    const connection = make();
    await connection.connect();
    await connection.connect({ chooseWorkspace: true });
    await new Promise((r) => setTimeout(r, 50));
    expect(issuer.revoked).toEqual(['rt-1']);
    await expect(connection.disconnect()).resolves.toEqual({ revoked: true });
    expect(issuer.revoked).toEqual(['rt-1', 'rt-2']);
    expect(connection.current.status).toBe('signedOut');
  });
});
