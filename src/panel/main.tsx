import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ServicesContext, type Services } from './services';
import './styles.css';

async function services(): Promise<Services> {
  if ((window as { cep?: unknown }).cep) {
    const { createCepServices } = await import('../platform/cep');
    const created = await createCepServices();
    if (!__BLITFRAME_RELEASE__ && created.development) {
      const { runTestJob } = await import('./devJobs');
      void runTestJob(created);
    }
    return created;
  }
  // A plain browser (development and the screen tests) gets fakes; the released panel never runs outside After Effects.
  if (!__BLITFRAME_RELEASE__) {
    const { createMockServices } = await import('../platform/mock');
    return createMockServices(new URLSearchParams(location.search));
  }
  throw new Error('Blitframe for After Effects runs inside After Effects.');
}

const root = createRoot(document.getElementById('app')!);
services()
  .then((s) =>
    root.render(
      <StrictMode>
        <ServicesContext.Provider value={s}>
          <App />
        </ServicesContext.Provider>
      </StrictMode>,
    ),
  )
  .catch((err: Error) => {
    root.render(
      <main>
        <div className="body">
          <div className="empty">
            <strong>The panel could not start</strong>
            <p>{err.message}</p>
          </div>
        </div>
      </main>,
    );
  });
