import { describe, expect, it } from 'vitest';
import type { HttpClient, HttpRequest } from '../../src/core/net/http';
import { memoryStore } from '../../src/core/store';
import { checkForUpdate, isNewer } from '../../src/core/update';

const DOWNLOAD = 'https://github.com/Blitframe/blitframe-ae-plugin/releases/latest/download/Blitframe-AE.zxp';

function http(status: number, body: unknown, calls: { n: number; last?: HttpRequest }): HttpClient {
  return async (request) => {
    calls.n++;
    calls.last = request;
    return { status, headers: {}, body: Buffer.from(JSON.stringify(body)) };
  };
}

describe('update check', () => {
  it('compares versions by number', () => {
    expect(isNewer('2.0.10', '2.0.9')).toBe(true);
    expect(isNewer('2.0.0', '2.0.0')).toBe(false);
    expect(isNewer('1.9.9', '2.0.0')).toBe(false);
  });

  it('uses the repository ID so changing the GitHub owner does not require following a redirect', async () => {
    const calls: { n: number; last?: HttpRequest } = { n: 0 };
    await checkForUpdate(http(200, { tag_name: 'v2.1.57' }, calls), memoryStore(), '2.0.0');
    expect(calls.last?.url).toBe('https://api.github.com/repositories/1477877757/releases/latest');
  });

  it("reads the version from the repository's latest release and asks again only after a day", async () => {
    const calls: { n: number; last?: HttpRequest } = { n: 0 };
    const store = memoryStore();
    const client = http(200, { tag_name: 'v2.1.57', draft: false, prerelease: false, html_url: 'https://example.com/elsewhere' }, calls);
    expect(await checkForUpdate(client, store, '2.0.0', 1000)).toEqual({ version: '2.1.57', url: DOWNLOAD });
    expect(await checkForUpdate(client, store, '2.0.0', 2000)).not.toBeNull();
    expect(calls.n).toBe(1);
    await checkForUpdate(client, store, '2.0.0', 1000 + 86_400_001);
    expect(calls.n).toBe(2);
    expect(await checkForUpdate(client, store, '2.1.57', 1000 + 86_400_002)).toBeNull();
  });

  it('ignores drafts, prereleases and tags that are not versions, and stays quiet when GitHub cannot be reached', async () => {
    const calls = { n: 0 };
    expect(await checkForUpdate(http(200, { tag_name: 'v9.0.0', prerelease: true }, calls), memoryStore(), '2.0.0')).toBeNull();
    expect(await checkForUpdate(http(200, { tag_name: 'v9.0.0', draft: true }, calls), memoryStore(), '2.0.0')).toBeNull();
    expect(await checkForUpdate(http(200, { tag_name: 'nightly' }, calls), memoryStore(), '2.0.0')).toBeNull();
    expect(await checkForUpdate(http(404, {}, calls), memoryStore(), '2.0.0')).toBeNull();
    const down: HttpClient = async () => {
      throw new Error('offline');
    };
    expect(await checkForUpdate(down, memoryStore(), '2.0.0')).toBeNull();
  });
});
