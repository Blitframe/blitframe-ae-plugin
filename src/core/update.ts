import type { HttpClient } from './net/http';
import type { KeyValueStore } from './store';

// A ZXP cannot update itself, so the panel looks once a day at the repository's latest release and says when a newer version is out.
// Each pushed version tag publishes one (.github/workflows/release.yml). Any failure is silent: the check is a courtesy.

// Use the permanent ID of Blitframe/blitframe-ae-plugin. The panel's HTTP client does not follow redirects after a rename.
const LATEST_RELEASE_URL = 'https://api.github.com/repositories/1477877757/releases/latest';
// Fixed, never a link from the response. GitHub always serves the latest release's file here.
const DOWNLOAD_URL = 'https://github.com/Blitframe/blitframe-ae-plugin/releases/latest/download/Blitframe-AE.zxp';
const DAY = 86_400_000;

export interface UpdateInfo {
  version: string;
  url: string;
}

interface Checked {
  at: number;
  info: { version: string } | null;
}

interface Release {
  tag_name?: unknown;
  draft?: unknown;
  prerelease?: unknown;
}

export function isNewer(candidate: string, current: string): boolean {
  const parse = (v: string) => v.split(/[.+-]/, 3).map((n) => parseInt(n, 10) || 0);
  const a = parse(candidate);
  const b = parse(current);
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return false;
}

export async function checkForUpdate(http: HttpClient, store: KeyValueStore, current: string, now = Date.now()): Promise<UpdateInfo | null> {
  const last = store.get<Checked | null>('updateCheck', null);
  let info = last?.info ?? null;
  if (!last || now - last.at > DAY || now < last.at) {
    try {
      const res = await http({
        method: 'GET',
        url: LATEST_RELEASE_URL,
        headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
        timeoutMs: 10_000,
      });
      const release = res.status === 200 ? (JSON.parse(res.body.toString('utf8')) as Release) : {};
      const version = typeof release.tag_name === 'string' ? release.tag_name.replace(/^v/, '') : '';
      info = /^\d+\.\d+\.\d+$/.test(version) && release.draft !== true && release.prerelease !== true ? { version } : null;
      store.set('updateCheck', { at: now, info });
    } catch {
      return null;
    }
  }
  return info && isNewer(info.version, current) ? { version: info.version, url: DOWNLOAD_URL } : null;
}
