import { useState } from 'react';
import type { Project } from '../../core/blitframe/types';
import { Pager, useCursorPage } from '../components/Paging';
import { useMenu } from '../hooks';
import { Icon } from '../components/Icon';
import { useServices } from '../services';
import type { AdRef } from './chats';

const RECENT = 8;

// The ad's name opens a menu of the workspace's latest ads, so moving to another one skips the grid.
export function AdMenu({
  ad,
  stateOf,
  onPick,
  onRename,
  onDuplicate,
  onDelete,
  onAll,
}: {
  ad: AdRef;
  stateOf: (projectId: string) => string | null;
  onPick: (p: Project) => void;
  onRename: (() => void) | null;
  onDuplicate: (() => void) | null;
  onDelete: (() => void) | null;
  onAll: () => void;
}) {
  const { blitframe } = useServices();
  const [open, setOpen, root] = useMenu<HTMLDivElement>();
  const [query, setQuery] = useState('');
  const q = query.trim();
  const {
    page,
    controls,
    error: failed,
  } = useCursorPage(open ? q : null, (before, signal) => blitframe.listProjects({ q, before, limit: q ? RECENT : RECENT + 1 }, signal), q ? 180 : 0);
  const recent = page?.items;
  const others = (recent ?? []).filter((p) => p.id !== ad.projectId).slice(0, RECENT);
  const close = (then: () => void) => () => {
    setOpen(false);
    then();
  };

  return (
    <div className="menu-anchor ad-menu" ref={root}>
      <button
        className="ad-name"
        aria-expanded={open}
        title="Switch composition or rename"
        onClick={() => {
          setQuery('');
          setOpen(!open);
        }}
        data-ad-name
      >
        <span className="ellipsis">{ad.name}</span>
        <Icon name="chevronDown" />
      </button>
      {open && (
        <div className="menu down" role="menu" data-ad-menu>
          {onRename && (
            <button role="menuitem" onClick={close(onRename)} data-ad-rename>
              Rename
            </button>
          )}
          {onDuplicate && (
            <button role="menuitem" onClick={close(onDuplicate)} data-ad-duplicate>
              Duplicate
            </button>
          )}
          {(onDuplicate || onRename) && <hr />}
          <input
            type="search"
            aria-label="Search compositions"
            placeholder="Search"
            maxLength={200}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {recent && !others.length && q && <span className="menu-note">No other matches</span>}
          {!recent && !failed && <span className="menu-note faint">Loading compositions…</span>}
          {failed && !recent && <span className="menu-note faint">{failed}</span>}
          {others.map((p) => {
            const state = stateOf(p.id);
            return (
              <button key={p.id} role="menuitem" title={p.name} onClick={close(() => onPick(p))} data-ad-switch={p.id}>
                <span className="ellipsis">{p.name}</span>
                {state && <span className="version">{state}</span>}
              </button>
            );
          })}
          {q && <Pager controls={controls} label="matching compositions" />}
          {recent && <hr />}
          <button role="menuitem" onClick={close(onAll)} data-ad-all>
            All Compositions
          </button>
          {onDelete && (
            <>
              <hr />
              <button role="menuitem" className="danger-text" onClick={close(onDelete)} data-ad-delete>
                Delete Composition…
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
