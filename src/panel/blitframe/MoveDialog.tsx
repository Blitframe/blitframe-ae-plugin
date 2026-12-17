import { useEffect, useState } from 'react';
import type { Folder } from '../../core/blitframe/types';
import { Icon } from '../components/Icon';
import { errorMessage, useEscape } from '../hooks';
import { useServices } from '../services';
import { folderError, OTHER, type OpenFolder } from './openFolder';

const NEW = 'new';
const LOOSE = 'loose';

export function MoveDialog({
  title,
  from,
  busy,
  error,
  onMove,
  onClose,
}: {
  title: string;
  from: OpenFolder;
  busy: boolean;
  error: string | null;
  onMove: (to: OpenFolder) => void;
  onClose: () => void;
}) {
  const { blitframe } = useServices();
  const [folders, setFolders] = useState<Folder[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const working = busy || creating;
  useEscape(onClose, !working);

  useEffect(() => {
    const controller = new AbortController();
    blitframe
      .listFolders(controller.signal)
      .then((all) => {
        if (!controller.signal.aborted) setFolders(all);
      })
      .catch((err) => {
        if (!controller.signal.aborted) setFailure(errorMessage(err));
      });
    return () => controller.abort();
  }, [blitframe, attempt]);

  const others = (folders ?? []).filter((f) => f.id !== from.id);
  const searchable = others.length > 10;
  const q = searchable ? query.trim().toLowerCase() : '';
  const shown = others.filter((f) => f.name.toLowerCase().includes(q));
  const target = picked ?? (folders && !others.length ? NEW : null);
  const chosen = target === LOOSE ? OTHER : shown.find((f) => f.id === target);
  const typed = name.trim();
  const valid = target === NEW ? !!typed : !!chosen;

  const move = async () => {
    if (!valid || working) return;
    setFailure(null);
    if (target !== NEW) return onMove(chosen!);
    setCreating(true);
    try {
      const made = await blitframe.createFolder(typed);
      setFolders((all) => [made, ...(all ?? [])]);
      setPicked(made.id);
      setQuery('');
      setName('');
      onMove(made);
    } catch (err) {
      setFailure(folderError(err, typed));
    }
    setCreating(false);
  };

  const option = (id: string, label: string) => (
    <button
      key={id}
      type="button"
      role="radio"
      aria-checked={target === id}
      className={target === id ? 'picked' : undefined}
      disabled={working}
      onClick={() => setPicked(id)}
      data-move-to={id}
    >
      <span className="ellipsis" title={label}>
        {label}
      </span>
    </button>
  );

  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !working && onClose()}>
      <form
        className="dialog upload-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onSubmit={(e) => {
          e.preventDefault();
          void move();
        }}
        data-move-dialog
      >
        <div className="dialog-head">
          <h2 className="ellipsis" title={title}>
            {title}
          </h2>
          <button type="button" className="icon" aria-label="Close" disabled={working} onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        {searchable && (
          <input type="search" placeholder="Search" aria-label="Search projects" value={query} onChange={(e) => setQuery(e.target.value)} />
        )}
        {folders ? (
          <div className="upload-comps" role="radiogroup" aria-label="Project">
            {option(NEW, 'New project…')}
            {from.id !== null && option(LOOSE, OTHER.name)}
            {shown.map((f) => option(f.id, f.name))}
          </div>
        ) : (
          !failure && <p role="status">Loading projects…</p>
        )}
        {target === NEW && (
          <label className="upload-field">
            Project Name
            <input
              type="text"
              autoFocus
              maxLength={200}
              value={name}
              disabled={working}
              onChange={(e) => setName(e.target.value)}
              data-move-new-name
            />
          </label>
        )}
        {(failure || error) && (
          <p className="error" role="alert" data-move-error>
            {failure ?? error}{' '}
            {!folders && (
              <button
                type="button"
                className="link"
                onClick={() => {
                  setFailure(null);
                  setAttempt((n) => n + 1);
                }}
              >
                Retry
              </button>
            )}
          </p>
        )}
        <div className="dialog-foot">
          <button type="button" disabled={working} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!valid || working} data-move-confirm>
            {working ? 'Moving…' : 'Move'}
          </button>
        </div>
      </form>
    </div>
  );
}
