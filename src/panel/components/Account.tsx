import type { UpdateInfo } from '../../core/update';
import { useConnection, useMenu } from '../hooks';
import { useServices } from '../services';
import { Icon } from './Icon';

// The top bar's right side: Connect when signed out, the workspace when signed in. Its menu holds everything that is not part of an
// export or an import, so the screens below stay about the work.
export function Account({ onNote, update, compact }: { onNote: (note: string | null) => void; update: UpdateInfo | null; compact?: boolean }) {
  const services = useServices();
  const { connection } = services;
  const state = useConnection();
  const [open, setOpen, root] = useMenu<HTMLDivElement>();

  const run = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };
  const connect = (chooseWorkspace: boolean) => {
    onNote(null);
    void connection.connect({ chooseWorkspace });
  };
  const disconnect = async () => {
    const { revoked } = await connection.disconnect();
    onNote(revoked ? null : 'Disconnected here. If it still shows under Account › Security › Connected apps on blitframe.com, remove it there.');
  };

  const signedIn = state.status === 'signedIn';
  return (
    <div className="account" ref={root} data-account data-status={state.status}>
      {state.status === 'connecting' && state.finishing && <Icon name="spinner" className="spin" />}
      {state.status === 'connecting' &&
        !state.finishing &&
        (compact ? (
          <button className="chip" title="Complete sign-in in your browser, or click to cancel" onClick={() => connection.cancelConnect()}>
            <Icon name="spinner" className="spin" />
            <span className="name">Signing in…</span>
            <Icon name="close" />
          </button>
        ) : (
          <>
            <span className="waiting" title="Complete sign-in in your browser">
              Signing in…
            </span>
            <button onClick={() => connection.cancelConnect()} title="Cancel signing in">
              Cancel
            </button>
          </>
        ))}
      {!compact && (state.status === 'signedOut' || state.status === 'error') && (
        <button onClick={() => connect(false)} title="Sign in with your Blitframe account" data-connect>
          Connect
        </button>
      )}
      {signedIn ? (
        <button
          className="chip"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={'Account menu for ' + state.identity.workspaceName}
          title={state.identity.workspaceName + ' · ' + state.identity.email}
          onClick={() => setOpen(!open)}
          data-account-menu
        >
          <span className="dot" aria-hidden="true" />
          <Icon name="account" className="account-icon" />
          <span className="name">{state.identity.workspaceName || 'Blitframe'}</span>
          <Icon name={open ? 'chevronUp' : 'chevronDown'} />
          {update && <span className="update-dot" title={'Version ' + update.version + ' is available'} data-update-dot />}
        </button>
      ) : (
        state.status !== 'connecting' && (
          <button
            className={compact ? 'chip' : 'icon'}
            aria-label="Help and version"
            title={compact ? 'Not connected to Blitframe' : undefined}
            aria-haspopup="menu"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            data-account-menu
          >
            {compact && (
              <>
                <span className="dot off" aria-hidden="true" />
                <Icon name="account" className="account-icon" />
                <span className="name">Not connected</span>
              </>
            )}
            <Icon name={open ? 'chevronUp' : 'chevronDown'} />
            {update && <span className="update-dot" title={'Version ' + update.version + ' is available'} data-update-dot />}
          </button>
        )
      )}
      {open && (
        <div className="menu" role="menu">
          {compact && !signedIn && state.status !== 'connecting' && (
            <>
              <button role="menuitem" onClick={run(() => connect(false))} data-menu-connect>
                Connect to Blitframe
              </button>
              <hr />
            </>
          )}
          {signedIn && (
            <>
              <p className="who" title={state.identity.workspaceName + '\n' + state.identity.email}>
                <strong>{state.identity.workspaceName}</strong>
                <span>{state.identity.email}</span>
              </p>
              <button role="menuitem" onClick={run(() => connect(true))} data-switch-workspace>
                Switch workspace
              </button>
              <button role="menuitem" onClick={run(() => services.openUrl(services.blitframe.consoleUrl))}>
                Open Blitframe <Icon name="external" />
              </button>
              <hr />
            </>
          )}
          {update && (
            <>
              <button role="menuitem" className="menu-update" onClick={run(() => services.openUrl(update.page))} data-update>
                {'Get version ' + update.version} <Icon name="external" />
              </button>
              <hr />
            </>
          )}
          <button role="menuitem" onClick={run(() => services.openUrl(services.helpUrl))} data-help>
            Help <Icon name="external" />
          </button>
          <button role="menuitem" onClick={run(() => services.openUrl(services.siteUrl))} data-site>
            blitframe.com <Icon name="external" />
          </button>
          <button role="menuitem" disabled>
            Blitframe for After Effects
            <span className="version">
              {services.version}
              {services.development ? ' dev' : ''}
            </span>
          </button>
          {signedIn && (
            <>
              <hr />
              <button role="menuitem" onClick={run(() => void disconnect())} data-disconnect>
                Disconnect
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
