import { useCallback, useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import type { UpdateInfo } from '../core/update';
import { Account } from './components/Account';
import { Icon, type IconName } from './components/Icon';
import { Mark } from './components/Mark';
import { Notice, type NoticeAction } from './components/Notice';
import { ValidatorBar } from './components/ValidatorBar';
import { BlitframeView } from './blitframe/BlitframeView';
import { ExportView } from './export/ExportView';
import { useConnection, usePanelWidth, useStored } from './hooks';
import { ImportView } from './import/ImportView';
import { ReportsView } from './reports/ReportsView';
import { useServices } from './services';
import { VALIDATOR_IDLE, ValidatorContext, type ValidatorApi, type ValidatorState } from './validator';

type Tab = 'blitframe' | 'export' | 'import';

const TABS: { id: Tab; label: string; short: string; icon?: IconName }[] = [
  { id: 'blitframe', label: 'Blitframe', short: 'Comps' },
  { id: 'export', label: 'Export', short: 'Export', icon: 'upload' },
  { id: 'import', label: 'Import', short: 'Import', icon: 'download' },
];

// Keep text for both transfer directions, even when the panel is docked at minimum width.
const FULL_TABS = 520;
const SHORT_TABS = 280;

function applyTheme(theme: { background: string; light: boolean }) {
  const root = document.documentElement;
  root.style.setProperty('--bg', theme.background);
  root.classList.toggle('light', theme.light);
}

export function App() {
  const services = useServices();
  const connection = useConnection();
  const width = usePanelWidth();
  const tabs = width >= FULL_TABS ? 'full' : 'short';
  const [stored, setTab] = useStored<Tab>('tab', 'blitframe');
  const tab = TABS.some((t) => t.id === stored) ? stored : 'blitframe';
  const [, setThemeTick] = useState(0);
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const [updateSeen, setUpdateSeen] = useStored<string | null>('updateSeen', null);
  const [note, setNote] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<unknown>(null);
  const [validator, setValidator] = useState<ValidatorState>(VALIDATOR_IDLE);
  const [validatorOpen, setValidatorOpen] = useState(false);
  const [report, setReport] = useState<{ path: string; n: number } | null>(null);

  const openReport = (path: string) => setReport((r) => ({ path, n: (r?.n ?? 0) + 1 }));

  const validatorApi = useMemo<ValidatorApi>(() => ({ state: validator, set: setValidator, open: () => setValidatorOpen(true) }), [validator]);

  // One notice at a time: a connection error first, then a note from the account menu, then a new version, then the one about an unsafe
  // store. Each is dismissed for what it came from, so the same error after another try shows again. A new version is dismissed for good.
  const unsafe = connection.status === 'signedIn' && !connection.persistent;
  const newer = update && update.version !== updateSeen ? update : null;
  const notice: { kind: 'error' | 'info'; text: string; from: unknown; action?: NoticeAction } | null =
    connection.status === 'error'
      ? { kind: 'error', text: connection.message, from: connection }
      : note
        ? { kind: 'info', text: note, from: note }
        : newer
          ? {
              kind: 'info',
              text: 'Version ' + newer.version + ' is available.',
              from: newer,
              action: { label: 'Download', run: () => services.openUrl(newer.url) },
            }
          : unsafe
            ? { kind: 'info', text: "This computer can't keep the connection safely, so you'll connect again next time.", from: connection }
            : null;
  const shown = notice && notice.from !== dismissed ? notice : null;
  const dismiss = useCallback(() => {
    setNote(null);
    setDismissed(notice?.from ?? null);
  }, [notice?.from]);

  useEffect(() => {
    void services.checkUpdate().then(setUpdate);
  }, [services]);

  useEffect(() => {
    const update = () => {
      try {
        applyTheme(services.theme());
      } catch {
        // the default dark colours stand
      }
      setThemeTick((t) => t + 1);
    };
    update();
    services.onThemeChange(update);
  }, [services]);

  const onTabKey = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const i = TABS.findIndex((t) => t.id === tab);
    const next = TABS[(i + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length].id;
    setTab(next);
    document.getElementById('tab-' + next)?.focus();
  };

  return (
    <ValidatorContext.Provider value={validatorApi}>
      <header className="topbar">
        <Mark />
        <nav className={'tabs ' + tabs} role="tablist" onKeyDown={onTabKey}>
          {TABS.map((t) => (
            <button
              key={t.id}
              className="tab"
              role="tab"
              id={'tab-' + t.id}
              aria-controls={'view-' + t.id}
              aria-selected={tab === t.id}
              aria-label={tabs === 'full' ? undefined : t.label}
              title={tabs === 'full' ? undefined : t.label}
              tabIndex={tab === t.id ? 0 : -1}
              onClick={() => setTab(t.id)}
            >
              {width >= 400 && t.icon && <Icon name={t.icon} />}
              {width < SHORT_TABS ? t.short : t.label}
            </button>
          ))}
        </nav>
        <Account onNote={setNote} update={update} compact={tabs !== 'full'} />
      </header>

      <main>
        {shown && (
          <Notice
            kind={shown.kind}
            text={shown.text}
            action={shown.action}
            onDismiss={newer && shown.from === newer ? () => setUpdateSeen(newer.version) : dismiss}
          />
        )}
        <BlitframeView visible={tab === 'blitframe' && !report} onOpenReport={openReport} />
        <ExportView visible={tab === 'export' && !report} onOpenReport={openReport} />
        {(tab === 'export' || tab === 'blitframe') && report && (
          <section className="view" role="tabpanel" id="view-report" aria-labelledby={'tab-' + tab}>
            <ReportsView key={report.n} openPath={report.path} onClose={() => setReport(null)} />
          </section>
        )}
        <ImportView visible={tab === 'import'} />
      </main>

      <ValidatorBar state={validator} open={validatorOpen} onToggle={() => setValidatorOpen(!validatorOpen)} />
    </ValidatorContext.Provider>
  );
}
