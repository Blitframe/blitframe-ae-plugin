import type { VariationBatch } from '../../core/blitframe/types';
import type { ListedVersion } from '../../core/blitframe/versions';
import type { AdRef, MadeVersion, Message } from './chats';

export interface CreatedVariation {
  name: string;
  headVersionId: string;
}
export interface Results {
  role: 'results';
  variations: CreatedVariation[];
  versions: MadeVersion[];
  pending: string[];
  failed: number;
}
export interface Final {
  id: string;
  variation: string;
  number?: number;
  message?: string;
}
export interface VersionRow extends ListedVersion {
  title: string;
  from: number | null;
}
export type FindVersion = (id: string) => ListedVersion | undefined;

export function mergeBatch(group: Results, batch: VariationBatch): Results {
  const byName = new Map(group.variations.map((v) => [v.name, v]));
  for (const row of batch.variations) {
    if (row.status === 'succeeded' && row.headVersionId && row.headVersionId !== batch.sourceVersionId)
      byName.set(row.name, { name: row.name, headVersionId: row.headVersionId });
  }
  return {
    ...group,
    variations: [...byName.values()],
    pending: group.pending.filter((id) => id !== batch.id),
    failed: group.failed + batch.total - batch.variations.filter((v) => v.status === 'succeeded').length,
  };
}
export function finished(batch: VariationBatch) {
  return ['finished', 'cancelled', 'failed'].includes(batch.status);
}

// Only consume the replies to this turn's writes. A list/read can return the same IDs.
export class TurnResults {
  private tools = new Map<string, { kind: string; variation: string; from?: string }>();
  private batches = new Map<string, VariationBatch | null>();
  private unread = new Set<string>();
  private versions: MadeVersion[];
  constructor(
    private ad: AdRef,
    private before = 0,
    earlier?: { versions: MadeVersion[]; batches: string[]; unread: string[] },
  ) {
    this.versions = [...(earlier?.versions ?? [])];
    for (const id of earlier?.batches ?? []) this.batches.set(id, null);
    for (const name of earlier?.unread ?? []) this.unread.add(name);
  }
  start(id: string, name: string, input: Record<string, unknown>) {
    const found = /(?:^|_)(edit_project|save_version|create_variation_batch|get_variation_batch|cancel_variation_batch)$/.exec(name)?.[1];
    const kind = found === 'save_version' ? 'edit_project' : found;
    if (!kind || (input.projectId && input.projectId !== this.ad.projectId) || input.moveHead === false) return;
    const variation = typeof input.variation === 'string' ? input.variation.toLowerCase() : 'main';
    const from = typeof input.restoreFromVersionId === 'string' ? input.restoreFromVersionId : undefined;
    this.tools.set(id, { kind, variation, from });
  }
  failed(id: string) {
    const tool = this.tools.get(id);
    this.tools.delete(id);
    if (tool?.kind === 'edit_project') this.unread.add(tool.variation);
  }
  done(id: string, text: string) {
    const tool = this.tools.get(id);
    if (!tool) return;
    this.tools.delete(id);
    const { kind, variation, from } = tool;
    let value: Record<string, unknown> = {};
    try {
      value = JSON.parse(text) ?? {};
    } catch {
      /* Some clients truncate large tool results. */
    }
    if (value.projectId && value.projectId !== this.ad.projectId) return;
    const key = typeof value.id === 'string' ? value.id : /"id"\s*:\s*"([^"]+)"/.exec(text)?.[1];
    if (kind === 'edit_project') {
      const number = typeof value.number === 'number' ? value.number : Number(/"number"\s*:\s*(\d+)/.exec(text)?.[1]);
      if (!key || !number) {
        this.unread.add(variation);
        return;
      }
      if (number <= this.before || this.versions.some((v) => v.id === key)) return;
      this.versions.push({ id: key, number, message: String(value.message ?? '').slice(0, 500), variation, ...(from ? { from } : {}) });
    } else if (key && (kind === 'create_variation_batch' || this.batches.has(key))) {
      const batch = value as unknown as VariationBatch;
      if (
        finished(batch) &&
        Array.isArray(batch.variations) &&
        typeof batch.total === 'number' &&
        batch.variations.length === batch.total &&
        batch.variations.every((v) => v && typeof v.name === 'string')
      )
        this.batches.set(key, batch);
      else if (!this.batches.has(key)) this.batches.set(key, null);
    }
  }
  get unsure(): string[] {
    return [...new Set([...this.unread, ...[...this.tools.values()].filter((t) => t.kind === 'edit_project').map((t) => t.variation)])];
  }
  earlier() {
    return { versions: this.versions, batches: [...this.batches.keys()], unread: this.unsure };
  }
  group(): Results {
    let result: Results = { role: 'results', variations: [], versions: [...this.versions], pending: [...this.batches.keys()], failed: 0 };
    for (const batch of this.batches.values()) if (batch) result = mergeBatch(result, batch);
    return result;
  }
}

export function split(group: Pick<Results, 'variations' | 'versions'>, find: FindVersion): { finals: Final[]; drafts: string[] } {
  const made: Final[] = [
    ...group.variations.map((v) => ({ id: v.headVersionId, variation: v.name })),
    ...group.versions.map((v) => ({ id: v.id, variation: v.variation ?? 'main', number: v.number, message: v.message })),
  ].filter((v) => (find(v.id)?.variation ?? v.variation) === v.variation);
  const numberOf = (v: Final) => find(v.id)?.number ?? v.number ?? 0;
  const last = new Map<string, Final>();
  for (const v of made) {
    const known = last.get(v.variation);
    if (!known || numberOf(v) >= numberOf(known)) last.set(v.variation, v);
  }
  const finals = [...last.values()];
  const kept = new Set(finals.map((v) => v.id));
  return {
    finals: finals
      .map((v) => {
        const listed = find(v.id);
        return listed ? { ...v, number: listed.number, message: listed.name || listed.message } : v;
      })
      .sort((a, b) => (a.number ?? Infinity) - (b.number ?? Infinity) || 0),
    drafts: made.filter((v) => !kept.has(v.id)).map((v) => v.id),
  };
}

export function draftsIn(messages: Message[], find: FindVersion): string[] {
  return messages.flatMap((m) => {
    if (m.role !== 'results') return [];
    const { finals, drafts } = split(m, find);
    const shown = new Set(finals.filter((v) => find(v.id)).map((v) => v.variation));
    return drafts.filter((id) => shown.has(find(id)?.variation ?? ''));
  });
}

export function originsIn(messages: Message[]): [string, string][] {
  return messages
    .flatMap((m) => (m.role === 'results' ? m.versions : m.role === 'version' ? [m.version] : []))
    .flatMap((v) => (v.from ? [[v.id, v.from] as [string, string]] : []));
}

export function variationTitle(name: string, source?: number | null): string {
  if (name === 'main') return '';
  const named = /^v(\d+)-(.+)$/i.exec(name);
  if (named) return 'V' + named[1] + '-' + named[2];
  return source ? 'V' + source + '-' + name : name;
}

export function fromLabel(v: Pick<VersionRow, 'title' | 'from'>): string {
  return v.from && !v.title.startsWith('V' + v.from + '-') ? 'from V' + v.from : '';
}

export function versionRows(all: ListedVersion[], hidden: ReadonlySet<string>, origins: ReadonlyMap<string, string>): VersionRow[] {
  const byId = new Map(all.map((v) => [v.id, v]));
  const madeFrom = (id: string) => {
    const origin = origins.get(id);
    return origin && byId.has(origin) ? origin : (byId.get(id)?.parentVersionId ?? null);
  };
  const sourceOf = (v: ListedVersion) => {
    const seen = new Set([v.id]);
    let id = madeFrom(v.id);
    while (id && hidden.has(id) && !seen.has(id)) {
      seen.add(id);
      id = madeFrom(id);
    }
    return (id && !hidden.has(id) && byId.get(id)) || null;
  };
  const branchedFrom = new Map<string, number | null>();
  for (let i = all.length - 1; i >= 0; i--)
    if (!branchedFrom.has(all[i].variation)) branchedFrom.set(all[i].variation, sourceOf(all[i])?.number ?? null);
  return all
    .filter((v) => !hidden.has(v.id))
    .map((v) => ({ ...v, title: variationTitle(v.variation, branchedFrom.get(v.variation)), from: sourceOf(v)?.number ?? null }));
}
