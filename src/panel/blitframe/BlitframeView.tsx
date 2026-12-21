import { supportText } from './support';
import { Previews } from './Previews';
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import type { AgentInfo } from '../../core/agent/detect';
import { ApiError } from '../../core/blitframe/api';
import type { Published } from '../../core/blitframe/publish';
import type { Folder, Project } from '../../core/blitframe/types';
import { VersionIndex, type ListedVersion } from '../../core/blitframe/versions';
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
import { VersionsPanel } from './VersionsPanel';
import { useRenders } from './useRenders';
import { ChatView, instructions } from './ChatView';
import { adKeyOf, conversationKey, Chats, useChats, type AdRef } from './chats';
import { split, variationTitle, versionRows, type Results, type VersionRow } from './turnResults';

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
  const [versions, setVersions] = useState<{ key: string; all: ListedVersion[] | null; complete: boolean; failed: boolean } | null>(null);
  const indexes = useRef(new Map<string, VersionIndex>());
  const [versionsTick, setVersionsTick] = useState(0);
  const [homeTick, setHomeTick] = useState(0);
  const [agents, setAgents] = useState<AgentInfo[] | null>(null);
  const [checkingAgents, setCheckingAgents] = useState(false);
  const [selected, setSelected] = useState<{ id: string; play: boolean; pinned?: boolean } | null>(null);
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
  const indexOf = useCallback(
    (id: string) => {
      const key = workspaceId + '/' + id;
      let index = indexes.current.get(key);
      if (!index) {
        index = new VersionIndex(blitframe, id);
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
          setVersions((current) => (current?.key === chatKey && current.complete ? current : { key: chatKey, all, complete: false, failed: false }));
      })
      .then((all) => {
        if (!signal.aborted) setVersions({ key: chatKey, all, complete: true, failed: index.failed > 0 });
      })
      .catch((err) => {
        if (signal.aborted) return;
        console.warn('versions: ' + errorMessage(err));
        // Keep a loaded page usable when only a background refresh failed.
        setVersions((current) => (current?.key === chatKey && current.all ? current : { key: chatKey, all: null, complete: true, failed: true }));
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

  const goHome = () => {
    setSelected(null);
    setLocalId(null);
    setStored(null);
  };

  const openAd = (a: AdRef) => {
    setSuggested(null);
    // A new upload has no server id until import succeeds. Never persist its local id.
    const temporary = a.projectId.startsWith('upload-');
    setLocalId(temporary ? a.projectId : null);
    setStored(temporary ? null : { projectId: a.projectId, name: a.name, variation: 'main', workspaceId });
    setSelected(null);
    setEditingName(false);
    setFresh(({ [a.projectId]: _seen, ...rest }) => rest);
    imports.clear();
  };

  // ponytail: one request per version; a batch render call if a turn of a thousand versions strains this.
  // A version is asked for once: the save and the end of its turn both come here, and each ask is a paid render.
  const asked = useRef(new Set<string>());
  const renderNew = (projectId: string, ids: string[]) => {
    const fresh = ids.filter((id) => !asked.current.has(id));
    fresh.forEach((id) => asked.current.add(id));
    void Promise.allSettled(
      fresh.map(async (id) => {
        const { items } = await services.blitframe.listRenders(projectId, undefined, id);
        if (!items.some((r) => r.format !== 'frames' && r.status !== 'failed')) await services.blitframe.render(id);
      }),
    ).then(refreshHistory);
  };

  const ended = async (a: AdRef, made: Results, unsure: string[], before: number): Promise<Results> => {
    if (deleted.current.has(a.projectId)) return { ...made, variations: [], versions: [], pending: [], failed: 0 };
    const index = indexOf(a.projectId);
    const all = await index.refresh().catch(() => index.all);
    const known = new Set([
      ...made.versions.map((v) => v.id),
      ...made.variations.map((v) => v.headVersionId),
      ...chats.recorded(conversationKey(workspaceId, a)),
    ]);
    const found = all.filter((v) => v.number > before && unsure.includes(v.variation) && !known.has(v.id));
    const group = {
      ...made,
      versions: [...made.versions, ...found.map((v) => ({ id: v.id, number: v.number, message: v.message, variation: v.variation }))],
    };
    const { finals } = split(group, (id) => index.get(id));
    renderNew(
      a.projectId,
      finals.filter((v) => index.get(v.id)?.renderable !== false).map((v) => v.id),
    );
    refreshHistory();
    const newest = finals[finals.length - 1];
    if (!newest) return group;
    setHomeTick((t) => t + 1);
    const one = finals.length === 1;
    const named = one && newest.number ? 'Version ' + newest.number : one ? 'A new version' : '';
    const text = one ? named + ' ready' : finals.length + ' versions ready';
    if (sameAd(adRef.current, a)) {
      setVersions({ key: conversationKey(workspaceId, a), all, complete: true, failed: index.failed > 0 });
      setHistoryReset((n) => n + 1);
      setSelected({ id: newest.id, play: true });
      notify(one ? named + ' is ready' : finals.length + ' versions are ready');
    } else {
      setFresh((f) => ({ ...f, [a.projectId]: { text, ad: a } }));
      notify(one ? named + ' of ' + a.name + ' is ready' : finals.length + ' versions of ' + a.name + ' are ready', {
        action: { label: 'Open', run: () => openAd(a) },
      });
    }
    return group;
  };
  const endedRef = useRef(ended);
  endedRef.current = ended;
  const currentRef = useRef<VersionRow | null>(null);
  const landed = async (a: AdRef, ids: string[]) => {
    if (deleted.current.has(a.projectId)) return;
    const index = indexOf(a.projectId);
    await index.refresh().catch(() => undefined);
    // A new row on top must not move the selection: a follow-up message would then go to another variation and restart the turn.
    if (sameAd(adRef.current, a)) setSelected((old) => old ?? (currentRef.current ? { id: currentRef.current.id, play: false } : null));
    refreshHistory();
    renderNew(
      a.projectId,
      ids.filter((id) => index.get(id)?.renderable !== false),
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
  useChats(chats);
  const working = chats.working();

  const all = currentVersions?.all ?? null;
  const hiddenKey = all && chatKey ? JSON.stringify(chats.hidden(chatKey, all, (id) => indexOf(projectId).get(id))) : '[]';
  const originKey = all && chatKey ? JSON.stringify(chats.origins(chatKey)) : '[]';
  const hidden = useMemo(() => new Set(JSON.parse(hiddenKey) as string[]), [hiddenKey]);
  const shownVersions = useMemo(
    () => all && versionRows(all, hidden, new Map(JSON.parse(originKey) as [string, string][])),
    [all, hidden, originKey],
  );
  const rowsById = useMemo(() => new Map((shownVersions ?? []).map((v) => [v.id, v])), [shownVersions]);
  const current = (selected && rowsById.get(selected.id)) ?? shownVersions?.[0] ?? null;
  currentRef.current = current;
  const ad: AdRef | null = opened && { ...opened, variation: local ? opened.variation : (current?.variation ?? 'main') };
  const mixed = useMemo(() => {
    const shapes = new Set((shownVersions ?? []).flatMap((v) => (v.composition ? [(v.composition.width / v.composition.height).toFixed(3)] : [])));
    return shapes.size > 1;
  }, [shownVersions]);
  const renders = useRenders(visible && ad && !local ? ad.projectId : null, versionsTick, shownVersions, current?.id);

  const pickResult = (id: string) => {
    if (!rowsById.has(id)) {
      notify(
        indexOf(projectId).get(id)
          ? 'A later version replaced that one in the Versions list.'
          : currentVersions?.complete && !currentVersions.failed
            ? 'That version is no longer in this composition.'
            : 'Versions are still loading.',
      );
      return;
    }
    setSelected({ id, play: false, pinned: true });
    setHistoryReset((n) => n + 1);
  };
  const baseFor = (a: AdRef, picked?: VersionRow) => async () => {
    const index = indexOf(a.projectId);
    await index.refresh();
    const latest = index.latest(a.variation);
    const version = picked ?? latest;
    return version && { version, latest: version.id === latest?.id, newest: index.latest()!.number, variations: index.variations };
  };

  // After Effects does one thing at a time, so its work waits for the work before it.
  const inAfterEffects = useCallback(<T,>(fn: () => Promise<T>): Promise<T> => {
    const run = afterEffects.current.then(fn);
    afterEffects.current = run.catch(() => undefined);
    return run;
  }, []);

  // A previous chat message still belongs to the same variation even if
  // the user is previewing another one. Resolve its AE actions independently.
  const linked = new Map<string, { comp: CompositionInfo; versionId: string | null }>();
  for (const comp of comps) {
    const link = linkOf(comp);
    if (!ad || !link || link.projectId !== ad.projectId) continue;
    const prior = linked.get(link.variation)?.comp;
    if (!prior || comp.id === project?.activeId || (prior.id !== project?.activeId && comp.id > prior.id)) {
      linked.set(link.variation, { comp, versionId: link.versionId });
    }
  }
  const hereComp = (ad && linked.get(ad.variation)?.comp) ?? null;
  const hereNumber = (variation: string) => rowsById.get(linked.get(variation)?.versionId ?? '')?.number ?? null;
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

  const openVersion = (v: ListedVersion, replace: boolean) => {
    if (!ad || opening.current.has(v.id)) return;
    opening.current.add(v.id);
    const a = { ...ad, variation: v.variation };
    const old = replace ? linked.get(a.variation)?.comp : null;
    const oldFolder = old ? (linkOf(old)?.folderId ?? null) : null;
    setWaitingId(v.id);
    void inAfterEffects(async () => {
      setWaitingId(null);
      const p: Project = { id: a.projectId, name: a.name, createdAt: '', headVersionId: null, renderable: null, copiedFromVersionId: null };
      const id = await imports.openBlitframe({ project: p, variation: a.variation, version: v });
      const data = await refresh();
      if (id !== null && data?.items.some((c) => c.id === id)) {
        if (old && (await host.replaceComposition(old.id, id, oldFolder).catch(() => false))) {
          // An unsaved project keeps links by composition id alone, which a later project can give to another composition.
          if (!data.projectFolder) history.setLink(data, old.id, null);
          await refresh();
          notify('Version ' + v.number + ' replaced ' + old.name);
        } else {
          void host.openComposition(id);
          notify('Version ' + v.number + ' is open in After Effects');
        }
        imports.clear();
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

  const completeUpload = (task: Upload, published: Published | null) => {
    setDiscarding((pending) => (pending === task.ad ? null : pending));
    setTasks((all) => all.filter((u) => u.ad !== task.ad));
    const a = published && { ...task.ad, projectId: published.projectId };
    const here = sameAd(adRef.current, task.ad);
    const listed = a && published && task.workspaceId === workspaceId ? indexOf(a.projectId).add(published.version, a.variation) : null;
    chats.finishUpload(
      conversationKey(task.workspaceId, task.ad),
      task.to.kind === 'new',
      a && published && task.workspaceId === workspaceId
        ? {
            ad: a,
            key: conversationKey(workspaceId, a),
            instructions: () => {
              const rows = versionRows(indexOf(a.projectId).all, new Set(), new Map());
              const latest = rows.find((v) => v.variation === a.variation);
              return instructions(a, { empty: false, here: published.version.number, selected: latest, rows });
            },
            before: baseFor(a),
          }
        : undefined,
    );
    if (task.to.kind === 'new' && here && !a) goHome();
    if (task.workspaceId !== workspaceId) return;
    if (!published || !a || !listed) {
      setHomeTick((t) => t + 1);
      notify(task.status.text === 'Check upload status' ? 'Upload dismissed. Check Compositions for the result.' : 'Upload cancelled');
      return;
    }
    const v = published.version;
    const all = listed;
    if (task.to.kind === 'existing') chats.recordVersion(conversationKey(workspaceId, a), a, { ...v, from: task.from });
    setHomeTick((t) => t + 1);
    setVersionsTick((t) => t + 1);
    if (v.renderable !== false) renderNew(a.projectId, [v.id]);
    if (here) {
      if (task.to.kind === 'new') openAd(a);
      setVersions({ key: conversationKey(workspaceId, a), all, complete: true, failed: false });
      setSelected({ id: v.id, play: true });
      notify('Sent ' + (v.name || task.comp.name) + ' as version ' + v.number);
    } else {
      setFresh((f) => ({ ...f, [a.projectId]: { text: 'Version ' + v.number + ' ready', ad: a } }));
      notify('Sent ' + (v.name || task.comp.name) + ' as version ' + v.number + ' of ' + a.name, { action: { label: 'Open', run: () => openAd(a) } });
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
    try {
      const made = await blitframe.restoreVersion(a.projectId, a.variation, v.id, 'Restored version ' + v.number);
      const all = indexOf(a.projectId).add(made, a.variation);
      if (sameAd(adRef.current, a)) setVersions({ key: conversationKey(workspaceId, a), all, complete: true, failed: false });
      chats.recordVersion(conversationKey(workspaceId, a), a, { ...made, from: v.id });
      setVersionsTick((t) => t + 1);
      setHomeTick((t) => t + 1);
      if (sameAd(adRef.current, a)) setSelected({ id: made.id, play: true });
      notify('Version ' + v.number + ' is now version ' + made.number);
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
          onComplete={(published) => completeUpload(task, published)}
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
              stateOf={stateOf}
              inAfterEffects={fromHere}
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
                          text: supportText(chats.get(chatKey + '/' + chats.currentId(chatKey)), ad.name, services.supportEnvironment),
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
            onSelect={(v, play = true) => setSelected((old) => ({ id: v.id, play, pinned: old?.id === v.id && old.pinned }))}
            onOpen={openVersion}
            onOpenUrl={(url) => services.openUrl(url)}
            onUpload={() => showPicker()}
            onRestore={currentUpload ? undefined : (v) => void restore(v)}
            onCopy={(v) => void duplicate(ad.name + ' v' + v.number, v.id)}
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
                  previews,
                  renders,
                  pick: pickResult,
                  refresh: refreshHistory,
                }}
                ad={ad}
                empty={!currentUpload && shownVersions?.length === 0}
                upload={currentUpload?.status}
                agents={agents}
                folder={project?.projectFolder ?? null}
                disabled={(!shownVersions && !currentUpload) || !!(uploadFor(ad.projectId) && !currentUpload)}
                linked={linked}
                hereNumber={hereNumber}
                selected={current ?? undefined}
                rows={shownVersions ?? []}
                baseFor={baseFor}
                onFirstMessage={(text) => ad.name === UNTITLED && void rename(nameFrom(text), ad)}
                onOpenVersion={(id, replace) => {
                  const v = rowsById.get(id) ?? indexOf(projectId).get(id);
                  if (v) openVersion(v, replace);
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
