import type { CompositionInfo } from '../../shared/bridge';
import type { ImportInterrupted, Published } from '../../core/blitframe/publish';
import type { CompositionCheck } from '../../core/blitframe/types';
import type { ExportResult } from '../../core/exporter/session';
import { countBySeverity, type Finding } from '../../core/findings';
import { totalSize } from '../../core/files/package';
import { compMeta, formatSize, plural } from '../../core/format';
import { FontPrompt, type MissingFace } from './FontPrompt';
import { useSearchPage } from '../components/Paging';
import { Icon } from '../components/Icon';
import { useConnection } from '../hooks';
import { useServices } from '../services';

export type Target = 'blitframe' | 'folder';

export type ResendChoice = 'anyway' | { include: boolean; replacements: ReadonlyMap<string, string> };

export interface RunItem {
  comp: CompositionInfo;
  jsonPath: string;
  temp: boolean;
  state: 'waiting' | 'running' | 'done' | 'failed' | 'cancelled';
  step: string;
  fraction: number | null;
  result: ExportResult | null;
  published: Published | null;
  resume?: ImportInterrupted['resume'];
  importing?: boolean;
  projectId?: string;
  check: CompositionCheck | null;
  error: string | null;
  missing?: MissingFace[];
  fix: 'fonts' | 'check' | null;
}

export interface Run {
  target: Target;
  items: RunItem[];
  finished: boolean;
  stopping: boolean;
  seconds: number;
}

// Blitframe's own verdict, word for word: on the version it took, else from its check before the send. One that stayed on this computer
// shows the exporter's checks.
export function itemFindings(item: RunItem): Finding[] {
  const verdict = item.published?.version ?? item.check;
  const out: Finding[] = verdict
    ? [
        ...verdict.problems.map((message): Finding => ({ severity: 'error', comp: item.comp.name, message })),
        ...verdict.warnings.map((message): Finding => ({ severity: 'warning', comp: item.comp.name, message })),
      ]
    : (item.result?.findings ?? []).map((f) => ({ comp: item.comp.name, ...f }));
  if (item.error && !item.fix) out.push({ severity: 'error', comp: item.comp.name, message: item.error });
  return out;
}

function counts(item: RunItem): string {
  const c = countBySeverity(itemFindings(item).filter((f) => f.message !== item.error));
  return [c.error ? plural(c.error, 'error', 'errors') : '', c.warning ? plural(c.warning, 'warning', 'warnings') : ''].filter(Boolean).join(', ');
}

// Exporting, then Done: one row per composition with what is happening to it, and what to do when sending it needs an answer.
export function ExportRun({
  run,
  onResend,
  onRetryExport,
  onCancel,
  onDone,
  onOpenReport,
}: {
  run: Run;
  onResend: (index: number, choice?: ResendChoice) => void;
  onRetryExport?: () => void;
  onCancel: () => void;
  onDone: () => void;
  onOpenReport: (path: string) => void;
}) {
  const services = useServices();
  const connection = useConnection();
  const signedIn = connection.status === 'signedIn';
  const { files } = services;
  const toBlitframe = run.target === 'blitframe';
  const total = run.items.length;
  const page = useSearchPage(run.items, 'exports', (item) => [item.comp.name, item.state, item.error].join(' '));
  const done = run.items.filter((i) => i.state === 'done').length;
  const current = run.items.find((i) => i.state === 'running');
  const fraction = run.finished
    ? 1
    : (run.items.filter((i) => i.state !== 'waiting' && i.state !== 'running').length + (current?.fraction ?? 0)) / total;
  const asking = run.items.filter((i) => i.state === 'failed' && i.fix === 'fonts').length;
  const workspace = signedIn ? connection.identity.workspaceId : '';
  const fontPrompt = (fonts: MissingFace[], index: number) => (
    <FontPrompt key={workspace} fonts={fonts} onClose={total === 1 ? onDone : undefined} onSend={(choice) => onResend(index, choice)} />
  );
  if (run.finished && asking === 1 && total === 1 && signedIn && run.items[0].missing) {
    return (
      <section className="view font-screen" data-run="done" data-run-item="failed">
        {fontPrompt(run.items[0].missing, 0)}
      </section>
    );
  }
  const failed = run.items.filter((i) => i.state === 'failed').length - asking;
  const cancelled = run.items.some((i) => i.state === 'cancelled');
  const issue = toBlitframe && run.finished && total === 1 && failed ? run.items[0] : null;

  const ended = cancelled ? 'stopped' : !done && failed ? 'failed' : 'finished';
  const title = run.finished
    ? toBlitframe
      ? done === total
        ? 'Exported to Blitframe'
        : 'Export to Blitframe ' + ended
      : done === total
        ? 'Exported locally'
        : 'Local export ' + ended
    : toBlitframe
      ? 'Exporting to Blitframe'
      : 'Exporting locally';
  const skipped = run.items.filter((i) => i.state === 'cancelled').length;
  const subtitle = run.finished
    ? [
        done ? plural(done, 'composition', 'compositions') + (toBlitframe ? ' sent' : ' exported') : '',
        failed ? failed + ' failed' : '',
        asking ? asking + ' waiting for you' : '',
        skipped ? skipped + ' not exported' : '',
        done ? run.seconds.toFixed(1) + ' s' : '',
      ]
        .filter(Boolean)
        .join(' · ')
    : current
      ? current.comp.name + ' · ' + current.step
      : run.stopping
        ? 'Cancelling'
        : '';

  return (
    <section className="view" data-run={run.finished ? 'done' : 'running'}>
      <div className="run-head">
        {issue ? (
          <h2 role="alert">{issue.resume ? 'Check upload status' : issue.fix ? 'Review composition' : 'Upload failed'}</h2>
        ) : (
          <>
            <h2>{title}</h2>
            <span className="muted ellipsis" title={subtitle}>
              {subtitle}
            </span>
            <span className="right">{done + ' of ' + total + ' done'}</span>
          </>
        )}
      </div>
      {!issue && (
        <div className="run-meter">
          <div
            className="meter"
            role="progressbar"
            aria-label={title}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(fraction * 100)}
          >
            <span style={{ width: Math.round(fraction * 100) + '%' }} />
          </div>
        </div>
      )}
      {page.search}
      <div className="run-list" key={page.key}>
        <ul className="box">
          {page.rows.map(({ item, index }) => {
            const folder = files.dirname(item.jsonPath);
            const summary = counts(item);
            return (
              <li key={item.comp.id} data-run-item={item.state}>
                <div className="run-line">
                  {item.state === 'running' ? (
                    <Icon name="spinner" className="spin" />
                  ) : item.state === 'done' ? (
                    <Icon name="ok" className={countBySeverity(itemFindings(item)).error ? 'state-warn' : 'state-ok'} />
                  ) : item.state === 'failed' && item.fix === 'fonts' ? (
                    <Icon name="circle" className="state-ask" />
                  ) : item.state === 'failed' ? (
                    <Icon name="error" className="state-error" />
                  ) : (
                    <Icon name="circle" className="muted" />
                  )}
                  <span className="run-name">
                    <strong title={item.comp.name}>{item.comp.name}</strong>
                    {!toBlitframe && run.finished && item.state === 'done' ? (
                      <span className="path tail" title={folder}>
                        <bdi dir="ltr">{folder}</bdi>
                      </span>
                    ) : (
                      <span className="path" title={compMeta(item.comp)}>
                        {compMeta(item.comp)}
                      </span>
                    )}
                  </span>
                  <span className="run-state">
                    {item.state === 'waiting' && 'Waiting'}
                    {item.state === 'cancelled' && 'Not exported'}
                    {item.state === 'running' && (
                      <>
                        <span className="meter">
                          <span style={{ width: Math.round((item.fraction ?? 0) * 100) + '%' }} />
                        </span>
                        {item.step}
                      </>
                    )}
                    {item.state === 'failed' &&
                      (item.resume
                        ? 'Status unknown'
                        : item.fix === 'fonts'
                          ? 'Waiting for you'
                          : toBlitframe && item.result?.ok
                            ? 'Exported, not sent'
                            : 'Failed')}
                    {item.state === 'done' && (
                      <>
                        {[
                          item.published ? 'In Blitframe · version ' + item.published.version.number : '',
                          item.result?.files.length ? formatSize(totalSize(item.result.files)) : '',
                          summary,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                        {item.result?.reportPath && (
                          <button className="link" onClick={() => onOpenReport(item.result!.reportPath!)}>
                            Report
                          </button>
                        )}
                        {item.published ? (
                          <button className="link" onClick={() => services.openUrl(services.blitframe.projectUrl(item.published!.projectId))}>
                            Open in Blitframe
                          </button>
                        ) : (
                          !item.temp && (
                            <button className="link link-icon" onClick={() => services.openFolder(folder)}>
                              <Icon name="folder" />
                              Open folder
                            </button>
                          )
                        )}
                      </>
                    )}
                  </span>
                </div>
                {item.state === 'failed' && (
                  <div className="run-fix">
                    {item.fix === 'fonts' && run.finished && signedIn && item.missing ? (
                      fontPrompt(item.missing, index)
                    ) : (
                      <p className="error-text">{item.error}</p>
                    )}
                    {item.fix === 'check' && run.finished && signedIn && <button onClick={() => onResend(index, 'anyway')}>Send anyway</button>}
                    {item.result?.scriptsBlocked && run.finished && (
                      <button
                        className="primary"
                        onClick={() => void services.host.openScriptingSettings().then((allowed) => allowed && onRetryExport?.())}
                      >
                        Open settings
                      </button>
                    )}
                    {onRetryExport && run.finished && (
                      <button className={item.result?.scriptsBlocked ? undefined : 'primary'} onClick={onRetryExport}>
                        Retry export
                      </button>
                    )}
                    {!item.fix && run.finished && toBlitframe && item.result?.ok && signedIn && (
                      <button className={issue ? 'primary' : undefined} onClick={() => onResend(index)}>
                        {item.resume ? 'Check status' : 'Send again'}
                      </button>
                    )}
                    {run.finished && toBlitframe && item.result?.ok && !signedIn && (
                      <button disabled={connection.status === 'connecting'} onClick={() => void services.connection.connect()} data-run-connect>
                        {connection.status === 'connecting' ? 'Signing in…' : 'Connect to Blitframe'}
                      </button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        {page.pager}
      </div>
      <div className="footer">
        <span className="spacer" />
        {run.finished ? (
          <button className={toBlitframe && !done ? undefined : 'primary'} onClick={onDone} data-run-done>
            {run.items[0]?.resume ? 'Dismiss' : toBlitframe && done === 0 ? 'Cancel upload' : 'Done'}
          </button>
        ) : (
          <button onClick={onCancel} disabled={run.stopping} data-run-cancel>
            Cancel
          </button>
        )}
      </div>
    </section>
  );
}
