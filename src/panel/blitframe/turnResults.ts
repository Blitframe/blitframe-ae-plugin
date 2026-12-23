import type { VariationBatch } from '../../core/blitframe/types';
import { lastFirst, type ListedVersion } from '../../core/blitframe/versions';
import type { AdRef, MadeVersion, Message } from './chats';
import { shownNumber, type VersionNumbers } from './versionNumbers';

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
  // Blitframe's number, for lastFirst: the list's number does not say which of two versions of a variation is the newer one.
  saved: number;
}
export interface Progress {
  what: 'draft' | 'version';
  done: number;
  of?: number;
}
export type FindVersion = (id: string) => ListedVersion | undefined;

type Keeps = (variation: string) => boolean;

// The versions a batch made. A row still at the version the batch started from is no new one, unless that was a draft of this request:
// then the first such row that keeps it as it is, with nothing saved to it since, has the draft as its result.
export function madeBy(batch: VariationBatch, group: Results, keeps: Keeps = () => false) {
  const made = batch.variations.flatMap(({ name, status, headVersionId }) =>
    status === 'succeeded' && headVersionId ? [{ name, headVersionId }] : [],
  );
  const same = made.filter((row) => row.headVersionId === batch.sourceVersionId);
  const kept = same.find(({ name }) => keeps(name.toLowerCase()) && !group.versions.some((v) => v.variation === name.toLowerCase()));
  return made.filter((row) => row === kept || !same.includes(row));
}

export function mergeBatch(group: Results, batch: VariationBatch, keeps?: Keeps): Results {
  const byName = new Map(group.variations.map((v) => [v.name, v]));
  for (const row of madeBy(batch, group, keeps)) byName.set(row.name, row);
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

// Blitframe or the save tool turned the save down; any other failure may have come after it was made.
const REFUSED = /^(?:Error: )?(?:(?!internal_|\w*unavailable)[a-z]+(?:_[a-z]+)+: |No file at )|\b401\b/;

interface Tool {
  kind: string;
  variation: string;
  message?: string;
  from?: string;
  head?: string;
  names: string[];
  planned: string[];
  filled: string[];
}
// A save whose answer was lost: it is known by its variation and message. What a batch made has messages of its own.
interface Lost {
  variation: string;
  message?: string;
}
const isLost = (v: ListedVersion, lost: Lost[]) => lost.some((l) => l.variation === v.variation && (!l.message || l.message === stored(v.message)));
// Blitframe's own way of storing a message.
const stored = (message: unknown) => (typeof message === 'string' && message.trim().slice(0, 400).trim()) || 'Update';
// Without a message Blitframe may write what was replaced, so there is none to compare.
const sent = (message: unknown) => (typeof message === 'string' && message.trim() ? stored(message) : undefined);

// Only consume the replies to this turn's writes. A list/read can return the same IDs.
export class TurnResults {
  private tools = new Map<string, Tool>();
  private batches: Map<string, VariationBatch | null>;
  private unread: Lost[];
  private versions: MadeVersion[];
  // The variations prepared before the first save, which are the results to come.
  private planned: Set<string>;
  // Each variation it made with the version it started from, perhaps one of its own: a draft, or one made for a render.
  private started: Map<string, string>;
  // The variations of a batch that Blitframe itself makes a version for, with other text or pictures.
  private filled: Set<string>;
  // Each variation with a draft: the last one, or '' once a save followed it.
  readonly drafted: Map<string, string>;
  // The drafts as Blitframe answered them.
  private known: Map<string, MadeVersion>;
  // Each draft of this message with the version it was made from.
  readonly starts = new Map<string, string>();
  constructor(
    private ad: AdRef,
    private before = 0,
    earlier?: ReturnType<TurnResults['earlier']>,
  ) {
    this.versions = [...(earlier?.versions ?? [])];
    this.batches = new Map(earlier?.batches);
    this.planned = new Set(earlier?.planned);
    this.started = new Map(earlier?.started);
    this.filled = new Set(earlier?.filled);
    this.drafted = new Map(earlier?.drafted);
    this.unread = [...(earlier?.unread ?? [])];
    this.known = new Map(earlier?.known);
  }
  start(id: string, name: string, input: Record<string, unknown>) {
    const found = /(?:^|_)(edit_project|save_version|create_variation|create_variation_batch|get_variation_batch|cancel_variation_batch)$/.exec(
      name,
    )?.[1];
    const save = found === 'edit_project' || found === 'save_version';
    const kind = save ? (input.moveHead === false ? 'draft' : 'edit_project') : found;
    if (!kind || (input.projectId && input.projectId !== this.ad.projectId)) return;
    const variation = typeof input.variation === 'string' ? input.variation.toLowerCase() : 'main';
    const from = typeof input.restoreFromVersionId === 'string' ? input.restoreFromVersionId : undefined;
    const head = typeof input.expectedHeadVersionId === 'string' ? input.expectedHeadVersionId : undefined;
    const source = typeof input.fromVersionId === 'string' ? input.fromVersionId : from;
    this.tools.set(id, { kind, variation, message: sent(input.message), from: source, head, ...namesIn(input) });
  }
  failed(id: string, answer = '') {
    const tool = this.tools.get(id);
    this.tools.delete(id);
    if (tool && !REFUSED.test(answer)) this.unread.push(...lostBy(tool));
  }
  // The versions of this request that no answer named. drafts: every one of the composition, for a variation can keep an old one.
  // cut: it did not end by itself, so a variation still at its start is unfinished, as one is whose own save failed.
  missed(
    all: ListedVersion[],
    drafts: ReadonlySet<string>,
    { cut = false, failed = new Set<string>(), unread = false }: { cut?: boolean; failed?: ReadonlySet<string>; unread?: boolean } = {},
  ): MadeVersion[] {
    const lost = this.lost;
    const saved: MadeVersion[] = all.filter(
      (v) =>
        this.isFresh(v) &&
        ((isLost(v, lost) && !drafts.has(v.id)) || (this.filled.has(v.variation) && this.started.get(v.variation) === v.parentVersionId)),
    );
    if (cut) return saved;
    const built = new Set([...this.versions, ...saved].map((v) => v.variation));
    const keeps = (variation: string, id: string) => this.started.get(variation) === id && !built.has(variation) && !failed.has(variation);
    const kept: MadeVersion[] = all.filter((v) => (this.isFresh(v) || drafts.has(v.id)) && keeps(v.variation, v.id));
    // The list could not be read, but the answers told enough.
    if (unread)
      for (const [variation, id] of this.started) {
        const draft = this.known.get(id);
        if (draft && drafts.has(id) && keeps(variation, id) && ![...all, ...kept].some((v) => v.id === id)) kept.push({ ...draft, variation });
      }
    return [...saved, ...kept];
  }
  private isFresh(v: ListedVersion) {
    return (v.number || Infinity) > this.before;
  }
  // The saves whose answers were lost so far. Found while the request goes on, they get their numbers before the saves after them.
  recover(all: ListedVersion[]): string[] {
    const found = all.filter(
      (v) => this.isFresh(v) && isLost(v, this.unread) && !this.known.has(v.id) && !this.versions.some((made) => made.id === v.id),
    );
    this.add(found.map(({ id, number, message, variation }) => ({ id, number, message, variation })));
    return found.map((v) => v.id);
  }
  add(found: MadeVersion[]) {
    this.versions.push(...found.filter((v) => !this.versions.some((made) => made.id === v.id)));
    return this.group();
  }
  done(id: string, text: string, isDraft: (id: string) => boolean = () => false) {
    const tool = this.tools.get(id);
    if (!tool) return;
    this.tools.delete(id);
    const { kind, variation, from, head, planned } = tool;
    if (kind.startsWith('create_variation') && !this.versions.length && !this.drafted.size) planned.forEach((name) => this.planned.add(name));
    let value: Record<string, unknown> = {};
    try {
      value = JSON.parse(text) ?? {};
    } catch {
      /* Some clients truncate large tool results. */
    }
    if (value.projectId && value.projectId !== this.ad.projectId) return;
    const key = typeof value.id === 'string' ? value.id : /"id"\s*:\s*"([^"]+)"/.exec(text)?.[1];
    const number = typeof value.number === 'number' ? value.number : Number(/"number"\s*:\s*(\d+)/.exec(text)?.[1]);
    // A save that changes nothing answers with the version it started from, which somebody else may have made meanwhile.
    const unchanged =
      !!key &&
      (number <= this.before ||
        key === head ||
        (!!tool.message && !!value.message && stored(value.message) !== tool.message) ||
        this.versions.some((v) => v.id === key));
    if (kind === 'create_variation') {
      const start = typeof value.headVersionId === 'string' ? value.headVersionId : (/"headVersionId"\s*:\s*"([^"]+)"/.exec(text)?.[1] ?? from);
      if (start) tool.names.forEach((name) => this.started.set(name, start));
    }
    if (kind === 'create_variation_batch') {
      if (from) tool.names.forEach((name) => this.started.set(name, from));
      tool.filled.forEach((name) => this.filled.add(name));
      // Without its id the batch cannot be followed.
      if (!key) this.unread.push(...lostBy(tool));
    }
    if (kind === 'draft' && !unchanged && (!key || key !== from)) {
      this.drafted.set(variation, key ?? '');
      if (key) this.starts.set(key, typeof value.parentVersionId === 'string' ? value.parentVersionId : (from ?? ''));
      if (key && number) this.known.set(key, { id: key, number, message: String(value.message ?? '').slice(0, 500) });
    }
    if (kind === 'edit_project') {
      if (this.drafted.has(variation)) this.drafted.set(variation, '');
      if (!key || !number) {
        this.unread.push(...lostBy(tool));
        return;
      }
      // A variation made from a draft and kept as it is ends with the draft itself.
      const kept = (isDraft(key) || (key === this.started.get(variation) && number > this.before)) && !this.versions.some((v) => v.id === key);
      if (unchanged && !kept) return;
      const made = { id: key, number, message: String(value.message ?? '').slice(0, 500), variation };
      this.versions.push({ ...made, ...(from && from !== key ? { from } : {}) });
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
  get lost(): Lost[] {
    return [...this.unread, ...[...this.tools.values()].flatMap(lostBy)];
  }
  earlier() {
    return {
      versions: this.versions,
      batches: [...this.batches],
      unread: this.lost,
      planned: [...this.planned],
      started: [...this.started],
      filled: [...this.filled],
      drafted: [...this.drafted],
      known: [...this.known],
    };
  }
  progress(find: FindVersion): Progress | null {
    const finals = split(this.group(), find).finals.map((v) => v.variation.toLowerCase());
    const what = finals.length || !this.drafted.size ? 'version' : 'draft';
    const names = what === 'draft' ? [...this.drafted.keys()] : finals;
    const whole = this.planned.size > 1 && names.every((name) => this.planned.has(name));
    return names.length || whole ? { what, done: names.length, ...(whole ? { of: this.planned.size } : {}) } : null;
  }
  group(): Results {
    let result: Results = { role: 'results', variations: [], versions: [...this.versions], pending: [...this.batches.keys()], failed: 0 };
    for (const batch of this.batches.values()) if (batch) result = mergeBatch(result, batch);
    return result;
  }
}

const lostBy = ({ kind, variation, message, names }: Tool): Lost[] =>
  kind === 'edit_project' ? [{ variation, message }] : kind.startsWith('create_variation') ? names.map((name) => ({ variation: name })) : [];

// A row with replacements is a version of its own, made without a save to wait for.
function namesIn(input: Record<string, unknown>): Pick<Tool, 'names' | 'planned' | 'filled'> {
  const rows = (Array.isArray(input.variations) ? input.variations : [input]) as ({ name?: unknown; replacements?: unknown } | null)[];
  const named = rows.flatMap((row) => (typeof row?.name === 'string' ? [{ name: row.name.toLowerCase(), made: !!row.replacements }] : []));
  const of = (made: boolean) => named.flatMap((row) => (row.made === made ? [row.name] : []));
  return { names: named.map((row) => row.name), planned: of(false), filled: of(true) };
}

export function split(group: Pick<Results, 'variations' | 'versions'>, find: FindVersion): { finals: Final[]; drafts: string[] } {
  const made: Final[] = [
    ...group.variations.map((v) => ({ id: v.headVersionId, variation: v.name })),
    ...group.versions.map((v) => ({ id: v.id, variation: v.variation ?? 'main', number: v.number, message: v.message })),
  ].filter((v) => (find(v.id)?.variation ?? v.variation) === v.variation);
  const at = (v: Final) => find(v.id) ?? { number: v.number ?? 0, createdAt: '' };
  const last = new Map<string, Final>();
  for (const v of made) {
    const known = last.get(v.variation);
    if (!known || lastFirst(at(known), at(v)) >= 0) last.set(v.variation, v);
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

export function draftsIn(messages: Message[], find: FindVersion): [string, string][] {
  return messages.flatMap((m) => {
    if (m.role !== 'results') return [];
    // A save that is not listed yet replaces nothing, or the one before it would get a number of its own.
    const listed = { variations: m.variations.filter((v) => find(v.headVersionId)), versions: m.versions.filter((v) => find(v.id)) };
    const { finals, drafts } = split(listed, find);
    const shown = new Map(finals.map((v) => [v.variation, v.id]));
    return drafts.flatMap((id) => {
      const kept = shown.get(find(id)?.variation ?? '');
      return kept ? [[id, kept] as [string, string]] : [];
    });
  });
}

export function originsIn(messages: Message[]): [string, string][] {
  return messages
    .flatMap((m): { id?: string; from?: string }[] =>
      m.role === 'results'
        ? m.versions
        : m.role === 'version'
          ? [m.version]
          : m.role === 'steps'
            ? m.steps.map((s) => ({ id: s.of?.versionId, from: s.of?.from }))
            : [],
    )
    .flatMap((v) => (v.id && v.from ? [[v.id, v.from] as [string, string]] : []));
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

export const savedAs = (v: VersionRow) => ({ number: v.saved, createdAt: v.createdAt });

// The variation of the top row, unless that one was made for an old render and only got its number late.
const topOf = (rows: VersionRow[]) =>
  (rows.find((v) => v.saved || rows.every((o) => Date.parse(o.createdAt) <= Date.parse(v.createdAt))) ?? rows[0])?.variation;

export function newestIn(rows: VersionRow[], variation = topOf(rows)): VersionRow | undefined {
  return rows.filter((v) => v.variation === variation).sort((a, b) => lastFirst(savedAs(a), savedAs(b)))[0];
}

export function versionRows(
  all: ListedVersion[],
  hidden: ReadonlySet<string>,
  origins: ReadonlyMap<string, string>,
  numbers: VersionNumbers | null = null,
): VersionRow[] {
  const numberOf = (v: ListedVersion | null) => v && (shownNumber(numbers, v) ?? v.number);
  const byId = new Map(all.map((v) => [v.id, v]));
  const madeFrom = (id: string) => {
    let origin = origins.get(id);
    // A draft that is in no history: what it was made from. An old chat can name a version as made from itself.
    for (
      const seen = new Set<string>();
      origin && !byId.has(origin);
      origin = seen.has(origin) ? undefined : (seen.add(origin), origins.get(origin))
    );
    return origin || (byId.get(id)?.parentVersionId ?? null);
  };
  const sourceOf = (v: ListedVersion) => {
    const seen = new Set([v.id]);
    // Passed over: drafts, and what v itself corrects. Another result keeps its number when a correction takes its place.
    const passed = (id: string) => hidden.has(id) && [undefined, numbers?.given[v.id]].includes(numbers?.given[id]);
    let id = madeFrom(v.id);
    while (id && passed(id) && !seen.has(id)) {
      seen.add(id);
      id = madeFrom(id);
    }
    return (id && !passed(id) && byId.get(id)) || null;
  };
  const branchedFrom = new Map<string, number | null>();
  for (let i = all.length - 1; i >= 0; i--) if (!branchedFrom.has(all[i].variation)) branchedFrom.set(all[i].variation, numberOf(sourceOf(all[i])));
  return all
    .filter((v) => !hidden.has(v.id) && shownNumber(numbers, v))
    .map((v) => ({
      ...v,
      number: numberOf(v)!,
      saved: v.number,
      title: variationTitle(v.variation, branchedFrom.get(v.variation)),
      from: numberOf(sourceOf(v)),
    }))
    .sort((a, b) => b.number - a.number);
}
