import { useEffect } from 'react';
import { Icon } from './Icon';

// A message that floats over the top of the panel instead of pushing the screen down. An info notice closes itself after a while;
// an error, or one that offers something to do, stays until it is dismissed or the thing it is about changes.
export interface NoticeAction {
  label: string;
  run: () => void;
}

export function Notice({ kind, text, action, onDismiss }: { kind: 'error' | 'info'; text: string; action?: NoticeAction; onDismiss: () => void }) {
  const stays = kind === 'error' || !!action;
  useEffect(() => {
    if (stays) return;
    const timer = setTimeout(onDismiss, 10_000);
    return () => clearTimeout(timer);
  }, [stays, text, onDismiss]);
  return (
    <div className={'notice ' + kind + (action ? ' offer' : '')} role={kind === 'error' ? 'alert' : 'status'} data-notice={kind}>
      <Icon name={kind === 'error' ? 'error' : 'ok'} />
      <p>{text}</p>
      {action && (
        <button
          className="outline"
          onClick={() => {
            action.run();
            onDismiss();
          }}
        >
          {action.label}
        </button>
      )}
      <button className="icon" aria-label="Dismiss" onClick={onDismiss}>
        <Icon name="close" />
      </button>
    </div>
  );
}
