import { NoThumbnail } from './NoThumbnail';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Project, Render } from '../../core/blitframe/types';
import { ago } from '../../core/format';
import { Icon } from '../components/Icon';
import { Pager, useCursorPage } from '../components/Paging';
import { useMenu } from '../hooks';
import { useServices } from '../services';
import type { AdRef } from './chats';
import type { OpenFolder } from './openFolder';
import type { Upload } from './UploadTask';
import { pendingVideo } from './useRenders';

const COLUMN = 180;
const GAP = 12;
// Height over width of an ad's card picture: the composition's own shape, kept between a wide banner and a 9:16 story.
const shapeOf = (p: { width?: number | null; height?: number | null }) =>
  p.width && p.height ? Math.min(16 / 9, Math.max(0.3, p.height / p.width)) : 9 / 16;

export interface AdState {
  working: boolean;
  ready: string | null;
}

// The workspace's newest videos, for compositions that have no picture yet; null until they are read.
function useVideos(needed: boolean, key: string): Render[] | null {
  const { blitframe } = useServices();
  const [videos, setVideos] = useState<Render[] | null>(null);
  useEffect(() => {
    if (!needed) return;
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      while (!signal.aborted)
        try {
          const { items } = await blitframe.listRenders(undefined, signal);
          if (signal.aborted) return;
          setVideos(items.filter((r) => r.format !== 'frames'));
          const next = items.filter(pendingVideo).pop();
          if (!next) return;
          await blitframe.waitRender(next.id, signal);
        } catch {
          if (signal.aborted) return;
          setVideos((v) => v ?? []);
          await new Promise((resolve) => setTimeout(resolve, 5000));
        }
    })();
    return () => controller.abort();
  }, [needed, key, blitframe]);
  return videos;
}

// The workspace's ads, newest first, with what is going on in each: an agent working, a version that finished while the person was
// elsewhere, an upload.
export function AdsHome({
  folder,
  picked,
  onPick,
  onBack,
  onMove,
  tick,
  rendersTick,
  stateOf,
  inAfterEffects,
  awaited,
  uploads,
  onOpenUpload,
  creating,
  onOpen,
  onNew,
  onUpload,
  onRename,
  onDuplicate,
  onDelete,
}: {
  folder: OpenFolder | null;
  picked: ReadonlyMap<string, Project>;
  onPick: (picked: Map<string, Project>) => void;
  onBack: () => void;
  onMove: (list: Project[]) => void;
  tick: number;
  rendersTick: number;
  stateOf: (projectId: string) => AdState;
  inAfterEffects: Set<string>;
  // The version's video was asked for and is not in the list yet.
  awaited: (versionId: string, seen: Render[]) => boolean;
  uploads: Upload[];
  onOpenUpload: (a: AdRef) => void;
  creating: boolean;
  onOpen: (p: Project) => void;
  onNew: () => void;
  onUpload: () => void;
  onRename: (p: Project, name: string) => Promise<void>;
  onDuplicate: (p: Project) => void;
  onDelete: (list: Project[]) => void;
}) {
  const { blitframe } = useServices();
  const [query, setQuery] = useState('');
  const q = query.trim();
  const { page, controls, error, retry } = useCursorPage(
    tick + '/' + q,
    (before, signal) => blitframe.listProjects({ q, before, folderId: folder?.id }, signal),
    q ? 200 : 0,
  );
  const list = page?.items ?? null;
  const videos = useVideos(!!list?.some((p) => !p.thumbnailUrl && p.headVersionId), tick + '/' + rendersTick);
  const home = useRef<HTMLDivElement>(null);
  useEffect(() => {
    home.current?.scrollTo({ top: 0 });
  }, [q, controls.index]);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [menuOpen, setMenuOpen, menuRoot] = useMenu<HTMLDivElement>();
  const [renaming, setRenaming] = useState<string | null>(null);
  const shownMenu = menuOpen ? menuFor : null;
  const pick = (then: () => void) => () => {
    setMenuOpen(false);
    then();
  };

  const toggle = (p: Project) => {
    const next = new Map(picked);
    if (!next.delete(p.id)) next.set(p.id, p);
    onPick(next);
  };

  const grid = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(1);
  useEffect(() => {
    const el = grid.current;
    if (!el) return;
    const observer = new ResizeObserver(([e]) => setColumns(Math.max(1, Math.floor((e.contentRect.width + GAP) / (COLUMN + GAP)))));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const card = (p: Project) => {
    const s = stateOf(p.id);
    const video = p.thumbnailUrl ? null : videos?.find((r) => r.projectId === p.id && (pendingVideo(r) || r.output?.posterUrl));
    const picture = p.thumbnailUrl ?? video?.output?.posterUrl;
    const coming = !picture && p.headVersionId && (video || !videos || awaited(p.headVersionId, videos));
    const sub = s.working ? 'Working…' : s.ready ? s.ready : p.headVersionId ? 'Made ' + ago(Date.parse(p.createdAt)) : 'No versions yet';
    return (
      <div
        key={p.id}
        className="ad-card"
        onClick={() => renaming !== p.id && (picked.size ? toggle(p) : onOpen(p))}
        ref={shownMenu === p.id ? menuRoot : undefined}
        data-ad-card={p.id}
      >
        <span className="ad-thumb" style={{ aspectRatio: String(1 / shapeOf(p)) }}>
          {picture ? (
            <img loading="lazy" decoding="async" src={picture} alt="" />
          ) : coming ? (
            <Icon name="spinner" className="spin" />
          ) : (
            <NoThumbnail />
          )}
          {inAfterEffects.has(p.id) && <span className="v-tag here">In After Effects</span>}
          <input
            type="checkbox"
            className="ad-check"
            aria-label={'Select ' + p.name}
            checked={picked.has(p.id)}
            onClick={(e) => e.stopPropagation()}
            onChange={() => toggle(p)}
            data-ad-check
          />
        </span>
        <div className="ad-row">
          {renaming === p.id ? (
            <input
              className="ad-card-input"
              defaultValue={p.name}
              aria-label="Composition name"
              autoFocus
              onClick={(e) => e.stopPropagation()}
              onFocus={(e) => e.target.select()}
              onBlur={(e) => {
                setRenaming(null);
                const name = e.target.value.trim();
                if (name && name !== p.name) void onRename(p, name);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
                if (e.key === 'Escape') {
                  e.currentTarget.value = p.name;
                  e.currentTarget.blur();
                }
              }}
              data-ad-card-input
            />
          ) : (
            <button className="ad-text" title={p.name} data-ad-card-open>
              <strong className="ellipsis">{p.name}</strong>
              <span className={'ad-sub ellipsis' + (s.ready && !s.working ? ' accent' : ' muted')}>
                {s.working && <Icon name="spinner" className="spin" />}
                {s.ready && !s.working && <span className="dot" />}
                {sub}
              </span>
            </button>
          )}
          <button
            className="icon ad-card-more"
            aria-label={'More for ' + p.name}
            title={folder ? 'Rename, duplicate, move or delete' : 'Rename, duplicate or delete'}
            aria-expanded={shownMenu === p.id}
            onClick={(e) => {
              e.stopPropagation();
              setMenuFor(p.id);
              setMenuOpen(shownMenu !== p.id);
            }}
            data-ad-card-more
          >
            <Icon name="more" />
          </button>
          {shownMenu === p.id && (
            <div className="menu up ad-card-menu" role="menu" onClick={(e) => e.stopPropagation()} data-ad-card-menu>
              <button role="menuitem" onClick={pick(() => setRenaming(p.id))} data-ad-card-rename>
                Rename
              </button>
              {p.headVersionId && (
                <button role="menuitem" onClick={pick(() => onDuplicate(p))} data-ad-card-duplicate>
                  Duplicate
                </button>
              )}
              {folder && (
                <button role="menuitem" onClick={pick(() => onMove([p]))} data-ad-card-move>
                  Move to project…
                </button>
              )}
              <hr />
              <button role="menuitem" className="danger-text" onClick={pick(() => onDelete([p]))} data-ad-card-delete>
                Delete Composition…
              </button>
            </div>
          )}
        </div>
      </div>
    );
  };

  const cards: { shape: number; node: ReactNode }[] = [];
  const pending = uploads.filter((u) => !q || u.ad.name.toLowerCase().includes(q.toLowerCase()));
  for (const { ad, status, comp } of pending)
    cards.push({
      shape: shapeOf(comp),
      node: (
        <button key={ad.projectId} className="ad-card uploading" onClick={() => onOpenUpload(ad)} data-ad-card={ad.projectId} data-ad-uploading>
          <span className="ad-thumb" style={{ aspectRatio: String(1 / shapeOf(comp)) }}>
            {status.paused ? <Icon name="warn" /> : <Icon name="spinner" className="spin" />}
          </span>
          <span className="ad-text">
            <strong className="ellipsis">{ad.name}</strong>
            <span className={status.paused ? 'ellipsis' : 'muted ellipsis'}>{status.text}</span>
          </span>
        </button>
      ),
    });
  if (!list && !error)
    for (const i of [0, 1, 2])
      cards.push({
        shape: 9 / 16,
        node: (
          <div key={i} className="ad-card">
            <span className="ad-thumb skeleton" />
            <span className="skeleton ad-card-line" style={{ width: '60%' }} />
          </div>
        ),
      });
  for (const p of list ?? [])
    if (!uploads.some((u) => u.ad.projectId === p.id || u.status.importingProjectId === p.id)) cards.push({ shape: shapeOf(p), node: card(p) });

  // Newest first across the top: each card goes to the column that is shortest so far.
  const stacks = Array.from({ length: columns }, () => ({ height: 0, nodes: [] as ReactNode[] }));
  for (const c of cards) {
    const shortest = stacks.reduce((a, b) => (b.height < a.height ? b : a));
    shortest.nodes.push(c.node);
    shortest.height += c.shape + 0.35;
  }

  const none = !controls.index && !!list && list.length === 0 && !pending.length && !query.trim();
  const selected = [...picked.values()];
  const shown = list ?? [];
  const fromLabel = 'From Composition';
  const newLabel = creating ? 'Creating…' : 'New Composition';
  const actions = (
    <>
      <button onClick={onUpload} title="Create a new Blitframe composition from After Effects" aria-label={fromLabel} data-home-upload>
        <Icon name="arrowUp" />
        <span className="full-label">{fromLabel}</span>
        <span className="short-label">From Comp</span>
      </button>
      <button className="primary" disabled={creating} onClick={onNew} title={newLabel} aria-label={newLabel} data-home-new>
        <Icon name={creating ? 'spinner' : 'plus'} />
        <span className="full-label">{newLabel}</span>
        <span className="short-label">{creating ? newLabel : 'New Comp'}</span>
      </button>
    </>
  );

  return (
    <div
      className="home"
      ref={home}
      data-home={folder ? (folder.id ?? 'loose') : 'all'}
      data-picking={picked.size > 0 || folder?.id === null || undefined}
    >
      <div className="home-crumb">
        {folder && (
          <button className="quiet ad-back" onClick={onBack} title="My Projects" data-home-back>
            <Icon name="back" />
            Projects
          </button>
        )}
        <h1 className="ellipsis" title={folder?.name ?? 'My Compositions'} data-home-title>
          {folder?.name ?? 'My Compositions'}
        </h1>
      </div>
      {!folder && (
        <p className="muted home-unsorted" data-home-unsorted>
          Projects aren’t available in After Effects yet. All your compositions are here.
        </p>
      )}
      {!none && (
        <div className="home-head">
          <label className="home-search">
            <Icon name="search" />
            <input type="search" placeholder="Search" aria-label="Search" maxLength={200} value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
          <div className="home-actions">{actions}</div>
        </div>
      )}
      {picked.size > 0 && (
        <div className="home-picked" role="group" aria-label="Selected compositions" data-home-picked>
          <strong>{picked.size} selected</strong>
          {shown.some((p) => !picked.has(p.id)) && (
            <button className="link" onClick={() => onPick(new Map([...picked, ...shown.map((p) => [p.id, p] as const)]))} data-picked-all>
              Select all
            </button>
          )}
          <span className="home-picked-actions">
            {folder && (
              <button onClick={() => onMove(selected)} data-picked-move>
                Move…
              </button>
            )}
            <button className="danger-text" onClick={() => onDelete(selected)} data-picked-delete>
              Delete…
            </button>
            <button className="icon" aria-label="Clear selection" title="Clear selection" onClick={() => onPick(new Map())} data-picked-clear>
              <Icon name="close" />
            </button>
          </span>
        </div>
      )}
      {error && (
        <p className="error-text home-note">
          {error}{' '}
          <button className="link" onClick={retry}>
            Retry
          </button>
        </p>
      )}
      <div className="home-grid" ref={grid} style={{ gridTemplateColumns: 'repeat(' + columns + ', minmax(0, 1fr))' }} aria-busy={!list && !error}>
        {stacks.map((s, i) => (
          <div key={i} className="home-column">
            {s.nodes}
          </div>
        ))}
      </div>
      <Pager controls={controls} label="compositions" />
      {none && (
        <div className="home-empty" data-home-empty>
          <span className="home-empty-icon">
            <Icon name="film" />
          </span>
          <h2>{folder?.id === null ? 'Nothing left to sort' : 'No compositions yet'}</h2>
          <p>{folder?.id === null ? 'Every composition is in a project.' : 'Start with an existing composition or create one with your AI agent.'}</p>
          {folder?.id !== null && <div className="home-actions">{actions}</div>}
        </div>
      )}
      {list && list.length === 0 && !pending.length && !none && (
        <div className="home-empty" data-home-empty>
          <span className="home-empty-icon">
            <Icon name="search" />
          </span>
          <h2>No composition matches "{q}"</h2>
          <button onClick={() => setQuery('')} data-home-clear>
            Clear search
          </button>
        </div>
      )}
    </div>
  );
}
