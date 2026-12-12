import type { HttpClient } from '../net/http';
import { LEGACY, PRODUCTION, type ServiceConfig } from './config';

// The platform's OpenID Connect endpoints, and the token requests a public client makes: no secret, PKCE on the code, the refresh token
// rotated by the server on every use.

export interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  revocation_endpoint?: string;
  authorization_response_iss_parameter_supported?: boolean;
}

export interface TokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  refresh_token?: string;
  id_token?: string;
  scope?: string;
}

export class OAuthError extends Error {
  constructor(
    readonly error: string,
    description: string,
  ) {
    super(description || error);
    this.name = 'OAuthError';
  }
}

// Only a public discovery request crosses domains. Never carry tokens or endpoint URLs over from the probe.
export async function productionService(http: HttpClient): Promise<ServiceConfig> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    await discover(http, PRODUCTION, controller.signal);
    return PRODUCTION;
  } catch {
    // The alias advertises the old issuer before cutover. Legacy login independently verifies its own discovery document.
    return LEGACY;
  } finally {
    clearTimeout(timer);
  }
}

export async function discover(http: HttpClient, config: ServiceConfig, signal?: AbortSignal): Promise<Discovery> {
  const res = await http({ method: 'GET', url: config.issuer + '.well-known/openid-configuration', headers: { Accept: 'application/json' }, signal });
  if (res.status !== 200) throw new OAuthError('discovery_failed', 'The sign-in server could not be reached (' + res.status + ').');
  const doc = JSON.parse(res.body.toString('utf8')) as Discovery;
  if (doc.issuer !== config.issuer) throw new OAuthError('issuer_mismatch', 'The sign-in server named another issuer.');
  for (const endpoint of [doc.authorization_endpoint, doc.token_endpoint, doc.revocation_endpoint ?? config.issuer]) {
    const url = new URL(endpoint);
    if (url.origin !== new URL(config.issuer).origin || url.username || url.password)
      throw new OAuthError('issuer_mismatch', 'The sign-in server named an endpoint on another origin.');
  }
  return doc;
}

export function authorizeUrl(
  discovery: Discovery,
  config: ServiceConfig,
  request: { redirectUri: string; state: string; nonce: string; challenge: string; chooseWorkspace: boolean },
): string {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: config.clientId,
    redirect_uri: request.redirectUri,
    scope: config.scopes.join(' '),
    resource: config.apiBase,
    state: request.state,
    nonce: request.nonce,
    code_challenge: request.challenge,
    code_challenge_method: 'S256',
  });
  if (request.chooseWorkspace) params.set('organization', 'choose');
  return discovery.authorization_endpoint + '?' + params.toString();
}

async function tokenRequest(http: HttpClient, discovery: Discovery, form: Record<string, string>): Promise<TokenResponse> {
  const res = await http({
    method: 'POST',
    url: discovery.token_endpoint,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams(form).toString(),
  });
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(res.body.toString('utf8'));
  } catch {
    // reported below with the status
  }
  if (res.status !== 200) {
    throw new OAuthError(String(body.error ?? 'http_' + res.status), String(body.error_description ?? ''));
  }
  if (typeof body.access_token !== 'string' || typeof body.expires_in !== 'number') {
    throw new OAuthError('invalid_response', 'The sign-in server answered without an access token.');
  }
  return body as unknown as TokenResponse;
}

export function exchangeCode(
  http: HttpClient,
  discovery: Discovery,
  config: ServiceConfig,
  code: string,
  redirectUri: string,
  verifier: string,
): Promise<TokenResponse> {
  return tokenRequest(http, discovery, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    client_id: config.clientId,
    code_verifier: verifier,
    resource: config.apiBase,
  });
}

export function refresh(http: HttpClient, discovery: Discovery, config: ServiceConfig, refreshToken: string): Promise<TokenResponse> {
  return tokenRequest(http, discovery, {
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: config.clientId,
    resource: config.apiBase,
  });
}

export async function revoke(http: HttpClient, discovery: Discovery, config: ServiceConfig, refreshToken: string): Promise<boolean> {
  if (!discovery.revocation_endpoint) return false;
  const res = await http({
    method: 'POST',
    url: discovery.revocation_endpoint,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token: refreshToken, token_type_hint: 'refresh_token', client_id: config.clientId }).toString(),
  });
  return res.status === 200;
}

export interface Identity {
  email: string;
  workspaceId: string;
  workspaceName: string;
  role: string;
}

// The id token comes straight from the token endpoint over TLS, so its issuer, audience, nonce and lifetime are checked and its signature
// need not be (OpenID Connect Core 1.0 §3.1.3.7).
export function readIdToken(idToken: string, config: ServiceConfig, nonce: string, nowSeconds: number): Identity {
  const parts = idToken.split('.');
  if (parts.length !== 3) throw new OAuthError('invalid_id_token', 'The sign-in answer was malformed.');
  const claims = JSON.parse(Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')) as Record<string, unknown>;
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss !== config.issuer) throw new OAuthError('invalid_id_token', 'The sign-in answer came from another issuer.');
  if (!audience.includes(config.clientId)) throw new OAuthError('invalid_id_token', 'The sign-in answer was for another app.');
  if (claims.nonce !== nonce) throw new OAuthError('invalid_id_token', 'The sign-in answer did not match this sign-in.');
  if (typeof claims.exp !== 'number' || claims.exp < nowSeconds - 60) throw new OAuthError('invalid_id_token', 'The sign-in answer had expired.');
  return {
    email: String(claims.email ?? ''),
    workspaceId: String(claims.org_id ?? ''),
    workspaceName: String(claims.org_name ?? ''),
    role: String(claims.org_role ?? ''),
  };
}
