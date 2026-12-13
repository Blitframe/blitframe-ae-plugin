import { useSearchPage } from './Paging';
import { useEffect, useMemo, useRef, useState } from 'react';
import { countBySeverity, type Finding } from '../../core/findings';
import { plural } from '../../core/format';
import { useServices } from '../services';
import type { ValidatorState } from '../validator';
import { Icon } from './Icon';

const ORDER = { error: 0, warning: 1, info: 2 };

function asText(findings: Finding[]): string {
  return findings.map((f) => [f.severity.toUpperCase(), f.comp ?? '', f.layer ?? '', f.property ?? '', f.message].join('\t')).join('\n');
}

function Counts({ findings }: { findings: Finding[] }) {
  const counts = countBySeverity(findings);
  if (!counts.error && !counts.warning) return <span className="count ok">No errors or warnings</span>;
  return (
    <>
      {counts.error > 0 && <span className="count error">{plural(counts.error, 'error', 'errors')}</span>}
      {counts.warning > 0 && <span className="count warning">{plural(counts.warning, 'warning', 'warnings')}</span>}
    </>
  );
}

// The old Validator: a bar under every screen with the last export's counts; open, its errors and warnings one per row.
export function ValidatorBar({ state, open, onToggle }: { state: ValidatorState; open: boolean; onToggle: () => void }) {
  const services = useServices();
  const [copied, setCopied] = useState<'report' | 'ids' | null>(null);
  const rows = useMemo(() => (open ? [...state.findings].sort((a, b) => ORDER[a.severity] - ORDER[b.severity]) : []), [open, state.findings]);
  const page = useSearchPage(rows, 'findings', (f) => [f.severity, f.comp, f.layer, f.property, f.message].join(' '));
  const table = useRef<HTMLDivElement>(null);
  useEffect(() => {
    table.current?.scrollTo({ top: 0 });
  }, [page.key]);
  const copy = (what: 'report' | 'ids', text: string) => {
    services.copyText(text);
    setCopied(what);
  };

  return (
    <div className={'validator' + (open ? ' open' : '')} data-validator>
      <div className="vbar">
        <button className="toggle" aria-expanded={open} onClick={onToggle} data-validator-toggle>
          <Icon name="chevronRight" />
          <strong>Validator</strong>
        </button>
        <span className="result">
          {state.status === 'idle' && <span className="muted">no export yet</span>}
          {state.status === 'checking' && <span className="muted">checking…</span>}
          {state.status === 'done' && <Counts findings={state.findings} />}
          {open && state.status === 'done' && state.sent && (
            <>
              <span className="sent">Exported to Blitframe</span>
              <button className="link" onClick={() => services.openUrl(services.blitframe.projectUrl(state.sent!.projectId))}>
                Open in Blitframe
              </button>
              <button className="link" onClick={() => copy('ids', 'Project ID: ' + state.sent!.projectId + '\nVersion ID: ' + state.sent!.versionId)}>
                {copied === 'ids' ? 'Copied' : 'Copy IDs'}
              </button>
            </>
          )}
        </span>
        {open && rows.length > 0 ? (
          <button className="link copy-report" onClick={() => copy('report', asText(rows))}>
            {copied === 'report' ? 'Copied' : 'Copy report'}
          </button>
        ) : (
          <span className="version">
            v{services.version}
            {services.development ? ' dev' : ''}
          </span>
        )}
      </div>
      {open && (
        <div className="vtable" ref={table}>
          {page.search}
          <div role="table" aria-label="Validator">
            {rows.length === 0 ? (
              <p className="vempty">
                {state.status === 'idle' ? 'Export a composition to check it.' : state.status === 'checking' ? 'Checking…' : 'Nothing to fix.'}
              </p>
            ) : (
              <>
                <div className="vrow head colhead" role="row">
                  <span>Severity</span>
                  <span>Comp</span>
                  <span>Layer</span>
                  <span className="wide-only">Property</span>
                  <span>Message</span>
                </div>
                {page.rows.map(({ item: f, index: i }) => (
                  <div className="vrow" role="row" key={i}>
                    <span className={'sev sev-' + f.severity}>{f.severity.toUpperCase()}</span>
                    <span title={f.comp}>{f.comp}</span>
                    <span title={f.layer}>
                      {f.comp && (f.layerIndex ?? f.layer) !== undefined ? (
                        <button
                          className="layer"
                          title="Select this layer in After Effects"
                          onClick={() => void services.host.selectLayer(f.comp!, f.layerIndex ?? f.layer!)}
                        >
                          {f.layer}
                        </button>
                      ) : (
                        f.layer
                      )}
                    </span>
                    <span className="wide-only" title={f.property}>
                      {f.property}
                    </span>
                    <span className="msg">{f.message}</span>
                  </div>
                ))}
              </>
            )}
          </div>
          {page.pager}
        </div>
      )}
    </div>
  );
}
