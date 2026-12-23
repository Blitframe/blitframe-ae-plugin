import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { ImportResult } from '../../shared/bridge';
import { compMeta, plural, someNames } from '../../core/format';
import { checkFolder, importChecked, prepareImport, type PreparedImport } from '../flows';
import { errorMessage, isCancel, useConnection } from '../hooks';
import { useServices } from '../services';
import type { Project, Version } from '../../core/blitframe/types';

export interface PickedVersion {
  project: Project;
  variation: string;
  version: Version;
  // As the Versions list shows it, which is not Blitframe's own number.
  number?: number;
}

interface Line {
  at: Date;
  text: string;
  kind: 'info' | 'warn' | 'error';
}

interface Work {
  fraction: number | null;
  cancel: () => void;
}

export interface Imports {
  busy: boolean;
  started: boolean;
  openLocal: (source: string) => Promise<void>;
  openBlitframe: (picked: PickedVersion) => Promise<number | null>;
  clear: () => void;
  panel: (empty: string, dropOver?: boolean, back?: ReactNode) => ReactNode;
}

// The Import and Blitframe tabs each have their own imports, but After Effects builds one at a time.
let importing = 0;
const watchers = new Set<() => void>();
const setImporting = (n: number) => {
  importing += n;
  watchers.forEach((fn) => fn());
};
const watch = (fn: () => void) => {
  watchers.add(fn);
  return () => void watchers.delete(fn);
};
async function exclusive<T>(fn: () => Promise<T>, none: T): Promise<T> {
  if (importing) return none;
  setImporting(1);
  try {
    return await fn();
  } finally {
    setImporting(-1);
  }
}

const time = (d: Date) => d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

// An import into After Effects, from a folder, a ZIP or Blitframe, with the line about what is open and the log of what it did.
export function useImports(): Imports {
  const services = useServices();
  const { history, files, host } = services;
  const connection = useConnection();
  const [lines, setLines] = useState<Line[]>([]);
  const [status, setStatus] = useState<{ title: string; path?: string }>({ title: 'No project imported yet.' });
  const [work, setWork] = useState<Work | null>(null);
  const [result, setResult] = useState<(ImportResult & { name: string }) | null>(null);
  const [removed, setRemoved] = useState(false);
  const logEnd = useRef<HTMLDivElement>(null);
  const progressLine = useRef<number | null>(null);
  const building = useRef(false);
  const anyImporting = useSyncExternalStore(watch, () => importing) > 0;

  const log = (text: string, kind: Line['kind'] = 'info') => setLines((prev) => [...prev, { at: new Date(), text, kind }]);

  useEffect(() => {
    logEnd.current?.scrollIntoView({ block: 'end' });
  }, [lines]);

  useEffect(() => {
    services.onImportProgress((p) => {
      // After Effects delivers progress events asynchronously, so the last ones can arrive after the import has returned.
      if (!building.current) return;
      setWork((w) => w && { ...w, fraction: p.done / Math.max(1, p.total) });
      const text = 'Building layer ' + p.done + ' of ' + p.total + (p.layer ? ': ' + p.layer : '');
      setLines((prev) => {
        if (progressLine.current !== null && progressLine.current === prev.length - 1) {
          return [...prev.slice(0, -1), { at: new Date(), text, kind: 'info' }];
        }
        progressLine.current = prev.length;
        return [...prev, { at: new Date(), text, kind: 'info' }];
      });
    });
  }, [services]);

  const projectFolder = async (): Promise<string | null> => {
    try {
      return (await host.projectInfo()).projectFolder;
    } catch {
      return null;
    }
  };

  const describe = (prepared: PreparedImport) => {
    const { check, missingFonts } = prepared;
    log('data.json · ' + compMeta(check) + ' · ' + plural(check.layers.total, 'layer', 'layers'));
    if (check.files.length) {
      log(
        check.missingFiles.length
          ? check.missingFiles.length +
              ' of ' +
              plural(check.files.length, 'file', 'files') +
              ' missing: ' +
              someNames(check.missingFiles.map((f) => f.name))
          : plural(check.files.length, 'image or video', 'images and videos') + ' found',
        check.missingFiles.length ? 'error' : 'info',
      );
    }
    for (const font of missingFonts) log('Font "' + font + '" is not installed: install it and After Effects swaps it in for the substitute', 'warn');
  };

  const build = async (prepared: PreparedImport, origin: PickedVersion | null): Promise<number | null> => {
    const cancel = files.cancelFile();
    setWork({ fraction: 0, cancel: () => cancel.trigger() });
    progressLine.current = null;
    log('Building the composition…');
    building.current = true;
    const done = await importChecked(services, prepared, cancel, !!services.store.get('verboseLog', false));
    building.current = false;
    cancel.remove();
    progressLine.current = null;
    for (const note of done.notes ?? []) log((note.layer ? note.layer + ': ' : '') + note.message, note.severity === 'error' ? 'error' : 'warn');
    if (done.cancelled) log('Import cancelled; nothing was kept.', 'warn');
    else if (done.ok)
      log('Imported ' + done.name + ' (' + plural(done.layers || 0, 'layer', 'layers') + ', ' + Number(done.seconds || 0).toFixed(1) + ' s)');
    else log(done.outcome || 'Import failed.', 'error');
    if (done.ok && done.compId !== null && origin) {
      try {
        history.setLink(await host.projectInfo(), done.compId, {
          projectId: origin.project.id,
          projectName: origin.project.name,
          variation: origin.variation,
          versionId: origin.version.id,
          workspaceId: connection.status === 'signedIn' ? connection.identity.workspaceId : '',
          folderId: done.folderId,
        });
        log('Linked to ' + origin.project.name + ' in Blitframe: exporting this composition updates that project.', 'info');
      } catch {
        // the link only saves picking the project again on export
      }
    }
    setResult(done);
    setWork(null);
    return done.ok ? done.compId : null;
  };

  const start = () => {
    setLines([]);
    setResult(null);
    setRemoved(false);
  };

  const openLocal = async (source: string) => {
    start();
    setStatus({ title: 'Reading', path: source });
    log((/\.zip$/i.test(source) ? 'Unpacking ' : 'Reading ') + source);
    setWork({ fraction: null, cancel: () => undefined });
    try {
      const prepared = await prepareImport(services, source, await projectFolder());
      history.remember(prepared.check.name, source);
      setStatus({ title: prepared.check.name, path: source });
      describe(prepared);
      await build(prepared, null);
    } catch (err) {
      log(errorMessage(err), 'error');
      setWork(null);
    }
  };

  const openBlitframe = async (picked: PickedVersion): Promise<number | null> => {
    start();
    setStatus({ title: picked.project.name + (picked.number ? ' · version ' + picked.number : '') + ' · from Blitframe' });
    const controller = new AbortController();
    setWork({ fraction: null, cancel: () => controller.abort() });
    log('Downloading ' + picked.project.name + (picked.number ? ', version ' + picked.number : '') + '…');
    const name = picked.project.name + (picked.number ? ' V' + picked.number : '');
    try {
      const target = files.importFolder(await projectFolder(), name);
      const folder = await services.blitframe.fetch(picked.version.id, target, {
        signal: controller.signal,
        onProgress: (p) => setWork((w) => w && { ...w, fraction: p.fraction }),
      });
      const prepared = await checkFolder(services, folder, folder);
      (prepared.check.data as { nm?: string }).nm = name;
      prepared.check.name = name;
      history.remember(prepared.check.name, folder);
      describe(prepared);
      return await build(prepared, picked);
    } catch (err) {
      log(isCancel(err) ? 'Cancelled.' : errorMessage(err), isCancel(err) ? 'warn' : 'error');
      setWork(null);
      return null;
    }
  };

  const remove = async () => {
    if (result?.folderId === null || result?.folderId === undefined) return;
    try {
      const gone = await host.removeImport(result.folderId);
      log(gone ? 'Removed ' + result.name + ' and everything the import added.' : 'It was already gone from the project.');
      setRemoved(true);
    } catch (err) {
      log(errorMessage(err), 'error');
    }
  };

  const opened = !!result?.ok && result.compId !== null && !removed;

  const panel = (empty: string, dropOver = false, back?: ReactNode) => (
    <>
      <p className="import-status" title={status.path ? status.title + '\n' + status.path : status.title}>
        <span className="ellipsis">{status.title}</span>
        {status.path && <span aria-hidden="true">·</span>}
        {status.path && (
          <span className="tail">
            <bdi dir="ltr">{status.path}</bdi>
          </span>
        )}
      </p>
      <div className={'log' + (dropOver ? ' drop-over' : '')} role="log" aria-live="polite" data-import-log>
        {lines.length === 0 && <span className="faint">{empty}</span>}
        {lines.map((l, i) => (
          <div key={i} className={l.kind === 'info' ? undefined : l.kind}>
            {'[' + time(l.at) + '] ' + l.text}
          </div>
        ))}
        <div ref={logEnd} />
      </div>
      <div className="import-foot">
        {work ? (
          <>
            <div className={'meter' + (work.fraction === null ? ' busy' : '')}>
              <span style={work.fraction === null ? undefined : { width: Math.round(work.fraction * 100) + '%' }} />
            </div>
            <button onClick={work.cancel} data-import-cancel>
              Cancel
            </button>
          </>
        ) : (
          <>
            {back}
            {(!back || opened) && (
              <>
                <button disabled={!opened} onClick={() => result?.compId != null && void host.openComposition(result.compId)} data-open-composition>
                  Open composition
                </button>
                <button disabled={!opened || result?.folderId == null} onClick={() => void remove()} data-remove-import>
                  Remove from project
                </button>
              </>
            )}
            <span className="spacer" />
            {lines.length > 0 && (
              <button
                className="link quiet"
                onClick={() => services.copyText(lines.map((l) => '[' + time(l.at) + '] ' + l.text).join('\n'))}
                data-copy-log
              >
                Copy log
              </button>
            )}
          </>
        )}
      </div>
    </>
  );

  const clear = () => {
    if (work) return;
    start();
    setStatus({ title: 'No project imported yet.' });
  };

  return {
    busy: !!work || anyImporting,
    started: lines.length > 0,
    openLocal: (source) => exclusive(() => openLocal(source), undefined),
    openBlitframe: (picked) => exclusive(() => openBlitframe(picked), null),
    clear,
    panel,
  };
}
