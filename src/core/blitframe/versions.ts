import type { Page, Variation, Version } from './types';

export interface ListedVersion extends Version {
  variation: string;
}

export interface VersionSource {
  listVariations(projectId: string, signal?: AbortSignal, query?: { after?: string | null; limit?: number }): Promise<Page<Variation>>;
  listVersions(
    projectId: string,
    variation: string,
    signal?: AbortSignal,
    query?: { before?: string | null; limit?: number },
  ): Promise<Page<Version>>;
}

const AT_ONCE = 6;
const REPORT_EVERY = 25;

const stopped = (signal?: AbortSignal) => {
  if (signal?.aborted) throw new Error('Stopped.');
};

const oldestFirst = (a: Variation, b: Variation) =>
  Number(b.name === 'main') - Number(a.name === 'main') || Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.name.localeCompare(b.name);

export class VersionIndex {
  private known = new Map<string, Version>();
  private heads: Variation[] = [];
  private asked = 0;
  private applied = 0;
  private listed = new Map<string, ListedVersion>();
  all: ListedVersion[] = [];
  failed = 0;

  constructor(
    private readonly source: VersionSource,
    private readonly projectId: string,
  ) {}

  get(id: string): ListedVersion | undefined {
    return this.listed.get(id);
  }

  get variations(): string[] {
    return this.heads.map((h) => h.name);
  }

  latest(variation?: string): ListedVersion | undefined {
    return variation === undefined ? this.all[0] : this.all.find((v) => v.variation === variation);
  }

  add(version: Version, variation: string): ListedVersion[] {
    this.known.set(version.id, version);
    const head = this.heads.find((h) => h.name === variation);
    this.heads = head
      ? this.heads.map((h) => (h === head ? { ...h, headVersionId: version.id } : h))
      : [...this.heads, { name: variation, headVersionId: version.id, createdAt: version.createdAt }].sort(oldestFirst);
    this.applied = ++this.asked;
    return this.compute();
  }

  async refresh(signal?: AbortSignal, onPartial?: (versions: ListedVersion[]) => void): Promise<ListedVersion[]> {
    const turn = ++this.asked;
    const heads: Variation[] = [];
    let after: string | null = null;
    do {
      const page: Page<Variation> = await this.source.listVariations(this.projectId, signal, { after, limit: 1000 });
      stopped(signal);
      heads.push(...page.items);
      after = page.next;
    } while (after);
    heads.sort(oldestFirst);
    const apply = (failed: number) => {
      if (turn < this.applied) {
        const held = new Set(this.heads.map((h) => h.name));
        this.heads = [...this.heads, ...heads.filter((h) => !held.has(h.name))].sort(oldestFirst);
        return this.compute();
      }
      this.applied = turn;
      this.heads = heads;
      this.failed = failed;
      return this.compute();
    };
    const missing = heads.filter((h) => h.headVersionId && !this.settled(h.headVersionId));
    if (missing[0]?.name === 'main') {
      await this.walk(missing.shift()!, 200, signal);
      if (missing.length > REPORT_EVERY && onPartial) onPartial(apply(0));
    }
    let failed = 0;
    let done = 0;
    const worker = async () => {
      for (let head = missing.shift(); head; head = missing.shift()) {
        try {
          await this.walk(head, 10, signal);
        } catch {
          stopped(signal);
          failed += 1;
          const before = this.heads.find((h) => h.name === head!.name)?.headVersionId;
          if (before) head.headVersionId = before;
        }
        done += 1;
        if (done % REPORT_EVERY === 0 && missing.length) onPartial?.(apply(failed));
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, worker));
    stopped(signal);
    return apply(failed);
  }

  // The oldest version each listing reached: its parent, if it names one, cannot be listed.
  private readonly ended = new Set<string>();

  private settled(id: string): boolean {
    const seen = new Set<string>();
    for (let at: string | null = id; at; at = this.known.get(at)!.parentVersionId) {
      if (!this.known.has(at)) return false;
      if (this.ended.has(at)) break;
      if (seen.has(at)) break;
      seen.add(at);
    }
    return true;
  }

  private async walk(head: Variation, limit: number, signal?: AbortSignal) {
    const found: Version[] = [];
    let before: string | null = null;
    for (;;) {
      const page: Page<Version> = await this.source.listVersions(this.projectId, head.name, signal, { before, limit });
      stopped(signal);
      if (!before && page.items[0]) head.headVersionId = page.items[0].id;
      const at = page.items.findIndex((v) => this.settled(v.id));
      if (at < 0 && !page.next && page.items.length) this.ended.add(page.items[page.items.length - 1].id);
      found.push(...(at < 0 ? page.items : page.items.slice(0, at)));
      before = page.next;
      limit = 200;
      if (at >= 0 || !before) break;
    }
    for (const v of found) this.known.set(v.id, v);
  }

  private compute(): ListedVersion[] {
    const listed = new Map<string, ListedVersion>();
    for (const { name, headVersionId } of this.heads) {
      let id = headVersionId;
      while (id && !listed.has(id)) {
        const version = this.known.get(id);
        if (!version) break;
        listed.set(id, { ...version, variation: name });
        id = version.parentVersionId;
      }
    }
    this.listed = listed;
    this.all = [...listed.values()].sort((a, b) => b.number - a.number);
    return this.all;
  }
}
