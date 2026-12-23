import { supportText } from './support';
import { Previews } from './Previews';
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import type { AgentInfo } from '../../core/agent/detect';
import { ApiError } from '../../core/blitframe/api';
import type { Published } from '../../core/blitframe/publish';
import type { Folder, Project, Version } from '../../core/blitframe/types';
import { VersionIndex, type ListedVersion, type Loaded } from '../../core/blitframe/versions';
import type { CompositionInfo, CompositionList } from '../../shared/bridge';
import { errorMessage, useConnection, useMenu, usePanelWidth, useStored } from '../hooks';
import { useImports } from '../import/useImports';
import type { Link } from '../export/useExports';
import { Icon } from '../components/Icon';
import { Mark } from '../components/Mark';
import { useServices } from '../services';
import { AdMenu } from './AdMenu';
import { AdsHome } from './AdsHome';
import { DeleteDialog } from './DeleteDialog';
import { MoveDialog } from './MoveDialog';
import { NewProjectDialog } from './NewProjectDialog';
import { ProjectsHome } from './ProjectsHome';
import { folderError, foldersRefused, OTHER, type OpenFolder } from './openFolder';
import { AgentsPanel } from './AgentsPanel';
import { UploadDialog } from './UploadDialog';
import { UploadTask, type Upload } from './UploadTask';
import { VersionsPanel, type Linked } from './VersionsPanel';
import { useRenders } from './useRenders';
import { ChatView, instructions } from './ChatView';
import { adKeyOf, conversationKey, Chats, useChats, type AdRef, type MadeVersion, type TurnBase } from './chats';
import { newestIn, split, variationTitle, versionRows, type Results, type VersionRow } from './turnResults';
import { cap } from './stepText';
import { shownNumber } from './versionNumbers';

// A compact split leaves 260px for chat and 240px for versions, including the divider.
const SIDE_BY_SIDE = 500;
const SIDE_WIDTH = 360;
const SIDE_MIN = 240;
const LIST_HEIGHT = 100;
const LIST_MIN = 56;

interface Toast {
  text: string;
  id: number;
  error?: boolean;
  action?: { label: string; run: () => void };
}

const UNTITLED = 'Untitled Composition';

// An untitled ad takes its name from the first thing asked of it, so making one never stops to ask for a name.
const nameFrom = (text: string) => {
  const words = text.replace(/\s+/g, ' ').trim().split(' ');
  let name = '';
  for (const w of words) {
    if ((name + ' ' + w).trim().length > 40) break;
    name = (name + ' ' + w).trim();
  }
  name = name || text.trim().slice(0, 40);
  return name.charAt(0).toUpperCase() + name.slice(1);
};

// A version the list has not read yet is older than one just made, so it is read first and gets its number first.
const addVersion = async (index: VersionIndex, version: Version, variation: string) => {
  const whole = index.loaded !== 'part';
  index.add(version, variation);
  if (whole && index.loaded === 'part') await index.refresh().catch(() => undefined);
};

interface Versions {
  key: string;
  all: ListedVersion[] | null;
  complete: boolean;
  failed: boolean;
  loaded: Loaded;
}

// The list once a version was added to it. One with a gap says so and keeps the rows it had.
const listed = (now: Versions | null, key: string, index: VersionIndex): Versions => {
  const { all, loaded } = index;
  const before = loaded === 'part' && now?.key === key ? now : null;
  return before?.all ? { ...before, failed: true, loaded } : { key, all, complete: true, failed: loaded === 'failed' || !!before?.failed, loaded };
};

// Busy, out of reach or signed out; anything else is Blitframe's answer.
const isPassing = (err: unknown) => !(err instanceof ApiError) || err.status === 401 || err.status === 429 || err.status >= 500;

const sameAd = (a: AdRef | null, b: AdRef | null) => !!a && !!b && a.projectId === b.projectId;

// Everything that touches Blitframe. Signed in, it starts from the workspace's ads: open one to watch its versions and ask the agent
// for changes, make a new one, or upload a composition from After Effects. Chats and uploads keep running while the person moves on.
export function BlitframeView({ visible, onOpenReport }: { visible: boolean; onOpenReport: (path: string) => void }) {
  const services = useServices();
  const { host, history, blitframe } = services;
  const connection = useConnection();
  const width = usePanelWidth();
  const [project, setProject] = useState<CompositionList | null>(null);
  const [projectRead, setProjectRead] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [savedWidth, setSavedWidth] = useStored('blitframe.sideWidth', SIDE_WIDTH);
  const [savedHeight, setSavedHeight] = useStored('blitframe.listHeight', LIST_HEIGHT);
  const [stored, setStored] = useStored<(AdRef & { workspaceId: string }) | null>('blitframe.openAd', null);
  const [storedFolder, setStoredFolder] = useStored<(OpenFolder & { workspaceId: string }) | null>('blitframe.openFolder', null);
  const [drag, setDrag] = useState<number | null>(null);
  const [versions, setVersions] = useState<Versions | null>(null);
  const indexes = useRef(new Map<string, VersionIndex>());
  const [versionsTick, setVersionsTick] = useState(0);
  const [homeTick, setHomeTick] = useState(0);
  const [agents, setAgents] = useState<AgentInfo[] | null>(null);
  const [checkingAgents, setCheckingAgents] = useState(false);
  const [selected, setSelected] = useState<{ id: string; play: boolean; pinned?: boolean; auto?: boolean } | null>(null);
  const [transcript, setTranscript] = useState<{ key: string; text: string } | null>(null);
  const [historyReset, setHistoryReset] = useState(0);
  const side = useRef<HTMLElement>(null);
  const refreshHistory = useCallback(() => setVersionsTick((t) => t + 1), []);
  const [toast, setToast] = useState<Toast | null>(null);
  const [fresh, setFresh] = useState<Record<string, { text: string; ad: AdRef }>>({});
  const [tasks, setTasks] = useState<Upload[]>([]);
  const nextUpload = useRef(0);
  const [localId, setLocalId] = useState<string | null>(null);
  const [uploadOpen, setUploadOpen] = useState<number | true | false>(false);
  const [discarding, setDiscarding] = useState<AdRef | null>(null);
  const [creating, setCreating] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [waitingId, setWaitingId] = useState<string | null>(null);
  const [seenProject, setSeenProject] = useState<string | null | undefined>(undefined);
  const [suggested, setSuggested] = useState<AdRef | null>(null);
  const [deleting, setDeleting] = useState<{ ads: AdRef[]; busy: boolean; error: string | null } | null>(null);
  const [moving, setMoving] = useState<{ list: Project[]; from: OpenFolder; busy: boolean; error: string | null } | null>(null);
  const [removing, setRemoving] = useState<{ folder: Folder; busy: boolean; error: string | null } | null>(null);
  const [naming, setNaming] = useState(false);
  const [picked, setPicked] = useState<ReadonlyMap<string, Project>>(new Map());
  const deleted = useRef(new Set<string>());
  const [othersOpen, setOthersOpen, othersRoot] = useMenu<HTMLDivElement>();
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const afterEffects = useRef<Promise<unknown>>(Promise.resolve());
  const opening = useRef(new Set<string>());

  const signedIn = connection.status === 'signedIn';
  const workspaceId = signedIn ? connection.identity.workspaceId : '';
  const [pickedIn, setPickedIn] = useState(workspaceId);
  if (pickedIn !== workspaceId) {
    setPickedIn(workspaceId);
    setPicked(new Map());
    setMoving(null);
    setDeleting(null);
    setRemoving(null);
    setNaming(false);
  }
  const [refusedIn, setRefusedIn] = useState<string | null>(null);
  const refused = signedIn && refusedIn === workspaceId;
  const folder: OpenFolder | null = !refused && storedFolder && storedFolder.workspaceId === workspaceId ? storedFolder : null;
  const uploads = tasks.filter((u) => u.workspaceId === workspaceId);
  const uploadFor = (projectId: string) => uploads.find((u) => u.ad.projectId === projectId || u.status.importingProjectId === projectId);
  const local = uploads.find((u) => u.ad.projectId === localId);
  const opened = local?.ad ?? (stored && stored.workspaceId === workspaceId ? stored : null);
  const currentUpload = uploads.find((u) => sameAd(u.ad, opened));
  const adRef = useRef(opened);
  adRef.current = opened;
  const wide = width >= SIDE_BY_SIDE;
  // Give chat just over half of a narrow panel. Keep the user's saved split for wider layouts.
  const maxSide = Math.min(720, width - Math.min(306, Math.round(width * 0.52)));
  const clampWidth = (w: number) => Math.round(Math.max(SIDE_MIN, Math.min(w, maxSide)));
  const clampHeight = (h: number) => Math.round(Math.min(Math.max(h, LIST_MIN), Math.max(LIST_MIN, window.innerHeight * 0.6)));
  const sideWidth = clampWidth(wide && drag !== null ? drag : savedWidth);
  const chatWidth = wide ? width - sideWidth - 1 : width;
  const versionsWidth = wide ? sideWidth : width;
  const listHeight = clampHeight(!wide && drag !== null ? drag : savedHeight);

  const notify = (text: string, more: Partial<Toast> = {}) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast({ text, id: Date.now(), ...more });
    toastTimer.current = setTimeout(() => setToast(null), more.action ? 8000 : 4000);
  };

  const refreshId = useRef(0);
  const refresh = useCallback(async (): Promise<CompositionList | null> => {
    if (services.exporter.busy) return null;
    const id = ++refreshId.current;
    try {
      const data = await host.compositions();
      if (id === refreshId.current) {
        setProject(data);
        setProjectRead('ready');
      }
      return data;
    } catch {
      if (id === refreshId.current) setProjectRead('failed');
      return null;
    }
  }, [host, services.exporter]);

  const readForPicker = () => {
    setProjectRead('loading');
    void refresh();
  };

  const showPicker = (id: number | true = true) => {
    setUploadOpen(id);
    readForPicker();
  };

  const imports = useImports();
  const polling = useRef(false);
  const poll = useEffectEvent(async () => {
    if (imports.busy || services.exporter.busy || polling.current) return;
    polling.current = true;
    const id = refreshId.current;
    try {
      const info = await host.projectInfo();
      if (id !== refreshId.current) return;
      if (
        !project ||
        projectRead !== 'ready' ||
        info.documentId !== project.documentId ||
        info.project !== project.project ||
        info.projectFolder !== project.projectFolder ||
        info.itemCount !== project.itemCount
      ) {
        await refresh();
      } else if (info.activeId !== project.activeId) {
        setProject({ ...project, activeId: info.activeId });
      }
    } catch {
      // AE can be busy with its own modal window. Try on the next poll.
    } finally {
      polling.current = false;
    }
  });

  useEffect(() => {
    if (!visible || !signedIn) return;
    void refresh();
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    const timer = setInterval(() => void poll(), 2000);
    return () => {
      window.removeEventListener('focus', onFocus);
      clearInterval(timer);
    };
  }, [visible, signedIn, imports.busy, refresh]);

  const checkAgents = useCallback(async () => {
    setCheckingAgents(true);
    try {
      setAgents(await services.agents(true));
    } catch {
      setAgents([]);
    }
    setCheckingAgents(false);
  }, [services]);

  useEffect(() => {
    if (!visible || !signedIn) return;
    let gone = false;
    let checking = false;
    let last = 0;
    const refreshClients = () => {
      if (checking || Date.now() - last < 60000) return;
      last = Date.now();
      checking = true;
      services
        .agents()
        .then((found) => {
          if (!gone) setAgents(found);
        })
        .catch(() => {
          if (!gone) setAgents((old) => old ?? []);
        })
        .finally(() => {
          checking = false;
        });
    };
    refreshClients();
    window.addEventListener('focus', refreshClients);
    const timer = setInterval(refreshClients, 300000);
    return () => {
      gone = true;
      window.removeEventListener('focus', refreshClients);
      clearInterval(timer);
    };
  }, [visible, signedIn, services]);

  useEffect(() => () => void (toastTimer.current && clearTimeout(toastTimer.current)), []);

  // An upload sent again from the Export tab lands while this tab is hidden.
  const [shown, setShown] = useState(visible);
  if (shown !== visible) {
    setShown(visible);
    if (visible) {
      setHomeTick((t) => t + 1);
      setVersionsTick((t) => t + 1);
    }
  }

  const comps = project?.items ?? [];
  const linkById = history.linksFor(project, workspaceId);
  const linkOf = (c: CompositionInfo) => linkById(c.id);
  const chatKey = opened ? conversationKey(workspaceId, opened) : '';
  const projectId = opened?.projectId ?? '';
  const previews = useMemo(() => new Previews(blitframe, projectId), [blitframe, projectId]);
  const chatsRef = useRef<Chats | null>(null);
  const indexOf = useCallback(
    (id: string, workspace = workspaceId) => {
      const key = workspace + '/' + id;
      let index = indexes.current.get(key);
      if (!index) {
        index = new VersionIndex(blitframe, id, () => chatsRef.current?.keptIn(key + '/main') ?? (() => undefined));
        indexes.current.set(key, index);
      }
      return index;
    },
    [blitframe, workspaceId],
  );

  useEffect(() => {
    if (!visible || !chatKey || localId) return;
    const controller = new AbortController();
    const { signal } = controller;
    const index = indexOf(projectId);
    index
      .refresh(signal, (all) => {
        if (!signal.aborted)
          setVersions((current) =>
            current?.key === chatKey && current.complete ? current : { key: chatKey, all, complete: false, failed: false, loaded: 'part' },
          );
      })
      .then((all) => {
        if (!signal.aborted)
          setVersions({
            key: chatKey,
            all: index.failed && !all.length ? null : all,
            complete: true,
            failed: index.failed > 0,
            loaded: index.loaded,
          });
      })
      .catch((err) => {
        if (signal.aborted) return;
        console.warn('versions: ' + errorMessage(err));
        // Keep a loaded page usable when only a background refresh failed.
        setVersions((current) =>
          current?.key === chatKey && current.all ? current : { key: chatKey, all: null, complete: true, failed: true, loaded: 'part' },
        );
      });
    return () => controller.abort();
  }, [visible, chatKey, projectId, localId, versionsTick, indexOf]);

  const currentVersions = versions?.key === chatKey ? versions : null;

  const openFolder = (f: OpenFolder | null) => {
    setPicked(new Map());
    setStoredFolder(f && { id: f.id, name: f.name, workspaceId });
  };

  const settleFolder = useEffectEvent((f: OpenFolder | null) => {
    if (f ? f.id !== folder?.id || f.name !== folder?.name : folder) openFolder(f);
  });
  const folderId = folder?.id;
  useEffect(() => {
    if (!visible || !signedIn || refused || localId || (!projectId && folderId === undefined)) return;
    const controller = new AbortController();
    const { signal } = controller;
    const settle = async () => {
      const at = projectId ? ((await blitframe.getProject(projectId, signal)).folderId ?? null) : folderId;
      const all = await blitframe.listFolders(signal);
      const found = at === null ? OTHER : (all.find((f) => f.id === at) ?? null);
      if (!signal.aborted) settleFolder(found);
    };
    settle().catch((err) => {
      if (signal.aborted) return;
      if (foldersRefused(err)) setRefusedIn(workspaceId);
      else console.warn('project: ' + errorMessage(err));
    });
    return () => controller.abort();
  }, [visible, signedIn, refused, workspaceId, localId, projectId, folderId, blitframe]);

  // While it is away the list gets old: no version is numbered from it until it is read again.
  const leaveList = () => setVersions((old) => old && { ...old, loaded: 'part' });

  const goHome = () => {
    leaveList();
    setSelected(null);
    setLocalId(null);
    setStored(null);
  };

  const openAd = (a: AdRef, workspace = workspaceId) => {
    setSuggested(null);
    leaveList();
    // A new upload has no server id until import succeeds. Never persist its local id.
    const temporary = a.projectId.startsWith('upload-');
    setLocalId(temporary ? a.projectId : null);
    setStored(temporary ? null : { projectId: a.projectId, name: a.name, variation: 'main', workspaceId: workspace });
    setSelected(null);
    setEditingName(false);
    setFresh(({ [a.projectId]: _seen, ...rest }) => rest);
    imports.clear();
  };

  // A version's number in its composition's list, for one that may not be on screen.
  const numberIn = (a: AdRef, v: { id: string; number?: number }, workspace = workspaceId) => shownNumber(listOf(a, workspace).numbers, v);

  // ponytail: one request per version, six at a time; a batch render call if a turn of a thousand versions strains this.
  // A version is asked for once: the save and the end of its turn both come here, and each ask is a paid render.
  const asked = useRef(new Set<string>());
  // Those still to be asked for are kept, for After Effects can close first.
  const unasked = (workspace: string) => services.store.get<Record<string, string>>('renders.' + workspace, {});
  const keepUnasked = (projectId: string, ids: string[], workspace: string) =>
    ids.length && services.store.set('renders.' + workspace, { ...unasked(workspace), ...Object.fromEntries(ids.map((id) => [id, projectId])) });
  const dropUnasked = (ids: string[], workspace: string) =>
    services.store.set('renders.' + workspace, Object.fromEntries(Object.entries(unasked(workspace)).filter(([id]) => !ids.includes(id))));
  const renderNew = (projectId: string, ids: string[], workspace = workspaceId) => {
    const fresh = ids.filter((id) => !asked.current.has(id));
    if (!fresh.length) return;
    keepUnasked(projectId, fresh, workspace);
    fresh.forEach((id) => {
      asked.current.add(id);
      renders.expect(id, null);
    });
    const answered = (id: string) => dropUnasked([id], workspace);
    const failed = (id: string, error?: string) => {
      asked.current.delete(id);
      renders.expect(id, undefined, error);
    };
    const ask = async () => {
      for (let id = fresh.shift(); id; id = fresh.shift()) await askFor(id);
    };
    const isElsewhere = () => {
      const { current } = services.connection;
      return current.status !== 'signedIn' || current.identity.workspaceId !== workspace;
    };
    const askFor = async (id: string) => {
      for (let tries = 1; ; tries++)
        try {
          if (isElsewhere()) return failed(id);
          if (deleted.current.has(projectId)) return answered(id);
          const { items } = await services.blitframe.listRenders(projectId, undefined, id);
          const known = items.find((r) => r.format !== 'frames' && r.status !== 'failed');
          renders.expect(id, (known ?? (await services.blitframe.render(id))).id);
          return answered(id);
        } catch (err) {
          if (isElsewhere()) return failed(id);
          if (!isPassing(err)) answered(id);
          if (!isPassing(err) || tries === 30) return failed(id, errorMessage(err));
          await new Promise((resolve) => setTimeout(resolve, 2000));
        }
    };
    void Promise.all(Array.from({ length: 6 }, ask)).then(refreshHistory);
  };
  const renderNewRef = useRef(renderNew);
  renderNewRef.current = renderNew;
  useEffect(() => {
    if (!workspaceId) return;
    const waiting = Object.entries(services.store.get<Record<string, string>>('renders.' + workspaceId, {}));
    for (const projectId of new Set(waiting.map(([, id]) => id)))
      renderNewRef.current(
        projectId,
        waiting.flatMap(([id, of]) => (of === projectId ? [id] : [])),
      );
  }, [services, workspaceId]);

  const ended = async (
    a: AdRef,
    made: Results,
    missed: (all: ListedVersion[], unread?: boolean) => MadeVersion[],
    add: (found: MadeVersion[]) => Results,
    workspace: string,
  ): Promise<Results> => {
    if (deleted.current.has(a.projectId)) return { ...made, variations: [], versions: [], pending: [], failed: 0 };
    const index = indexOf(a.projectId, workspace);
    // What no answer named can only be found now.
    const until = Date.now() + 3000;
    let unread = false;
    const read = (): Promise<ListedVersion[]> =>
      index.refresh().catch((err) => {
        unread = Date.now() > until || !isPassing(err);
        return unread ? index.all : new Promise((resolve) => setTimeout(resolve, 2000)).then(read);
      });
    const all = await read();
    const known = new Set([
      ...made.versions.map((v) => v.id),
      ...made.variations.map((v) => v.headVersionId),
      ...chats.recorded(conversationKey(workspace, a)),
    ]);
    const found = missed(all, unread).filter((v) => !known.has(v.id));
    const group = add(found.map((v) => ({ id: v.id, number: v.number, message: v.message, variation: v.variation })));
    const { finals } = split(group, (id) => index.get(id));
    renderNew(
      a.projectId,
      finals.filter((v) => index.get(v.id)?.renderable !== false).map((v) => v.id),
      workspace,
    );
    refreshHistory();
    const { numbers } = listOf(a, workspace);
    const [newest] = finals
      .map((v) => ({ id: v.id, number: shownNumber(numbers, v), saved: v.number ?? 0 }))
      .sort((x, y) => (y.number ?? Infinity) - (x.number ?? Infinity) || y.saved - x.saved);
    if (!newest) return group;
    newestMade.current = { ad: a, id: newest.id, at: Date.now() };
    setHomeTick((t) => t + 1);
    const one = finals.length === 1;
    const named = one && newest.number ? 'Version ' + newest.number : one ? 'A new version' : '';
    const text = one ? named + ' ready' : finals.length + ' versions ready';
    if (sameAd(adRef.current, a)) {
      setVersions({ key: conversationKey(workspace, a), all, complete: true, failed: unread || index.failed > 0, loaded: index.loaded });
      setHistoryReset((n) => n + 1);
      setSelected({ id: newest.id, play: true, auto: true });
      notify(one ? named + ' is ready' : finals.length + ' versions are ready');
    } else {
      setFresh((f) => ({ ...f, [a.projectId]: { text, ad: a } }));
      notify(one ? named + ' of ' + a.name + ' is ready' : finals.length + ' versions of ' + a.name + ' are ready', {
        action: { label: 'Open', run: () => openAd(a, workspace) },
      });
    }
    return group;
  };
  // The version a person sent or restored takes the player, unless they chose another one while it was on its way.
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const selectMade = (id: string, before: typeof selected) => setSelected((old) => (old === before || old?.auto ? { id, play: true } : old));
  const newestMade = useRef<{ ad: AdRef; id: string; at: number } | null>(null);
  const endedRef = useRef(ended);
  endedRef.current = ended;
  const currentRef = useRef<VersionRow | null>(null);
  const landed = async (a: AdRef, ids: string[], workspace: string) => {
    if (deleted.current.has(a.projectId)) return;
    const index = indexOf(a.projectId, workspace);
    const fresh = ids.filter((id) => !asked.current.has(id));
    fresh.forEach((id) => renders.expect(id, null));
    keepUnasked(a.projectId, fresh, workspace);
    const read = await index.refresh().then(
      () => true,
      () => false,
    );
    const adKey = conversationKey(workspace, a);
    const recovered = chats.recover(adKey, index.all);
    const hidden = new Set(chats.hidden(adKey, index.all, (id) => index.get(id)));
    const saved = [...ids, ...recovered.filter((id) => !hidden.has(id))];
    // Numbers are given in the order versions land, on screen or not.
    listOf(a, workspace);
    const broken = fresh.filter((id) => index.get(id)?.renderable === false);
    broken.forEach((id) => renders.expect(id, undefined));
    dropUnasked(broken, workspace);
    if (sameAd(adRef.current, a)) {
      // On screen together with its number, or the version it corrects would be gone until the list is read again.
      if (read) setVersions((now) => listed(now, adKey, index));
      // A new row on top must not move the selection: a follow-up message would then go to another variation and restart the turn.
      setSelected((old) => old ?? (currentRef.current ? { id: currentRef.current.id, play: false, auto: true } : null));
    }
    refreshHistory();
    renderNew(
      a.projectId,
      saved.filter((id) => index.get(id)?.renderable !== false),
      workspace,
    );
  };
  const landedRef = useRef(landed);
  landedRef.current = landed;
  const chats = useMemo(
    () =>
      new Chats(
        services,
        (...turn) => endedRef.current(...turn),
        (...saved) => void landedRef.current(...saved),
      ),
    [services],
  );
  chatsRef.current = chats;
  useChats(chats);
  const working = chats.working();

  const all = currentVersions?.all ?? null;
  // From the list on screen: the index can be ahead of it, and a correction would hide a row before its own is there.
  const byId = useMemo(() => new Map((all ?? []).map((v) => [v.id, v])), [all]);
  const hiddenKey = all && chatKey ? JSON.stringify(chats.hidden(chatKey, all, (id) => byId.get(id))) : '[]';
  const originKey = all && chatKey ? JSON.stringify(chats.origins(chatKey)) : '[]';
  const hidden = useMemo(() => new Set(JSON.parse(hiddenKey) as string[]), [hiddenKey]);
  const numbers = chatKey ? chats.numbers(chatKey, all ?? [], (id) => byId.get(id), all ? currentVersions!.loaded : 'part') : null;
  const shownVersions = useMemo(
    () => all && versionRows(all, hidden, new Map(JSON.parse(originKey) as [string, string][]), numbers),
    [all, hidden, originKey, numbers],
  );
  const rowsById = useMemo(() => new Map((shownVersions ?? []).map((v) => [v.id, v])), [shownVersions]);
  // A version the agent corrected gives its place, and its selection, to the correction.
  const rowOf = (id: string) => {
    const number = hidden.has(id) ? numbers?.given[id] : undefined;
    return rowsById.get(id) ?? (number ? shownVersions?.find((v) => v.number === number) : undefined);
  };
  const current = (selected && rowOf(selected.id)) ?? newestIn(shownVersions ?? []) ?? null;
  currentRef.current = current;
  const ad: AdRef | null = opened && { ...opened, variation: local ? opened.variation : (current?.variation ?? 'main') };
  const mixed = useMemo(() => {
    const shapes = new Set((shownVersions ?? []).flatMap((v) => (v.composition ? [(v.composition.width / v.composition.height).toFixed(3)] : [])));
    return shapes.size > 1;
  }, [shownVersions]);
  const renders = useRenders(visible && ad && !local ? ad.projectId : null, versionsTick, shownVersions, current?.id);

  const pickResult = (id: string) => {
    const row = rowOf(id);
    if (!row) {
      notify(
        indexOf(projectId).get(id)
          ? 'A later version replaced that one in the Versions list.'
          : currentVersions?.complete && !currentVersions.failed
            ? 'That version is no longer in this composition.'
            : 'Versions are still loading.',
      );
      return;
    }
    setSelected({ id: row.id, play: false, pinned: true });
    setHistoryReset((n) => n + 1);
  };
  const listOf = (a: AdRef, workspace = workspaceId) => {
    const index = indexOf(a.projectId, workspace);
    const adKey = conversationKey(workspace, a);
    const find = (id: string) => index.get(id);
    const numbers = chats.numbers(adKey, index.all, find, index.loaded);
    return { numbers, rows: versionRows(index.all, new Set(chats.hidden(adKey, index.all, find)), new Map(chats.origins(adKey)), numbers) };
  };
  const baseFor = (a: AdRef, picked?: VersionRow) => {
    // The list on screen can be behind Blitframe: unless an older version was chosen, the work goes on from the latest of the variation.
    const newest = !!picked && newestIn(shownVersions ?? [], picked.variation)?.id === picked.id;
    return async () => {
      const index = indexOf(a.projectId);
      await index.refresh();
      const version = ((newest || !picked) && index.latest(picked?.variation ?? a.variation)) || (picked && (index.get(picked.id) ?? picked));
      if (!version && index.loaded !== 'all') throw new Error('No version could be read.');
      return {
        version,
        latest: version?.id === index.latest(version?.variation)?.id,
        selected: picked?.id,
        newest: index.latest()?.number ?? 0,
        partial: index.loaded !== 'all',
        variations: index.variations,
      };
    };
  };

  const nowRef = useRef({ baseFor });
  nowRef.current = { baseFor };
  // For a message that waits for a request to end: the newest result of that one, or else the version selected when it was sent.
  const baseThen = (a: AdRef, picked?: VersionRow) => {
    const sent = Date.now();
    const from = baseFor(a, picked);
    return async () => {
      await new Promise((resolve) => setTimeout(resolve));
      const made = newestMade.current;
      const row = made && sameAd(made.ad, a) && made.at >= sent && listOf(a).rows.find((v) => v.id === made.id);
      return row ? nowRef.current.baseFor(a, row)() : from();
    };
  };

  // After Effects does one thing at a time, so its work waits for the work before it.
  const inAfterEffects = useCallback(<T,>(fn: () => Promise<T>): Promise<T> => {
    const run = afterEffects.current.then(fn);
    afterEffects.current = run.catch(() => undefined);
    return run;
  }, []);

  // A previous chat message still belongs to the same variation even if
  // the user is previewing another one. Resolve its AE actions independently.
  const linksTo = (projectId?: string) => {
    const linked = new Map<string, Linked>();
    for (const comp of comps) {
      const link = linkOf(comp);
      if (!projectId || link?.projectId !== projectId) continue;
      const prior = linked.get(link.variation)?.comp;
      if (!prior || comp.id === project?.activeId || (prior.id !== project?.activeId && comp.id > prior.id))
        linked.set(link.variation, { comp, versionId: link.versionId, version: link.versionId ? indexOf(projectId).get(link.versionId) : undefined });
    }
    return linked;
  };
  const linked = linksTo(ad?.projectId);
  const hereComp = (ad && linked.get(ad.variation)?.comp) ?? null;
  const describe = (a: AdRef, base?: TurnBase, openId = linksTo(a.projectId).get(a.variation)?.versionId) => {
    const { rows, numbers } = listOf(a);
    const row = (id?: string | null) => rows.find((v) => v.id === id);
    const name = (sameAd(adRef.current, a) && adRef.current?.name) || a.name;
    return instructions(
      { ...a, name },
      {
        empty: !rows.length,
        here: row(openId)?.number ?? null,
        // What a request begins with, such as a draft, can have no row: then no other version is named as the selected one.
        selected: base?.version ? row(base.origin ?? base.version.id) : newestIn(rows, a.variation),
        rows,
        numbers,
        partial: indexOf(a.projectId).loaded === 'part',
      },
    );
  };
  const describeRef = useRef(describe);
  describeRef.current = describe;
  const fromHere = new Set(comps.map((c) => linkOf(c)?.projectId).filter((id): id is string => !!id));

  // Opening another After Effects project, or the panel on one, offers that project's ad when a different one is open. Picking an
  // ad by hand never asks.
  const projectKey = project ? (project.documentId ?? '') + '/' + (project.projectFolder ?? '') + '/' + (project.project ?? '') : null;
  if (signedIn && projectKey !== null && projectKey !== seenProject) {
    setSeenProject(projectKey);
    const mine = project!.items.flatMap((c) => {
      const l = linkOf(c);
      return l ? [{ c, a: { projectId: l.projectId, name: l.projectName, variation: l.variation } }] : [];
    });
    const pick =
      mine.find((m) => m.c.id === project!.activeId) ?? mine.reduce<(typeof mine)[number] | null>((a, m) => (!a || m.c.id > a.c.id ? m : a), null);
    setSuggested(ad && project!.project && pick && !mine.some((m) => m.a.projectId === ad.projectId) ? pick.a : null);
  }

  // number: as the list shows it, when it does.
  const openVersion = (v: ListedVersion, replace: boolean, number?: number) => {
    if (!ad || opening.current.has(v.id)) return;
    const named = number ? 'Version ' + number : 'The version';
    opening.current.add(v.id);
    const a = { ...ad, variation: v.variation };
    const old = replace ? linked.get(a.variation)?.comp : null;
    const oldFolder = old ? (linkOf(old)?.folderId ?? null) : null;
    setWaitingId(v.id);
    void inAfterEffects(async () => {
      setWaitingId(null);
      const p: Project = { id: a.projectId, name: a.name, createdAt: '', headVersionId: null, renderable: null, copiedFromVersionId: null };
      const id = await imports.openBlitframe({ project: p, variation: a.variation, version: v, number });
      const data = await refresh();
      if (id !== null && data?.items.some((c) => c.id === id)) {
        if (old && (await host.replaceComposition(old.id, id, oldFolder).catch(() => false))) {
          // An unsaved project keeps links by composition id alone, which a later project can give to another composition.
          if (!data.projectFolder) history.setLink(data, old.id, null);
          await refresh();
          notify(named + ' replaced ' + old.name);
        } else {
          void host.openComposition(id);
          notify(named + ' is open in After Effects');
        }
      }
      setVersionsTick((t) => t + 1);
    }).finally(() => opening.current.delete(v.id));
  };

  const upload = (comp: CompositionInfo, to: Link) => {
    setUploadOpen(false);
    const target: AdRef =
      to.kind === 'new'
        ? { projectId: 'upload-' + ++nextUpload.current, name: to.name, variation: 'main' }
        : { projectId: to.projectId, name: to.projectName, variation: to.variation };
    const pending = uploadFor(target.projectId);
    if (pending) {
      openAd(pending.ad);
      notify('Finish the current upload before sending another version.');
      return;
    }
    const status = { text: 'Waiting for After Effects', paused: false };
    const link = linkOf(comp);
    const from = (link?.projectId === target.projectId && link.versionId) || undefined;
    const at = folder?.id ?? null;
    const task = {
      ad: target,
      comp,
      to: to.kind === 'new' ? { ...to, folderId: at } : to,
      from,
      folderId: at,
      workspaceId,
      documentId: project?.documentId,
      status,
    };
    setTasks((all) => [...all, task]);
    openAd(target);
  };

  const completeUpload = async (task: Upload, published: Published | null) => {
    const index = published && task.workspaceId === workspaceId ? indexOf(published.projectId) : null;
    if (published && published.version.renderable !== false) keepUnasked(published.projectId, [published.version.id], task.workspaceId);
    if (index && published) await addVersion(index, published.version, task.ad.variation);
    if (published && task.to.kind === 'existing') {
      const a = { ...task.ad, projectId: published.projectId };
      chats.recordVersion(conversationKey(task.workspaceId, a), a, { ...published.version, from: task.from });
    }
    setDiscarding((pending) => (pending === task.ad ? null : pending));
    setTasks((all) => all.filter((u) => u.ad !== task.ad));
    const a = published && { ...task.ad, projectId: published.projectId };
    const here = sameAd(adRef.current, task.ad);
    chats.finishUpload(
      conversationKey(task.workspaceId, task.ad),
      task.to.kind === 'new',
      a && published && task.workspaceId === workspaceId
        ? {
            ad: a,
            key: conversationKey(workspaceId, a),
            instructions: (at, base) => describeRef.current(at, base, published.version.id),
            before: baseFor(a),
          }
        : undefined,
    );
    if (task.to.kind === 'new' && here && !a) goHome();
    if (a && published && published.version.renderable !== false) renderNew(a.projectId, [published.version.id], task.workspaceId);
    if (task.workspaceId !== workspaceId) return;
    if (!published || !a || !index) {
      setHomeTick((t) => t + 1);
      notify(task.status.text === 'Check upload status' ? 'Upload dismissed. Check Compositions for the result.' : 'Upload cancelled');
      return;
    }
    const v = published.version;
    const number = numberIn(a, v);
    const named = number ? 'version ' + number : 'a new version';
    setHomeTick((t) => t + 1);
    setVersionsTick((t) => t + 1);
    if (here) {
      if (task.to.kind === 'new') openAd(a);
      setVersions((now) => listed(now, conversationKey(workspaceId, a), index));
      // Sending one cleared the selection.
      selectMade(v.id, null);
      notify('Sent ' + (v.name || task.comp.name) + ' as ' + named);
    } else {
      setFresh((f) => ({ ...f, [a.projectId]: { text: cap(named) + ' ready', ad: a } }));
      notify('Sent ' + (v.name || task.comp.name) + ' as ' + named + ' of ' + a.name, { action: { label: 'Open', run: () => openAd(a) } });
    }
  };

  const createAd = async () => {
    setCreating(true);
    try {
      const p = await blitframe.createProject(UNTITLED, folder?.id ?? null);
      openAd({ projectId: p.id, name: p.name, variation: 'main' });
      setHomeTick((t) => t + 1);
    } catch (err) {
      notify(errorMessage(err), { error: true });
    }
    setCreating(false);
  };

  const rename = async (typed: string, a: AdRef | null = ad) => {
    setEditingName(false);
    const name = typed.trim();
    if (!a || !name || name === a.name) return;
    try {
      await blitframe.renameProject(a.projectId, name);
      if (sameAd(adRef.current, a)) setStored({ ...a, name, variation: 'main', workspaceId });
      setHomeTick((t) => t + 1);
    } catch (err) {
      notify(errorMessage(err), { error: true });
    }
  };

  const duplicate = async (name: string, versionId: string) => {
    try {
      const p = await blitframe.copyProject(name + ' copy', versionId);
      openAd({ projectId: p.id, name: p.name, variation: 'main' });
      setHomeTick((t) => t + 1);
      notify('Made ' + p.name);
    } catch (err) {
      notify(errorMessage(err), { error: true });
    }
  };

  const restore = async (v: VersionRow) => {
    if (!ad) return;
    const a = { ...ad, variation: v.variation };
    const before = selectedRef.current;
    try {
      const made = await blitframe.restoreVersion(
        a.projectId,
        a.variation,
        v.id,
        'Restored: ' + (v.name || v.message).replace(/^(?:Restored: )+/, ''),
      );
      const index = indexOf(a.projectId);
      if (made.renderable !== false) keepUnasked(a.projectId, [made.id], workspaceId);
      await addVersion(index, made, a.variation);
      if (made.renderable !== false) renderNew(a.projectId, [made.id]);
      if (sameAd(adRef.current, a)) setVersions((now) => listed(now, conversationKey(workspaceId, a), index));
      chats.recordVersion(conversationKey(workspaceId, a), a, { ...made, from: v.id });
      setVersionsTick((t) => t + 1);
      setHomeTick((t) => t + 1);
      if (sameAd(adRef.current, a)) selectMade(made.id, before);
      const number = numberIn(a, made);
      notify('Version ' + v.number + ' is now ' + (number ? 'version ' + number : 'the newest'));
    } catch (err) {
      notify(errorMessage(err), { error: true });
    }
  };

  const unpick = (ids: string[]) => setPicked((old) => new Map([...old].filter(([id]) => !ids.includes(id))));

  const forget = (a: AdRef) => {
    deleted.current.add(a.projectId);
    chats.stopAd(a.projectId);
    chats.forget(workspaceId + '/' + a.projectId + '/');
    for (const c of comps) if (linkOf(c)?.projectId === a.projectId) history.setLink(project, c.id, null);
    setFresh(({ [a.projectId]: _gone, ...rest }) => rest);
    setSuggested((s) => (s?.projectId === a.projectId ? null : s));
    if (adRef.current?.projectId === a.projectId) setStored(null);
  };

  const remove = async () => {
    if (!deleting) return;
    const { ads } = deleting;
    setDeleting({ ads, busy: true, error: null });
    const left = new Set(ads);
    let error: string | null = null;
    for (const a of ads) {
      try {
        await blitframe.deleteProject(a.projectId);
        left.delete(a);
        forget(a);
      } catch (err) {
        const rendering = err instanceof ApiError && err.code === 'renders_active';
        error = rendering
          ? 'A video of ' + (ads.length === 1 ? 'this composition' : a.name) + ' is still rendering. Wait for it to finish, then delete.'
          : errorMessage(err);
        if (!(err instanceof ApiError)) break;
      }
    }
    const gone = ads.filter((a) => !left.has(a));
    if (gone.length) {
      unpick(gone.map((a) => a.projectId));
      setHomeTick((t) => t + 1);
    }
    if (error) {
      setDeleting({ ads: [...left], busy: false, error: gone.length ? 'Deleted ' + gone.length + ' of ' + ads.length + '. ' + error : error });
      return;
    }
    setDeleting(null);
    notify('Deleted ' + (ads.length === 1 ? ads[0].name : ads.length + ' compositions'));
  };

  const move = async (to: OpenFolder) => {
    if (!moving) return;
    const { list, from } = moving;
    setMoving({ list, from, busy: true, error: null });
    const left = new Set(list);
    let error: string | null = null;
    for (const p of list) {
      try {
        await blitframe.moveProject(p.id, to.id);
        left.delete(p);
      } catch (err) {
        error = errorMessage(err);
        if (!(err instanceof ApiError)) break;
      }
    }
    const moved = list.filter((p) => !left.has(p));
    if (moved.length) {
      unpick(moved.map((p) => p.id));
      setHomeTick((t) => t + 1);
    }
    if (error) {
      setMoving({ list: [...left], from, busy: false, error: moved.length ? 'Moved ' + moved.length + ' of ' + list.length + '. ' + error : error });
      return;
    }
    setMoving(null);
    notify('Moved ' + (list.length === 1 ? list[0].name : list.length + ' compositions') + ' to ' + to.name, {
      action: {
        label: 'Open',
        run: () => {
          goHome();
          openFolder(to);
        },
      },
    });
  };

  const renameFolder = async (f: Folder, name: string) => {
    try {
      await blitframe.renameFolder(f.id, name);
      setHomeTick((t) => t + 1);
    } catch (err) {
      notify(folderError(err, name), { error: true });
    }
  };

  const removeFolder = async () => {
    if (!removing) return;
    const { folder: f } = removing;
    if (uploads.some((u) => u.folderId === f.id)) {
      setRemoving({ folder: f, busy: false, error: 'A composition is still uploading to this project. Wait for it to finish, then delete.' });
      return;
    }
    setRemoving({ folder: f, busy: true, error: null });
    try {
      await blitframe.deleteFolder(f.id);
    } catch (err) {
      setRemoving({ folder: f, busy: false, error: errorMessage(err) });
      return;
    }
    setRemoving(null);
    setHomeTick((t) => t + 1);
    notify('Deleted ' + f.name);
  };

  const ready = agents?.some((a) => a.found && a.signedIn && a.command && a.id !== 'gemini') ?? false;
  const section = (content: ReactNode) => (
    <section className="view" role="tabpanel" id="view-blitframe" aria-labelledby="tab-blitframe" hidden={!visible}>
      {tasks.map((task) => (
        <UploadTask
          key={adKeyOf(task.workspaceId, task.ad)}
          upload={task}
          open={task === currentUpload}
          inlineErrors={ready}
          project={project}
          schedule={inAfterEffects}
          refresh={async () => {
            await refresh();
          }}
          onOpenReport={onOpenReport}
          onStatus={(status) => {
            setTasks((all) => all.map((u) => (u.ad === task.ad ? { ...u, status } : u)));
            if (status.paused && !task.status.paused && task.workspaceId === workspaceId && !sameAd(task.ad, ad)) {
              notify(task.ad.name + ' · ' + status.text, { error: true });
            }
          }}
          onComplete={(published) => void completeUpload(task, published)}
          onBack={goHome}
        />
      ))}
      {content}
    </section>
  );

  if (!signedIn) {
    const connecting = connection.status === 'connecting';
    return section(
      <div className="signin" data-signin>
        <Mark large />
        {connecting && connection.finishing ? (
          <h1 role="status">Connecting to Blitframe…</h1>
        ) : connecting ? (
          <>
            <h1 role="status">Continue in your browser</h1>
            <p>If you closed the sign-in tab, restart sign-in to open it again.</p>
            <button
              className="primary"
              onClick={() => {
                services.connection.cancelConnect();
                void services.connection.connect({ chooseWorkspace: connection.chooseWorkspace });
              }}
              data-signin-retry
            >
              Restart sign-in
            </button>
            <button className="link" onClick={() => services.connection.cancelConnect()} data-signin-cancel>
              Cancel
            </button>
          </>
        ) : (
          <>
            <h1>Sign in to Blitframe</h1>
            <p>Create compositions in Blitframe with your AI agent, upload compositions from After Effects, and open their versions here.</p>
            <button className="primary" onClick={() => void services.connection.connect()} data-signin-button>
              Sign in
            </button>
            <p className="faint">Your browser opens to sign in with your Blitframe account.</p>
          </>
        )}
        <p className="signin-local">Export and Import work on this computer without signing in.</p>
      </div>,
    );
  }

  const refOf = (p: Project): AdRef => ({ projectId: p.id, name: p.name, variation: 'main' });
  const openProject = (p: Project) => openAd(uploadFor(p.id)?.ad ?? refOf(p));
  const stateOf = (id: string) => ({
    working: [...working.values()].some((w) => w.projectId === id),
    ready: fresh[id]?.text ?? null,
  });
  const toastView = toast && (
    <div className={'toast' + (toast.error ? ' error' : '')} role="status" key={toast.id} data-toast>
      <Icon name={toast.error ? 'warn' : 'ok'} />
      <span>{toast.text}</span>
      {toast.action && (
        <button
          className="link"
          onClick={() => {
            toast.action!.run();
            setToast(null);
          }}
          data-toast-action
        >
          {toast.action.label}
        </button>
      )}
    </div>
  );

  const deleteDialog = deleting && (
    <DeleteDialog
      title={'Delete ' + (deleting.ads.length === 1 ? deleting.ads[0].name : deleting.ads.length + ' compositions') + '?'}
      text={
        'Every version, size and video of ' +
        (deleting.ads.length === 1 ? 'this composition is deleted with it' : 'these compositions is deleted with them') +
        ". This can't be undone. Compositions in After Effects stay as they are."
      }
      action={deleting.ads.length === 1 ? 'Delete Composition' : 'Delete ' + deleting.ads.length + ' Compositions'}
      busy={deleting.busy}
      error={deleting.error}
      onDelete={() => void remove()}
      onClose={() => setDeleting(null)}
    />
  );

  const folderDialogs = (
    <>
      {moving && (
        <MoveDialog
          title={'Move ' + (moving.list.length === 1 ? moving.list[0].name : moving.list.length + ' compositions')}
          from={moving.from}
          busy={moving.busy}
          error={moving.error}
          onMove={(to) => void move(to)}
          onClose={() => setMoving(null)}
        />
      )}
      {naming && (
        <NewProjectDialog
          onCreated={(f) => {
            setNaming(false);
            openFolder(f);
          }}
          onClose={() => setNaming(false)}
        />
      )}
      {removing && (
        <DeleteDialog
          title={'Delete ' + removing.folder.name + '?'}
          text="Only the project is deleted. Its compositions are kept and move to Other Compositions."
          action="Delete Project"
          busy={removing.busy}
          error={removing.error}
          onDelete={() => void removeFolder()}
          onClose={() => setRemoving(null)}
        />
      )}
    </>
  );

  const dialog = uploadOpen && (
    <UploadDialog
      key={workspaceId + '/' + projectKey + '/' + (projectRead === 'ready' && comps.length > 0)}
      comps={comps}
      readState={projectRead}
      onRetry={readForPicker}
      activeId={typeof uploadOpen === 'number' ? uploadOpen : (project?.activeId ?? null)}
      linkOf={linkOf}
      openAd={ad}
      titleOf={(a) => (sameAd(a, ad) && shownVersions?.find((v) => v.variation === a.variation)?.title) || variationTitle(a.variation)}
      onSend={upload}
      onClose={() => setUploadOpen(false)}
    />
  );

  if (currentUpload?.status.paused && !currentUpload.status.failure) return section(null);

  if (!ad)
    return section(
      <>
        <div className="bf-home">
          {folder || refused ? (
            <AdsHome
              key={workspaceId + '/' + (folder ? (folder.id ?? 'loose') : 'all')}
              folder={folder}
              picked={picked}
              onPick={setPicked}
              onBack={() => openFolder(null)}
              tick={homeTick}
              rendersTick={versionsTick}
              stateOf={stateOf}
              inAfterEffects={fromHere}
              awaited={renders.awaited}
              uploads={folder ? uploads.filter((u) => u.folderId === folder.id) : uploads}
              onOpenUpload={openAd}
              creating={creating}
              onOpen={openProject}
              onNew={() => void createAd()}
              onUpload={() => showPicker()}
              onRename={(p, name) => rename(name, refOf(p))}
              onDuplicate={(p) => p.headVersionId && void duplicate(p.name, p.headVersionId)}
              onMove={(list) => folder && setMoving({ list, from: folder, busy: false, error: null })}
              onDelete={(list) => setDeleting({ ads: list.map(refOf), busy: false, error: null })}
            />
          ) : (
            <ProjectsHome
              key={workspaceId}
              tick={homeTick}
              stateOf={stateOf}
              uploads={uploads}
              onOpen={openFolder}
              onNew={() => setNaming(true)}
              onRename={(f, name) => void renameFolder(f, name)}
              onDelete={(f) => setRemoving({ folder: f, busy: false, error: null })}
              onRefused={() => setRefusedIn(workspaceId)}
            />
          )}
        </div>
        {dialog}
        {deleteDialog}
        {folderDialogs}
        {toastView}
      </>,
    );

  const failure = currentUpload?.status.failure;
  const waiting = chats.draft(chatKey).waiting.length;
  const cancelUpload =
    currentUpload?.status.cancel &&
    (() => {
      const draft = chats.draft(chatKey);
      if (currentUpload.to.kind === 'new' && (draft.waiting.length || draft.text.trim() || draft.files.length)) {
        setDiscarding(currentUpload.ad);
      } else currentUpload.status.cancel?.();
    });
  const poster = current ? renders.posterOf(current) : null;
  const composition = current?.composition;
  const format = currentUpload
    ? aspect(currentUpload.comp.width, currentUpload.comp.height) + ' · ' + clock(currentUpload.comp.duration)
    : composition
      ? aspect(composition.width, composition.height) + ' · ' + clock(composition.durationSeconds)
      : shownVersions
        ? 'No versions yet'
        : '';
  const others = new Map<string, { ad: AdRef; working: boolean; text: string }>();
  for (const w of working.values()) if (w.projectId !== ad.projectId) others.set(w.projectId, { ad: w, working: true, text: 'Working…' });
  for (const f of Object.values(fresh))
    if (!sameAd(f.ad, ad) && !others.has(f.ad.projectId)) others.set(f.ad.projectId, { ad: f.ad, working: false, text: f.text });
  const othersWorking = [...others.values()].filter((o) => o.working).length;

  const startDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    const from = wide ? e.clientX : e.clientY;
    const base = wide ? sideWidth : listHeight;
    let next = base;
    const move = (ev: PointerEvent) => {
      next = wide ? base - (ev.clientX - from) : base + ev.clientY - from;
      setDrag(next);
    };
    const up = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
      setDrag(null);
      if (wide) setSavedWidth(clampWidth(next));
      else setSavedHeight(clampHeight(next));
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
  };

  let content: ReactNode = null;
  if (imports.started)
    content = imports.panel(
      '',
      false,
      <button onClick={() => imports.clear()} data-import-back>
        Back to the chat
      </button>,
    );
  else if (agents && !ready) content = <AgentsPanel agents={agents} checking={checkingAgents} onCheck={() => void checkAgents()} />;

  return section(
    <>
      <div
        className={'bf-body' + (wide ? '' : ' stack')}
        data-mixed={mixed || undefined}
        data-agent-setup={(!imports.started && agents && !ready && !suggested) || undefined}
        data-failed-upload={!!failure || undefined}
        style={{ ['--side' as string]: versionsWidth + 'px' }}
      >
        <div className="bf-head ad-head" data-compact={chatWidth <= 340 || undefined}>
          <button className="quiet ad-back" onClick={goHome} title="All Compositions" data-back>
            <Icon name="back" />
            <span>{chatWidth < 420 ? 'Comps' : 'Compositions'}</span>
          </button>
          <span className="thumb">{poster && <img src={poster} alt="" />}</span>
          <div className="ad-title">
            {editingName ? (
              <input
                className="ad-name-input"
                defaultValue={ad.name}
                aria-label="Composition name"
                autoFocus
                onFocus={(e) => e.target.select()}
                onBlur={(e) => void rename(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                  if (e.key === 'Escape') setEditingName(false);
                }}
                data-ad-name-input
              />
            ) : (
              <AdMenu
                ad={ad}
                folder={folder}
                stateOf={(projectId) =>
                  uploadFor(projectId)?.status.text ??
                  ([...working.values()].some((w) => w.projectId === projectId)
                    ? 'Working…'
                    : fresh[projectId]
                      ? fresh[projectId].text
                      : fromHere.has(projectId)
                        ? 'In After Effects'
                        : null)
                }
                onPick={openProject}
                onRename={currentUpload ? null : () => setEditingName(true)}
                onDuplicate={current ? () => void duplicate(ad.name, current.id) : null}
                onDelete={currentUpload ? null : () => setDeleting({ ads: [ad], busy: false, error: null })}
                onExportChat={
                  chats.list(chatKey).length
                    ? () =>
                        setTranscript({
                          key: chatKey,
                          text: supportText(chats.get(chatKey + '/' + chats.currentId(chatKey)), ad.name, services.supportEnvironment, numbers),
                        })
                    : null
                }
                onAll={goHome}
              />
            )}
            <span className="ad-format muted ellipsis" title={format}>
              {format}
            </span>
          </div>
          <button
            className="icon ad-new"
            disabled={creating}
            onClick={() => void createAd()}
            aria-label="New Composition"
            title="New Composition"
            data-ad-new
          >
            <Icon name="plus" />
          </button>
          {others.size > 0 && (
            <div className="menu-anchor ad-others" ref={othersRoot}>
              <button className="quiet" aria-expanded={othersOpen} onClick={() => setOthersOpen(!othersOpen)} data-ad-others>
                {othersWorking > 0 ? <Icon name="spinner" className="spin" /> : <span className="dot" />}
                <span>{othersWorking > 0 ? othersWorking + ' working' : others.size + ' ready'}</span>
              </button>
              {othersOpen && (
                <div className="menu down" role="menu">
                  {[...others.values()].map((o) => (
                    <button
                      key={o.ad.projectId}
                      role="menuitem"
                      onClick={() => {
                        setOthersOpen(false);
                        openAd(o.ad);
                      }}
                      data-ad-other={o.ad.projectId}
                    >
                      <span className="ellipsis">{o.ad.name}</span>
                      <span className="version">{o.text}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
        <aside
          ref={side}
          className={'bf-side' + (failure ? ' failed' : '')}
          aria-label="Versions"
          data-side
          data-compact={versionsWidth < 360 || undefined}
        >
          <VersionsPanel
            key={chatKey}
            versions={shownVersions}
            complete={!!currentVersions?.complete}
            incomplete={!!currentVersions?.all && currentVersions.failed}
            onRetry={refreshHistory}
            reset={historyReset}
            mixed={mixed}
            pinnedId={selected?.pinned ? selected.id : null}
            loading={!currentVersions && !local}
            empty={
              <p className="error-text" role="alert">
                Couldn’t load versions.{' '}
                <button
                  className="link"
                  onClick={() => {
                    setVersions(null);
                    setVersionsTick((t) => t + 1);
                  }}
                >
                  Retry
                </button>
              </p>
            }
            linked={linked}
            selected={current}
            autoPlay={!!selected?.play}
            busy={false}
            waitingId={waitingId}
            upload={currentUpload}
            onCancelUpload={currentUpload?.status.failure ? undefined : cancelUpload}
            listHeight={wide ? null : listHeight}
            compact={versionsWidth < 300}
            renders={renders}
            previews={previews}
            onSelect={(v, play = true) => setSelected((old) => ({ id: v.id, play, pinned: old?.id === v.id && old.pinned }))}
            onOpen={(v, replace) => openVersion(v, replace, v.number)}
            onOpenUrl={(url) => services.openUrl(url)}
            onUpload={() => showPicker()}
            onRestore={currentUpload ? undefined : (v) => void restore(v)}
            onCopy={(v) => void duplicate(ad.name, v.id)}
            sendName={hereComp?.name ?? null}
            onSend={hereComp ? () => showPicker(hereComp.id) : null}
          />
          {failure && (
            <div className="upload-failure" role="alert" data-upload-failure data-run-item="failed">
              <strong title={failure.message}>
                <Icon name="warn" />
                {currentUpload.status.text}
              </strong>
              <p>{failure.message}</p>
              {waiting > 0 && (
                <p className="muted">
                  {failure.retryLabel === 'Check status'
                    ? 'Messages will wait for confirmation.'
                    : waiting === 1
                      ? 'Your message will run after a successful retry.'
                      : 'Your messages will run in order after a successful retry.'}
                </p>
              )}
              <div>
                <button className="primary" onClick={failure.retry} data-upload-retry>
                  {failure.retryLabel}
                </button>
                <button onClick={cancelUpload} data-upload-dismiss>
                  {failure.retryLabel === 'Check status' ? 'Dismiss' : 'Cancel'}
                </button>
              </div>
            </div>
          )}
        </aside>
        <div
          className="bf-split"
          role="separator"
          aria-orientation={wide ? 'vertical' : 'horizontal'}
          aria-label="Resize the versions"
          title="Drag to resize, double-click to reset"
          onPointerDown={startDrag}
          onDoubleClick={() => (wide ? setSavedWidth(SIDE_WIDTH) : setSavedHeight(LIST_HEIGHT))}
          data-splitter
        />
        <div className="bf-main">
          {suggested && (
            <div className="banner ask" data-ad-suggest>
              <p title={(project?.project ?? '') + ' is from ' + suggested.name}>
                This project is from <strong>{suggested.name}</strong>.
              </p>
              <button onClick={() => openAd(suggested)} title={'Open ' + suggested.name} data-ad-suggest-open>
                Open
              </button>
              <button
                className="icon"
                aria-label="Stay on this composition"
                title="Stay on this composition"
                onClick={() => setSuggested(null)}
                data-ad-suggest-stay
              >
                <Icon name="close" />
              </button>
            </div>
          )}
          {content && <div className="bf-content">{content}</div>}
          {/* Kept, hidden, under the import log: a draft and its attachments outlast an import. */}
          {agents && (shownVersions || currentUpload || !!chats.list(chatKey).length) && (
            <div className="bf-chat" data-compact={chatWidth < 450 || undefined} hidden={!!content}>
              <ChatView
                key={chats.draft(chatKey).key}
                chats={chats}
                adKey={chatKey}
                selection={{
                  version: current?.id,
                  hidden,
                  find: (id) => rowsById.get(id) ?? (hidden.has(id) ? (indexOf(projectId).get(id) as VersionRow | undefined) : undefined),
                  listed: (id) => indexOf(projectId).get(id),
                  number: (v) => rowsById.get(v.id)?.number ?? shownNumber(numbers, indexOf(projectId).get(v.id) ?? v),
                  previews,
                  renders,
                  pick: pickResult,
                  refresh: refreshHistory,
                  renderNew: (ids) => renderNew(ad.projectId, ids),
                }}
                ad={ad}
                empty={!currentUpload && shownVersions?.length === 0}
                upload={currentUpload?.status}
                agents={agents}
                folder={project?.projectFolder ?? null}
                disabled={(!shownVersions && !currentUpload) || !!(uploadFor(ad.projectId) && !currentUpload)}
                linked={linked}
                selected={current ?? undefined}
                chosen={!!selected && !selected.auto}
                baseFor={baseFor}
                baseThen={baseThen}
                describe={(...turn) => describeRef.current(...turn)}
                onFirstMessage={(text) => ad.name === UNTITLED && void rename(nameFrom(text), ad)}
                onOpenVersion={(id, replace) => {
                  const row = rowOf(id);
                  const v = row ?? indexOf(projectId).get(id);
                  if (v) openVersion(v, replace, row?.number);
                  else
                    notify(
                      currentVersions?.complete && !currentVersions.failed
                        ? 'That version is no longer in this composition.'
                        : 'Versions are still loading.',
                      { error: true },
                    );
                }}
              />
            </div>
          )}
        </div>
      </div>
      {dialog}
      {deleteDialog}
      {transcript && transcript.key === chatKey && (
        <div
          className="dialog-backdrop"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              setTranscript(null);
            }
          }}
        >
          <div className="dialog chat-export" role="dialog" aria-modal="true" aria-label="Export chat for support">
            <div className="dialog-head">
              <h2>Export chat for support</h2>
            </div>
            <p>Review the text and remove anything private. This saves a local file. Nothing is sent.</p>
            <textarea
              autoFocus
              aria-label="Chat transcript"
              value={transcript.text}
              onChange={(e) => setTranscript({ ...transcript, text: e.target.value })}
            />
            <div className="dialog-foot">
              <button onClick={() => setTranscript(null)}>Cancel</button>
              <button
                className="primary"
                onClick={() => {
                  try {
                    if (services.saveTranscript(transcript.text)) {
                      setTranscript(null);
                      notify('Chat saved.');
                    }
                  } catch {
                    notify('Could not save the chat. Choose another location.', { error: true });
                  }
                }}
              >
                Save file
              </button>
            </div>
          </div>
        </div>
      )}
      {discarding && currentUpload?.ad === discarding && currentUpload.status.cancel && (
        <div className="dialog-backdrop" onKeyDown={(e) => e.key === 'Escape' && setDiscarding(null)}>
          <div className="dialog" role="alertdialog" aria-modal="true" aria-label="Discard unsent messages?">
            <div className="dialog-head">
              <h2>Discard unsent messages?</h2>
            </div>
            <p>This closes the chat and discards its waiting messages and draft. Your composition stays in After Effects.</p>
            <div className="dialog-foot">
              <button autoFocus onClick={() => setDiscarding(null)}>
                Keep chat
              </button>
              <button className="danger" onClick={currentUpload.status.cancel} data-discard-upload>
                Discard
              </button>
            </div>
          </div>
        </div>
      )}
      {toastView}
    </>,
  );
}

const aspect = (w: number, h: number) => {
  const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
  const d = gcd(w, h) || 1;
  return w / d + ':' + h / d;
};

const clock = (seconds: number) => Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
