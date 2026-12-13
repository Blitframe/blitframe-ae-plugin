import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import type { AgentInfo } from '../../core/agent/detect';
import { ApiError } from '../../core/blitframe/api';
import type { Published } from '../../core/blitframe/publish';
import type { Page, Project, Version } from '../../core/blitframe/types';
import type { CompositionInfo, CompositionList } from '../../shared/bridge';
import { errorMessage, useConnection, useMenu, usePanelWidth, useStored } from '../hooks';
import { useImports } from '../import/useImports';
import { useExports, type Link } from '../export/useExports';
import { Icon } from '../components/Icon';
import { Mark } from '../components/Mark';
import { useServices } from '../services';
import { AdMenu } from './AdMenu';
import { AdsHome } from './AdsHome';
import { DeleteAdDialog } from './DeleteAdDialog';
import { AgentsPanel } from './AgentsPanel';
import { UploadDialog } from './UploadDialog';
import { VersionsPanel } from './VersionsPanel';
import { useRenders } from './useRenders';
import { ChatView } from './ChatView';
import { adKeyOf, Chats, useChats, type AdRef, type MadeVersion } from './chats';

// Below this width the versions sit above the chat instead of on its right.
const SIDE_BY_SIDE = 600;
const SIDE_WIDTH = 360;
const SIDE_MIN = 280;
const CHAT_MIN = 300;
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

const sameAd = (a: AdRef | null, b: AdRef | null) => !!a && !!b && a.projectId === b.projectId && a.variation === b.variation;

// Everything that touches Blitframe. Signed in, it starts from the workspace's ads: open one to watch its versions and ask the agent
// for changes, make a new one, or upload a composition from After Effects. Chats and uploads keep running while the person moves on.
export function BlitframeView({ visible, onOpenReport }: { visible: boolean; onOpenReport: (path: string) => void }) {
  const services = useServices();
  const { host, history, blitframe } = services;
  const connection = useConnection();
  const width = usePanelWidth();
  const [project, setProject] = useState<CompositionList | null>(null);
  const [savedWidth, setSavedWidth] = useStored('blitframe.sideWidth', SIDE_WIDTH);
  const [savedHeight, setSavedHeight] = useStored('blitframe.listHeight', LIST_HEIGHT);
  const [stored, setStored] = useStored<(AdRef & { workspaceId: string }) | null>('blitframe.openAd', null);
  const [drag, setDrag] = useState<number | null>(null);
  const [versions, setVersions] = useState<{ key: string; page: Page<Version> | null } | null>(null);
  const [versionsTick, setVersionsTick] = useState(0);
  const [homeTick, setHomeTick] = useState(0);
  const [agents, setAgents] = useState<AgentInfo[] | null>(null);
  const [checkingAgents, setCheckingAgents] = useState(false);
  const [selected, setSelected] = useState<{ id: string; play: boolean } | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [fresh, setFresh] = useState<Record<string, { number: number; ad: AdRef }>>({});
  // Uploads in the order After Effects takes them; the first is the one running.
  const [uploads, setUploads] = useState<{ id: number; projectId: string | null; name: string }[]>([]);
  const [uploadOpen, setUploadOpen] = useState<number | true | false>(false);
  const [creating, setCreating] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [waitingId, setWaitingId] = useState<string | null>(null);
  const [seenProject, setSeenProject] = useState<string | null | undefined>(undefined);
  const [suggested, setSuggested] = useState<AdRef | null>(null);
  const [deleting, setDeleting] = useState<{ ad: AdRef; busy: boolean; error: string | null } | null>(null);
  const deleted = useRef(new Set<string>());
  const [othersOpen, setOthersOpen, othersRoot] = useMenu<HTMLDivElement>();
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const afterEffects = useRef<Promise<unknown>>(Promise.resolve());
  const opening = useRef(new Set<string>());

  const signedIn = connection.status === 'signedIn';
  const workspaceId = signedIn ? connection.identity.workspaceId : '';
  const ad: AdRef | null = stored && stored.workspaceId === workspaceId ? stored : null;
  const adRef = useRef(ad);
  adRef.current = ad;
  const wide = width >= SIDE_BY_SIDE;
  const clampWidth = (w: number) => Math.round(Math.min(Math.max(w, SIDE_MIN), Math.max(SIDE_MIN, Math.min(720, window.innerWidth - CHAT_MIN - 6))));
  const clampHeight = (h: number) => Math.round(Math.min(Math.max(h, LIST_MIN), Math.max(LIST_MIN, window.innerHeight * 0.6)));
  const sideWidth = clampWidth(wide && drag !== null ? drag : savedWidth);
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
      if (id === refreshId.current) setProject(data);
      return data;
    } catch {
      return null;
    }
  }, [host, services.exporter]);

  const sentRef = useRef<(published: Published, to: Link, comp: CompositionInfo) => void>(() => undefined);
  const exports = useExports(
    project,
    async () => {
      await refresh();
      setVersionsTick((t) => t + 1);
    },
    onOpenReport,
    (published, to, comp) => sentRef.current(published, to, comp),
  );
  const exportsRef = useRef(exports);
  exportsRef.current = exports;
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
      setAgents(await services.agents());
    } catch {
      setAgents([]);
    }
    setCheckingAgents(false);
  }, [services]);

  useEffect(() => {
    if (!visible || !signedIn) return;
    let gone = false;
    services
      .agents()
      .then((found) => !gone && setAgents(found))
      .catch(() => !gone && setAgents([]));
    return () => {
      gone = true;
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
  const adKey = ad ? adKeyOf(workspaceId, ad) : '';

  useEffect(() => {
    if (!visible || !adKey) return;
    const [, projectId, variation] = adKey.split('/');
    const controller = new AbortController();
    blitframe
      .listVersions(projectId, variation, controller.signal)
      .then((page) => {
        if (!controller.signal.aborted) setVersions({ key: adKey, page });
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        console.warn('versions: ' + errorMessage(err));
        // Keep a loaded page usable when only a background refresh failed.
        setVersions((current) => (current?.key === adKey && current.page ? current : { key: adKey, page: null }));
      });
    return () => controller.abort();
  }, [visible, adKey, versionsTick, blitframe]);

  const currentVersions = versions?.key === adKey ? versions : null;
  const firstPage = currentVersions?.page ?? null;
  const shownVersions = firstPage?.items ?? null;
  const renders = useRenders(visible && ad ? ad.projectId : null, versionsTick, shownVersions, selected?.id ?? shownVersions?.[0]?.id);

  const openAd = (a: AdRef) => {
    setSuggested(null);
    setStored({ projectId: a.projectId, name: a.name, variation: a.variation, workspaceId });
    setSelected(null);
    setEditingName(false);
    setFresh(({ [a.projectId]: _seen, ...rest }) => rest);
    imports.clear();
    exports.dismiss();
  };

  const renderNow = (versionId: string) => void renders.render(versionId).finally(() => setVersionsTick((t) => t + 1));

  // A finished chat turn renders what it made, whether or not its ad is open.
  const ended = async (a: AdRef, made: MadeVersion[] | null, before: number): Promise<MadeVersion | null> => {
    if (deleted.current.has(a.projectId)) return null;
    let v = made?.[made.length - 1] ?? null;
    if (!made) {
      const newest = (await blitframe.listVersions(a.projectId, a.variation, undefined, { limit: 1 })).items[0];
      if (newest && newest.number > before) v = { id: newest.id, number: newest.number, message: newest.message };
    }
    if (!v) return null;
    const version = v;
    renderNow(version.id);
    setHomeTick((t) => t + 1);
    if (sameAd(adRef.current, a)) {
      setSelected({ id: version.id, play: true });
      notify('Version ' + version.number + ' is ready');
    } else {
      setFresh((f) => ({ ...f, [a.projectId]: { number: version.number, ad: a } }));
      notify('Version ' + version.number + ' of ' + a.name + ' is ready', { action: { label: 'Open', run: () => openAd(a) } });
    }
    return version;
  };
  const endedRef = useRef(ended);
  endedRef.current = ended;
  const chats = useMemo(() => new Chats(services, (a, made, before) => endedRef.current(a, made, before)), [services]);
  useChats(chats);
  const working = chats.working();

  // After Effects does one thing at a time, so its work waits for the work before it.
  const inAfterEffects = <T,>(fn: () => Promise<T>): Promise<T> => {
    const run = afterEffects.current.then(fn);
    afterEffects.current = run.catch(() => undefined);
    return run;
  };

  const fromAd = (c: CompositionInfo) => {
    const l = linkOf(c);
    return !!l && !!ad && l.projectId === ad.projectId && l.variation === ad.variation;
  };
  const linked = comps.filter(fromAd);
  const hereComp =
    linked.find((c) => c.id === project?.activeId) ?? linked.reduce<CompositionInfo | null>((a, c) => (!a || c.id > a.id ? c : a), null);
  const hereId = hereComp ? (linkOf(hereComp)?.versionId ?? null) : null;
  const hereNumber = shownVersions?.find((v) => v.id === hereId)?.number ?? null;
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
    setSuggested(ad && project!.project && pick && !mine.some((m) => sameAd(m.a, ad)) ? pick.a : null);
  }

  const openVersion = (v: Version, replace: boolean) => {
    if (!ad || opening.current.has(v.id)) return;
    opening.current.add(v.id);
    const a = ad;
    const old = replace ? hereComp : null;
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

  // The dialog closes at once; the upload waits for After Effects, then shows its progress on the ad.
  const upload = (comp: CompositionInfo, to: Link) => {
    setUploadOpen(false);
    const id = Date.now() + Math.random();
    setUploads((u) => [...u, { id, projectId: to.kind === 'existing' ? to.projectId : null, name: to.kind === 'new' ? to.name : to.projectName }]);
    void inAfterEffects(async () => {
      await exportsRef.current.requestExport('blitframe', [comp], true, to).catch(() => null);
      setUploads((u) => u.filter((x) => x.id !== id));
    });
  };

  sentRef.current = (published, to, comp) => {
    const name = to.kind === 'new' ? to.name : to.projectName;
    const a: AdRef = { projectId: published.projectId, name, variation: to.kind === 'existing' ? to.variation : 'main' };
    const v = published.version;
    if (v.renderable) renderNow(v.id);
    setHomeTick((t) => t + 1);
    setVersionsTick((t) => t + 1);
    const current = adRef.current;
    if (!current || sameAd(current, a)) {
      if (!current) openAd(a);
      setSelected({ id: v.id, play: true });
      notify('Sent ' + (v.name || comp.name) + ' as version ' + v.number);
    } else {
      setFresh((f) => ({ ...f, [a.projectId]: { number: v.number, ad: a } }));
      notify('Sent ' + (v.name || comp.name) + ' as version ' + v.number + ' of ' + name, { action: { label: 'Open', run: () => openAd(a) } });
    }
  };

  const createAd = async () => {
    setCreating(true);
    try {
      const p = await blitframe.createProject(UNTITLED);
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
      if (sameAd(adRef.current, a)) setStored({ ...a, name, workspaceId });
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

  const restore = async (v: Version) => {
    if (!ad) return;
    const a = ad;
    try {
      const made = await blitframe.restoreVersion(a.projectId, a.variation, v.id, 'Restored version ' + v.number);
      if (made.renderable) renderNow(made.id);
      setVersionsTick((t) => t + 1);
      setHomeTick((t) => t + 1);
      if (sameAd(adRef.current, a)) setSelected({ id: made.id, play: true });
      notify('Version ' + v.number + ' is now version ' + made.number);
    } catch (err) {
      notify(errorMessage(err), { error: true });
    }
  };

  const remove = async () => {
    if (!deleting) return;
    const a = deleting.ad;
    setDeleting({ ad: a, busy: true, error: null });
    try {
      await blitframe.deleteProject(a.projectId);
    } catch (err) {
      const rendering = err instanceof ApiError && err.code === 'renders_active';
      setDeleting({
        ad: a,
        busy: false,
        error: rendering ? 'A video of this composition is still rendering. Wait for it to finish, then delete.' : errorMessage(err),
      });
      return;
    }
    deleted.current.add(a.projectId);
    chats.stopAd(a.projectId);
    chats.forget(workspaceId + '/' + a.projectId + '/');
    for (const c of comps) if (linkOf(c)?.projectId === a.projectId) history.setLink(project, c.id, null);
    setFresh(({ [a.projectId]: _gone, ...rest }) => rest);
    setSuggested((s) => (s?.projectId === a.projectId ? null : s));
    if (adRef.current?.projectId === a.projectId) setStored(null);
    setDeleting(null);
    setHomeTick((t) => t + 1);
    notify('Deleted ' + a.name);
  };

  const section = (content: ReactNode) => (
    <section className="view" role="tabpanel" id="view-blitframe" aria-labelledby="tab-blitframe" hidden={!visible}>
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

  const progress = exports.progress;
  const uploadText = (projectId: string | null) => {
    const u = uploads.find((x) => x.projectId === projectId);
    if (!u) return null;
    return u === uploads[0] && progress
      ? (progress.step || 'Uploading') + (progress.fraction === null ? '…' : ' · ' + Math.round(progress.fraction * 100) + '%')
      : 'Waiting for After Effects';
  };
  const newUpload = uploads.find((x) => x.projectId === null);
  const ready = agents?.some((a) => a.found && a.signedIn && a.command && a.id !== 'gemini') ?? false;
  const overlay = exports.screen;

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
    <DeleteAdDialog
      name={deleting.ad.name}
      busy={deleting.busy}
      error={deleting.error}
      onDelete={() => void remove()}
      onClose={() => setDeleting(null)}
    />
  );

  const dialog = uploadOpen && (
    <UploadDialog
      key={workspaceId + '/' + projectKey}
      comps={comps}
      activeId={typeof uploadOpen === 'number' ? uploadOpen : (project?.activeId ?? null)}
      linkOf={linkOf}
      openAd={ad}
      onSend={upload}
      onClose={() => setUploadOpen(false)}
    />
  );

  if (!ad)
    return section(
      <>
        {overlay}
        <div className="bf-home" hidden={!!overlay}>
          {exports.banners}
          <AdsHome
            tick={homeTick}
            stateOf={(projectId) => ({
              working: [...working.values()].some((w) => w.projectId === projectId),
              ready: fresh[projectId]?.number ?? null,
              uploading: uploadText(projectId),
            })}
            inAfterEffects={fromHere}
            newUpload={newUpload ? { name: newUpload.name, text: uploadText(null) ?? '' } : null}
            creating={creating}
            onOpen={(p) => openAd({ projectId: p.id, name: p.name, variation: 'main' })}
            onNew={() => void createAd()}
            onUpload={() => setUploadOpen(true)}
            onRename={(p, name) => rename(name, { projectId: p.id, name: p.name, variation: 'main' })}
            onDuplicate={(p) => p.headVersionId && void duplicate(p.name, p.headVersionId)}
            onDelete={(p) => setDeleting({ ad: { projectId: p.id, name: p.name, variation: 'main' }, busy: false, error: null })}
          />
        </div>
        {dialog}
        {deleteDialog}
        {toastView}
      </>,
    );

  const newest = shownVersions?.[0] ?? null;
  const poster = newest ? renders.posterOf(newest) : null;
  const format = newest?.composition
    ? aspect(newest.composition.width, newest.composition.height) + ' · ' + clock(newest.composition.durationSeconds)
    : shownVersions
      ? 'No versions yet'
      : '';
  const others = new Map<string, { ad: AdRef; working: boolean; text: string }>();
  for (const w of working.values()) if (!sameAd(w, ad)) others.set(w.projectId, { ad: w, working: true, text: 'Working…' });
  for (const f of Object.values(fresh))
    if (!sameAd(f.ad, ad) && !others.has(f.ad.projectId))
      others.set(f.ad.projectId, { ad: f.ad, working: false, text: 'Version ' + f.number + ' ready' });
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
      {overlay}
      <div
        className={'bf-body' + (wide ? '' : ' stack')}
        data-agent-setup={(!imports.started && agents && !ready && !suggested) || undefined}
        style={{ ['--side' as string]: sideWidth + 'px' }}
        hidden={!!overlay}
      >
        <div className="bf-head ad-head">
          <button className="quiet ad-back" onClick={() => setStored(null)} title="All Compositions" data-back>
            <Icon name="back" />
            <span>Compositions</span>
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
                stateOf={(projectId) =>
                  [...working.values()].some((w) => w.projectId === projectId)
                    ? 'Working…'
                    : fresh[projectId]
                      ? 'Version ' + fresh[projectId].number + ' ready'
                      : fromHere.has(projectId)
                        ? 'In After Effects'
                        : null
                }
                onPick={(p) => openAd({ projectId: p.id, name: p.name, variation: 'main' })}
                onRename={() => setEditingName(true)}
                onDuplicate={newest ? () => void duplicate(ad.name, newest.id) : null}
                onDelete={() => setDeleting({ ad, busy: false, error: null })}
                onAll={() => setStored(null)}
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
        <aside className="bf-side" aria-label="Versions" data-side>
          <VersionsPanel
            key={adKey}
            projectId={ad.projectId}
            variation={ad.variation}
            firstPage={firstPage}
            loading={!currentVersions}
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
            hereId={hereId}
            selectedId={selected?.id ?? null}
            autoPlay={!!selected?.play}
            busy={false}
            waitingId={waitingId}
            replaceName={hereComp?.name ?? null}
            uploading={uploadText(ad.projectId)}
            onCancelUpload={uploads[0]?.projectId === ad.projectId && progress ? () => void exports.cancel() : undefined}
            listHeight={wide ? null : listHeight}
            renders={renders}
            onSelect={(v, play = true) => setSelected({ id: v.id, play })}
            onOpen={openVersion}
            onOpenUrl={(url) => services.openUrl(url)}
            onUpload={() => setUploadOpen(true)}
            onRestore={(v) => void restore(v)}
            onCopy={(v) => void duplicate(ad.name + ' v' + v.number, v.id)}
            sendName={hereComp?.name ?? null}
            onSend={hereComp ? () => setUploadOpen(hereComp.id) : null}
          />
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
          {exports.banners}
          {content && <div className="bf-content">{content}</div>}
          {/* Kept, hidden, under the import log: a draft and its attachments outlast an import. */}
          {agents && shownVersions && (
            <div className="bf-chat" hidden={!!content}>
              <ChatView
                key={adKey}
                chats={chats}
                adKey={adKey}
                ad={ad}
                empty={shownVersions.length === 0}
                agents={agents}
                folder={project?.projectFolder ?? null}
                disabled={false}
                hereId={hereId}
                hereNumber={hereNumber}
                replaceName={hereComp?.name ?? null}
                before={() => blitframe.listVersions(ad.projectId, ad.variation, undefined, { limit: 1 }).then((page) => page.items[0]?.number ?? 0)}
                onFirstMessage={(text) => ad.name === UNTITLED && void rename(nameFrom(text), ad)}
                onOpenVersion={(id, replace) => {
                  const v = shownVersions.find((x) => x.id === id);
                  if (v) openVersion(v, replace);
                }}
              />
            </div>
          )}
        </div>
      </div>
      {dialog}
      {deleteDialog}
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
