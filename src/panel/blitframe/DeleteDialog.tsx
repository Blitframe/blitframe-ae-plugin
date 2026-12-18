import { Icon } from '../components/Icon';
import { useEscape } from '../hooks';

export function DeleteDialog({
  title,
  text,
  action,
  busy,
  error,
  onDelete,
  onClose,
}: {
  title: string;
  text: string;
  action: string;
  busy: boolean;
  error: string | null;
  onDelete: () => void;
  onClose: () => void;
}) {
  useEscape(onClose, !busy);

  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="dialog delete-dialog" role="alertdialog" aria-modal="true" aria-label={title} data-delete-dialog>
        <div className="dialog-head">
          <h2>{title}</h2>
          <button className="icon" aria-label="Close" disabled={busy} onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        <p>{text}</p>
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
            {busy ? 'Deleting…' : action}
          </button>
        </div>
      </div>
    </div>
  );
}
