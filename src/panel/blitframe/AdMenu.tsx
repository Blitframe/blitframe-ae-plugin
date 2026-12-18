import { useState } from 'react';
import type { Project } from '../../core/blitframe/types';
import { ScrollPages } from '../components/ScrollPages';
import { useMenu } from '../hooks';
import { Icon } from '../components/Icon';
import { useServices } from '../services';
import type { AdRef } from './chats';
import type { OpenFolder } from './openFolder';

export function AdMenu({
  ad,
  folder,
  stateOf,
  onPick,
  onRename,
  onDuplicate,
  onDelete,
  onAll,
  onExportChat,
}: {
  ad: AdRef;
  folder: OpenFolder | null;
  stateOf: (projectId: string) => string | null;
  onPick: (p: Project) => void;
  onRename: (() => void) | null;
  onDuplicate: (() => void) | null;
  onDelete: (() => void) | null;
  onAll: () => void;
  onExportChat: (() => void) | null;
}) {
  const { blitframe } = useServices();
  const [open, setOpen, root] = useMenu<HTMLDivElement>();
  const [query, setQuery] = useState('');
  const q = query.trim();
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
          <ScrollPages<Project>
            key={(folder ? folder.id : '*') + '/' + q}
            label="compositions"
            query={q}
            height={null}
            load={(before, signal) => blitframe.listProjects({ q, before, limit: 30, folderId: folder?.id }, signal)}
          >
            {(items) =>
              items.map((p) => {
                const active = p.id === ad.projectId;
                const state = stateOf(p.id);
                return (
                  <li key={p.id}>
                    <button
                      role="menuitem"
                      title={p.name}
                      aria-pressed={active}
                      onClick={close(() => {
                        if (!active) onPick(p);
                      })}
                      data-ad-switch={p.id}
                    >
                      <span className="ellipsis">{p.name}</span>
                      {active ? <Icon name="ok" /> : state && <span className="version">{state}</span>}
                    </button>
                  </li>
                );
              })
            }
          </ScrollPages>
          <hr />
          <button role="menuitem" onClick={close(onAll)} data-ad-all>
            All Compositions
          </button>
          {onExportChat && (
            <button role="menuitem" onClick={close(onExportChat)} data-export-chat>
              Export chat for support…
            </button>
          )}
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
