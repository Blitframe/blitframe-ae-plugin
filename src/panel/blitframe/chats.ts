import { TurnResults, draftsIn, madeBy, mergeBatch, originsIn, type FindVersion, type Progress, type Results } from './turnResults';
import type { VariationBatch, Version } from '../../core/blitframe/types';
import { useSyncExternalStore } from 'react';
import type { AgentId } from '../../core/agent/detect';
import { isModelError, type AgentEvent, type Doing, type RunHandle } from '../../core/agent/run';
import type { Services } from '../services';
import { giveNumbers, replaced, type VersionNumbers } from './versionNumbers';
import type { ListedVersion, Loaded } from '../../core/blitframe/versions';

export interface AdRef {
  projectId: string;
  name: string;
  variation: string;
}

export interface MadeVersion {
  variation?: string;
  id: string;
  number: number;
  message: string;
  from?: string;
}

export interface TurnBase {
  version?: Version;
  latest: boolean;
  head?: string;
  // The version the request began with, when the work goes on from a draft of it.
  origin?: string;
  // The version the person had selected: the work can go on from a newer one of its variation.
  selected?: string;
  newest: number;
  // Some histories could not be read, so there may be versions newer than these.
  partial?: boolean;
  variations?: string[];
}

export interface Step {
  id: string;
  name: string;
  state: 'running' | 'done' | 'failed';
  detail: string;
  // The version it works on, and what it does in words.
  of?: StepVersion;
  about?: string;
}

export interface StepVersion {
  variation?: string;
  versionId?: string;
  // Kept here too, for the results are stored only once the request is over: Blitframe's number of a version that is one of them,
  // and what that was made from.
  number?: number;
  from?: string;
  draft?: true;
}

export const counted = (n: number, what: string) => n + ' ' + what + (n === 1 ? '' : 's');
const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const SAVES = /(?:^|_)(?:edit_project|save_version)$/;
const RENDERS = /(?:^|_)render$/;
const READS_RENDER = /(?:^|_)get_render$/;

function stepAbout(input: Record<string, unknown>): string | undefined {
  for (const [what, all] of [
    ['render', input.renders],
    ['version', input.variations],
  ] as const)
    if (Array.isArray(all)) return counted(all.length, what);
  return text(input.description) ?? text(input.file_path)?.split(/[\\/]/).pop();
}

// The renders a tool started, each with its version.
function rendersIn(answer: string): [string, string][] {
  try {
    const value = JSON.parse(answer) as { renders?: unknown };
    const all = (Array.isArray(value.renders) ? value.renders : [value]) as ({ id?: unknown; versionId?: unknown } | null)[];
    return all.flatMap((r) => (typeof r?.id === 'string' && typeof r.versionId === 'string' ? [[r.id, r.versionId] as [string, string]] : []));
  } catch {
    return [];
  }
}

export type Message =
  | { role: 'user'; text: string; files?: string[]; turn?: TurnInfo }
  | { role: 'agent'; text: string }
  | { role: 'steps'; steps: Step[] }
  | { role: 'error'; text: string }
  | { role: 'stopped' }
  | Results
  | { role: 'version'; version: MadeVersion };

export interface TurnInfo {
  agent: AgentId;
  model: string;
  actual?: string;
  workingCopy?: string;
  variation: string;
  before?: number;
  at: number;
  ms?: number;
}

export interface Chat {
  messages: Message[];
  sessions: Partial<Record<AgentId, string>>;
  // Set while a turn runs; still set when the panel opens again means After Effects closed during the turn.
  running?: boolean;
  startedAt?: number;
}

// What the person sees of a message: the agent also gets where its attached files are.
export interface Shown {
  text: string;
  files: string[];
}

export interface Attached {
  path: string;
  upload: string | null;
  failed: boolean;
}

interface Draft {
  key: string;
  text: string;
  files: Attached[];
  waiting: (Queued & { chatId: string })[];
}

// Messages held during upload or while a previous process is shutting down.
export interface Queued {
  id: string;
  shown: Shown;
  request: TurnRequest;
  files?: Attached[];
}

const giveBack = (draft: Draft, messages: Queued[]) => {
  draft.text = [...messages.map((m) => m.shown.text), draft.text].filter(Boolean).join('\n\n');
  draft.files = [...messages.flatMap((m) => m.files ?? []), ...draft.files];
};

export interface ChatEntry {
  id: string;
  title: string;
  at: number;
}

export type TurnRequest = Parameters<Services['runAgent']>[0];

// What the agent is told, from the list as it is once the version it starts from is read.
export type Instructions = (ad: AdRef, base?: TurnBase) => string;

const EMPTY: Chat = { messages: [], sessions: {} };
const UPDATED = '\n\nUpdated instructions: ';
const CONTINUES =
  'This message continues the request before it: a save to a variation that request already saved to replaces that version and keeps its number.';
// Chats are kept in the panel's storage, which also holds the links between compositions and ads; a tool's full answer is not kept.
const MAX_DETAIL = 2000;

// A step still running when its request ended was cut off.
const cutSteps = (messages: Message[]): Message[] =>
  messages.map((m) =>
    m.role === 'steps' && m.steps.some((s) => s.state === 'running')
      ? { ...m, steps: m.steps.map((s) => (s.state === 'running' ? { ...s, state: 'failed' as const, detail: 'Stopped before it was done.' } : s)) }
      : m,
  );

// The variations whose last save failed.
function failedIn(messages: Message[]): Set<string> {
  const failed = new Set<string>();
  for (const { name, state, of } of messages.flatMap((m) => (m.role === 'steps' ? m.steps : [])))
    if (SAVES.test(name) && of?.variation && !of.draft && state !== 'running') failed[state === 'failed' ? 'add' : 'delete'](of.variation);
  return failed;
}

// After Effects closed before the request wrote its results: what it saved, and the batches still to be followed, are in its steps.
function withResults(messages: Message[]): Message[] {
  const saved = new Set(messages.flatMap((m) => (m.role === 'steps' ? m.steps.map((s) => s.of?.versionId) : [])));
  // A version the person sent or restored in the meantime ends no request.
  const over = messages.map((m) => m.role === 'results' || (m.role === 'version' && saved.has(m.version.id))).lastIndexOf(true);
  const steps = messages.slice(over + 1).flatMap((m) => (m.role === 'steps' ? m.steps.filter((s) => s.state === 'done') : []));
  const pending = steps.flatMap((s) => (/(?:^|_)create_variation_batch$/.test(s.name) ? (/"id"\s*:\s*"([^"]+)"/.exec(s.detail)?.[1] ?? []) : []));
  const versions = steps.flatMap(({ name, of }) =>
    SAVES.test(name) && of?.versionId && of.number !== undefined
      ? [{ id: of.versionId, number: of.number, message: '', variation: of.variation, from: of.from }]
      : [],
  );
  if (!pending.length && !versions.length) return messages;
  return [...messages, { role: 'results', variations: [], versions, pending, failed: 0 }, { role: 'stopped' }];
}

const isOldModelError = (m: Message) =>
  (m.role === 'error' && isModelError(m.text)) || (m.role === 'agent' && /^There.s an issue with the selected model \(/.test(m.text));

export const adKeyOf = (workspaceId: string, ad: { projectId: string; variation: string }) => workspaceId + '/' + ad.projectId + '/' + ad.variation;

// One conversation per composition. Keep the existing storage keys for original ads.
export const conversationKey = (workspace: string, ad: AdRef) => adKeyOf(workspace, { ...ad, variation: 'main' });

// Every chat with the agent, for every ad, kept here and not in the screen that started a turn: leaving an ad, opening another or
// switching tabs keeps a turn running. Only Stop, or closing After Effects, ends one.
export class Chats {
  private cache = new Map<string, Chat>();
  private drafts = new Map<string, Draft>();
  private gone = new Set<string>();
  private runs = new Map<
    string,
    {
      handle: RunHandle;
      ad: AdRef;
      request: TurnRequest;
      // All that was asked so far, for an agent that was not there from the start.
      asked: string;
      // The version it began with, before any follow-up.
      start?: string;
      before: number;
      partial: boolean;
      launching: boolean;
      // An agent has worked on it, perhaps before a follow-up stopped it, so there can be versions to look up.
      begun: boolean;
      ending: boolean;
      resumed: boolean;
      stopping: boolean;
      stopped: boolean;
      results?: TurnResults;
      doing: Doing;
      // The version of each render this request started.
      renders: Map<string, string>;
    }
  >();
  private carried = new Map<
    string,
    ReturnType<TurnResults['earlier']> & { before: number; partial: boolean; saved: boolean; asked: string; start?: string }
  >();
  // A queued message gets the ad's instructions as they are when it goes, not as they were when it was written.
  private queues = new Map<
    string,
    { item: Queued; ad: AdRef; before: () => Promise<TurnBase | undefined>; instructions: Instructions; held: boolean }[]
  >();
  private listeners = new Set<() => void>();
  private version = 0;
  private queuedCount = 0;
  private lookAgain: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly services: Services,
    private readonly ended: (
      ad: AdRef,
      made: Results,
      missed: (all: ListedVersion[], unread?: boolean) => MadeVersion[],
      add: (found: MadeVersion[]) => Results,
      workspaceId: string,
    ) => Promise<Results>,
    private readonly landed: (ad: AdRef, ids: string[], workspaceId: string) => void = () => undefined,
  ) {}

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  snapshot = () => this.version;

  private emit() {
    this.version += 1;
    this.listeners.forEach((fn) => fn());
  }

  list(adKey: string): ChatEntry[] {
    return this.services.store.get<ChatEntry[] | null>('chats.' + adKey, null) ?? [];
  }

  // A manual version can be the first message. Use the same id as the mounted chat,
  // respecting projects that still have several conversations from older releases.
  currentId(adKey: string): string {
    const entries = this.list(adKey);
    const last = this.services.store.get<string | null>('chat.last.' + adKey, null);
    return (
      this.drafts.get(adKey)?.waiting[0]?.chatId ??
      entries.find((e) => this.running(adKey + '/' + e.id))?.id ??
      entries.find((e) => e.id === last)?.id ??
      entries[0]?.id ??
      'default'
    );
  }

  // Keep local paths and unsubmitted text in memory only. An attachment may finish after the project gets its real id.
  draft(adKey: string): Draft {
    let draft = this.drafts.get(adKey);
    if (!draft) {
      draft = { key: adKey, text: '', files: [], waiting: [] };
      this.drafts.set(adKey, draft);
    }
    return draft;
  }

  editDraft(draft: Draft, patch: Partial<Draft>) {
    Object.assign(draft, patch);
    this.emit();
  }

  waitForUpload(adKey: string, chatId: string, message: Omit<Queued, 'id'>) {
    const draft = this.draft(adKey);
    const entry = { ...message, chatId, id: String(++this.queuedCount) };
    this.editDraft(draft, { waiting: [...draft.waiting, entry] });
  }

  // Keep these separate from a running agent's queue. Finishing a previous turn must never send them to the old version.
  finishUpload(
    source: string,
    temporary: boolean,
    destination?: { ad: AdRef; key: string; instructions: Instructions; before: () => Promise<TurnBase | undefined> },
  ) {
    const draft = this.drafts.get(source);
    if (temporary) {
      this.drafts.delete(source);
      for (const key of this.cache.keys()) if (key.startsWith(source + '/')) this.cache.delete(key);
    }
    if (!draft) return;
    const waiting = draft.waiting;
    draft.waiting = [];
    if (!destination) {
      if (!temporary) giveBack(draft, waiting);
      return;
    }
    const { ad, key: adKey, instructions, before } = destination;
    this.drafts.set(adKey, draft);
    if (!waiting.length) return;
    const key = adKey + '/' + waiting[0].chatId;
    this.services.store.set('chat.last.' + adKey, waiting[0].chatId);
    for (const { shown, request, files } of waiting) this.enqueue(key, ad, { shown, request, files }, before, instructions, true);
    this.sendNext(key);
  }

  get(key: string): Chat {
    const known = this.cache.get(key);
    if (known) return known;
    const saved = this.services.store.get<Chat | null>('chat.' + key, null);
    const messages = cutSteps((saved?.messages ?? []).filter((m) => !isOldModelError(m)));
    const chat = saved ? { ...saved, messages: saved.running ? withResults(messages) : messages } : EMPTY;
    this.cache.set(key, chat);
    return chat;
  }

  private isGone(key: string): boolean {
    return [...this.gone].some((p) => key.startsWith(p));
  }

  private set(key: string, chat: Chat) {
    if (this.isGone(key)) return;
    this.cache.set(key, chat);
    this.services.store.set('chat.' + key, chat);
    this.emit();
  }

  running(key: string): boolean {
    return this.runs.has(key);
  }

  // Ads with a turn running, by their key.
  working(): Map<string, AdRef> {
    const ads = new Map<string, AdRef>();
    for (const [key, run] of this.runs) ads.set(key.slice(0, key.lastIndexOf('/')), run.ad);
    return ads;
  }

  agent(key: string): AgentId | undefined {
    return this.runs.get(key)?.request.agent;
  }

  target(key: string): AdRef | undefined {
    return this.runs.get(key)?.ad;
  }

  private messagesOf(adKey: string): Message[] {
    return this.list(adKey).flatMap((e) => this.get(adKey + '/' + e.id).messages);
  }

  private runsOf(adKey: string) {
    return [...this.runs].filter(([key]) => key.startsWith(adKey + '/')).map(([, run]) => run);
  }

  private groups(adKey: string): Results[] {
    return this.runsOf(adKey).flatMap((run) => (run.results ? [run.results.group()] : []));
  }

  private numbersOf(adKey: string): VersionNumbers | null {
    return this.services.records.get<VersionNumbers | null>('numbers.' + adKey, null);
  }

  // Each draft with the version it was made from.
  private draftsOf(adKey: string): Record<string, string> {
    return this.services.records.get<Record<string, string>>('drafts.' + adKey, {});
  }

  // The drafts no request kept as a result.
  private openDrafts(adKey: string): Set<string> {
    const given = this.numbersOf(adKey)?.given ?? {};
    const kept = new Set(this.recorded(adKey));
    return new Set(Object.keys(this.draftsOf(adKey)).filter((id) => !given[id] && !kept.has(id)));
  }

  // The variation a version was kept in as a result, or '' for a draft.
  keptIn(adKey: string): (id: string) => string | undefined {
    const drafts = this.draftsOf(adKey);
    const kept = new Map<string, string>();
    for (const m of [...this.messagesOf(adKey), ...this.groups(adKey)]) {
      if (m.role === 'version') kept.set(m.version.id, m.version.variation ?? 'main');
      if (m.role !== 'results') continue;
      m.variations.forEach((v) => kept.set(v.headVersionId, v.name));
      m.versions.forEach((v) => kept.set(v.id, v.variation ?? 'main'));
    }
    return (id) => kept.get(id) ?? (id in drafts ? '' : undefined);
  }

  // Versions a later save of the same request replaced, each with that save.
  private corrected(adKey: string, find: FindVersion): Map<string, string> {
    return new Map([...replaced(this.numbersOf(adKey), find), ...draftsIn([...this.messagesOf(adKey), ...this.groups(adKey)], find)]);
  }

  // The numbers start once every version is known; the saves of a request under way are not old ones, and one that began on part of
  // the list cannot tell. A version missing from the list may be older than those in it, so until all are read only the panel's own
  // results get one, and none while the list is still being read.
  numbers(adKey: string, all: ListedVersion[], find: FindVersion, loaded: Loaded): VersionNumbers | null {
    const kept = this.numbersOf(adKey);
    let known = kept;
    this.draftsOf(adKey);
    if (['numbers.', 'drafts.'].some((kind) => this.services.records.locked?.(kind + adKey))) {
      this.lookAgain ??= setTimeout(() => {
        this.lookAgain = undefined;
        this.emit();
      }, 1000);
      return known;
    }
    const own = [...this.messagesOf(adKey), ...this.groups(adKey)];
    const saved = own.flatMap((m) => (m.role === 'version' ? [m.version] : m.role === 'results' ? m.versions : []));
    // A deleted version is in no list, but a chat may still name its number.
    const highest = Math.max(all[0]?.number ?? 0, ...saved.map((v) => v.number ?? 0));
    const base = Math.min(highest, ...this.runsOf(adKey).map((run) => (isFinite(run.before) && !run.partial ? run.before : -1)));
    if (loaded === 'part' || this.isGone(adKey + '/')) return known;
    const hidden = new Set(this.hidden(adKey, all, find));
    if (!known && loaded === 'all' && base >= 0) known = { base, given: {} };
    if (!known) return null;
    const old = known.base;
    // One that could not be read may be older than the rest.
    if (loaded === 'failed' && saved.some((v) => v.number > old && !find(v.id))) return known;
    const mine = new Set(this.posted(own));
    const next = giveNumbers(known, loaded === 'all' ? all : all.filter((v) => mine.has(v.id)), hidden, this.corrected(adKey, find));
    if (next !== kept) this.services.records.set('numbers.' + adKey, next);
    return next;
  }

  progress(key: string, find: FindVersion): Progress | null {
    return this.runs.get(key)?.results?.progress(find) ?? null;
  }

  doing(key: string): Doing {
    return this.runs.get(key)?.doing ?? 'working';
  }

  hidden(adKey: string, all: Pick<ListedVersion, 'id' | 'number' | 'parentVersionId' | 'variation'>[], find: FindVersion): string[] {
    const hidden = [...this.corrected(adKey, find).keys()];
    // A draft is listed once a request kept it as a result, and a version made for a render when a variation ends with it. Once
    // numbered it stays, whatever is made from it.
    const variationOf = new Map(all.map((v) => [v.id, v.variation]));
    const given = this.numbersOf(adKey)?.given ?? {};
    const results = new Set(this.posted([...this.messagesOf(adKey), ...this.groups(adKey)]));
    const unnumbered = new Set(all.flatMap((v) => (v.number === null && !given[v.id] && !results.has(v.id) ? [v.id] : [])));
    hidden.push(...[...this.openDrafts(adKey)].filter((id) => !results.has(id)));
    for (const { parentVersionId: id, variation } of all) if (id && unnumbered.has(id) && variationOf.get(id) === variation) hidden.push(id);
    const since = Math.min(...this.runsOf(adKey).map((run) => run.before));
    if (isFinite(since)) hidden.push(...all.filter((v) => unnumbered.has(v.id) || (v.number > since && !results.has(v.id))).map((v) => v.id));
    return hidden;
  }

  private posted(messages: Message[]): string[] {
    return messages.flatMap((m) =>
      m.role === 'version'
        ? [m.version.id]
        : m.role === 'results'
          ? [...m.versions.map((v) => v.id), ...m.variations.map((v) => v.headVersionId)]
          : [],
    );
  }

  // Answers with the versions that became results of a request under way, whose own answers were lost.
  recover(adKey: string, all: ListedVersion[]): string[] {
    const known = new Set(this.recorded(adKey));
    const rest = all.filter((v) => !known.has(v.id));
    return this.runsOf(adKey).flatMap((run) => run.results?.recover(rest) ?? []);
  }

  // Every version a chat of this composition already shows as a result.
  recorded(adKey: string): string[] {
    return this.posted(this.messagesOf(adKey));
  }

  origins(adKey: string): [string, string][] {
    return [...Object.entries(this.draftsOf(adKey)), ...originsIn([...this.messagesOf(adKey), ...this.groups(adKey)])];
  }

  cutOff(key: string): boolean {
    return !!this.get(key).running && !this.runs.has(key);
  }

  // Messages that wait for the running request to end.
  held(key: string): Queued[] {
    return (this.queues.get(key) ?? []).map((q) => q.item);
  }

  // The agent never got them, so they go back to the composer.
  private takeBack(key: string) {
    giveBack(this.draft(key.slice(0, key.lastIndexOf('/'))), this.held(key));
    this.queues.delete(key);
  }

  stop(key: string) {
    this.takeBack(key);
    const run = this.runs.get(key);
    if (run) {
      if (!run.handle.answered?.()) run.stopped = true;
      run.handle.cancel();
    }
    this.emit();
  }

  private enqueue(
    key: string,
    ad: AdRef,
    message: Omit<Queued, 'id'>,
    before: () => Promise<TurnBase | undefined>,
    instructions: Instructions,
    held = false,
  ) {
    const item = { ...message, id: String(++this.queuedCount) };
    const queue = this.queues.get(key) ?? [];
    const at = held ? queue.length : queue.filter((q) => !q.held).length;
    this.queues.set(key, [...queue.slice(0, at), { item, ad, before, instructions, held }, ...queue.slice(at)]);
    this.emit();
  }

  startOf(key: string): string | undefined {
    return this.runs.get(key)?.start;
  }

  // The agent is gone, and what it made is looked up.
  ending(key: string): boolean {
    return !!this.runs.get(key)?.ending;
  }

  // The agent has given its answer or was stopped, and is only closing: a message now is a new request.
  closing(key: string): boolean {
    const run = this.runs.get(key);
    return !!run && (run.ending || run.stopped || (!run.stopping && !!run.handle.answered?.()));
  }

  // A follow-up edits the active request. While preparing the working copy we can still
  // amend the first prompt directly. After launch, Claude accepts live input. Codex
  // resumes only after cancellation and reconciliation of any completed save.
  correct(key: string, ad: AdRef, message: Omit<Queued, 'id'>, before: () => Promise<TurnBase | undefined>, instructions: Instructions) {
    const run = this.runs.get(key);
    if (!run) return;
    const here = run.ad.variation === ad.variation;
    const same = here && run.request.agent === message.request.agent && run.request.model === message.request.model;
    const over = this.closing(key);
    const more = UPDATED + message.request.prompt;
    const queue = (this.queues.get(key) ?? []).filter((q) => !q.held);
    const last = queue[queue.length - 1];
    const joins = (run.stopping || over) && last?.ad.variation === ad.variation && last.item.request.model === message.request.model;
    if (same && !over && !run.stopping && (!run.launching || run.handle.steer?.(CONTINUES + '\n\n' + message.request.prompt))) {
      run.asked += more;
      if (!run.launching) run.request.prompt += more;
      this.set(key, { ...this.get(key), messages: [...this.get(key).messages, { role: 'user', ...message.shown }] });
      return;
    }
    if (joins) {
      last.before = before;
      last.item.request.prompt += more;
      last.item.shown = { text: last.item.shown.text + '\n' + message.shown.text, files: [...last.item.shown.files, ...message.shown.files] };
      last.item.files = [...(last.item.files ?? []), ...(message.files ?? [])];
      return;
    }
    this.enqueue(key, ad, message, before, instructions);
    if (!run.stopping) {
      run.stopping = !over;
      run.handle.cancel();
    }
  }

  stopAd(projectId: string) {
    for (const [key, run] of this.runs)
      if (run.ad.projectId === projectId) {
        this.queues.delete(key);
        run.handle.cancel();
      }
    for (const [key, queue] of this.queues) if (queue.some((q) => q.ad.projectId === projectId)) this.queues.delete(key);
  }

  // A deleted project's chats go with it, in every variation; a turn it stopped writes nothing after.
  forget(prefix: string) {
    this.gone.add(prefix);
    for (const key of this.drafts.keys()) if (key.startsWith(prefix)) this.drafts.delete(key);
    for (const key of [...this.cache.keys()]) if (key.startsWith(prefix)) this.cache.delete(key);
    for (const kind of ['chat.', 'chats.', 'chat.last.']) this.services.store.removeAll(kind + prefix);
    for (const kind of ['numbers.', 'drafts.']) this.services.records.removeAll(kind + prefix);
  }

  async send(
    key: string,
    ad: AdRef,
    request: TurnRequest,
    before: () => Promise<TurnBase | undefined>,
    shown: Shown = { text: request.prompt, files: [] },
    instructions?: Instructions,
  ) {
    if (this.runs.has(key) || this.isGone(key)) return;
    const adKey = key.slice(0, key.lastIndexOf('/'));
    const workspaceId = key.slice(0, key.indexOf('/'));
    const title = shown.text.split('\n')[0].slice(0, 80);
    const entries = this.list(adKey);
    const id = key.slice(adKey.length + 1);
    this.services.store.set(
      'chats.' + adKey,
      entries.some((e) => e.id === id)
        ? entries.map((e) => (e.id === id ? { ...e, title: e.title || title, at: Date.now() } : e))
        : [{ id, title, at: Date.now() }, ...entries],
    );
    const update = (fn: (c: Chat) => Chat) => this.set(key, fn(this.get(key)));
    const turn: TurnInfo = { agent: request.agent, model: request.model, variation: ad.variation, at: Date.now() };
    update((c) => ({ ...c, running: true, startedAt: turn.at, messages: [...c.messages, { role: 'user', ...shown, turn }] }));
    const pending: AbortController = new AbortController();
    const earlier = this.carried.get(key);
    this.carried.delete(key);
    const active = {
      handle: { done: Promise.resolve(), cancel: () => pending.abort() } as RunHandle,
      ad,
      request,
      asked: earlier?.asked ?? request.prompt,
      start: earlier?.start,
      before: earlier?.before ?? Infinity,
      partial: !!earlier?.partial,
      launching: false,
      begun: !!earlier,
      ending: false,
      resumed: false,
      stopping: false,
      stopped: false,
      results: earlier && new TurnResults(ad, earlier.before, earlier),
      doing: 'working' as Doing,
      renders: new Map<string, string>(),
    };
    this.runs.set(key, active);
    this.emit();
    let unloaded = false;
    const base = await before().catch(() => {
      unloaded = true;
      return undefined;
    });
    if (base?.version) {
      const owner = (base.version as { variation?: unknown }).variation;
      if (typeof owner === 'string') active.ad = ad = { ...ad, variation: owner };
      turn.variation = ad.variation;
      active.start ??= base.selected ?? base.version.id;
      request.base = {
        projectId: ad.projectId,
        id: base.version.id,
        latest: base.latest,
        head: base.head,
        variation: ad.variation,
        variations: base.variations,
      };
    }
    request.target = { projectId: ad.projectId, variation: ad.variation };
    const start = earlier?.before ?? base?.newest ?? 0;
    if (earlier || !unloaded) active.before = start;
    if (!earlier) active.partial = !!base?.partial;
    turn.before = start;
    const results = (active.results ??= new TurnResults(ad, start));
    const told = new Set(this.posted([results.group()]));
    const current = this.services.connection.current;
    if (current.status !== 'signedIn' || current.identity.workspaceId !== workspaceId) {
      this.takeBack(key);
      update((c) => ({
        ...c,
        messages: [...c.messages, { role: 'error', text: 'The workspace changed. Return to the original workspace to send this message.' }],
      }));
      return this.finish(key, ad, results);
    }
    if (unloaded) {
      update((c) => ({
        ...c,
        messages: [...c.messages, { role: 'error', text: "The versions couldn't load, so the agent didn't start." }],
      }));
      return this.finish(key, ad, results);
    }
    if (pending.signal.aborted) return this.settle(key, ad, results, start, active.stopping, before);
    let expired = false;
    let failed = false;
    let resumed = false;
    const onEvent = (e: AgentEvent) => {
      if (e.kind === 'workingCopy') {
        turn.workingCopy = e.source + ' · ' + e.ms + ' ms';
        return;
      }
      if (e.kind === 'model') {
        turn.actual = e.id;
        if (e.id !== request.model && !failed) {
          active.handle.cancel();
          onEvent({ kind: 'error', message: 'The agent switched to ' + e.id + ' instead of ' + request.model + '. Choose a model and try again.' });
        }
        return;
      }
      if (e.kind === 'session') {
        active.resumed = resumed = true;
        update((c) => ({ ...c, sessions: { ...c.sessions, [request.agent]: e.id } }));
      }
      const doing = e.kind === 'doing' ? e.what : e.kind === 'toolDone' ? 'thinking' : 'working';
      if (active.doing !== doing) {
        active.doing = doing;
        this.emit();
      }
      if (e.kind === 'text') update((c) => ({ ...c, messages: [...c.messages, { role: 'agent', text: e.text }] }));
      if (e.kind === 'error') {
        if (failed) return;
        failed = true;
        update((c) => ({ ...c, messages: [...c.messages, { role: 'error', text: e.message }] }));
      }
      if (e.kind === 'tool') {
        results.start(e.id, e.name, e.input);
        const stills = /(?:^|_)render$/.test(e.name) && e.input.format === 'frames';
        const of = this.stepVersion(key, e.name, e.input);
        const about = stepAbout(e.input);
        const step: Step = {
          id: e.id,
          name: stills ? e.name + '_frames' : e.name,
          state: 'running',
          detail: '',
          ...(of ? { of } : {}),
          ...(about ? { about } : {}),
        };
        update((c) => {
          const last = c.messages[c.messages.length - 1];
          return last?.role === 'steps'
            ? { ...c, messages: [...c.messages.slice(0, -1), { role: 'steps', steps: [...last.steps, step] }] }
            : { ...c, messages: [...c.messages, { role: 'steps', steps: [step] }] };
        });
      }
      if (e.kind === 'toolDone') {
        if (!e.ok && !expired && /\b401\b\W*unauthori[sz]ed|invalid_token|rejected the Authorization|needs authentication/i.test(e.text)) {
          expired = true;
          update((c) => ({
            ...c,
            messages: [
              ...c.messages,
              { role: 'error', text: 'Blitframe signed the panel out, so the agent could not save. Sign in again, then send again.' },
            ],
          }));
        }
        if (e.ok) {
          for (const [id, versionId] of rendersIn(e.text)) active.renders.set(id, versionId);
          const known = this.draftsOf(adKey);
          const open = this.openDrafts(adKey);
          results.done(e.id, e.text, (id) => open.has(id));
          const drafts = [...results.starts].filter(([id]) => !(id in known));
          if (drafts.length && !this.isGone(key)) this.services.records.set('drafts.' + adKey, { ...known, ...Object.fromEntries(drafts) });
          const fresh = this.posted([results.group()]).filter((id) => !told.has(id));
          fresh.forEach((id) => told.add(id));
          if (fresh.length) this.landed(ad, fresh, workspaceId);
        } else results.failed(e.id, e.text);
        // Codex numbers its items afresh in every turn, so only this turn's newest step with the id is the one that finished.
        update((c) => {
          let at = c.messages.length - 1;
          while (
            at >= 0 &&
            !(c.messages[at].role === 'steps' && (c.messages[at] as Extract<Message, { role: 'steps' }>).steps.some((s) => s.id === e.id))
          )
            at--;
          if (at < 0) return c;
          const m = c.messages[at] as Extract<Message, { role: 'steps' }>;
          const saved = e.ok ? /"id"\s*:\s*"([^"]+)"/.exec(e.text)?.[1] : undefined;
          const made = results.group().versions.find((v) => v.id === saved);
          // A render from a batch is known by its version only once it is read.
          const rendered = e.ok ? /"versionId"\s*:\s*"([^"]+)"/.exec(e.text)?.[1] : undefined;
          const steps = m.steps.map((s) =>
            s.id === e.id
              ? {
                  ...s,
                  state: e.ok ? ('done' as const) : ('failed' as const),
                  detail: e.text.slice(0, MAX_DETAIL),
                  ...(saved && s.of && SAVES.test(s.name)
                    ? { of: { ...s.of, versionId: saved, ...(made && { number: made.number, from: made.from }) } }
                    : {}),
                  ...(rendered && !s.of && READS_RENDER.test(s.name) ? { of: this.stepVersion(key, s.name, { versionId: rendered }) } : {}),
                }
              : s,
          );
          return { ...c, messages: c.messages.map((x, i) => (i === at ? { role: 'steps', steps } : x)) };
        });
      }
    };
    const drafts = (earlier ? earlier.drafted.filter(([, id]) => id) : this.unfinished(key)).map(
      ([variation, id]) => id + ' in variation ' + variation,
    );
    if (instructions)
      request.instructions = [
        instructions(ad, base),
        ...(earlier?.saved ? [CONTINUES] : []),
        ...(drafts.length
          ? [
              (earlier ? 'Drafts of this request so far: ' : 'Drafts that earlier requests left unfinished, which the working file does not hold: ') +
                drafts.join(', ') +
                '.',
            ]
          : []),
      ].join('\n');
    // A correction can arrive while the version is loading.
    active.launching = active.begun = true;
    const handle = this.services.runAgent(request, onEvent);
    active.handle = handle;
    this.emit();
    await handle.done.catch(() => undefined);
    turn.ms = Date.now() - turn.at;
    // A conversation the agent can no longer resume (another folder, or cleaned up) would fail every turn after; the next starts anew.
    if (failed && request.session && !resumed) {
      const c = this.get(key);
      const sessions = { ...c.sessions };
      delete sessions[request.agent];
      this.set(key, { ...c, sessions });
    }
    await this.settle(key, ad, results, start, active.stopping, before);
  }

  // A render is asked for by version and read back by its own id, so each is traced to the step that made what it names.
  private stepVersion(key: string, name: string, input: Record<string, unknown>): StepVersion | undefined {
    const steps = this.get(key).messages.flatMap((m) => (m.role === 'steps' ? m.steps : []));
    if (SAVES.test(name))
      return { variation: (text(input.variation) ?? 'main').toLowerCase(), ...(input.moveHead === false ? { draft: true as const } : {}) };
    const renderId = text(input.renderId);
    const versionId = renderId ? this.runs.get(key)?.renders.get(renderId) : text(input.versionId);
    if (versionId) return steps.find((s) => s.of?.versionId === versionId)?.of ?? { versionId };
    return RENDERS.test(name) && !renderId ? { variation: (text(input.variation) ?? 'main').toLowerCase() } : undefined;
  }

  // The last draft of each variation that no finished save followed, unless its request ended as it should.
  private unfinished(key: string): [string, string][] {
    const drafts = new Map<string, string>();
    let made = false;
    let broken = false;
    for (const m of this.get(key).messages) {
      if (m.role === 'user' && m.turn) {
        if (made && !broken) drafts.clear();
        made = broken = false;
      }
      if (m.role === 'error' || m.role === 'stopped') broken = true;
      if (m.role === 'results' || m.role === 'version') made = true;
      if (m.role === 'version') drafts.delete(m.version.variation ?? 'main');
      if (m.role === 'steps')
        for (const { name, of } of m.steps)
          if (SAVES.test(name) && of?.variation && of.versionId) {
            if (of.draft) drafts.set(of.variation, of.versionId);
            else drafts.delete(of.variation);
          }
    }
    const open = this.openDrafts(key.slice(0, key.lastIndexOf('/')));
    const used = new Set(originsIn(this.get(key).messages).map(([, from]) => from));
    return [...drafts].filter(([, id]) => open.has(id) && !used.has(id));
  }

  private async settle(key: string, ad: AdRef, results: TurnResults, before: number, stopping: boolean, base: () => Promise<TurnBase | undefined>) {
    this.set(key, { ...this.get(key), messages: cutSteps(this.get(key).messages) });
    const next = this.queues.get(key)?.[0];
    const run = this.runs.get(key);
    if (!stopping || !run || run.stopped || next?.ad.variation !== ad.variation) return this.finish(key, ad, results);
    const earlier = results.earlier();
    const saved = !!(earlier.versions.length || earlier.unread.length || earlier.batches.length);
    const mine = earlier.versions.filter((v) => v.variation === ad.variation);
    const known = run.request.base;
    const unread = earlier.unread.some((l) => l.variation === ad.variation);
    // Only a save to this variation moves the work on from an older version that was chosen for the request.
    if (!mine.length && !known?.latest) {
      const newest = unread ? next.before : undefined;
      next.before = async () => {
        const now = await newest?.();
        return now?.version && now.version.number > before ? now : base();
      };
    }
    const draft = results.drafted.get(ad.variation);
    // Once another variation has it, it is no longer what this one was going to be.
    const taken = earlier.versions.some((v) => v.id === draft || v.from === draft) || earlier.started.some(([, id]) => id === draft);
    if (draft && !taken) {
      const from = next.before;
      const head = mine[mine.length - 1]?.id ?? (known?.latest ? known.id : known?.head);
      next.before = async () => {
        const start = await from();
        if (start?.version && start.version.id !== head && start.version.number > before) return start;
        return { newest: before, origin: start?.version?.id, ...start, version: { ...start?.version, id: draft } as Version, latest: false, head };
      };
    }
    const { request } = next.item;
    const asked = run.asked + UPDATED + request.prompt;
    // An agent that was not there from the start has to hear all of it.
    if (!run.resumed || run.request.agent !== request.agent) request.prompt = asked;
    this.carried.set(key, { ...earlier, before, partial: run.partial, saved, asked, start: run.start });
    this.runs.delete(key);
    this.set(key, { ...this.get(key), running: false });
    this.sendNext(key);
  }

  private async finish(key: string, ad: AdRef, results: TurnResults) {
    const run = this.runs.get(key);
    const stopped = run?.stopped;
    const made = results.group();
    if (run) run.ending = true;
    this.emit();
    const cut = stopped || this.get(key).messages.some((m, i, all) => m.role === 'error' && i === all.length - 1);
    const look = () =>
      this.ended(
        ad,
        made,
        (all, unread) =>
          results.missed(all, this.openDrafts(key.slice(0, key.lastIndexOf('/'))), { cut, unread, failed: failedIn(this.get(key).messages) }),
        (found) => results.add(found),
        key.slice(0, key.indexOf('/')),
      ).catch(() => results.group());
    const group = run?.begun ? await look() : made;
    const messages = this.get(key).messages.slice();
    // An error stays last, where it offers to try again.
    const error = messages[messages.length - 1]?.role === 'error' ? messages.splice(-1) : [];
    if (group.variations.length || group.pending.length || group.failed || group.versions.length > 1) messages.push(group);
    else if (group.versions.length) messages.push({ role: 'version', version: group.versions[0] });
    if (error.length) messages.push(...error);
    else if (stopped) messages.push({ role: 'stopped' });
    this.runs.delete(key);
    this.set(key, { ...this.get(key), messages, running: false });
    this.sendNext(key);
  }

  // Answers with the versions that became results.
  batchFinished(key: string, id: string, batch: VariationBatch): string[] {
    const chat = this.get(key);
    const at = chat.messages.findIndex((m) => m.role === 'results' && m.pending.includes(id));
    const group = chat.messages[at];
    if (group?.role !== 'results') return [];
    const cut = ['error', 'stopped'].includes(chat.messages[at + 1]?.role);
    const fromDraft = !cut && this.openDrafts(key.slice(0, key.lastIndexOf('/'))).has(batch.sourceVersionId);
    const failed = failedIn(chat.messages);
    const keeps = (variation: string) => fromDraft && !failed.has(variation);
    this.set(key, { ...chat, messages: chat.messages.map((m) => (m === group ? mergeBatch(group, batch, keeps) : m)) });
    return madeBy(batch, group, keeps).map((row) => row.headVersionId);
  }

  // Manual uploads and restores belong to the same conversation as chat edits.
  recordVersion(adKey: string, ad: AdRef, version: MadeVersion) {
    const id = this.currentId(adKey);
    const key = adKey + '/' + id;
    if (this.isGone(key)) return;
    if (!this.list(adKey).length) this.services.store.set('chats.' + adKey, [{ id, title: ad.name, at: Date.now() }]);
    const chat = this.get(key);
    this.set(key, {
      ...chat,
      messages: [
        ...chat.messages,
        {
          role: 'version',
          version: {
            id: version.id,
            number: version.number,
            message: version.message,
            variation: ad.variation,
            ...(version.from ? { from: version.from } : {}),
          },
        },
      ],
    });
  }

  private sendNext(key: string) {
    if (this.isGone(key) || this.runs.has(key)) return;
    const next = this.queues.get(key)?.shift();
    if (!next) return;
    const request = { ...next.item.request, session: this.get(key).sessions[next.item.request.agent] ?? null };
    void this.send(key, next.ad, request, next.before, next.item.shown, next.instructions);
  }
}

export function useChats(chats: Chats): number {
  return useSyncExternalStore(chats.subscribe, chats.snapshot);
}
