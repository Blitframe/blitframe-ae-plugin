// Where the panel signs in and which API it calls. The released panel only talks to production; the development build only to the local
// stack (the platform on 5250, Blitframe on 5235), so a development build can never touch real accounts.
export interface ServiceConfig {
  // The platform's issuer exactly as its tokens and discovery document state it (an absolute URI: a bare host ends in a slash).
  issuer: string;
  clientId: string;
  scopes: string[];
  // Blitframe's /v1: the API base and the resource the access token is issued for.
  apiBase: string;
  // Where a person opens a project in the browser.
  consoleBase: string;
}

const scopes = ['openid', 'email', 'profile', 'offline_access', 'blitframe.projects'];

export const LEGACY: ServiceConfig = {
  issuer: 'https://app.codeartworks.com/',
  clientId: 'blitframe-after-effects',
  scopes,
  apiBase: 'https://blitframe.codeartworks.com/v1',
  consoleBase: 'https://app.codeartworks.com/blitframe',
};

export const PRODUCTION: ServiceConfig = {
  issuer: 'https://app.blitframe.com/',
  clientId: 'blitframe-after-effects',
  scopes,
  apiBase: 'https://api.blitframe.com/v1',
  consoleBase: 'https://app.blitframe.com/blitframe',
};

export const LOCAL: ServiceConfig = {
  issuer: 'http://localhost:5250/',
  clientId: 'blitframe-after-effects',
  scopes,
  apiBase: 'http://localhost:5235/v1',
  consoleBase: 'http://localhost:5250/blitframe',
};

export function projectUrl(config: ServiceConfig, projectId: string): string {
  return config.consoleBase + '/projects/' + projectId;
}
