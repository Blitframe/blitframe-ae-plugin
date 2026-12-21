import { describe, it, expect, vi } from 'vitest';
import { memoryStore } from '../../src/core/store';
import { Chats, type Message } from '../../src/panel/blitframe/chats';
import type { Results } from '../../src/panel/blitframe/turnResults';
import type { AgentEvent } from '../../src/core/agent/run';
import type { Services } from '../../src/panel/services';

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
    expect(chats.hidden('w-1/p-1/main', all, (id) => all.find((v) => v.id === id) as never)).toEqual(['v2']);
    finish();
    await turn;
  });
});
