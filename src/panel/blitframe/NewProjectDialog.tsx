import { useState } from 'react';
import type { Folder } from '../../core/blitframe/types';
import { Icon } from '../components/Icon';
import { useEscape } from '../hooks';
import { useServices } from '../services';
import { folderError } from './openFolder';

export function NewProjectDialog({ onCreated, onClose }: { onCreated: (f: Folder) => void; onClose: () => void }) {
  const { blitframe } = useServices();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEscape(onClose, !busy);

  const create = async () => {
    const typed = name.trim();
    if (!typed || busy) return;
    setBusy(true);
    setError(null);
    try {
      onCreated(await blitframe.createFolder(typed));
    } catch (err) {
      setError(folderError(err, typed));
      setBusy(false);
    }
  };

  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <form
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-label="New Project"
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
        data-new-project-dialog
      >
        <div className="dialog-head">
          <h2>New Project</h2>
          <button type="button" className="icon" aria-label="Close" disabled={busy} onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        <label className="upload-field">
          Project Name
          <input type="text" autoFocus maxLength={200} value={name} onChange={(e) => setName(e.target.value)} data-new-project-name />
        </label>
        {error && (
          <p className="error" role="alert" data-new-project-error>
            {error}
          </p>
        )}
        <div className="dialog-foot">
          <button type="button" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={busy || !name.trim()} data-new-project-create>
            {busy ? 'Creating…' : 'Create Project'}
          </button>
        </div>
      </form>
    </div>
  );
}
