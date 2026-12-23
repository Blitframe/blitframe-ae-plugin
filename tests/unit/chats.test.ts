import { describe, it, expect, vi } from 'vitest';
import { memoryStore } from '../../src/core/store';
import { Chats, type Message } from '../../src/panel/blitframe/chats';
import type { Results } from '../../src/panel/blitframe/turnResults';
import type { AgentEvent } from '../../src/core/agent/run';
import type { Services } from '../../src/panel/services';
import { shownNumber } from '../../src/panel/blitframe/versionNumbers';

const key = 'w-1/p-1/main/c1';
const ad = { projectId: 'p-1', name: 'Sale', variation: 'main' };
const raw =
  "There's an issue with the selected model (fable). It may not exist or you may not have access to it. Run --model to pick a different model.";
const unavailable = 'This model is unavailable. Check your account access or update the app, then choose another model to retry.';

const open = (
  messages: Message[],
  events: AgentEvent[] = [],
  runAgent?: Services['runAgent'],
  ended: ConstructorParameters<typeof Chats>[1] = (_ad, made) => Promise.resolve(made),
  landed?: ConstructorParameters<typeof Chats>[2],
) => {
  const services = {
    store: memoryStore({ ['chat.' + key]: { messages, sessions: { claude: 's-1' } } }),
    records: memoryStore(),
    connection: { current: { status: 'signedIn', identity: { workspaceId: 'w-1' } } },
    runAgent:
      runAgent ??
      ((_request: unknown, onEvent: (e: AgentEvent) => void) => {
        events.forEach(onEvent);
        return { done: Promise.resolve(), cancel: () => undefined };
      }),
  } as unknown as Services;
  return new Chats(services, ended, landed);
};
const request = {
  command: 'claude',
  agent: 'claude',
  prompt: 'Hi',
  instructions: '',
  session: null,
  model: 'fable',
  effort: '',
  folder: '',
} as const;

describe('saved chats', () => {
  it('opens without the model errors of an earlier session', () => {
    const chat = open([
      { role: 'user', text: 'Make it blue' },
      { role: 'agent', text: raw },
      { role: 'error', text: raw },
      { role: 'user', text: 'Try again' },
      { role: 'error', text: unavailable },
    ]).get(key);
    expect(chat.messages.map((m) => m.role)).toEqual(['user', 'user']);
    expect(chat.sessions).toEqual({ claude: 's-1' });
  });

  it('keeps other errors and replies that mention a model', () => {
    const messages: Message[] = [
      { role: 'user', text: 'Show the product' },
      { role: 'agent', text: 'The selected model car is not available in red.' },
      { role: 'error', text: 'The agent stopped with code 1.' },
    ];
    expect(open(messages).get(key).messages).toEqual(messages);
  });

  it('shows the error again when the model still fails', async () => {
    const chats = open([{ role: 'error', text: raw }], [{ kind: 'error', message: unavailable }]);
    expect(chats.get(key).messages).toEqual([]);
    await chats.send(
      key,
      ad,
      { command: 'claude', agent: 'claude', prompt: 'Hi', instructions: '', session: null, model: 'fable', effort: '', folder: '' },
      () => Promise.resolve(undefined),
    );
    expect(chats.get(key).messages.map((m) => m.role)).toEqual(['user', 'error']);
  });

  it('names a render of still frames apart from a video render', async () => {
    const chats = open(
      [],
      [
        { kind: 'tool', id: 't1', name: 'render', input: { format: 'frames' } },
        { kind: 'tool', id: 't2', name: 'render', input: { format: 'mp4' } },
      ],
    );
    await chats.send(key, ad, request, () => Promise.resolve(undefined));
    const steps = chats.get(key).messages.flatMap((m) => (m.role === 'steps' ? m.steps.map((step) => step.name) : []));
    expect(steps).toEqual(['render_frames', 'render']);
  });

  it('marks a reply that was stopped', async () => {
    let end: () => void = () => undefined;
    const chats = open([], [], () => {
      const done = new Promise<void>((resolve) => (end = resolve));
      return { done, cancel: () => end() };
    });
    const sent = chats.send(
      key,
      ad,
      { command: 'claude', agent: 'claude', prompt: 'Hi', instructions: '', session: null, model: 'fable', effort: '', folder: '' },
      () => Promise.resolve(undefined),
    );
    await new Promise((r) => setTimeout(r, 0));
    chats.stop(key);
    await sent;
    expect(chats.get(key).messages.map((m) => m.role)).toEqual(['user', 'stopped']);
  });

  it('leaves no mark for a Stop after the agent answered, while it closes', async () => {
    let end: () => void = () => undefined;
    const chats = open([], [], (_request, onEvent) => {
      onEvent({ kind: 'text', text: 'Done.' });
      const done = new Promise<void>((resolve) => (end = resolve));
      return { done, answered: () => true, cancel: () => end() };
    });
    const sent = chats.send(key, ad, { ...request }, () => Promise.resolve(undefined));
    await new Promise((r) => setTimeout(r, 0));
    chats.stop(key);
    await sent;
    expect(chats.get(key).messages.map((m) => m.role)).toEqual(['user', 'agent']);
  });

  it('keeps an error last when Stop ends the run after it, so it can be tried again', async () => {
    let end: () => void = () => undefined;
    const chats = open([], [], (_request, onEvent) => {
      onEvent({ kind: 'error', message: 'The connection dropped.' });
      const done = new Promise<void>((resolve) => (end = resolve));
      return { done, cancel: () => end() };
    });
    const sent = chats.send(key, ad, { ...request }, () => Promise.resolve(undefined));
    await new Promise((r) => setTimeout(r, 0));
    chats.stop(key);
    await sent;
    expect(chats.get(key).messages.map((m) => m.role)).toEqual(['user', 'error']);
  });

  it('does not start the agent when the versions could not load', async () => {
    let started = false;
    const chats = open([], [], () => {
      started = true;
      return { done: Promise.resolve(), cancel: () => undefined };
    });
    await chats.send(key, ad, { ...request }, () => Promise.reject(new Error('offline')));
    expect(started).toBe(false);
    expect(chats.get(key).messages.map((m) => m.role)).toEqual(['user', 'error']);
  });

  it('can be tried again at once when the agent never started, with nothing to look up', async () => {
    const chats = open([], [], undefined, () => new Promise(() => undefined));
    await chats.send(key, ad, { ...request }, () => Promise.reject(new Error('offline')));
    expect(chats.running(key)).toBe(false);
  });

  it('says so while the versions are looked up at the end, and then takes a message as a new request', async () => {
    let found: () => void = () => undefined;
    let started = 0;
    const chats = open(
      [],
      [],
      () => ({ done: Promise.resolve(void started++), cancel: () => undefined }),
      (_ad, made) => new Promise((resolve) => (found = () => resolve(made))),
    );
    const sent = chats.send(key, ad, { ...request }, () => Promise.resolve(undefined));
    expect(chats.ending(key)).toBe(false);
    await vi.waitFor(() => expect(chats.ending(key)).toBe(true));
    chats.correct(
      key,
      ad,
      { shown: { text: 'Bigger', files: [] }, request: { ...request } },
      () => Promise.resolve(undefined),
      () => '',
    );
    expect(chats.held(key).map((q) => q.shown.text)).toEqual(['Bigger']);
    found();
    await sent;
    await vi.waitFor(() => expect(started).toBe(2));
    found();
  });

  it('shows a step that was still running when its request ended as cut off', async () => {
    const step = { id: 't1', name: 'save_version', state: 'running' as const, detail: '' };
    const states = (messages: Message[]) => messages.flatMap((m) => (m.role === 'steps' ? m.steps.map((s) => s.state) : []));
    expect(states(open([{ role: 'steps', steps: [step] }]).get(key).messages)).toEqual(['failed']);
    const chats = open([], [{ kind: 'tool', id: 't1', name: 'save_version', input: {} }]);
    await chats.send(key, ad, { ...request }, () => Promise.resolve(undefined));
    expect(states(chats.get(key).messages)).toEqual(['failed']);
  });

  it('leaves no mark for a Stop while the finished reply is looked up', async () => {
    let found: (v: Results) => void = () => undefined;
    const chats = open([], [{ kind: 'text', text: 'Done.' }], undefined, () => new Promise((r) => (found = r)));
    const sent = chats.send(key, ad, { ...request }, () => Promise.resolve(undefined));
    await new Promise((r) => setTimeout(r, 0));
    chats.stop(key);
    found({ role: 'results', variations: [], versions: [], pending: [], failed: 0 });
    await sent;
    expect(chats.get(key).messages.map((m) => m.role)).toEqual(['user', 'agent']);
  });
});

describe('versions saved during a turn', () => {
  const save = (tool: string, variation: string, id: string, number: number): AgentEvent[] => [
    { kind: 'tool', id: tool, name: 'save_version', input: { variation } },
    { kind: 'toolDone', id: tool, ok: true, text: JSON.stringify({ id, number, message: '' }) },
  ];

  it('show as each is saved, the correction in place of the one it corrects', async () => {
    let finish = () => {};
    const done = new Promise<void>((resolve) => (finish = resolve));
    const landed: string[][] = [];
    const chats = open(
      [],
      [],
      (_request, onEvent) => {
        [...save('t1', 'v1-tiktok', 'v2', 2), ...save('t2', 'v1-tiktok', 'v3', 3), ...save('t3', 'v1-square', 'v4', 4)].forEach(onEvent);
        return { done, cancel: finish };
      },
      undefined,
      (_ad, ids) => landed.push(ids),
    );
    const turn = chats.send(key, ad, request, () => Promise.resolve({ version: { id: 'v1', number: 1 } as never, latest: true, newest: 1 }));
    await vi.waitFor(() => expect(landed).toEqual([['v2'], ['v3'], ['v4']]));
    const all = [
      { id: 'v1', number: 1, variation: 'main' },
      { id: 'v2', number: 2, variation: 'v1-tiktok' },
      { id: 'v3', number: 3, variation: 'v1-tiktok' },
      { id: 'v4', number: 4, variation: 'v1-square' },
    ];
    expect(chats.hidden('w-1/p-1/main', all as never[], (id) => all.find((v) => v.id === id) as never)).toEqual(['v2']);
    finish();
    await turn;
  });

  it('keep the number of the first save, and leave drafts out', async () => {
    const all = [
      { id: 'v4', number: 5, variation: 'v1-square' },
      { id: 'v3', number: 4, variation: 'v1-tiktok' },
      { id: 'v2', number: 2, variation: 'v1-tiktok' },
      { id: 'v1', number: 1, variation: 'main' },
    ] as never[];
    const find = (id: string) => all.find((v) => (v as { id: string }).id === id);
    const adKey = 'w-1/p-1/main';
    const chats = open(
      [],
      [
        ...save('t1', 'v1-tiktok', 'v2', 2),
        { kind: 'tool', id: 't2', name: 'save_version', input: { variation: 'v1-square', moveHead: false } },
        { kind: 'toolDone', id: 't2', ok: true, text: JSON.stringify({ id: 'd1', number: 3, message: '' }) },
        ...save('t3', 'v1-tiktok', 'v3', 4),
        ...save('t4', 'v1-square', 'v4', 5),
      ],
      undefined,
      (_ad, made) => {
        const numbers = chats.numbers(adKey, all, find, 'all')!;
        expect(numbers.given).toEqual({ v2: 2, v3: 2, v4: 3 });
        return Promise.resolve(made);
      },
    );
    chats.numbers(adKey, all.slice(3), find, 'all');
    await chats.send(key, ad, request, () => Promise.resolve({ version: { id: 'v1', number: 1 } as never, latest: true, newest: 1 }));
    expect(chats.numbers(adKey, all, find, 'all')!.given).toEqual({ v2: 2, v3: 2, v4: 3 });
    expect(chats.get(key).messages.some((m) => m.role === 'results')).toBe(true);
  });

  it('are numbered from where the request began when the list loads during it', async () => {
    const all = [
      { id: 'v5', number: 5, variation: 'main' },
      { id: 'v4', number: 4, variation: 'main' },
      { id: 'v3', number: 3, variation: 'main' },
    ] as never[];
    const find = (id: string) => all.find((v) => (v as { id: string }).id === id);
    const chats = open([], [...save('t1', 'main', 'v4', 4), ...save('t2', 'main', 'v5', 5)], undefined, (_ad, made) => {
      expect(chats.numbers('w-1/p-1/main', all, find, 'all')).toEqual({ base: 3, given: { v4: 4, v5: 4 } });
      return Promise.resolve(made);
    });
    await chats.send(key, ad, request, () => Promise.resolve({ version: { id: 'v3', number: 3 } as never, latest: true, newest: 3 }));
    expect.assertions(1);
  });

  it('wait for their number until the whole list is read', () => {
    const all = [
      { id: 'v3', number: 3, variation: 'b' },
      { id: 'v2', number: 2, variation: 'a' },
      { id: 'v1', number: 1, variation: 'main' },
    ] as never[];
    const find = (id: string) => all.find((v) => (v as { id: string }).id === id);
    const chats = open([]);
    chats.numbers('w-1/p-1/main', all.slice(2), find, 'all');
    expect(chats.numbers('w-1/p-1/main', [all[0], all[2]], find, 'part')!.given).toEqual({});
    expect(chats.numbers('w-1/p-1/main', all, find, 'all')!.given).toEqual({ v2: 2, v3: 3 });
  });

  it('keep the corrected ones out after After Effects closed in the middle of the request', async () => {
    const all = [
      { id: 'v3', number: 3, variation: 'v1-tiktok' },
      { id: 'v2', number: 2, variation: 'v1-tiktok' },
      { id: 'v1', number: 1, variation: 'main' },
    ] as never[];
    const find = (id: string) => all.find((v) => (v as { id: string }).id === id);
    const adKey = 'w-1/p-1/main';
    const store = memoryStore();
    let finish = () => {};
    const services = {
      store,
      records: memoryStore(),
      connection: { current: { status: 'signedIn', identity: { workspaceId: 'w-1' } } },
      runAgent: (_request: unknown, onEvent: (e: AgentEvent) => void) => {
        [...save('t1', 'v1-tiktok', 'v2', 2), ...save('t2', 'v1-tiktok', 'v3', 3)].forEach(onEvent);
        return { done: new Promise<void>((resolve) => (finish = resolve)), cancel: () => undefined };
      },
    } as unknown as Services;
    const before = new Chats(services, (_ad, made) => Promise.resolve(made));
    before.numbers(adKey, all.slice(2), find, 'all');
    void before.send(key, ad, request, () => Promise.resolve({ version: { id: 'v1', number: 1 } as never, latest: true, newest: 1 }));
    await vi.waitFor(() => expect(before.hidden(adKey, all, find)).toEqual(['v2']));
    before.numbers(adKey, all, find, 'all');

    const reopened = new Chats(services, (_ad, made) => Promise.resolve(made));
    expect(reopened.hidden(adKey, all, find)).toEqual(['v2']);
    finish();
  });

  it('keep the corrected ones out also when After Effects closed before the correction was in the list', async () => {
    const all = [
      { id: 'v3', number: 3, variation: 'v1-tiktok' },
      { id: 'v2', number: 2, variation: 'v1-tiktok' },
      { id: 'v1', number: 1, variation: 'main' },
    ] as never[];
    const find = (id: string) => all.find((v) => (v as { id: string }).id === id);
    const adKey = 'w-1/p-1/main';
    const services = {
      store: memoryStore(),
      records: memoryStore(),
      connection: { current: { status: 'signedIn', identity: { workspaceId: 'w-1' } } },
      runAgent: (_request: unknown, onEvent: (e: AgentEvent) => void) => {
        [...save('t1', 'v1-tiktok', 'v2', 2), ...save('t2', 'v1-tiktok', 'v3', 3)].forEach(onEvent);
        return { done: new Promise<void>(() => undefined), cancel: () => undefined };
      },
    } as unknown as Services;
    const before = new Chats(services, (_ad, made) => Promise.resolve(made));
    before.numbers(adKey, all.slice(2), find, 'all');
    void before.send(key, ad, request, () => Promise.resolve({ version: { id: 'v1', number: 1 } as never, latest: true, newest: 1 }));
    await vi.waitFor(() => expect(before.hidden(adKey, all, find)).toEqual(['v2']));

    const reopened = new Chats(services, (_ad, made) => Promise.resolve(made));
    expect(reopened.numbers(adKey, all, find, 'all')!.given).toEqual({ v2: 2, v3: 2 });
    expect(reopened.hidden(adKey, all, find)).toEqual(['v2']);
  });

  it('keep what they were made from after After Effects closed in the middle of the request', async () => {
    const store = memoryStore();
    const services = {
      store,
      records: memoryStore(),
      connection: { current: { status: 'signedIn', identity: { workspaceId: 'w-1' } } },
      runAgent: (_request: unknown, onEvent: (e: AgentEvent) => void) => {
        onEvent({ kind: 'tool', id: 't1', name: 'save_version', input: { variation: 'main', restoreFromVersionId: 'v1' } });
        onEvent({ kind: 'toolDone', id: 't1', ok: true, text: JSON.stringify({ id: 'v4', number: 4, message: '' }) });
        return { done: new Promise<void>(() => undefined), cancel: () => undefined };
      },
    } as unknown as Services;
    const before = new Chats(services, (_ad, made) => Promise.resolve(made));
    void before.send(key, ad, request, () => Promise.resolve({ version: { id: 'v3', number: 3 } as never, latest: true, newest: 3 }));
    await vi.waitFor(() => expect(new Map(before.origins('w-1/p-1/main')).get('v4')).toBe('v1'));
    const reopened = new Chats(services, (_ad, made) => Promise.resolve(made));
    expect(new Map(reopened.origins('w-1/p-1/main')).get('v4')).toBe('v1');
  });

  it('say in each step which version it is about', async () => {
    const chats = open(
      [],
      [
        { kind: 'tool', id: 't1', name: 'save_version', input: { variation: 'V1-Tiktok', moveHead: false } },
        { kind: 'toolDone', id: 't1', ok: true, text: JSON.stringify({ id: 'd1', number: 2 }) },
        { kind: 'tool', id: 't2', name: 'render', input: { versionId: 'd1', format: 'frames' } },
        { kind: 'toolDone', id: 't2', ok: true, text: JSON.stringify({ id: 'r1', versionId: 'd1' }) },
        { kind: 'tool', id: 't3', name: 'get_render', input: { renderId: 'r1' } },
        { kind: 'tool', id: 't4', name: 'Bash', input: { command: 'python a.py', description: 'Measure the Arabic headline' } },
        { kind: 'tool', id: 't5', name: 'Read', input: { file_path: 'C:\\ads\\new_scents.txt' } },
        { kind: 'tool', id: 'b1', name: 'create_render_batch', input: { renders: [{ versionId: 'd1' }, { versionId: 'd1' }] } },
        { kind: 'toolDone', id: 'b1', ok: true, text: JSON.stringify({ renders: [{ id: 'in-a-batch', versionId: 'd1' }] }) },
        { kind: 'tool', id: 't7', name: 'get_render', input: { renderId: 'in-a-batch' } },
        { kind: 'tool', id: 't6', name: 'get_render', input: { renderId: 'from-a-batch' } },
        { kind: 'toolDone', id: 't6', ok: true, text: '[image] ' + JSON.stringify({ id: 'from-a-batch', versionId: 'd1' }) },
      ],
    );
    await chats.send(key, ad, request, () => Promise.resolve(undefined));
    const steps = chats.get(key).messages.flatMap((m) => (m.role === 'steps' ? m.steps : []));
    const draft = { variation: 'v1-tiktok', versionId: 'd1', draft: true };
    expect(steps.map((s) => s.of ?? s.about)).toEqual([
      draft,
      draft,
      draft,
      'Measure the Arabic headline',
      'new_scents.txt',
      '2 renders',
      draft,
      draft,
    ]);
  });
});

describe('the numbers and drafts of a composition', () => {
  const adKey = 'w-1/p-1/main';
  type Saved = { id: string; number: number; variation: string; parentVersionId?: string | null; message?: string; createdAt?: string };
  const finder = (all: Saved[]) => (id: string) => all.find((v) => v.id === id) as never;
  const list = (chats: Chats, all: Saved[], loaded: 'all' | 'failed' = 'all') => {
    const hidden = new Set(chats.hidden(adKey, all as never[], finder(all)));
    const numbers = chats.numbers(adKey, all as never[], finder(all), loaded);
    return Object.fromEntries(all.filter((v) => !hidden.has(v.id)).map((v) => [v.id, shownNumber(numbers, v)]));
  };
  const save = (tool: string, input: object, saved: object): AgentEvent[] => [
    { kind: 'tool', id: tool, name: 'save_version', input: { ...input } },
    { kind: 'toolDone', id: tool, ok: true, text: JSON.stringify(saved) },
  ];
  // Every request the agent gets, each running until it is ended or stopped; without steer, as Codex is.
  const agent = () => {
    const runs: { request: Parameters<Services['runAgent']>[0]; report: (e: AgentEvent) => void; end: () => void }[] = [];
    const runAgent: Services['runAgent'] = (request, report) => {
      let end = () => {};
      const done = new Promise<void>((resolve) => (end = resolve));
      runs.push({ request, report, end });
      return { done, cancel: () => end() };
    };
    return { runs, runAgent };
  };
  const at =
    (id: string, number: number, more: object = {}) =>
    () =>
      Promise.resolve({ version: { id, number } as never, latest: true, newest: number, ...more });

  const main = { id: 'v13', number: 13, variation: 'main', parentVersionId: null };
  const draft = { id: 'd14', number: 14, variation: 'square', parentVersionId: 'v13' };

  it('keep a draft out of the list when variations were made from it, also after a restart', async () => {
    const { runs, runAgent } = agent();
    const chats = open([], [], runAgent);
    list(chats, [main]);
    const turn = chats.send(key, ad, { ...request }, at('v13', 13));
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    [
      ...save('t1', { variation: 'main', moveHead: false }, { id: 'd14', number: 14 }),
      ...save('t2', { variation: 'square' }, { id: 'v15', number: 15 }),
    ].forEach(runs[0].report);
    const all = [{ id: 'v15', number: 15, variation: 'square', parentVersionId: 'd14' }, draft, main];
    expect(list(chats, all)).toEqual({ v15: 14, v13: 13 });
    runs[0].end();
    await turn;
    expect(list(chats, all)).toEqual({ v15: 14, v13: 13 });
    const services = (chats as unknown as { services: Services }).services;
    expect(list(new Chats(services, (_ad, made) => Promise.resolve(made)), all)).toEqual({ v15: 14, v13: 13 });
  });

  const branch = (id: string, name: string, from: string): AgentEvent[] => [
    { kind: 'tool', id, name: 'create_variation', input: { name, fromVersionId: from } },
    { kind: 'toolDone', id, ok: true, text: JSON.stringify({ name, headVersionId: from }) },
  ];
  // As the panel does it: what no answer named is found in the list.
  const search =
    (all: object[]): ConstructorParameters<typeof Chats>[1] =>
    (_ad, _made, missed, add) =>
      Promise.resolve(add(missed(all as never[]).map((v) => ({ id: v.id, number: v.number, message: '', variation: v.variation }))));

  it('keep a draft that a batch left as it was, also when the batch ends after the request', async () => {
    for (const stopped of [false, true]) {
      const { runs, runAgent } = agent();
      const chats = open([], [], runAgent);
      list(chats, [main]);
      const turn = chats.send(key, ad, { ...request }, at('v13', 13));
      await vi.waitFor(() => expect(runs).toHaveLength(1));
      const rows = [{ name: 'square' }, { name: 'tall' }, { name: 'wide', replacements: [{}] }];
      [
        ...save('t1', { variation: 'main', moveHead: false }, { id: 'd14', number: 14 }),
        { kind: 'tool', id: 't2', name: 'create_variation_batch', input: { fromVersionId: 'd14', variations: rows } } as const,
        { kind: 'toolDone', id: 't2', ok: true, text: '{"id":"b1","status":"queued"}' } as const,
      ].forEach(runs[0].report);
      if (stopped) chats.stop(key);
      else runs[0].end();
      await turn;
      const heads = ['d14', 'd14', 'v15'];
      const variations = rows.map(({ name }, i) => ({ name, status: 'succeeded', headVersionId: heads[i] }));
      const batch = { id: 'b1', projectId: 'p-1', sourceVersionId: 'd14', status: 'finished', total: 3, failed: 0, variations };
      const all = [{ id: 'v15', number: 15, variation: 'wide', parentVersionId: 'd14' }, draft, main];
      expect(chats.batchFinished(key, 'b1', batch)).toEqual(stopped ? ['v15'] : ['d14', 'v15']);
      expect(list(chats, all)).toEqual(stopped ? { v15: 14, v13: 13 } : { v15: 15, d14: 14, v13: 13 });
    }
  });

  it('do not take a draft for a result when saving to the variation made from it failed', async () => {
    const failed = (id: string): AgentEvent[] => [
      { kind: 'tool', id, name: 'save_version', input: { variation: 'square' } },
      { kind: 'toolDone', id, ok: false, text: 'fetch failed' },
    ];
    const { runs, runAgent } = agent();
    const chats = open([], [], runAgent, search([draft, main]));
    list(chats, [main]);
    const turn = chats.send(key, ad, { ...request }, at('v13', 13));
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    const first = save('t1', { variation: 'main', moveHead: false }, { id: 'd14', number: 14 });
    [...first, ...branch('t2', 'square', 'd14'), ...failed('t3')].forEach(runs[0].report);
    runs[0].end();
    await turn;
    expect(chats.get(key).messages.map((m) => m.role)).toEqual(['user', 'steps']);
    const batches = open([], [], runAgent);
    const second = batches.send(key, ad, { ...request }, at('v13', 13));
    await vi.waitFor(() => expect(runs).toHaveLength(2));
    [
      ...first,
      { kind: 'tool', id: 't2', name: 'create_variation_batch', input: { fromVersionId: 'd14', variations: [{ name: 'square' }] } } as const,
      { kind: 'toolDone', id: 't2', ok: true, text: '{"id":"b1","status":"queued"}' } as const,
      ...failed('t3'),
    ].forEach(runs[1].report);
    runs[1].end();
    await second;
    const variations = [{ name: 'square', status: 'succeeded', headVersionId: 'd14' }];
    const batch = { id: 'b1', projectId: 'p-1', sourceVersionId: 'd14', status: 'finished', total: 1, failed: 0, variations };
    expect(batches.batchFinished(key, 'b1', batch)).toEqual([]);
  });

  it('keep a draft that became a result also when the list cannot be read at the end', async () => {
    const { runs, runAgent } = agent();
    const chats = open([], [], runAgent, (_ad, _made, missed, add) => Promise.resolve(add(missed([main] as never[], true))));
    list(chats, [main]);
    const turn = chats.send(key, ad, { ...request }, at('v13', 13));
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    [
      ...save('t1', { variation: 'main', moveHead: false }, { id: 'd14', number: 14 }),
      ...branch('t2', 'square', 'd14'),
      ...branch('t3', 'tall', 'd14'),
    ].forEach(runs[0].report);
    runs[0].end();
    await turn;
    const made = chats.get(key).messages.flatMap((m) => (m.role === 'version' ? [m.version] : []));
    expect(made).toMatchObject([{ id: 'd14', number: 14, variation: 'square' }]);
    expect(list(chats, [draft, main])).toEqual({ d14: 14, v13: 13 });
  });

  it('follow a batch that was under way when After Effects closed', () => {
    const steps: Message = {
      role: 'steps',
      steps: [{ id: 't1', name: 'mcp__blitframe__create_variation_batch', state: 'done', detail: '{"id":"b1","projectId":"p-1","status":"queued"}' }],
    };
    const services = {
      store: memoryStore({
        ['chat.' + key]: { messages: [{ role: 'user', text: 'In French' }, steps], sessions: {}, running: true },
        ['chats.' + adKey]: [{ id: 'c1', title: 'In French', at: 1 }],
      }),
      records: memoryStore(),
    } as unknown as Services;
    const chats = new Chats(services, (_ad, made) => Promise.resolve(made));
    expect(chats.get(key).messages.slice(2)).toMatchObject([{ role: 'results', pending: ['b1'] }, { role: 'stopped' }]);
    const variations = [{ name: 'fr', status: 'succeeded', headVersionId: 'v14' }];
    const batch = { id: 'b1', projectId: 'p-1', sourceVersionId: 'v13', status: 'finished', total: 1, failed: 0, variations };
    expect(chats.batchFinished(key, 'b1', batch)).toEqual(['v14']);
    expect(new Chats(services, (_ad, made) => Promise.resolve(made)).get(key).messages).toHaveLength(4);
  });

  it('count only what the request that was cut off saved', () => {
    const step = (id: string, name: string, of?: object, detail = '') => ({ id, name, state: 'done', detail, of }) as const;
    const reopen = (...messages: Message[]) => {
      const services = {
        store: memoryStore({ ['chat.' + key]: { messages, sessions: {}, running: true } }),
        records: memoryStore(),
      } as unknown as Services;
      return new Chats(services, (_ad, made) => Promise.resolve(made)).get(key).messages.slice(messages.length);
    };
    const earlier: Message[] = [
      { role: 'user', text: 'In French' },
      {
        role: 'steps',
        steps: [
          step('t1', 'create_variation_batch', undefined, '{"id":"b1"}'),
          step('t2', 'save_version', { variation: 'main', versionId: 'v14', number: 14 }),
        ],
      },
      { role: 'version', version: { id: 'v14', number: 14, message: '', variation: 'main' } },
      { role: 'user', text: 'Bigger' },
    ];
    const look = step('t3', 'render_frames', { variation: 'main', versionId: 'v14', number: 14 });
    const own: Message = { role: 'version', version: { id: 'v16', number: 16, message: '', variation: 'main' } };
    const made = (id: string, versionId: string, number: number) => step(id, 'save_version', { variation: 'tall', versionId, number });
    expect(reopen(...earlier, { role: 'steps', steps: [look] })).toEqual([]);
    const all = reopen(...earlier, { role: 'steps', steps: [look, made('t4', 'v15', 15)] }, own, { role: 'steps', steps: [made('t5', 'v17', 17)] });
    expect(all).toMatchObject([{ role: 'results', versions: [{ id: 'v15' }, { id: 'v17' }], pending: [] }, { role: 'stopped' }]);
  });

  it('leave the draft out when the variation a batch made from it was saved to before the batch was read', async () => {
    const { runs, runAgent } = agent();
    const chats = open([], [], runAgent);
    list(chats, [main]);
    const turn = chats.send(key, ad, { ...request }, at('v13', 13));
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    [
      ...save('t1', { variation: 'main', moveHead: false }, { id: 'd14', number: 14 }),
      { kind: 'tool', id: 't2', name: 'create_variation_batch', input: { fromVersionId: 'd14', variations: [{ name: 'square' }] } } as const,
      { kind: 'toolDone', id: 't2', ok: true, text: '{"id":"b1","status":"queued"}' } as const,
      ...save('t3', { variation: 'square' }, { id: 'v15', number: 15 }),
    ].forEach(runs[0].report);
    runs[0].end();
    await turn;
    const variations = [{ name: 'square', status: 'succeeded', headVersionId: 'd14' }];
    const batch = { id: 'b1', projectId: 'p-1', sourceVersionId: 'd14', status: 'finished', total: 1, failed: 0, variations };
    expect(chats.batchFinished(key, 'b1', batch)).toEqual([]);
    expect(list(chats, [{ id: 'v15', number: 15, variation: 'square', parentVersionId: 'd14' }, draft, main])).toEqual({ v15: 14, v13: 13 });
  });

  it('keep a draft that became a result in the list, also once it is changed', async () => {
    const { runs, runAgent } = agent();
    const chats = open([], [], runAgent, search([draft, main]));
    list(chats, [main]);
    const turn = chats.send(key, ad, { ...request }, at('v13', 13));
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    [...save('t1', { variation: 'main', moveHead: false }, { id: 'd14', number: 14 }), ...branch('t2', 'square', 'd14')].forEach(runs[0].report);
    runs[0].end();
    await turn;
    expect(list(chats, [draft, main])).toEqual({ d14: 14, v13: 13 });
    const changed = { id: 'v15', number: 15, variation: 'square', parentVersionId: 'd14' };
    expect(list(chats, [changed, draft, main])).toEqual({ v15: 15, d14: 14, v13: 13 });
  });

  it('keep a draft that became a result when a later request first saves it unchanged', async () => {
    const { runs, runAgent } = agent();
    const night = { ...draft, variation: 'night' };
    const chats = open([], [], runAgent, search([night, main]));
    list(chats, [main]);
    const turn = chats.send(key, ad, { ...request }, at('v13', 13));
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    [...save('t1', { variation: 'main', moveHead: false }, { id: 'd14', number: 14 }), ...branch('t2', 'night', 'd14')].forEach(runs[0].report);
    runs[0].end();
    await turn;
    void chats.send(key, ad, { ...request }, at('d14', 14));
    await vi.waitFor(() => expect(runs).toHaveLength(2));
    save('t3', { variation: 'night' }, { id: 'd14', number: 14 }).forEach(runs[1].report);
    save('t4', { variation: 'night' }, { id: 'v15', number: 15 }).forEach(runs[1].report);
    const all = [{ id: 'v15', number: 15, variation: 'night', parentVersionId: 'd14' }, night, main];
    expect(list(chats, all)).toEqual({ v15: 15, d14: 14, v13: 13 });
    expect(chats.keptIn(adKey)('d14')).toBe('night');
    runs[1].end();
  });

  it('go on from the version itself once its draft was kept as another variation', async () => {
    const { runs, runAgent } = agent();
    const chats = open([], [], runAgent);
    void chats.send(key, ad, { ...request }, at('v13', 13));
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    save('t1', { variation: 'main', moveHead: false }, { id: 'd14', number: 14 }).forEach(runs[0].report);
    save('t2', { variation: 'night', restoreFromVersionId: 'd14' }, { id: 'v15', number: 15 }).forEach(runs[0].report);
    chats.correct(key, ad, { shown: { text: 'And bigger', files: [] }, request: { ...request } }, at('v13', 15), () => '');
    await vi.waitFor(() => expect(runs).toHaveLength(2));
    expect(runs[1].request.base).toMatchObject({ id: 'v13' });
    runs[1].end();
  });

  it('do not call a draft unfinished that a stopped request kept as a result', async () => {
    const { runs, runAgent } = agent();
    const chats = open([], [], runAgent);
    const turn = chats.send(key, ad, { ...request }, at('v13', 13), undefined, () => 'The list.');
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    save('t1', { variation: 'main', moveHead: false }, { id: 'd14', number: 14 }).forEach(runs[0].report);
    save('t2', { variation: 'night', restoreFromVersionId: 'd14' }, { id: 'v15', number: 15 }).forEach(runs[0].report);
    save('t3', { variation: 'main', moveHead: false }, { id: 'd16', number: 16 }).forEach(runs[0].report);
    save('t4', { variation: 'day', restoreFromVersionId: 'd16' }, { id: 'd16', number: 16 }).forEach(runs[0].report);
    chats.stop(key);
    await turn;
    void chats.send(key, ad, { ...request }, at('v13', 16), undefined, () => 'The list.');
    await vi.waitFor(() => expect(runs).toHaveLength(2));
    expect(runs[1].request.instructions).toBe('The list.');
    runs[1].end();
  });

  it('leave a draft out after Stop, until a later save keeps it as it is', async () => {
    const { runs, runAgent } = agent();
    const chats = open([], [], runAgent, search([draft, main]));
    list(chats, [main]);
    const turn = chats.send(key, ad, { ...request }, at('v13', 13));
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    [...save('t1', { variation: 'main', moveHead: false }, { id: 'd14', number: 14 }), ...branch('t2', 'square', 'd14')].forEach(runs[0].report);
    chats.stop(key);
    await turn;
    expect(chats.get(key).messages.map((m) => m.role)).toEqual(['user', 'steps', 'stopped']);
    expect(list(chats, [draft, main])).toEqual({ v13: 13 });
    const next = chats.send(key, ad, { ...request }, at('v13', 14));
    await vi.waitFor(() => expect(runs).toHaveLength(2));
    save('t3', { variation: 'square', restoreFromVersionId: 'd14' }, { id: 'd14', number: 14 }).forEach(runs[1].report);
    expect(list(chats, [draft, main])).toEqual({ d14: 14, v13: 13 });
    runs[1].end();
    await next;
    expect(list(chats, [draft, main])).toEqual({ d14: 14, v13: 13 });
  });

  it('keep a draft that became a result in the list when the same request made others from it', async () => {
    const { runs, runAgent } = agent();
    const chats = open([], [], runAgent, (_ad, made) => {
      const kept = { id: 'd14', number: 14, message: '', variation: 'square' };
      return Promise.resolve({ ...made, versions: [kept, ...made.versions] });
    });
    list(chats, [main]);
    const turn = chats.send(key, ad, { ...request }, at('v13', 13));
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    [
      ...save('t1', { variation: 'square', moveHead: false }, { id: 'd14', number: 14 }),
      ...save('t2', { variation: 'wide' }, { id: 'v15', number: 15 }),
    ].forEach(runs[0].report);
    runs[0].end();
    await turn;
    const all = [{ id: 'v15', number: 15, variation: 'wide', parentVersionId: 'd14' }, draft, main];
    expect(Object.keys(list(chats, all)).sort()).toEqual(['d14', 'v13', 'v15']);
  });

  it('give a version found after its answer was lost its number, before the request ends', async () => {
    const { runs, runAgent } = agent();
    const all = [{ id: 'v14', number: 14, variation: 'main', message: 'Bigger' }, main];
    let number: number | undefined;
    const chats = open([], [], runAgent, (_ad, _made, missed, add) => {
      expect(missed(all as never[]).map((v) => v.id)).toEqual(['v14']);
      const group = add([{ id: 'v14', number: 14, message: '', variation: 'main' }]);
      number = list(chats, all).v14;
      return Promise.resolve(group);
    });
    list(chats, [main]);
    const turn = chats.send(key, ad, { ...request }, at('v13', 13));
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    runs[0].report({ kind: 'tool', id: 't1', name: 'save_version', input: { variation: 'main', message: ' Bigger ' } });
    chats.stop(key);
    await turn;
    expect(number).toBe(14);
    expect(chats.get(key).messages.map((m) => m.role)).toContain('version');
  });

  it('number a version whose answer was lost before the one saved after it', async () => {
    const { runs, runAgent } = agent();
    const all: Saved[] = [
      { id: 'v15', number: 15, variation: 'summer', message: 'Summer' },
      { id: 'v14', number: 14, variation: 'winter', message: 'Winter' },
      main,
    ];
    const chats = open([], [], runAgent);
    list(chats, [main]);
    const turn = chats.send(key, ad, { ...request }, at('v13', 13));
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    runs[0].report({ kind: 'tool', id: 't1', name: 'save_version', input: { variation: 'winter', message: 'Winter' } });
    runs[0].report({ kind: 'toolDone', id: 't1', ok: false, text: 'read ECONNRESET' });
    save('t2', { variation: 'summer', message: 'Summer' }, all[0]).forEach(runs[0].report);
    expect(chats.recover(adKey, all as never[])).toEqual(['v14']);
    expect(chats.recover(adKey, all as never[])).toEqual([]);
    expect(list(chats, all)).toEqual({ v15: 15, v14: 14, v13: 13 });
    runs[0].end();
    await turn;
  });

  it('offer to try again after an error that came once a version was saved', async () => {
    const { runs, runAgent } = agent();
    const chats = open([], [], runAgent);
    const turn = chats.send(key, ad, { ...request }, at('v13', 13));
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    save('t1', { variation: 'main' }, { id: 'v14', number: 14 }).forEach(runs[0].report);
    runs[0].report({ kind: 'error', message: 'The connection dropped.' });
    runs[0].end();
    await turn;
    expect(chats.get(key).messages.map((m) => m.role)).toEqual(['user', 'steps', 'version', 'error']);
  });

  it('do not start while their file is held by another program, and come back once it is free', async () => {
    const store = memoryStore({ ['numbers.' + adKey]: { base: 1, given: { v13: 5 } } });
    let held = true;
    const records = { ...store, get: <T>(k: string, none: T) => (held ? none : store.get(k, none)), locked: () => held };
    const services = { store: memoryStore(), records, connection: {}, runAgent: () => undefined } as unknown as Services;
    const chats = new Chats(services, (_ad, made) => Promise.resolve(made));
    let told = 0;
    chats.subscribe(() => (told += 1));
    expect(chats.numbers(adKey, [main] as never[], finder([main]), 'all')).toBeNull();
    held = false;
    await vi.waitFor(() => expect(told).toBeGreaterThan(0), 3000);
    expect(list(chats, [main])).toEqual({ v13: 5 });
  });

  it('are not given while it cannot be told which versions are drafts', () => {
    const store = memoryStore({ ['numbers.' + adKey]: { base: 13, given: {} }, ['drafts.' + adKey]: { d14: 'v13' } });
    let held = true;
    const locked = (k: string) => held && k.startsWith('drafts.');
    const records = { ...store, get: <T>(k: string, none: T) => (locked(k) ? none : store.get(k, none)), locked };
    const services = { store: memoryStore(), records, connection: {}, runAgent: () => undefined } as unknown as Services;
    const chats = new Chats(services, (_ad, made) => Promise.resolve(made));
    const all = [{ id: 'v15', number: 15, variation: 'square', parentVersionId: 'd14' }, draft, main];
    list(chats, all);
    held = false;
    expect(list(chats, all)).toEqual({ v15: 14, v13: 13 });
  });

  it("outlast the panel's browser storage", async () => {
    const { runs, runAgent } = agent();
    const chats = open([], [], runAgent);
    list(chats, [main]);
    const turn = chats.send(key, ad, { ...request }, at('v13', 13));
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    [...save('t1', {}, { id: 'v14', number: 14 }), ...save('t2', {}, { id: 'v15', number: 15 })].forEach(runs[0].report);
    const all = [{ id: 'v15', number: 15, variation: 'main' }, { id: 'v14', number: 14, variation: 'main' }, main];
    list(chats, all);
    runs[0].end();
    await turn;
    const services = { ...(chats as unknown as { services: Services }).services, store: memoryStore() };
    expect(list(new Chats(services, (_ad, made) => Promise.resolve(made)), all)).toEqual({ v15: 14, v13: 13 });
  });

  it('do not start in a request that began before every version could be read', async () => {
    const { runs, runAgent } = agent();
    const chats = open([], [], runAgent);
    const turn = chats.send(key, ad, { ...request }, at('v13', 13, { partial: true }));
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    save('t1', {}, { id: 'v21', number: 21 }).forEach(runs[0].report);
    const all = [{ id: 'v21', number: 21, variation: 'main' }, { id: 'v20', number: 20, variation: 'wide' }, main];
    list(chats, all);
    runs[0].end();
    await turn;
    expect(list(chats, all)).toEqual({ v21: 21, v20: 20, v13: 13 });
  });

  const followUp = async (saves: AgentEvent[], newest = at('newest', 15), first = at('v13', 13)) => {
    const { runs, runAgent } = agent();
    const chats = open([], [], runAgent);
    const codex = { ...request, agent: 'codex' as const, instructions: 'As it was.' };
    void chats.send(key, ad, { ...codex, prompt: 'Make it red' }, first);
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    [{ kind: 'session', id: 's' } as AgentEvent, ...saves].forEach(runs[0].report);
    const message = { shown: { text: 'And bigger', files: [] }, request: { ...codex, prompt: 'And bigger' } };
    chats.correct(key, ad, message, newest, () => 'As it is now.');
    await vi.waitFor(() => expect(runs).toHaveLength(2));
    return runs[1].request;
  };

  it('start a follow-up from the last draft when nothing was saved after it', async () => {
    const drafted = save('t1', { variation: 'main', moveHead: false }, { id: 'd14', number: 14 });
    const same = at('v13', 13);
    expect((await followUp([], same)).base).toMatchObject({ id: 'v13', latest: true });
    expect((await followUp(drafted, same)).base).toMatchObject({ id: 'd14', latest: false, variation: 'main' });
    const saved = save('t2', { variation: 'main' }, { id: 'v15', number: 15 });
    expect((await followUp([...drafted, ...saved])).base).toMatchObject({ id: 'newest', latest: true });
    expect((await followUp([...saved, ...drafted], at('v15', 15))).base).toMatchObject({ id: 'd14', latest: false, head: 'v15' });
  });

  it('do not let a follow-up from a draft save over a version it has not seen', async () => {
    const drafted = save('t1', { variation: 'main', moveHead: false }, { id: 'd14', number: 14 });
    expect((await followUp(drafted, at('v13', 13))).base).toMatchObject({ id: 'd14', head: 'v13' });
    expect((await followUp(drafted)).base).toMatchObject({ id: 'newest', latest: true });
    const cut: AgentEvent[] = [...drafted, { kind: 'tool', id: 't2', name: 'save_version', input: { variation: 'main' } }];
    expect((await followUp(cut)).base).toMatchObject({ id: 'newest', latest: true });
    const older = () => Promise.resolve({ version: { id: 'v9', number: 9 } as never, latest: false, newest: 13 });
    expect((await followUp(drafted, undefined, older)).base).toMatchObject({ id: 'd14', latest: false, head: undefined });
  });

  it('goes on from what the person or a teammate saved while the request had saved nothing', async () => {
    expect((await followUp([])).base).toMatchObject({ id: 'newest', latest: true });
    const older = () => Promise.resolve({ version: { id: 'v9', number: 9 } as never, latest: false, newest: 13 });
    expect((await followUp([], undefined, older)).base).toMatchObject({ id: 'v9', latest: false });
  });

  it('leave a draft of an older request without one while a later request builds on it', async () => {
    const { runs, runAgent } = agent();
    const chats = open([], [], runAgent);
    list(chats, [main]);
    const first = chats.send(key, ad, { ...request }, at('v13', 13));
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    save('t1', { variation: 'main', moveHead: false }, { id: 'd14', number: 14 }).forEach(runs[0].report);
    runs[0].end();
    await first;
    const second = chats.send(key, ad, { ...request }, at('v13', 14));
    await vi.waitFor(() => expect(runs).toHaveLength(2));
    expect(list(chats, [draft, main])).toEqual({ v13: 13 });
    save('t2', { variation: 'square' }, { id: 'v15', number: 15 }).forEach(runs[1].report);
    const all = [{ id: 'v15', number: 15, variation: 'square', parentVersionId: 'd14' }, draft, main];
    expect(list(chats, all)).toEqual({ v15: 14, v13: 13 });
    runs[1].end();
    await second;
    expect(list(chats, all)).toEqual({ v15: 14, v13: 13 });
  });

  it('wait for an own version whose history cannot be read, which may be the older one', async () => {
    const { runs, runAgent } = agent();
    const chats = open([], [], runAgent);
    list(chats, [main]);
    const turn = chats.send(key, ad, { ...request }, at('v13', 13));
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    [...save('t1', { variation: 'wide' }, { id: 'v14', number: 14 }), ...save('t2', { variation: 'square' }, { id: 'v15', number: 15 })].forEach(
      runs[0].report,
    );
    const [wide, square] = [
      { id: 'v14', number: 14, variation: 'wide' },
      { id: 'v15', number: 15, variation: 'square' },
    ];
    expect(list(chats, [square, main], 'failed')).toEqual({ v15: undefined, v13: 13 });
    expect(list(chats, [square, wide, main])).toEqual({ v15: 15, v14: 14, v13: 13 });
    runs[0].end();
    await turn;
  });

  it('tell the next request which drafts a stopped one left unfinished', async () => {
    const { runs, runAgent } = agent();
    const chats = open([], [], runAgent);
    const first = chats.send(key, ad, { ...request }, at('v13', 13));
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    save('t1', { variation: 'square', moveHead: false }, { id: 'd14', number: 14 }).forEach(runs[0].report);
    chats.stop(key);
    await first;
    const next = chats.send(key, ad, { ...request }, at('v13', 13), undefined, () => 'As it is now.');
    await vi.waitFor(() => expect(runs).toHaveLength(2));
    expect(runs[1].request.instructions).toContain('d14 in variation square');
    runs[1].end();
    await next;
  });

  it('do not call a finished version a draft because a draft without changes was saved from it', async () => {
    const { runs, runAgent } = agent();
    const chats = open([], [], runAgent);
    const first = chats.send(key, ad, { ...request }, at('v13', 13));
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    save('t1', { variation: 'main', moveHead: false }, { id: 'v13', number: 13 }).forEach(runs[0].report);
    chats.stop(key);
    await first;
    const next = chats.send(key, ad, { ...request }, at('v14', 14), undefined, () => 'As it is now.');
    await vi.waitFor(() => expect(runs).toHaveLength(2));
    expect(runs[1].request.instructions).toBe('As it is now.');
    runs[1].end();
    await next;
  });

  it('list a variation made from a render before the panel kept numbers', () => {
    const own = { id: 'own', number: null as unknown as number, variation: 'spanish', parentVersionId: 'v13' };
    const chats = open([]);
    expect(list(chats, [main, own])).toEqual({ v13: 13, own: 14 });
  });

  it('describe the list to a message that took the place of one that had not started', async () => {
    const { runs, runAgent } = agent();
    const chats = open([], [], runAgent);
    let read = () => {};
    const slow = () => new Promise<void>((resolve) => (read = resolve)).then(at('v13', 13));
    void chats.send(key, ad, { ...request }, slow, undefined, () => 'As it was.');
    const message = { shown: { text: 'Bigger', files: [] }, request: { ...request, model: 'opus' } };
    chats.correct(key, ad, message, at('v13', 13), () => 'As it is now.');
    read();
    await new Promise((r) => setTimeout(r, 0));
    read();
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    expect(runs[0].request).toMatchObject({ model: 'opus', instructions: 'As it is now.' });
    runs[0].end();
  });

  it('count a variation made from a render as one result, corrected or not', async () => {
    const own = { id: 'own', number: null as unknown as number, variation: 'spanish', parentVersionId: 'v13' };
    for (const corrected of [false, true]) {
      const all = corrected ? [{ id: 'v14', number: 14, variation: 'spanish', parentVersionId: 'own' }, main, own] : [main, own];
      const { runs, runAgent } = agent();
      const chats = open([], [], runAgent, (_ad, made, missed, add) => {
        expect(missed((corrected ? all : [main, own]) as never[]).map((v) => v.id)).toEqual(corrected ? [] : ['own']);
        return Promise.resolve(corrected ? made : add([{ ...own, message: '' }]));
      });
      list(chats, [main]);
      const turn = chats.send(key, ad, { ...request }, at('v13', 13));
      await vi.waitFor(() => expect(runs).toHaveLength(1));
      runs[0].report({ kind: 'tool', id: 't1', name: 'create_variation', input: { name: 'Spanish', fromVersionId: 'own' } });
      runs[0].report({ kind: 'toolDone', id: 't1', ok: true, text: JSON.stringify({ name: 'spanish', headVersionId: 'own' }) });
      expect(list(chats, [main, own])).toEqual({ v13: 13 });
      if (corrected) save('t2', { variation: 'spanish' }, { id: 'v14', number: 14 }).forEach(runs[0].report);
      list(chats, all);
      runs[0].end();
      await turn;
      expect(list(chats, all)).toEqual({ v13: 13, [corrected ? 'v14' : 'own']: 14 });
      expect(chats.get(key).messages.map((m) => m.role)).toContain('version');
    }
  });

  it('name every draft of the request to its follow-up', async () => {
    const drafts = [
      ...save('t1', { variation: 'square', moveHead: false }, { id: 'd14', number: 14 }),
      ...save('t2', { variation: 'wide', moveHead: false }, { id: 'd15', number: 15 }),
      ...save('t3', { variation: 'wide' }, { id: 'v16', number: 16 }),
    ];
    const { instructions } = await followUp(drafts);
    expect(instructions).toMatch(/\bd14\b.*\bsquare\b/);
    expect(instructions).not.toMatch(/\bd15\b/);
  });

  it('keep the versions of a finished batch in a follow-up, which goes on from the same version', async () => {
    const batch = { id: 'b1', status: 'finished', total: 1, failed: 0, variations: [{ name: 'es', status: 'succeeded', headVersionId: 'v14' }] };
    const made: AgentEvent[] = [
      { kind: 'tool', id: 't1', name: 'create_variation_batch', input: { variations: [{ name: 'es' }] } },
      { kind: 'toolDone', id: 't1', ok: true, text: JSON.stringify(batch) },
    ];
    const next = await followUp(made, at('v13', 13));
    expect(next.instructions).toMatch(/^As it is now\.\n.*keeps its number/);
    expect(next.base).toMatchObject({ id: 'v13', latest: true });
  });

  it('stay in the list while a follow-up reads the versions again', async () => {
    const { runs, runAgent } = agent();
    const chats = open([], [], runAgent);
    const codex = { ...request, agent: 'codex' as const };
    list(chats, [main]);
    let read = () => {};
    let reads = 0;
    const base = async () => {
      if (reads++) await new Promise<void>((resolve) => (read = resolve));
      return at('v13', 13)();
    };
    void chats.send(key, ad, { ...codex }, base);
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    const batch = { id: 'b1', status: 'finished', total: 1, failed: 0, variations: [{ name: 'es', status: 'succeeded', headVersionId: 'v14' }] };
    runs[0].report({ kind: 'tool', id: 't1', name: 'create_variation_batch', input: {} });
    runs[0].report({ kind: 'toolDone', id: 't1', ok: true, text: JSON.stringify(batch) });
    const all = [{ id: 'v14', number: 14, variation: 'es', parentVersionId: 'v13' }, main];
    expect(list(chats, all)).toEqual({ v14: 14, v13: 13 });
    chats.correct(key, ad, { shown: { text: 'Bigger', files: [] }, request: { ...codex } }, base, () => '');
    await new Promise((r) => setTimeout(r, 0));
    expect(runs).toHaveLength(1);
    expect(list(chats, all)).toEqual({ v14: 14, v13: 13 });
    read();
    await vi.waitFor(() => expect(runs).toHaveLength(2));
    const corrected = [{ id: 'v15', number: 15, variation: 'es', parentVersionId: 'v14' }, ...all];
    save('t1', { variation: 'es' }, { id: 'v15', number: 15 }).forEach(runs[1].report);
    expect(list(chats, corrected)).toEqual({ v15: 14, v13: 13 });
    runs[1].end();
  });

  it('describe the list to the agent as it is once the versions are read, and work where the version is', async () => {
    const { runs, runAgent } = agent();
    const chats = open([], [], runAgent);
    const read = () => Promise.resolve({ version: { id: 'v9', number: 9, variation: 'square' } as never, latest: true, newest: 9 });
    void chats.send(key, ad, { ...request }, read, undefined, (where, base) => where.variation + ' from ' + base?.version?.id);
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    expect(runs[0].request).toMatchObject({ instructions: 'square from v9', target: { variation: 'square' }, base: { variation: 'square' } });
    expect(chats.target(key)?.variation).toBe('square');
    runs[0].end();
  });

  it('do not take the version of someone else for one of the request after Blitframe refused a save', async () => {
    const { runs, runAgent } = agent();
    let missed: string[] = ['?'];
    const theirs = { id: 'v14', number: 14, variation: 'main', message: 'Update' };
    const chats = open([], [], runAgent, (_ad, made, of) => {
      missed = of([theirs, main] as never[]).map((v) => v.id);
      return Promise.resolve(made);
    });
    const turn = chats.send(key, ad, { ...request }, at('v13', 13));
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    runs[0].report({ kind: 'tool', id: 't1', name: 'save_version', input: { variation: 'main' } });
    runs[0].report({ kind: 'toolDone', id: 't1', ok: false, text: 'head_moved: The variation has a newer version.' });
    runs[0].end();
    await turn;
    expect(missed).toEqual([]);
  });

  it('tell Claude that a message it takes in while it works continues the request', async () => {
    const taken: string[] = [];
    let end = () => {};
    const chats = open([], [], () => ({
      done: new Promise<void>((resolve) => (end = resolve)),
      cancel: () => end(),
      steer: (text) => !!taken.push(text),
    }));
    const turn = chats.send(key, ad, { ...request }, at('v13', 13));
    await new Promise((r) => setTimeout(r, 0));
    chats.correct(key, ad, { shown: { text: 'Bigger', files: [] }, request: { ...request, prompt: 'Bigger' } }, at('v13', 13), () => '');
    expect(taken).toEqual([expect.stringMatching(/keeps its number.*\n\nBigger$/s)]);
    end();
    await turn;
  });

  it('start a new request for a message sent after the agent gave its answer', async () => {
    const { runs, runAgent } = agent();
    const chats = open([], [], (r, report) => ({ ...runAgent(r, report), answered: () => true }));
    void chats.send(key, ad, { ...request, prompt: 'Make it red' }, at('v13', 13));
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    chats.correct(key, ad, { shown: { text: 'Now bigger', files: [] }, request: { ...request, prompt: 'Now bigger' } }, at('v13', 13), () => '');
    await vi.waitFor(() => expect(runs).toHaveLength(2));
    expect(runs[1].request.prompt).toBe('Now bigger');
    runs[1].end();
  });

  it('start a new request for a message sent after Stop, while the stopped one is ending', async () => {
    const { runs, runAgent } = agent();
    let read = () => {};
    const slow = () => new Promise<void>((resolve) => (read = resolve)).then(at('v13', 13));
    const green = { shown: { text: 'Make it green', files: [] }, request: { ...request, prompt: 'Make it green' } };
    const loading = open([], [], runAgent);
    void loading.send(key, ad, { ...request }, slow);
    loading.stop(key);
    loading.correct(key, ad, green, at('v13', 13), () => '');
    read();
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    expect(runs[0].request.prompt).toBe('Make it green');
    let close = () => {};
    const working = open([], [], (r, report) =>
      runs.length > 1 ? runAgent(r, report) : { ...runAgent(r, report), cancel: () => (close = runs[1].end), steer: () => true },
    );
    void working.send(key, ad, { ...request }, at('v13', 13));
    await vi.waitFor(() => expect(runs).toHaveLength(2));
    working.stop(key);
    working.correct(key, ad, { ...green, request: { ...green.request } }, at('v13', 13), () => '');
    close();
    await vi.waitFor(() => expect(runs).toHaveLength(3));
    expect(runs[2].request.prompt).toBe('Make it green');
    expect(working.get(key).messages.map((m) => m.role)).toEqual(['user', 'stopped', 'user']);
    runs.forEach((r) => r.end());
  });

  it('pass the whole request on when another agent takes it over', async () => {
    for (const [first, second] of [
      ['claude', 'codex'],
      ['codex', 'claude'],
    ] as const) {
      const { runs, runAgent } = agent();
      const chats = open([], [], (r, report) => ({ ...runAgent(r, report), steer: () => r.agent === 'claude' }));
      const say = (text: string, to: 'claude' | 'codex') => ({
        shown: { text, files: [] },
        request: { ...request, agent: to, model: to, prompt: text },
      });
      void chats.send(key, ad, say('Make it red', first).request, at('v13', 13));
      await vi.waitFor(() => expect(runs).toHaveLength(1));
      runs[0].report({ kind: 'session', id: 's' });
      chats.correct(key, ad, say('Make it bigger', first), at('v13', 13), () => '');
      await vi.waitFor(() => expect(runs).toHaveLength(first === 'codex' ? 2 : 1));
      runs[runs.length - 1].report({ kind: 'session', id: 's' });
      const before = runs.length;
      chats.correct(key, ad, say('Make it slower', second), at('v13', 13), () => '');
      await vi.waitFor(() => expect(runs).toHaveLength(before + 1));
      expect(runs[before].request.prompt).toMatch(/red[^]*bigger[^]*slower/);
      runs[before].end();
    }
  });

  it('do not repeat what a follow-up before it asked for when another agent gets the next one', async () => {
    const { runs, runAgent } = agent();
    let close = () => {};
    const chats = open([], [], (r, report) => ({ ...runAgent(r, report), cancel: () => (close = runs[0].end) }));
    const say = (prompt: string, to: 'claude' | 'codex') => ({
      shown: { text: prompt, files: [] },
      request: { ...request, agent: to, model: to, prompt },
    });
    void chats.send(key, ad, say('Make it blue', 'codex').request, at('v13', 13));
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    runs[0].report({ kind: 'session', id: 's' });
    chats.correct(key, ad, say('Add a logo', 'codex'), at('v13', 13), () => '');
    chats.correct(key, ad, say('Make the title bigger', 'claude'), at('v13', 13), () => '');
    close();
    await vi.waitFor(() => expect(runs).toHaveLength(2));
    runs[1].end();
    await vi.waitFor(() => expect(runs).toHaveLength(3));
    expect(runs.map((r) => r.request.prompt)).toEqual(['Make it blue', 'Add a logo', 'Make the title bigger']);
    runs[2].end();
  });

  it('tell an agent that takes over all that was asked, also when its message waited behind another', async () => {
    const { runs, runAgent } = agent();
    let close = () => {};
    const chats = open([], [], (r, report) => ({ ...runAgent(r, report), cancel: () => (close = runs[runs.length - 1].end) }));
    const say = (prompt: string, to: 'claude' | 'codex') => ({
      shown: { text: prompt, files: [] },
      request: { ...request, agent: to, model: to, prompt },
    });
    void chats.send(key, ad, say('Make it blue', 'codex').request, at('v13', 13));
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    runs[0].report({ kind: 'session', id: 's' });
    chats.correct(key, ad, say('Add a logo', 'codex'), at('v13', 13), () => '');
    chats.correct(key, ad, say('Make the title bigger', 'claude'), at('v13', 13), () => '');
    close();
    await vi.waitFor(() => expect(runs).toHaveLength(2));
    runs[1].report({ kind: 'session', id: 's' });
    chats.correct(key, ad, say('Make it slower', 'codex'), at('v13', 13), () => '');
    close();
    await vi.waitFor(() => expect(runs).toHaveLength(3));
    expect(runs[2].request).toMatchObject({ agent: 'claude', prompt: expect.stringMatching(/blue[^]*logo[^]*bigger$/) });
    runs[2].end();
  });

  it('remember the version a request first started from, whatever its follow-ups start from', async () => {
    const { runs, runAgent } = agent();
    const chats = open([], [], runAgent);
    void chats.send(key, ad, { ...request }, at('v13', 13));
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    save('t1', { variation: 'main' }, { id: 'v14', number: 14 }).forEach(runs[0].report);
    chats.correct(key, ad, { shown: { text: 'Bigger', files: [] }, request: { ...request, prompt: 'Bigger' } }, at('v14', 14), () => '');
    await vi.waitFor(() => expect(runs).toHaveLength(2));
    expect(runs[1].request.base?.id).toBe('v14');
    expect(chats.startOf(key)).toBe('v13');
    runs[1].end();
  });

  it('remember the version that was selected for a request, also when it starts from a newer one', async () => {
    const { runs, runAgent } = agent();
    const chats = open([], [], runAgent);
    void chats.send(key, ad, { ...request }, async () => ({ ...(await at('v14', 14)()), selected: 'v13' }));
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    expect(runs[0].request.base?.id).toBe('v14');
    expect(chats.startOf(key)).toBe('v13');
    runs[0].end();
  });

  it('start from the version that is selected when the last of the waiting messages is written', async () => {
    const { runs, runAgent } = agent();
    let close = () => {};
    const chats = open([], [], (r, report) => ({ ...runAgent(r, report), cancel: () => (close = runs[0].end) }));
    const say = (prompt: string) => ({ shown: { text: prompt, files: [] }, request: { ...request, prompt } });
    void chats.send(key, ad, { ...request }, at('v13', 13));
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    chats.stop(key);
    chats.correct(key, ad, say('Make it green'), at('v13', 13), () => '');
    chats.correct(key, ad, say('And bigger'), at('v12', 12), () => '');
    close();
    await vi.waitFor(() => expect(runs).toHaveLength(2));
    expect(runs[1].request).toMatchObject({ base: { id: 'v12' }, prompt: expect.stringMatching(/green[^]*bigger/) });
    runs[1].end();
  });

  it('give a message that has not reached the agent back to the composer on Stop', async () => {
    const { runs, runAgent } = agent();
    let close: () => void = () => undefined;
    const chats = open([], [], (r, report) => ({ ...runAgent(r, report), cancel: () => (close = runs[runs.length - 1].end) }));
    const say = (text: string) => ({ shown: { text, files: ['logo.png'] }, request: { ...request, prompt: text }, files: [file] });
    const file = { path: 'C:/logo.png', upload: 'u1', failed: false };
    const turn = chats.send(key, ad, { ...request, prompt: 'Make it blue' }, at('v13', 13));
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    chats.correct(key, ad, say('And a bigger logo'), at('v13', 13), () => '');
    expect(chats.held(key).map((q) => q.shown.text)).toEqual(['And a bigger logo']);
    chats.stop(key);
    expect(chats.draft('w-1/p-1/main')).toMatchObject({ text: 'And a bigger logo', files: [file] });
    chats.editDraft(chats.draft('w-1/p-1/main'), { text: '', files: [] });
    chats.correct(key, ad, say('Make it green'), at('v13', 13), () => '');
    chats.stop(key);
    expect(chats.draft('w-1/p-1/main')).toMatchObject({ text: 'Make it green', files: [file] });
    close();
    await turn;
    expect(runs).toHaveLength(1);
    expect(chats.get(key).messages.map((m) => m.role)).toEqual(['user', 'stopped']);
  });

  it('start a new request after a follow-up was stopped', async () => {
    const { runs, runAgent } = agent();
    let close: () => void = () => undefined;
    const chats = open([], [], (r, report) => ({ ...runAgent(r, report), cancel: () => (close = runs[runs.length - 1].end) }));
    const say = (text: string) => ({ shown: { text, files: [] }, request: { ...request, prompt: text } });
    void chats.send(key, ad, { ...request, prompt: 'Make it blue' }, at('v13', 13));
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    save('t1', { variation: 'main' }, { id: 'v14', number: 14 }).forEach(runs[0].report);
    chats.correct(key, ad, say('And a bigger logo'), at('v14', 14), () => '');
    chats.stop(key);
    chats.correct(key, ad, say('Now a green one'), at('v14', 14), () => '');
    close();
    await vi.waitFor(() => expect(runs).toHaveLength(2));
    expect(runs[1].request.prompt).toBe('Now a green one');
    expect(runs[1].request.instructions).toBe('');
    expect(chats.get(key).messages.map((m) => m.role)).toEqual(['user', 'steps', 'version', 'stopped', 'user']);
    runs[1].end();
  });

  it('give a message that waited for an upload back to the composer on Stop', async () => {
    const { runs, runAgent } = agent();
    const chats = open([], [], runAgent);
    const adKey = 'w-1/p-1/main';
    const turn = chats.send(key, ad, { ...request }, at('v13', 13));
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    chats.waitForUpload(adKey, 'c1', { shown: { text: 'Use this one', files: [] }, request: { ...request, prompt: 'Use this one' } });
    chats.finishUpload(adKey, false, { ad, key: adKey, instructions: () => '', before: at('v14', 14) });
    expect(chats.held(key).map((q) => q.shown.text)).toEqual(['Use this one']);
    chats.stop(key);
    await turn;
    expect(chats.draft(adKey).text).toBe('Use this one');
    expect(runs).toHaveLength(1);
  });

  it('tell a follow-up what the request before it saved', async () => {
    expect((await followUp([])).instructions).toBe('As it is now.');
    const told = (await followUp(save('t1', { variation: 'main' }, { id: 'v14', number: 14 }))).instructions;
    expect(told).toMatch(/^As it is now\.\n.*keeps its number/);
  });
});

describe('what the agent is doing', () => {
  it('follows it between steps, and is forgotten once a step starts', async () => {
    let report: (e: AgentEvent) => void = () => undefined;
    let finish = () => {};
    const chats = open([], [], (_request, onEvent) => {
      report = onEvent;
      return { done: new Promise<void>((resolve) => (finish = resolve)), cancel: () => finish() };
    });
    const turn = chats.send(key, ad, { ...request }, () => Promise.resolve(undefined));
    await new Promise((r) => setTimeout(r, 0));
    expect(chats.doing(key)).toBe('working');
    report({ kind: 'doing', what: 'thinking' });
    expect(chats.doing(key)).toBe('thinking');
    report({ kind: 'tool', id: 't1', name: 'Bash', input: {} });
    expect(chats.doing(key)).toBe('working');
    finish();
    await turn;
    expect(chats.get(key).messages.map((m) => m.role)).toEqual(['user', 'steps']);
  });
});
