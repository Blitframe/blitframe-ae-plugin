import type { HttpClient } from '../net/http';
import type { NodeApis } from '../node';
import type { ServiceConfig } from './config';
import { withFileLock } from './lock';
import { listenForCallback, type Loopback } from './loopback';
import {
  authorizeUrl,
  discover,
  exchangeCode,
  OAuthError,
  readIdToken,
  refresh,
  revoke,
  type Discovery,
  type Identity,
  type TokenResponse,
} from './oidc';
import { codeChallenge, randomToken } from './pkce';
import type { SecretStore } from './secretStore';

// The panel's connection to Blitframe: sign-in in the system browser (RFC 8252), the access token in memory, the refresh token sealed by
// the secret store and only ever used under the cross-process lock.

export type ConnectionState =
  | { status: 'signedOut' }
  | { status: 'connecting'; chooseWorkspace: boolean; finishing?: boolean }
  | { status: 'signedIn'; identity: Identity; persistent: boolean }
  | { status: 'error'; message: string };

interface SignInAttempt {
  previous: ConnectionState;
  listener?: Loopback;
}

interface Stored {
  refreshToken: string;
  identity: Identity;
  issuer: string;
  clientId: string;
}

export class NotConnected extends Error {
  constructor(message = 'Connect to Blitframe again.') {
    super(message);
    this.name = 'NotConnected';
  }
}

export interface ConnectionDeps {
  node: Pick<NodeApis, 'crypto' | 'http' | 'fs' | 'path'>;
  http: HttpClient;
  config: ServiceConfig;
  secrets: SecretStore;
  lockPath: string;
  openBrowser: (url: string) => void;
  now?: () => number;
}

// Refresh a minute early, so a token never runs out mid-request.
const EARLY_SECONDS = 60;

export class Connection {
  private state: ConnectionState = { status: 'signedOut' };
  // What a cancelled sign-in goes back to when the last one failed: a failed workspace switch keeps the connection it had.
  private settled: ConnectionState = { status: 'signedOut' };
  private listeners = new Set<(state: ConnectionState) => void>();
  private discovery: Discovery | null = null;
  private access: { token: string; expiresAt: number } | null = null;
  private refreshing: Promise<string> | null = null;
  private pending: SignInAttempt | null = null;
  private readonly now: () => number;

  constructor(private readonly deps: ConnectionDeps) {
    this.now = deps.now ?? (() => Date.now());
  }

  get current(): ConnectionState {
    return this.state;
  }

  subscribe(fn: (state: ConnectionState) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private set(state: ConnectionState): void {
    this.state = state;
    if (state.status === 'signedIn' || state.status === 'signedOut') this.settled = state;
    for (const fn of this.listeners) fn(state);
  }

  // A connection kept from an earlier session shows as signed in at once; its first request refreshes the token.
  async restore(): Promise<void> {
    const stored = await this.readStored();
    this.set(stored ? { status: 'signedIn', identity: stored.identity, persistent: this.deps.secrets.persistent } : { status: 'signedOut' });
  }

  async connect(options: { chooseWorkspace?: boolean } = {}): Promise<void> {
    if (this.state.status === 'connecting') return;
    const previous = this.state;
    const chooseWorkspace = !!options.chooseWorkspace;
    const attempt: SignInAttempt = { previous };
    this.pending = attempt;
    this.set({ status: 'connecting', chooseWorkspace });
    const { node, http, config } = this.deps;
    let discovery: Discovery | null = null;
    let unkept: string | null = null;
    try {
      discovery = await this.getDiscovery();
      if (this.pending !== attempt) return;
      const verifier = randomToken(node);
      const state = randomToken(node);
      const nonce = randomToken(node);
      const loopback = await listenForCallback(node);
      // A cancellation (or a new attempt) may have won while the listener was starting.
      void loopback.result.catch(() => undefined);
      if (this.pending !== attempt) {
        loopback.close();
        return;
      }
      attempt.listener = loopback;
      this.deps.openBrowser(
        authorizeUrl(discovery, config, {
          redirectUri: loopback.redirectUri,
          state,
          nonce,
          challenge: codeChallenge(node, verifier),
          chooseWorkspace,
        }),
      );
      const callback = await loopback.result;
      if (this.pending !== attempt) return;

      if (callback.state !== state) throw new OAuthError('state_mismatch', 'The sign-in answer did not match this sign-in.');
      if (callback.iss !== null && callback.iss !== discovery.issuer)
        throw new OAuthError('issuer_mismatch', 'The sign-in answer came from another server.');
      if (callback.error) {
        throw new OAuthError(callback.error, callback.error === 'access_denied' ? 'You declined the connection.' : (callback.errorDescription ?? ''));
      }
      if (!callback.code) throw new OAuthError('invalid_response', 'The sign-in answer had no code.');
      this.set({ status: 'connecting', chooseWorkspace, finishing: true });
      const tokens = await exchangeCode(http, discovery, config, callback.code, loopback.redirectUri, verifier);
      unkept = tokens.refresh_token ?? null;
      if (!tokens.id_token || !tokens.refresh_token) throw new OAuthError('invalid_response', 'The sign-in answer was incomplete.');
      const identity = readIdToken(tokens.id_token, config, nonce, Math.floor(this.now() / 1000));
      const replaced = await withFileLock(node, this.deps.lockPath, async () => {
        const old = await this.readStored();
        await this.writeStored({ refreshToken: tokens.refresh_token!, identity });
        return old;
      });
      unkept = null;
      this.pending = null;
      this.keepAccess(tokens);
      this.set({ status: 'signedIn', identity, persistent: this.deps.secrets.persistent });
      // Switching workspace leaves the old grant behind; it is revoked so Connected apps lists one connection.
      if (replaced && replaced.refreshToken !== tokens.refresh_token) {
        revoke(http, discovery, config, replaced.refreshToken).catch(() => undefined);
      }
    } catch (err) {
      if (this.pending !== attempt) return;
      attempt.listener?.close();
      this.pending = null;
      // A grant the panel cannot keep would stay listed under Connected apps for its whole lifetime.
      if (unkept && discovery) revoke(http, discovery, config, unkept).catch(() => undefined);
      this.set({ status: 'error', message: messageFor(err) });
    }
  }

  cancelConnect(): void {
    const attempt = this.pending;
    if (!attempt || (this.state.status === 'connecting' && this.state.finishing)) return;
    this.pending = null;
    attempt.listener?.close();
    this.set(attempt.previous.status === 'error' ? this.settled : attempt.previous);
  }

  // Revokes the refresh token at the platform, then forgets it; it is forgotten even when the platform cannot be reached.
  async disconnect(): Promise<{ revoked: boolean }> {
    const { node, http, config } = this.deps;
    let revoked = false;
    await withFileLock(node, this.deps.lockPath, async () => {
      const stored = await this.readStored();
      if (stored) {
        try {
          revoked = await revoke(http, await this.getDiscovery(), config, stored.refreshToken);
        } catch {
          revoked = false;
        }
      }
      await this.deps.secrets.clear();
    });
    this.access = null;
    this.set({ status: 'signedOut' });
    return { revoked };
  }

  async accessToken(): Promise<string> {
    if (this.access && this.access.expiresAt - EARLY_SECONDS * 1000 > this.now()) return this.access.token;
    return this.refreshAccess();
  }

  // After a 401: drop the access token and refresh; false when the connection is gone.
  async rejected(): Promise<boolean> {
    this.access = null;
    try {
      await this.refreshAccess();
      return true;
    } catch {
      return false;
    }
  }

  private refreshAccess(): Promise<string> {
    if (!this.refreshing) {
      this.refreshing = this.refreshUnderLock().finally(() => {
        this.refreshing = null;
      });
    }
    return this.refreshing;
  }

  // Under the lock the stored token is read again: another After Effects may have refreshed it a moment ago.
  private async refreshUnderLock(): Promise<string> {
    const { node, http, config } = this.deps;
    return withFileLock(node, this.deps.lockPath, async () => {
      const stored = await this.readStored();
      if (!stored) {
        this.set({ status: 'signedOut' });
        throw new NotConnected();
      }
      let tokens: TokenResponse;
      try {
        tokens = await refresh(http, await this.getDiscovery(), config, stored.refreshToken);
      } catch (err) {
        if (err instanceof OAuthError && err.error === 'invalid_grant') {
          await this.deps.secrets.clear();
          this.access = null;
          this.set({ status: 'signedOut' });
          throw new NotConnected('Your Blitframe connection ended. Connect again.');
        }
        throw err;
      }
      await this.writeStored({ refreshToken: tokens.refresh_token ?? stored.refreshToken, identity: stored.identity });
      this.keepAccess(tokens);
      return tokens.access_token;
    });
  }

  private keepAccess(tokens: TokenResponse): void {
    this.access = { token: tokens.access_token, expiresAt: this.now() + tokens.expires_in * 1000 };
  }

  private async getDiscovery(): Promise<Discovery> {
    if (!this.discovery) this.discovery = await discover(this.deps.http, this.deps.config);
    return this.discovery;
  }

  private async readStored(): Promise<Stored | null> {
    const raw = await this.deps.secrets.read();
    if (!raw) return null;
    try {
      const stored = JSON.parse(raw) as Stored;
      // A token from another server or client (a development build's, say) is not this one's.
      if (stored.issuer !== this.deps.config.issuer || stored.clientId !== this.deps.config.clientId || !stored.refreshToken) return null;
      return stored;
    } catch {
      return null;
    }
  }

  private writeStored(value: { refreshToken: string; identity: Identity }): Promise<void> {
    const stored: Stored = { ...value, issuer: this.deps.config.issuer, clientId: this.deps.config.clientId };
    return this.deps.secrets.write(JSON.stringify(stored));
  }
}

function messageFor(err: unknown): string {
  if (err instanceof OAuthError) {
    if (err.error === 'access_denied') return 'You declined the connection.';
    return err.message;
  }
  if (err instanceof Error && err.name === 'NetworkError') return 'Blitframe could not be reached. Check your connection and try again.';
  return err instanceof Error ? err.message : String(err);
}
