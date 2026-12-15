import type { VariationBatch } from '../../core/blitframe/types';
import type { AdRef, MadeVersion } from './chats';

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

export function mergeBatch(group: Results, batch: VariationBatch): Results {
  const byName = new Map(group.variations.map((v) => [v.name, v]));
  for (const row of batch.variations) {
    if (row.status === 'succeeded' && row.headVersionId) byName.set(row.name, { name: row.name, headVersionId: row.headVersionId });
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
  private tools = new Map<string, { kind: string; variation: string }>();
  private created = new Map<string, CreatedVariation>();
  private batches = new Map<string, VariationBatch | null>();
  versions: MadeVersion[] = [];
  missing = false;
  constructor(private ad: AdRef) {}
  start(id: string, name: string, input: Record<string, unknown>) {
    const kind = /(?:^|_)(edit_project|create_variation|create_variation_batch|get_variation_batch|cancel_variation_batch)$/.exec(name)?.[1];
    if (!kind || (input.projectId && input.projectId !== this.ad.projectId)) return;
    const variation = typeof input.variation === 'string' ? input.variation.toLowerCase() : 'main';
    this.tools.set(id, { kind, variation });
  }
  done(id: string, text: string) {
    const tool = this.tools.get(id);
    if (!tool) return;
    this.tools.delete(id);
    const { kind, variation } = tool;
    let value: Record<string, unknown> = {};
    try {
      value = JSON.parse(text) ?? {};
    } catch {
      /* Some clients truncate large tool results. */
    }
    if (value.projectId && value.projectId !== this.ad.projectId) return;
    const field = (key: string) => (typeof value[key] === 'string' ? value[key] : new RegExp('"' + key + '"\\s*:\\s*"([^"]+)"').exec(text)?.[1]);
    const key = field('id');
    if (kind === 'edit_project') {
      const number = typeof value.number === 'number' ? value.number : Number(/"number"\s*:\s*(\d+)/.exec(text)?.[1]);
      if (!key || !number) {
        this.missing = true;
        return;
      }
      const version = { id: key, number, message: String(value.message ?? '').slice(0, 500), variation };
      if (!this.versions.some((v) => v.id === key)) this.versions.push(version);
      if (this.created.has(variation)) this.created.set(variation, { name: variation, headVersionId: key });
    } else if (kind === 'create_variation') {
      const name = field('name'),
        headVersionId = field('headVersionId');
      if (name && headVersionId) this.created.set(name, { name, headVersionId });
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
  group(): Results {
    let result: Results = {
      role: 'results',
      variations: [...this.created.values()],
      // Creating a variation and immediately editing it produces one tile for the new
      // head. Keep any earlier edits separately so those versions can still be selected.
      versions: this.versions.filter((v) => !v.variation || this.created.get(v.variation)?.headVersionId !== v.id),
      pending: [...this.batches.keys()],
      failed: 0,
    };
    for (const batch of this.batches.values()) if (batch) result = mergeBatch(result, batch);
    return result;
  }
}
