import { TurnResults, draftsIn, mergeBatch, originsIn, split, type FindVersion, type Results } from './turnResults';
import type { VariationBatch, Version } from '../../core/blitframe/types';
import { useSyncExternalStore } from 'react';
import type { AgentId } from '../../core/agent/detect';
import { isModelError, type AgentEvent, type RunHandle } from '../../core/agent/run';
import type { Services } from '../services';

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
  version: Version;
  latest: boolean;
  newest: number;
  variations?: string[];
}

export interface Step {
  id: string;
  name: string;
  state: 'running' | 'done' | 'failed';
  detail: string;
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
  waiting: (Queued & { chatId: string; files: Attached[] })[];
}

// Messages held during upload or while a previous process is shutting down.
export interface Queued {
  id: string;
  shown: Shown;
  request: TurnRequest;
}

export interface ChatEntry {
  id: string;
  title: string;
  at: number;
}

export type TurnRequest = Parameters<Services['runAgent']>[0];

const EMPTY: Chat = { messages: [], sessions: {} };
// Chats are kept in the panel's storage, which also holds the links between compositions and ads; a tool's full answer is not kept.
const MAX_DETAIL = 2000;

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
      before: number;
      launching: boolean;
      resumed: boolean;
      stopping: boolean;
      stopped: boolean;
      results?: TurnResults;
    }
  >();
  private carried = new Map<string, ReturnType<TurnResults['earlier']> & { before: number }>();
  // A queued message gets the ad's instructions as they are when it goes, not as they were when it was written.
  private queues = new Map<string, { item: Queued; ad: AdRef; before: () => Promise<TurnBase | undefined>; instructions: () => string }[]>();
  private listeners = new Set<() => void>();
  private version = 0;
  private queuedCount = 0;

  constructor(
    private readonly services: Services,
    private readonly ended: (ad: AdRef, made: Results, unsure: string[], before: number) => Promise<Results>,
    private readonly landed: (ad: AdRef, ids: string[]) => void = () => undefined,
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

  waitForUpload(adKey: string, chatId: string, message: Omit<Queued, 'id'>, files: Attached[]) {
    const draft = this.draft(adKey);
    const entry = { ...message, chatId, files, id: String(++this.queuedCount) };
    this.editDraft(draft, { waiting: [...draft.waiting, entry] });
  }

  // Keep these separate from a running agent's queue. Finishing a previous turn must never send them to the old version.
  finishUpload(
    source: string,
    temporary: boolean,
    destination?: { ad: AdRef; key: string; instructions: () => string; before: () => Promise<TurnBase | undefined> },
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
      if (!temporary && waiting.length) {
        draft.text = [...waiting.map((w) => w.shown.text), draft.text].filter(Boolean).join('\n\n');
        draft.files = [...waiting.flatMap((w) => w.files), ...draft.files];
      }
      return;
    }
    const { ad, key: adKey, instructions, before } = destination;
    this.drafts.set(adKey, draft);
    if (!waiting.length) return;
    const key = adKey + '/' + waiting[0].chatId;
    this.services.store.set('chat.last.' + adKey, waiting[0].chatId);
    for (const { shown, request } of waiting) this.enqueue(key, ad, { shown, request }, before, instructions);
    this.sendNext(key);
  }

  get(key: string): Chat {
    const known = this.cache.get(key);
    if (known) return known;
    const saved = this.services.store.get<Chat | null>('chat.' + key, null);
    const chat = saved ? { ...saved, messages: saved.messages.filter((m) => !isOldModelError(m)) } : EMPTY;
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

  target(key: string): AdRef | undefined {
    return this.runs.get(key)?.ad;
  }

  hidden(adKey: string, all: { id: string; number: number }[], find: FindVersion): string[] {
    const messages = this.list(adKey).flatMap((e) => this.get(adKey + '/' + e.id).messages);
    const hidden = draftsIn(messages, find);
    const running = [...this.runs].filter(([key]) => key.startsWith(adKey + '/')).map(([, run]) => run);
    const since = Math.min(...running.map((run) => run.before));
    if (isFinite(since)) {
      const saved = running.flatMap((run) => (run.results ? split(run.results.group(), find).finals.map((v) => v.id) : []));
      const sent = new Set([...this.posted(messages), ...saved]);
      hidden.push(...all.filter((v) => v.number > since && !sent.has(v.id)).map((v) => v.id));
    }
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

  // Every version a chat of this composition already shows as a result.
  recorded(adKey: string): string[] {
    return this.posted(this.list(adKey).flatMap((e) => this.get(adKey + '/' + e.id).messages));
  }

  origins(adKey: string): [string, string][] {
    return originsIn(this.list(adKey).flatMap((e) => this.get(adKey + '/' + e.id).messages));
  }

  cutOff(key: string): boolean {
    return !!this.get(key).running && !this.runs.has(key);
  }

  stop(key: string) {
    this.queues.delete(key);
    const run = this.runs.get(key);
    if (run) {
      if (!run.handle.answered?.()) run.stopped = true;
      run.handle.cancel();
    }
    this.emit();
  }

  private enqueue(key: string, ad: AdRef, message: Omit<Queued, 'id'>, before: () => Promise<TurnBase | undefined>, instructions: () => string) {
    const item = { ...message, id: String(++this.queuedCount) };
    this.queues.set(key, [...(this.queues.get(key) ?? []), { item, ad, before, instructions }]);
    this.emit();
  }

  // A follow-up edits the active request. While preparing the working copy we can still
  // amend the first prompt directly. After launch, Claude accepts live input. Codex
  // resumes only after cancellation and reconciliation of any completed save.
  correct(key: string, ad: AdRef, message: Omit<Queued, 'id'>, before: () => Promise<TurnBase | undefined>, instructions: () => string) {
    const run = this.runs.get(key);
    if (!run) return;
    const same = run.ad.variation === ad.variation && run.request.agent === message.request.agent && run.request.model === message.request.model;
    if (same && !run.stopping && (!run.launching || run.handle.steer?.(message.request.prompt))) {
      if (!run.launching) run.request.prompt += '\n\nUpdated instructions: ' + message.request.prompt;
      this.set(key, { ...this.get(key), messages: [...this.get(key).messages, { role: 'user', ...message.shown }] });
      return;
    }
    const queue = this.queues.get(key);
    const last = queue?.[queue.length - 1];
    if (run.stopping && last && last.ad.variation === ad.variation && last.item.request.model === message.request.model) {
      last.item.request.prompt += '\n\nUpdated instructions: ' + message.request.prompt;
      last.item.shown = { text: last.item.shown.text + '\n' + message.shown.text, files: [...last.item.shown.files, ...message.shown.files] };
      return;
    }
    if (same && !run.resumed) message.request.prompt = run.request.prompt + '\n\nUpdated instructions: ' + message.request.prompt;
    this.enqueue(key, ad, message, before, instructions);
    if (!run.stopping) {
      run.stopping = true;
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
  }

  async send(
    key: string,
    ad: AdRef,
    request: TurnRequest,
    before: () => Promise<TurnBase | undefined>,
    shown: Shown = { text: request.prompt, files: [] },
  ) {
    if (this.runs.has(key) || this.isGone(key)) return;
    const adKey = key.slice(0, key.lastIndexOf('/'));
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
      before: earlier?.before ?? Infinity,
      launching: false,
      resumed: false,
      stopping: false,
      stopped: false,
      results: undefined as TurnResults | undefined,
    };
    this.runs.set(key, active);
    this.emit();
    request.target = { projectId: ad.projectId, variation: ad.variation };
    let unloaded = false;
    const base = await before().catch(() => {
      unloaded = true;
      return undefined;
    });
    if (base) {
      const owner = (base.version as { variation?: unknown }).variation;
      request.base = {
        projectId: ad.projectId,
        id: base.version.id,
        latest: base.latest,
        variation: typeof owner === 'string' ? owner : ad.variation,
        variations: base.variations,
      };
    }
    const start = earlier?.before ?? base?.newest ?? 0;
    if (earlier || !unloaded) active.before = start;
    turn.before = start;
    const results = new TurnResults(ad, start, earlier);
    active.results = results;
    const told = new Set(this.posted([results.group()]));
    const current = this.services.connection.current;
    if (current.status !== 'signedIn' || !adKey.startsWith(current.identity.workspaceId + '/')) {
      this.queues.delete(key);
      update((c) => ({
        ...c,
        messages: [...c.messages, { role: 'error', text: 'The workspace changed. Return to the original workspace to send this message.' }],
      }));
      return this.finish(key, ad, results, start);
    }
    if (unloaded) {
      update((c) => ({
        ...c,
        messages: [...c.messages, { role: 'error', text: "The versions couldn't load, so the agent didn't start." }],
      }));
      return this.finish(key, ad, results, start);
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
      if (e.kind === 'text') update((c) => ({ ...c, messages: [...c.messages, { role: 'agent', text: e.text }] }));
      if (e.kind === 'error') {
        if (failed) return;
        failed = true;
        update((c) => ({ ...c, messages: [...c.messages, { role: 'error', text: e.message }] }));
      }
      if (e.kind === 'tool') {
        results.start(e.id, e.name, e.input);
        const stills = /(?:^|_)render$/.test(e.name) && e.input.format === 'frames';
        const step: Step = { id: e.id, name: stills ? e.name + '_frames' : e.name, state: 'running', detail: '' };
        update((c) => {
          const last = c.messages[c.messages.length - 1];
          return last?.role === 'steps'
            ? { ...c, messages: [...c.messages.slice(0, -1), { role: 'steps', steps: [...last.steps, step] }] }
            : { ...c, messages: [...c.messages, { role: 'steps', steps: [step] }] };
        });
      }
      if (e.kind === 'toolDone') {
        if (!e.ok && !expired && /\b401\b\W*unauthori[sz]ed|invalid_token|rejected the Authorization/i.test(e.text)) {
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
          results.done(e.id, e.text);
          const fresh = this.posted([results.group()]).filter((id) => !told.has(id));
          fresh.forEach((id) => told.add(id));
          if (fresh.length) this.landed(ad, fresh);
        } else results.failed(e.id);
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
          const steps = m.steps.map((s) =>
            s.id === e.id ? { ...s, state: e.ok ? ('done' as const) : ('failed' as const), detail: e.text.slice(0, MAX_DETAIL) } : s,
          );
          return { ...c, messages: c.messages.map((x, i) => (i === at ? { role: 'steps', steps } : x)) };
        });
      }
    };
    // A correction can arrive while the version is loading.
    active.launching = true;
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

  private async settle(key: string, ad: AdRef, results: TurnResults, before: number, stopping: boolean, base: () => Promise<TurnBase | undefined>) {
    const next = this.queues.get(key)?.[0];
    if (!stopping || next?.ad.variation !== ad.variation) return this.finish(key, ad, results, before);
    const earlier = results.earlier();
    if (!earlier.versions.length && !earlier.unread.length) {
      const told = this.runs.get(key)?.request.instructions;
      next.before = base;
      if (told !== undefined) next.instructions = () => told;
    }
    this.carried.set(key, { ...earlier, before });
    this.runs.delete(key);
    this.set(key, { ...this.get(key), running: false });
    this.sendNext(key);
  }

  private async finish(key: string, ad: AdRef, results: TurnResults, before: number) {
    const stopped = this.runs.get(key)?.stopped;
    const made = results.group();
    const group = await this.ended(ad, made, results.unsure, before).catch(() => made);
    const messages = this.get(key).messages.slice();
    if (group.variations.length || group.pending.length || group.failed || group.versions.length > 1) messages.push(group);
    else if (group.versions.length) messages.push({ role: 'version', version: group.versions[0] });
    // An error stays last, where it offers to try again.
    if (stopped && messages[messages.length - 1]?.role !== 'error') messages.push({ role: 'stopped' });
    this.runs.delete(key);
    this.set(key, { ...this.get(key), messages, running: false });
    this.sendNext(key);
  }

  batchFinished(key: string, id: string, batch: VariationBatch) {
    const chat = this.get(key);
    const messages = chat.messages.map((m) => (m.role === 'results' && m.pending.includes(id) ? mergeBatch(m, batch) : m));
    this.set(key, { ...chat, messages });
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
    const request = { ...next.item.request, instructions: next.instructions(), session: this.get(key).sessions[next.item.request.agent] ?? null };
    void this.send(key, next.ad, request, next.before, next.item.shown);
  }
}

export function useChats(chats: Chats): number {
  return useSyncExternalStore(chats.subscribe, chats.snapshot);
}
