import { useEffect, useEffectEvent, useState } from 'react';
import { everyPage } from '../../core/blitframe/folders';
import type { Folder, Project } from '../../core/blitframe/types';
import { plural } from '../../core/format';
import { Icon } from '../components/Icon';
import { errorMessage, useMenu } from '../hooks';
import { useServices } from '../services';
import type { AdState } from './AdsHome';
import { foldersRefused, OTHER, type OpenFolder } from './openFolder';
import type { Upload } from './UploadTask';

const COVERS = 4;

export function ProjectsHome({
  tick,
  stateOf,
  uploads,
  onOpen,
  onNew,
  onRename,
  onDelete,
  onRefused,
}: {
  tick: number;
  stateOf: (projectId: string) => AdState;
  uploads: Upload[];
  onOpen: (f: OpenFolder) => void;
  onNew: () => void;
  onRename: (f: Folder, name: string) => void;
  onDelete: (f: Folder) => void;
  onRefused: () => void;
}) {
  const { blitframe } = useServices();
  const [loaded, setLoaded] = useState<{ folders: Folder[]; projects: Project[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState('');
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [menuOpen, setMenuOpen, menuRoot] = useMenu<HTMLDivElement>();
  const [renaming, setRenaming] = useState<string | null>(null);

  const failed = useEffectEvent((err: unknown) => (foldersRefused(err) ? onRefused() : setError(errorMessage(err))));
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    Promise.all([blitframe.listFolders(signal), everyPage((before) => blitframe.listProjects({ before, limit: 1000 }, signal))])
      .then(([folders, projects]) => {
        if (signal.aborted) return;
        setLoaded({ folders, projects });
        setError(null);
      })
      .catch((err) => {
        if (!signal.aborted) failed(err);
      });
    return () => controller.abort();
  }, [blitframe, tick, attempt]);

  const inside = new Map<string | null, Project[]>();
  for (const p of loaded?.projects ?? []) {
    const id = p.folderId ?? null;
    const list = inside.get(id);
    if (list) list.push(p);
    else inside.set(id, [p]);
  }
  const q = query.trim();
  const folders = loaded?.folders ?? [];
  const loose = !!loaded && (inside.has(null) || uploads.some((u) => u.folderId === null));
  const cards: OpenFolder[] = [...folders, ...(loose ? [OTHER] : [])].filter((f) => f.name.toLowerCase().includes(q.toLowerCase()));
  const shownMenu = menuOpen ? menuFor : null;
  const none = !!loaded && !folders.length && !loose;

  const card = (f: OpenFolder) => {
    const id = f.id ?? 'loose';
    const items = inside.get(f.id) ?? [];
    const covers = items.filter((p) => p.thumbnailUrl).slice(0, COVERS);
    const states = items.map((p) => stateOf(p.id));
    const uploading = uploads.some((u) => u.folderId === f.id);
    const working = uploading || states.some((s) => s.working);
    const ready = !working && states.some((s) => s.ready);
    const named = folders.find((x) => x.id === f.id);
    return (
      <div
        key={id}
        className="ad-card project-card"
        onClick={() => renaming !== id && onOpen(f)}
        ref={shownMenu === id ? menuRoot : undefined}
        data-project-card={id}
      >
        <span className="ad-thumb project-cover" data-covers={covers.length}>
          {covers.length ? (
            covers.map((p) => <img key={p.id} loading="lazy" decoding="async" src={p.thumbnailUrl!} alt="" />)
          ) : (
            <Icon name="folder" />
          )}
        </span>
        <div className="ad-row">
          {named && renaming === id ? (
            <input
              className="ad-card-input"
              defaultValue={f.name}
              aria-label="Project name"
              maxLength={200}
              autoFocus
              onClick={(e) => e.stopPropagation()}
              onFocus={(e) => e.target.select()}
              onBlur={(e) => {
                setRenaming(null);
                const name = e.target.value.trim();
                if (name && name !== f.name) onRename(named, name);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
                if (e.key === 'Escape') {
                  e.currentTarget.value = f.name;
                  e.currentTarget.blur();
                }
              }}
              data-project-input
            />
          ) : (
            <button className="ad-text" title={f.name} data-project-open>
              <strong className="ellipsis">{f.name}</strong>
              <span className={'ad-sub ellipsis' + (ready ? ' accent' : ' muted')}>
                {working && <Icon name="spinner" className="spin" />}
                {ready && <span className="dot" />}
                {uploading ? 'Uploading…' : working ? 'Working…' : ready ? 'New version ready' : plural(items.length, 'composition', 'compositions')}
              </span>
            </button>
          )}
          {named && (
            <button
              className="icon ad-card-more"
              aria-label={'More for ' + f.name}
              title="Rename or delete"
              aria-expanded={shownMenu === id}
              onClick={(e) => {
                e.stopPropagation();
                setMenuFor(id);
                setMenuOpen(shownMenu !== id);
              }}
              data-project-more
            >
              <Icon name="more" />
            </button>
          )}
          {named && shownMenu === id && (
            <div className="menu up ad-card-menu" role="menu" onClick={(e) => e.stopPropagation()} data-project-menu>
              <button
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  setRenaming(id);
                }}
                data-project-rename
              >
                Rename
              </button>
              <hr />
              <button
                role="menuitem"
                className="danger-text"
                onClick={() => {
                  setMenuOpen(false);
                  onDelete(named);
                }}
                data-project-delete
              >
                Delete Project…
              </button>
            </div>
          )}
        </div>
      </div>
    );
  };

  const create = (
    <button className="primary" onClick={onNew} data-projects-new>
      <Icon name="plus" />
      New Project
    </button>
  );

  return (
    <div className="home" data-projects>
      <div className="home-head">
        <h1>My Projects</h1>
        {!none && (
          <>
            <label className="home-search">
              <Icon name="search" />
              <input
                type="search"
                placeholder="Search"
                aria-label="Search projects"
                maxLength={200}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <div className="home-actions">{create}</div>
          </>
        )}
      </div>
      {error && (
        <p className="error-text home-note">
          {error}{' '}
          <button
            className="link"
            onClick={() => {
              setError(null);
              setAttempt((n) => n + 1);
            }}
          >
            Retry
          </button>
        </p>
      )}
      <div className="project-grid" aria-busy={!loaded && !error}>
        {cards.map(card)}
        {!loaded &&
          !error &&
          [0, 1, 2].map((i) => (
            <div key={i} className="ad-card">
              <span className="ad-thumb skeleton" />
              <span className="skeleton ad-card-line" style={{ width: '60%' }} />
            </div>
          ))}
      </div>
      {none && (
        <div className="home-empty" data-projects-empty>
          <span className="home-empty-icon">
            <Icon name="folder" />
          </span>
          <h2>No projects yet</h2>
          <p>A project keeps related compositions together. Create one to start.</p>
          <div className="home-actions">{create}</div>
        </div>
      )}
      {loaded && !none && !cards.length && (
        <div className="home-empty" data-projects-empty>
          <span className="home-empty-icon">
            <Icon name="search" />
          </span>
          <h2>No project matches "{q}"</h2>
          <button onClick={() => setQuery('')} data-projects-clear>
            Clear search
          </button>
        </div>
      )}
    </div>
  );
}
