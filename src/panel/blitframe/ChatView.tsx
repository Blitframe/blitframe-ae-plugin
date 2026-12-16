import { ChatResults, type ChatSelection } from './ChatResults';
import { ResultPreview } from './Previews';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AgentId, AgentInfo } from '../../core/agent/detect';
import type { ModelDiscovery } from '../../core/agent/models';
import { Icon } from '../components/Icon';
import { useMenu } from '../hooks';
import { useServices } from '../services';
import { Markdown } from './markdown';
import { useChats, type AdRef, type Attached, type Chats, type Step, type TurnBase, type TurnRequest } from './chats';
import { nameOf, ProjectFiles } from './ProjectFiles';
import { MediaPreview } from './MediaPreview';
import { split, variationTitle, type Final, type VersionRow } from './turnResults';
import type { UploadStatus } from './UploadTask';

interface Choice {
  agent: AgentId | null;
  picks: Partial<Record<AgentId, { model: string; effort: string }>>;
}

const PLAN: Record<AgentId, string> = { claude: 'Claude', codex: 'ChatGPT', gemini: 'Google' };

const STEP_NAMES: Record<string, string> = {
  create_variation: 'Prepared a version',
  create_variation_batch: 'Started a batch of versions',
  get_variation_batch: 'Checked the versions',
  list_variations: 'Read its versions',
  get_project: 'Read the composition',
  inspect_layers: 'Read its layers',
  get_version: 'Read a version',
  list_versions: 'Read its versions',
  list_project_files: 'Read its files',
  read_file: 'Read a file',
  edit_project: 'Made a new version',
  save_version: 'Saved a version',
  create_upload: 'Prepared a file',
  complete_upload: 'Finished uploading',
  get_file_url: 'Located a file',
  render: 'Started a render',
  get_render: 'Checked the render',
  create_render_link: 'Made a render link',
  list_fonts: 'Looked up fonts',
  get_usage: 'Checked the plan',
  read_docs: 'Read the docs',
  read_data_json_reference: 'Read the format reference',
};

export interface TurnContext {
  empty: boolean;
  here: number | null;
  selected?: VersionRow;
  rows: VersionRow[];
}

const nameVersion = (v: VersionRow) => 'V' + v.number + (v.title ? ' (' + v.title + ')' : '');

export function instructions(ad: AdRef, { empty, here, selected, rows }: TurnContext): string {
  return [
    'You work on compositions in Blitframe through the blitframe MCP tools, as the person signed in to Blitframe for After Effects.',
    'This chat is about the composition "' +
      ad.name +
      '": project ' +
      ad.projectId +
      ', variation ' +
      ad.variation +
      '.' +
      (empty
        ? ' It has no versions yet: write its first data.json from what the user asks for, and save it with save_version.'
        : (selected ? ' The user has ' + nameVersion(selected) + ' selected. A request applies to that version unless it names another one.' : '') +
          (here ? ' Version ' + here + ' of it is open in After Effects.' : '')),
    'Work only on this project.',
    'Never start a render of any kind, including still frames to check your own work, unless the user asks for a render. This overrides any other guidance about checking with renders. Check the motion data instead.',
    'The user sees one list called Versions, with every result as V1, V2, V3 and so on, whichever variation holds it. A request for four results must add exactly four versions to that list.',
    'To change a version, pass its variation explicitly to edit_project. The result is the next version of that variation.',
    'When asked for alternatives, other sizes or several results, make one variation for each result with create_variation or create_variation_batch, from the version it is based on (fromVersionId), and leave that version unchanged. Name it "v", the number of that version, "-" and a short description, such as v2-1x1 or v2-red. If the name is taken, add a short suffix. Check batch completion with get_variation_batch and report partial failures.',
    'Finish and check each result before you save it, and save it once. If you still have to correct your own work, save the correction to the same variation, never to a new one: for each variation, the user sees only the last version saved in a request. For the same reason, never save two separate results to one variation in a request.',
    ...(rows.length
      ? [
          'Newest versions: ' +
            rows
              .slice(0, 40)
              .map(
                (v) =>
                  'V' +
                  v.number +
                  ' = variation ' +
                  v.variation +
                  (v.composition ? ', ' + v.composition.width + 'x' + v.composition.height : '') +
                  (v.from ? ', made from V' + v.from : '') +
                  ', id ' +
                  v.id,
              )
              .join('; ') +
            '.',
        ]
      : []),
    'To change more than text, images or video, never write data.json out in a tool call: edit the working file named in this message with small edits or a script, then save it with save_version, which uploads it and any new files. Only if no working file is named, fetch the selected version with get_file_url and curl. A working file path from an earlier message is stale unless this message names the same path. Read and write it as UTF-8.',
    'When appending a scene, inspect the master sequence and a working neighboring transition. Preserve cadence, overlap, nested timing (shift start, in and out together), controllers and independent product assets. Check BOTH sides of the new transition. The former last scene may have no exit for its price, badge or other elements. Inspect parenting AND keyframes. Make those elements follow the outgoing product as the new one enters, preserving their positions during the hold by converting coordinates to the controller space or matching its motion. Do not just assign a parent index. Leave unrelated scenes unchanged. Check the outgoing, overlap and hold frames against the motion data before saving.',
    'After a save, give the number of each version the user will see and describe the change briefly. Do not mention versions you corrected along the way. Use plain After Effects language for replies, version names and messages. Say version and save a version. Never call a version a head, a variation a branch, or a save a commit, and never send the user to a Variations tab: there is only the Versions list. Keep internal IDs, JSON property names and commands out of user-facing copy. Only claim a visual check when you actually inspected the result.',
    'When you render, give the user the download link, and a render link if they asked to share it.',
  ].join('\n');
}

const IMAGE = /\.(png|jpe?g|gif|webp)$/i;

// An upload serves one edit, within an hour; the agent can also look at the file itself where it is on this computer.
function attachedText(files: Attached[]): string {
  if (!files.length) return '';
  return (
    '\n\nAttached files, with their paths on this computer. To put one in the composition, add it to the working file as an asset whose p is that path and u is empty; save_version uploads it. ' +
    'For a swap through edit_project use its uploadId; each upload serves one edit within an hour. You can read each where it is on this computer.\n' +
    files.map((f) => '- ' + nameOf(f.path) + ': ' + (f.upload ? 'uploadId ' + f.upload : 'not uploaded') + ', ' + f.path).join('\n')
  );
}

// The time now, every second while on.
function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [on]);
  return now;
}

const elapsed = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
};

// A failed read is the agent finding its way and costs nothing; a failed change means the person did not get what they asked for.
const changes = (s: Step) => /(?:^|__|blitframe_)(?:edit_project|save_version|render|create_render_link)$/.test(s.name);

function stepText(s: Step): string {
  if (s.name === 'command' || s.name === 'Bash') return 'Worked on local files';
  if (s.name === 'TodoWrite') return 'Updated the plan';
  if (s.name === 'Read') return 'Read a file';
  if (s.name === 'Write') return 'Saved a file';
  const name = s.name.replace(/^blitframe_/, '');
  return STEP_NAMES[name] ?? cap(name.replace(/_/g, ' '));
}

// The chats with the agent on this computer about one ad. An ad has several; each keeps the agent's own conversation, so a later
// message continues where the last one stopped, and two can run at once since each change is a version of its own.
export function ChatView({
  chats,
  adKey,
  ad,
  empty,
  upload,
  agents,
  folder,
  disabled,
  linked,
  hereNumber,
  selected,
  rows,
  baseFor,
  onFirstMessage,
  onOpenVersion,
  selection,
}: {
  chats: Chats;
  adKey: string;
  ad: AdRef;
  empty: boolean;
  upload?: UploadStatus;
  agents: AgentInfo[];
  folder: string | null;
  disabled: boolean;
  linked: ReadonlyMap<string, { comp: { name: string }; versionId: string | null }>;
  hereNumber: (variation: string) => number | null;
  selected?: VersionRow;
  rows: VersionRow[];
  baseFor: (ad: AdRef, selected?: VersionRow) => () => Promise<TurnBase | undefined>;
  onFirstMessage: (text: string) => void;
  onOpenVersion: (versionId: string, replace: boolean) => void;
  selection: ChatSelection;
}) {
  const services = useServices();
  const { store } = services;
  useChats(chats);
  const ready = agents.filter((a) => a.found && a.signedIn && a.command && a.id !== 'gemini');
  const lastAttachments = useRef<Attached[]>([]);
  const [choice, setChoiceState] = useState<Choice>(() => store.get<Choice>('agent.choice', { agent: null, picks: {} }));
  const agent = ready.find((a) => a.id === choice.agent) ?? ready[0] ?? null;
  const [catalog, setCatalog] = useState<ModelDiscovery & { agent: AgentInfo }>();
  const [reload, setReload] = useState(0);
  const entries = chats.list(adKey);
  const composer = chats.draft(adKey);
  const { text: draft, files, waiting } = composer;
  const failure = upload?.failure;
  const [chatId] = useState(() => chats.currentId(adKey));
  const key = adKey + '/' + chatId;
  const current = chats.get(key);
  const running = chats.running(key);
  const cut = chats.cutOff(key);
  const setDraft = (text: string) => chats.editDraft(composer, { text });
  const setFiles = (update: (all: Attached[]) => Attached[]) => chats.editDraft(composer, { files: update(composer.files) });
  const [addOpen, setAddOpen, addRoot] = useMenu<HTMLDivElement>();
  const [projectFilesOpen, setProjectFilesOpen] = useState(false);
  const now = useNow(running);
  const [dropping, setDropping] = useState(false);
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [pickerOpen, setPickerOpen, pickerRoot] = useMenu<HTMLDivElement>();
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  const setChoice = (next: Choice) => {
    setChoiceState(next);
    store.set('agent.choice', next);
  };

  useEffect(() => {
    if (!agent) return;
    let gone = false;
    services
      .agentModels(agent)
      .catch(() => ({ models: [], outdated: false }))
      .then((found) => {
        if (!gone) setCatalog({ agent, ...found });
      });
    return () => {
      gone = true;
    };
  }, [agent, reload, services]);

  // All result groups use the same space, excluding chat padding and its scrollbar.
  const [resultSpace, setResultSpace] = useState({ width: 0, height: 0, clientWidth: 0, clientHeight: 0 });
  const followLatest = useRef(true);
  useEffect(() => {
    const el = list.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width && height) setResultSpace({ width, height, clientWidth: el.clientWidth, clientHeight: el.clientHeight });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Keep the latest batch in view when docking or resizing, unless the user
  // has scrolled up to read earlier messages.
  useLayoutEffect(() => {
    const el = list.current;
    if (el && followLatest.current && el.lastElementChild?.matches('[data-chat-results]')) el.scrollTop = el.scrollHeight;
  }, [resultSpace]);

  useEffect(() => {
    const el = list.current;
    if (!el) return;
    const last = el.lastElementChild;
    // A large result group can fill the chat. Start at its title and first row.
    const top =
      last?.matches('[data-chat-results]') && last.clientHeight > el.clientHeight
        ? el.scrollTop + last.getBoundingClientRect().top - el.getBoundingClientRect().top
        : el.scrollHeight;
    el.scrollTo({ top: current.messages.length || waiting.length ? top : 0 });
  }, [current.messages, running, waiting, failure]);

  useEffect(() => {
    if (!running) return;
    // Capture phase, so an open dialog or menu is still there to claim the Escape for itself.
    const onKey = (e: KeyboardEvent) => {
      // The view stays mounted under the other tabs, where Escape means something else.
      if (e.key !== 'Escape' || !list.current?.offsetParent || document.querySelector('.dialog-backdrop, dialog[open], .menu')) return;
      const t = e.target as HTMLElement;
      if (t.matches('input, textarea, select') && !t.matches('[data-chat-input]')) return;
      chats.stop(key);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [running, chats, key]);

  const loaded = !!agent && catalog?.agent.id === agent.id && catalog.agent.command === agent.command && catalog.agent.version === agent.version;
  const agentModels = loaded ? catalog.models : [];
  const outdated = loaded && catalog.outdated;
  const pick = agent && (!choice.agent || choice.agent === agent.id) ? choice.picks[agent.id] : undefined;
  const model = agentModels.find((m) => m.family === pick?.model || m.id === pick?.model);
  const efforts = model?.efforts ?? [];
  const effort = pick && efforts.includes(pick.effort) ? pick.effort : '';
  const label = model ? agent?.name + ' · ' + model.name : outdated ? 'Update ' + agent.name : loaded ? 'Choose model' : 'Loading models…';
  const canSend = !!model && !!agent?.command && !disabled && !files.some((f) => f.upload === null && !f.failed);
  const describe = (target: AdRef) => {
    const version = selected?.variation === target.variation ? selected : rows.find((v) => v.variation === target.variation);
    return instructions({ ...target, name: ad.name }, { empty, here: hereNumber(target.variation), selected: version, rows });
  };
  const latest = useRef(describe);
  useEffect(() => {
    latest.current = describe;
  });

  const submit = (typed: string, attached: Attached[]) => {
    const text = typed.trim();
    if (!text || !agent?.command) return false;
    if (!model) {
      setPickerOpen(true);
      return false;
    }
    if (!canSend) return false;
    const shown = { text, files: attached.map((f) => nameOf(f.path)) };
    const request: TurnRequest = {
      command: agent.command,
      agent: agent.id,
      prompt: text + attachedText(attached),
      instructions: upload ? '' : describe(chats.target(key) ?? ad),
      session: current.sessions[agent.id] ?? null,
      model: model.id,
      effort,
      folder: folder ?? services.files.desktop,
    };
    lastAttachments.current = attached;
    if (upload) {
      chats.waitForUpload(adKey, chatId, { shown, request }, attached);
      input.current?.focus();
      return true;
    }
    store.set('chat.last.' + adKey, chatId);
    const target = chats.target(key);
    if (target) chats.correct(key, target, { shown, request }, baseFor(target), () => latest.current(target));
    else {
      if (!entries.length) onFirstMessage(text);
      void chats.send(key, ad, request, baseFor(ad, selected), shown);
    }
    return true;
  };
  const send = (typed: string) => {
    if (!submit(typed, files)) return;
    chats.editDraft(composer, { text: '', files: [] });
    if (input.current) input.current.style.height = '';
  };

  const addFiles = (paths: string[]) => {
    const added = [...new Set(paths)].filter((p) => p && !files.some((f) => f.path === p)).map((path) => ({ path, upload: null, failed: false }));
    setFiles((f) => [...f, ...added]);
    for (const file of added)
      services.blitframe.uploadFile(file.path).then(
        (upload) => setFiles((f) => f.map((x) => (x === file ? { ...x, upload } : x))),
        () => setFiles((f) => f.map((x) => (x === file ? { ...x, failed: true } : x))),
      );
  };
  const lastUser = [...current.messages].reverse().find((m) => m.role === 'user');
  const retryLast = () => {
    if (lastUser?.role !== 'user') return;
    if (!lastUser.files?.length) {
      submit(lastUser.text, []);
      return;
    }
    if (draft || files.length) return;
    setDraft(lastUser.text);
    const previous = lastAttachments.current;
    if (previous.length === lastUser.files.length && previous.every((f, n) => nameOf(f.path) === lastUser.files?.[n])) {
      addFiles(previous.map((f) => f.path));
      input.current?.focus();
    } else setAddOpen(true);
  };
  const last = current.messages[current.messages.length - 1];
  // One spinner at a time: the step's own while it runs, else the working line's.
  const stepRunning = last?.role === 'steps' && last.steps.some((st) => st.state === 'running');

  const versionCard = (v: Final, i: number) => {
    const listed = selection.find(v.id);
    const name = listed?.title ?? variationTitle(v.variation);
    const message = listed ? listed.name || listed.message : v.message;
    const here = linked.get(v.variation);
    const replaceName = here?.comp.name;
    const active = selection.version === v.id;
    return (
      <div className="chat-version" key={i} data-chat-version={v.number}>
        <button
          className="chat-version-pick"
          aria-label={'Select Version ' + v.number + ' in Versions'}
          aria-pressed={active}
          onClick={() => selection.pick(v.id)}
        >
          <ResultPreview id={v.id} renders={selection.renders} previews={selection.previews}>
            {(image) => image}
          </ResultPreview>
          <span className="chat-version-text">
            <strong>Version {v.number}</strong>
            <span className="muted ellipsis" title={[name, message].filter(Boolean).join(' · ')}>
              {name && name + ' · '}
              {message}
            </span>
          </span>
          <Icon name={active ? 'ok' : 'chevronRight'} />
        </button>
        <div className="chat-version-actions">
          {v.id === here?.versionId ? (
            <span className="here">In After Effects</span>
          ) : (
            <>
              {replaceName && (
                <button
                  className="outline"
                  disabled={disabled}
                  onClick={() => onOpenVersion(v.id, true)}
                  title={'Replace ' + replaceName + ' in After Effects with version ' + v.number}
                  data-chat-replace-version
                >
                  <span className="ellipsis">Replace {replaceName}</span>
                </button>
              )}
              <button
                className="outline"
                disabled={disabled}
                onClick={() => onOpenVersion(v.id, false)}
                title="Open it as a new composition in After Effects"
                data-chat-open-version
              >
                {replaceName ? 'Open as new' : 'Open in After Effects'}
              </button>
            </>
          )}
        </div>
      </div>
    );
  };
  const target = chats.target(key);

  return (
    <div
      className={'chat' + (dropping ? ' dropping' : '')}
      onDragOver={(e) => {
        e.preventDefault();
        if (canSend) setDropping(true);
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDropping(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDropping(false);
        if (canSend) addFiles([...e.dataTransfer.files].map((f) => (f as File & { path?: string }).path ?? ''));
      }}
      data-chat
      data-showing-results={(last?.role === 'results' && !files.length) || undefined}
    >
      <div
        className="chat-list"
        ref={list}
        onScroll={({ currentTarget: el }) => {
          // Chromium can report the previous scroll offset against the new dock
          // size before ResizeObserver has had a chance to lay out the cards.
          if (el.clientWidth !== resultSpace.clientWidth || el.clientHeight !== resultSpace.clientHeight) return;
          followLatest.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
        }}
      >
        {current.messages.length === 0 && !waiting.length && (
          <div className="chat-start" data-chat-start>
            <h2>{empty ? 'What should ' + ad.name + ' be?' : 'What should change in ' + ad.name + '?'}</h2>
            <p>
              {failure
                ? 'You can still leave a message. It will wait until the upload succeeds.'
                : upload
                  ? 'Send a message now. It will run as soon as the composition is ready.'
                  : empty
                    ? agent?.name + ' writes the first version in Blitframe from what you describe. Say the format, the length and what it shows.'
                    : agent?.name + ' edits the composition in Blitframe and adds a version to the list. Open it in After Effects when you like it.'}
            </p>
          </div>
        )}
        {current.messages.map((m, i) => {
          if (m.role === 'user')
            return (
              <div className="chat-msg user" key={i} data-chat-msg="user">
                {m.text}
                {!!m.files?.length && (
                  <span className="chat-msg-files">
                    {m.files.map((f, n) => (
                      <span className="pill" key={n}>
                        <Icon name="file" />
                        <span className="ellipsis">{f}</span>
                      </span>
                    ))}
                  </span>
                )}
              </div>
            );
          if (m.role === 'error')
            return (
              <div className="chat-msg error" key={i} data-chat-msg="error">
                {m.text}
                {!running && i === current.messages.length - 1 && lastUser?.role === 'user' && (
                  <>
                    {' '}
                    <button
                      className="link"
                      disabled={!canSend || (!!lastUser.files?.length && !!(draft || files.length))}
                      onClick={retryLast}
                      data-chat-retry
                    >
                      {lastUser.files?.length ? 'Restore request' : 'Try again'}
                    </button>
                  </>
                )}
              </div>
            );
          if (m.role === 'stopped')
            return (
              <div className="chat-msg muted" key={i} data-chat-msg="stopped">
                Stopped
              </div>
            );
          if (m.role === 'agent')
            return (
              <div className="chat-msg agent" key={i} data-chat-msg="agent">
                <Markdown text={m.text} onLink={(url) => services.openUrl(url)} />
              </div>
            );
          if (m.role === 'results') {
            const { finals } = split(m, selection.find);
            if (finals.length === 1 && !m.pending.length && !m.failed) return versionCard(finals[0], i);
            return (
              <ChatResults
                key={key + '/' + i}
                finals={finals}
                selection={selection}
                project={ad.projectId}
                chats={chats}
                chatKey={key}
                results={m}
                space={resultSpace}
              />
            );
          }
          if (m.role === 'version')
            return selection.hidden.has(m.version.id) ? null : versionCard({ ...m.version, variation: m.version.variation ?? 'main' }, i);
          const live = !!running && i === current.messages.length - 1;
          const failed = m.steps.some((s) => s.state === 'failed' && changes(s));
          if (!live && !open.has(i))
            return (
              <button className="chat-steps-line" key={i} onClick={() => setOpen(new Set(open).add(i))} data-chat-steps="folded">
                <Icon name={failed ? 'warn' : 'ok'} />
                <span className="ellipsis" title={stepText(m.steps[m.steps.length - 1])}>
                  {m.steps.length === 1 ? '1 step' : m.steps.length + ' steps'} · {stepText(m.steps[m.steps.length - 1])}
                </span>
                <Icon name="chevronRight" />
              </button>
            );
          return (
            <div className="chat-steps" key={i} data-chat-steps="open">
              {m.steps.map((s) => (
                <div className={'chat-step ' + s.state + (s.state === 'failed' && !changes(s) ? ' harmless' : '')} key={s.id} data-step={s.name}>
                  <Icon
                    name={s.state === 'running' ? 'spinner' : s.state === 'done' ? 'ok' : 'warn'}
                    className={s.state === 'running' ? 'spin' : undefined}
                  />
                  <span className="ellipsis">{stepText(s)}</span>
                  {s.state === 'failed' && s.detail && (
                    <span className="muted ellipsis" title={s.detail}>
                      {s.detail.split('\n')[0]}
                    </span>
                  )}
                </div>
              ))}
              {!live && (
                <button
                  className="link chat-fold"
                  onClick={() => {
                    const next = new Set(open);
                    next.delete(i);
                    setOpen(next);
                  }}
                >
                  Hide steps
                </button>
              )}
            </div>
          );
        })}
        {cut && (
          <div className="chat-msg error" data-chat-cut>
            The panel closed while {agent?.name ?? 'the agent'} was working, so it stopped.{' '}
            <button className="link" disabled={!canSend} onClick={() => submit('Continue', [])} data-chat-continue>
              Continue
            </button>
          </div>
        )}
        {running && (
          <div className="chat-step running" data-chat-working>
            {!stepRunning && <Icon name="spinner" className="spin" />}
            <span>{agent?.name} is working…</span>
            {current.startedAt && <span className="muted">{elapsed(now - current.startedAt)}</span>}
          </div>
        )}
        {waiting.map((q) => (
          <div key={q.id} className="chat-msg user chat-waiting" data-chat-wait>
            <span className="waiting-text" title={q.shown.text}>
              {q.shown.text}
            </span>
            {!!q.files.length && <div className="muted">{q.shown.files.join(' · ')}</div>}
            <div className="waiting-actions">
              <span>{failure ? 'On hold' : 'Waiting for upload'}</span>
              <button
                className="icon"
                title="Remove message"
                aria-label="Remove waiting message"
                onClick={() => chats.editDraft(composer, { waiting: waiting.filter((item) => item.id !== q.id) })}
              >
                <Icon name="close" />
              </button>
            </div>
          </div>
        ))}
      </div>

      <div className="chat-composer">
        <div className="chat-box">
          {files.length > 0 && (
            <div className="chat-files">
              {files.map((f) => (
                <span
                  className={'pill chat-file' + (f.failed ? ' failed' : '')}
                  key={f.path}
                  title={f.failed ? "Couldn't upload " + f.path : f.path}
                  data-chat-file
                >
                  {IMAGE.test(f.path) && f.upload ? (
                    <span className="chat-file-thumb">
                      <MediaPreview path={f.path} />
                    </span>
                  ) : (
                    <Icon name={f.failed ? 'warn' : 'file'} />
                  )}
                  <span className="ellipsis">{nameOf(f.path)}</span>
                  {f.upload === null && !f.failed && <Icon name="spinner" className="spin" />}
                  <button className="icon" aria-label={'Remove ' + nameOf(f.path)} onClick={() => setFiles((all) => all.filter((x) => x !== f))}>
                    <Icon name="close" />
                  </button>
                </span>
              ))}
            </div>
          )}
          <textarea
            ref={input}
            rows={1}
            autoFocus
            placeholder={
              empty
                ? 'Describe the composition'
                : target
                  ? 'Add to this request'
                  : selected
                    ? 'Describe a change to V' + selected.number
                    : 'Describe a change'
            }
            value={draft}
            disabled={disabled}
            onChange={(e) => {
              setDraft(e.target.value);
              // CEP's Chromium has no field-sizing, so the box grows with its text here.
              e.target.style.height = '';
              e.target.style.height = Math.min(e.target.scrollHeight, 140) + 'px';
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send(draft);
              }
              if (e.key === 'ArrowUp' && !draft && lastUser?.role === 'user') {
                e.preventDefault();
                setDraft(lastUser.text);
              }
            }}
            aria-label="Message"
            data-chat-input
          />
          <div className="chat-tools">
            <div className="menu-anchor" ref={addRoot}>
              <button
                className="quiet add-files"
                disabled={disabled}
                onClick={() => setAddOpen(!addOpen)}
                aria-label="Add files"
                aria-expanded={addOpen}
                title="Add files from After Effects or your computer"
                data-chat-add
              >
                <Icon name="plus" />
                <span>Files</span>
              </button>
              {addOpen && (
                <div className="menu up chat-add" role="menu" aria-label="Add files">
                  <button
                    role="menuitem"
                    onClick={() => {
                      setAddOpen(false);
                      setProjectFilesOpen(true);
                    }}
                    data-chat-add-project
                  >
                    <Icon name="film" /> From After Effects project
                  </button>
                  <button
                    role="menuitem"
                    onClick={() => {
                      setAddOpen(false);
                      addFiles(services.chooseFiles('Add files for the agent to use in the composition'));
                    }}
                    data-chat-add-computer
                  >
                    <Icon name="folder" /> From computer
                  </button>
                </div>
              )}
            </div>
            {projectFilesOpen && (
              <ProjectFiles
                attached={files.map((f) => f.path)}
                onClose={() => setProjectFilesOpen(false)}
                onAdd={(paths) => {
                  setProjectFilesOpen(false);
                  addFiles(paths);
                  input.current?.focus();
                }}
              />
            )}
            <div className="menu-anchor chat-agent" ref={pickerRoot}>
              <button
                className="quiet"
                aria-expanded={pickerOpen}
                onClick={() => setPickerOpen(!pickerOpen)}
                title={label}
                aria-label={label}
                data-chat-agent
              >
                <span className={'agent-dot ' + (agent?.id ?? '')} />
                <span className="ellipsis">{label}</span>
                <Icon name="chevronDown" />
              </button>
              {pickerOpen && agent && (
                <div className="menu up chat-picker" role="dialog" aria-label="Agent" data-chat-picker>
                  <p className="colhead">Agent</p>
                  <div className="picker-agents">
                    {agents
                      .filter((a) => a.id !== 'gemini')
                      .map((a) => {
                        const usable = ready.includes(a);
                        return (
                          <button
                            key={a.id}
                            className={a.id === agent.id ? 'picked' : undefined}
                            onClick={() =>
                              usable
                                ? setChoice({ ...choice, agent: a.id })
                                : a.found && a.command
                                  ? services.agentSignIn(a)
                                  : services.openUrl(a.installUrl)
                            }
                            data-pick-agent={a.id}
                          >
                            <strong>{a.name}</strong>
                            <span className={usable ? 'muted' : 'accent'}>
                              {usable ? 'Your ' + PLAN[a.id] + ' plan' : a.found && a.command ? 'Sign in' : 'Install'}
                            </span>
                          </button>
                        );
                      })}
                  </div>
                  <p className="colhead">Model</p>
                  <div className="picker-models">
                    {agentModels.map((m) => (
                      <button
                        key={m.id}
                        className={m.id === (model?.id ?? '') ? 'picked' : undefined}
                        onClick={() =>
                          setChoice({
                            ...choice,
                            agent: agent.id,
                            picks: { ...choice.picks, [agent.id]: { model: m.family, effort: m.efforts.includes(effort) ? effort : '' } },
                          })
                        }
                        data-pick-model={m.id}
                      >
                        <span className="ellipsis">{m.name}</span>
                        <span className="muted ellipsis" title={m.note}>
                          {m.note}
                        </span>
                        {m.id === (model?.id ?? '') && <Icon name="ok" />}
                      </button>
                    ))}
                    {!loaded ? (
                      <p className="faint" role="status">
                        Loading models…
                      </p>
                    ) : (
                      !agentModels.length && (
                        <div role="alert">
                          {outdated
                            ? `Claude Code ${agent.version ?? ''} doesn't offer Opus 5.5 or Fable. Run “claude update” in a terminal, or update the Claude app, then`
                            : `Couldn't load models. Check your sign-in or update ${agent.name}.`}{' '}
                          <button
                            className="link"
                            onClick={() => {
                              setCatalog(undefined);
                              setReload((n) => n + 1);
                            }}
                            data-retry-models
                          >
                            Retry
                          </button>
                        </div>
                      )
                    )}
                  </div>
                  {model && efforts.length > 0 && (
                    <>
                      <p className="colhead">Effort</p>
                      <div className="picker-efforts" role="radiogroup" aria-label="Effort">
                        {efforts.map((e) => (
                          <button
                            key={e}
                            role="radio"
                            aria-checked={effort === e}
                            className={effort === e ? 'on' : undefined}
                            onClick={() => setChoice({ ...choice, picks: { ...choice.picks, [agent.id]: { model: model.family, effort: e } } })}
                            data-pick-effort={e}
                          >
                            {cap(e)}
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
            <span className="spacer" />
            {running && (
              <button className="chat-send stop" onClick={() => chats.stop(key)} aria-label="Stop" title="Stop (Esc)" data-chat-stop>
                <Icon name="stop" />
              </button>
            )}
            {(!running || !!draft.trim()) && (
              <button className="chat-send" disabled={!draft.trim() || !canSend} onClick={() => send(draft)} aria-label="Send" data-chat-send>
                <Icon name="arrowUp" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
