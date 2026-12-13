import { useEffect } from 'react';
import { Icon } from '../components/Icon';

export function DeleteAdDialog({
  name,
  busy,
  error,
  onDelete,
  onClose,
}: {
  name: string;
  busy: boolean;
  error: string | null;
  onDelete: () => void;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="dialog delete-dialog" role="alertdialog" aria-modal="true" aria-label={'Delete ' + name} data-delete-dialog>
        <div className="dialog-head">
          <h2>Delete {name}?</h2>
          <button className="icon" aria-label="Close" disabled={busy} onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        <p>
          Every version, size and video of this composition is deleted with it. This can't be undone. Compositions in After Effects stay as they are.
        </p>
        {error && (
          <p className="error" role="alert" data-delete-error>
            {error}
          </p>
        )}
        <div className="dialog-foot">
          <button autoFocus disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button className="danger" disabled={busy} onClick={onDelete} data-delete-confirm>
            {busy ? 'Deleting…' : 'Delete Composition'}
          </button>
        </div>
      </div>
    </div>
  );
}
