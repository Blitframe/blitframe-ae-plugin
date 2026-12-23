import type { Page, Variation, Version } from './types';

export interface ListedVersion extends Version {
  variation: string;
}

// Sorts the version made last first. Blitframe gives no number to one made for a render.
export const lastFirst = (a: Pick<Version, 'number' | 'createdAt'>, b: Pick<Version, 'number' | 'createdAt'>) =>
  (a.number && b.number ? b.number - a.number : Date.parse(b.createdAt) - Date.parse(a.createdAt)) || 0;

// How much of the list has been read: some of it so far, all but the histories that failed, or all.
export type Loaded = 'part' | 'failed' | 'all';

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
  // Only a read that began after this one can tell that nothing is missing.
  private incomplete = 0;
  private listed = new Map<string, ListedVersion>();
  all: ListedVersion[] = [];
  failed = 0;
  loaded: Loaded = 'part';

  constructor(
    private readonly source: VersionSource,
    private readonly projectId: string,
    // The variation a chat shows a version in as a result, '' for a draft, undefined when it knows nothing of it.
    private readonly keptIn: () => (id: string) => string | undefined = () => () => undefined,
  ) {}

  get(id: string): ListedVersion | undefined {
    return this.listed.get(id);
  }

  get variations(): string[] {
    return this.heads.map((h) => h.name);
  }

  latest(variation?: string): ListedVersion | undefined {
    if (variation === undefined) return this.all[0];
    const head = this.listed.get(this.heads.find((h) => h.name === variation)?.headVersionId ?? '');
    return head?.variation === variation ? head : this.all.find((v) => v.variation === variation);
  }

  add(version: Version, variation: string): ListedVersion[] {
    const next = 1 + (this.all[0]?.number ?? 0);
    this.known.set(version.id, version);
    const head = this.heads.find((h) => h.name === variation);
    this.heads = head
      ? this.heads.map((h) => (h === head ? { ...h, headVersionId: version.id } : h))
      : [...this.heads, { name: variation, headVersionId: version.id, createdAt: version.createdAt }].sort(oldestFirst);
    this.applied = ++this.asked;
    if (this.loaded === 'part' || version.number > next || !this.settled(version.id)) {
      this.loaded = 'part';
      this.incomplete = this.asked;
    }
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
    const apply = (failed: number, loaded: Loaded) => {
      if (turn < this.applied) {
        const held = new Set(this.heads.map((h) => h.name));
        this.heads = [...this.heads, ...heads.filter((h) => !held.has(h.name))].sort(oldestFirst);
        if (loaded === 'all' && turn > this.incomplete && this.heads.every((h) => !h.headVersionId || this.settled(h.headVersionId)))
          this.loaded = 'all';
        return this.compute();
      }
      this.applied = turn;
      this.loaded = loaded;
      this.heads = heads;
      this.failed = failed;
      return this.compute();
    };
    const read = heads.map((h) => h.headVersionId);
    const missing = heads.filter((h) => h.headVersionId && !this.settled(h.headVersionId));
    if (missing[0]?.name === 'main') {
      await this.walk(missing.shift()!, 200, signal);
      if (missing.length > REPORT_EVERY && onPartial) onPartial(apply(0, 'part'));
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
        if (done % REPORT_EVERY === 0 && missing.length) onPartial?.(apply(failed, 'part'));
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, worker));
    stopped(signal);
    // Somebody saved while this was read, so another variation may have a newer version too.
    if (!failed && heads.some((h, i) => h.headVersionId !== read[i])) return this.refresh(signal, onPartial);
    return apply(failed, failed ? 'failed' : 'all');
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
    const forks: { name: string; from: string; changed: boolean }[] = [];
    for (const { name, headVersionId } of this.heads) {
      let id = headVersionId;
      while (id && !listed.has(id)) {
        const version = this.known.get(id);
        if (!version) break;
        listed.set(id, { ...version, variation: name });
        id = version.parentVersionId;
      }
      if (id) forks.push({ name, from: id, changed: id !== headVersionId });
    }
    // What a variation ends with is its own, unless it was made in the variation that also has it: two can start from one draft, and
    // the one left as it was would have no version. A batch makes a version right before the variation it is for. A result stays
    // where the chat shows it, also once it is changed.
    const keptIn = this.keptIn();
    const byName = new Map(this.heads.map((h) => [h.name, h]));
    for (const { name, from, changed } of forks)
      for (let v = listed.get(from); v && v.variation !== name; v = listed.get(v.parentVersionId ?? '')) {
        const holder = byName.get(v.variation)!;
        const own = keptIn(v.id);
        const batch = own === undefined ? 2000 : 0;
        if (holder.name === 'main' || holder.headVersionId === v.id) break;
        if (own ? own !== name : changed || Date.parse(v.createdAt) + batch >= Date.parse(holder.createdAt)) break;
        listed.set(v.id, { ...v, variation: name });
      }
    this.listed = listed;
    this.all = [...listed.values()].sort((a, b) => b.number - a.number);
    return this.all;
  }
}
