import type { Connection, ConnectionState } from './session';

// Each session owns its issuer, REST client, refresh-token lock and MCP destination as one unit.
// Keep an existing session until sign-out. Never pass its token to the other issuer.
export async function panelSession<T extends { auth: Connection }>(preferred: T, previous?: () => Promise<T>) {
  await preferred.auth.restore();
  let active = preferred;
  if (previous && preferred.auth.current.status === 'signedOut') {
    const old = await previous();
    await old.auth.restore();
    if (old.auth.current.status === 'signedIn') active = old;
  }

  const listeners = new Set<(state: ConnectionState) => void>();
  function observe(session: T) {
    const unsubscribe = session.auth.subscribe((state) => {
      if (session !== preferred && state.status === 'signedOut') {
        unsubscribe();
        active = preferred;
        observe(preferred);
      }
      for (const listener of listeners) listener(active.auth.current);
    });
  }
  observe(active);
  return {
    get active() {
      return active;
    },
    get current() {
      return active.auth.current;
    },
    subscribe(fn: (state: ConnectionState) => void) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    connect: (options?: { chooseWorkspace?: boolean }) => active.auth.connect(options),
    cancelConnect: () => active.auth.cancelConnect(),
    disconnect: () => active.auth.disconnect(),
  };
}
