import { useEffect, useState } from 'react';
import type { BlitframeLink } from '../../core/history';
import type { CompositionInfo } from '../../shared/bridge';
import type { Link } from '../export/useExports';
import { Icon } from '../components/Icon';
import { Pager, useLocalPage } from '../components/Paging';
import type { AdRef } from './chats';

// From the gallery, each send starts a new composition. Only an open composition offers version destinations.
export function UploadDialog({
  comps,
  readState,
  onRetry,
  activeId,
  linkOf,
  openAd,
  onSend,
  onClose,
}: {
  comps: CompositionInfo[];
  readState: 'loading' | 'ready' | 'failed';
  onRetry: () => void;
  activeId: number | null;
  linkOf: (c: CompositionInfo) => BlitframeLink | null;
  openAd: AdRef | null;
  onSend: (comp: CompositionInfo, to: Link) => void;
  onClose: () => void;
}) {
  // Wait for the fresh list before picking a default. A later timeline focus change must not change what we send.
  const [compId, setCompId] = useState<number | null>(() =>
    readState === 'ready' ? ((comps.find((c) => c.id === activeId) ?? comps.find((c) => !c.nested) ?? comps[0])?.id ?? null) : null,
  );
  const [allComps, setAllComps] = useState(false);
  const nested = comps.filter((c) => c.nested && c.id !== compId).length;
  const [filter, setFilter] = useState('');
  const text = filter.trim().toLowerCase();
  const matchesFilter = (c: CompositionInfo) => c.name.toLowerCase().includes(text) || c.folder.toLowerCase().includes(text);
  const shown = text ? comps.filter(matchesFilter) : allComps ? comps : comps.filter((c) => !c.nested || c.id === compId);
  const local = useLocalPage(
    shown,
    text + '/' + allComps,
    50,
    shown.findIndex((c) => c.id === compId),
  );
  const comp = comps.find((c) => c.id === compId) ?? null;
  const [customName, setName] = useState<string | null>(null);
  const name = customName ?? comp?.name ?? '';
  const [selection, setSelection] = useState<string | null>(null);
  const choices: AdRef[] = [];
  if (openAd) {
    const link = comp && linkOf(comp);
    if (link) choices.push({ projectId: link.projectId, name: link.projectName, variation: link.variation });
    if (link?.projectId !== openAd.projectId) choices.push(openAd);
    else if (link.variation !== openAd.variation) choices.unshift(openAd);
  }
  const idOf = (choice: AdRef) => choice.projectId + '/' + choice.variation;
  const target = selection ?? (choices.length ? idOf(choices[0]) : 'new');
  const picked = choices.find((choice) => idOf(choice) === target);
  const cleanName = name.trim();
  const valid =
    readState === 'ready' &&
    comp &&
    cleanName &&
    cleanName.length <= 200 &&
    !/\p{Cc}/u.test(name) &&
    (picked || target === 'new') &&
    local.items.includes(comp);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const choose = (c: CompositionInfo) => {
    setCompId(c.id);
    if (c.id !== compId) {
      setName(null);
      setSelection(null);
    }
  };

  const send = () => {
    if (!comp || !valid) return;
    onSend(
      comp,
      picked
        ? { kind: 'existing', versionName: cleanName, projectId: picked.projectId, projectName: picked.name, variation: picked.variation }
        : { kind: 'new', versionName: cleanName, name: cleanName },
    );
  };

  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        className="dialog upload-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="upload-composition-title"
        onKeyDown={(e) => {
          if (
            e.key !== 'Enter' ||
            e.nativeEvent.isComposing ||
            (e.target as HTMLElement).closest('.dialog-head, .dialog-foot, select, input[type=search], .pager, .upload-nested')
          )
            return;
          e.preventDefault();
          send();
        }}
        data-upload-dialog
        data-upload-target={picked?.projectId ?? 'new'}
      >
        <div className="dialog-head">
          <h2 id="upload-composition-title">From Composition</h2>
          <button className="icon" aria-label="Close" onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        {readState === 'loading' ? (
          <p role="status">Reading compositions from After Effects…</p>
        ) : readState === 'failed' ? (
          <>
            <p role="alert">Couldn’t read compositions from After Effects.</p>
            <div className="dialog-foot">
              <button onClick={onRetry}>Retry</button>
            </div>
          </>
        ) : !comps.length ? (
          <>
            <p className="muted">Open or create a composition in After Effects.</p>
            <div className="dialog-foot">
              <button onClick={onRetry}>Refresh</button>
            </div>
          </>
        ) : (
          <>
            <input type="search" placeholder="Search" aria-label="Search compositions" value={filter} onChange={(e) => setFilter(e.target.value)} />
            <div className="upload-comps" key={text + '/' + local.controls.index} role="radiogroup" aria-label="Composition">
              {text && !shown.length && <p className="muted">No matching compositions</p>}
              {local.items.map((c) => {
                const l = openAd && linkOf(c);
                return (
                  <button
                    key={c.id}
                    role="radio"
                    aria-checked={c.id === compId}
                    className={c.id === compId ? 'picked' : undefined}
                    onClick={() => choose(c)}
                    data-upload-comp={c.id}
                  >
                    <span className="ellipsis" title={c.name}>
                      {c.name}
                    </span>
                    <span className="muted ellipsis" title={c.width + '×' + c.height + (l ? ' · from ' + l.projectName : '')}>
                      {c.width}×{c.height}
                      {c.id === activeId ? ' · open' : ''}
                      {l ? ' · from ' + l.projectName : ''}
                    </span>
                  </button>
                );
              })}
              {!text && nested > 0 && (
                <button className="link upload-nested" onClick={() => setAllComps(!allComps)} data-upload-nested>
                  {allComps ? 'Hide nested compositions' : 'Show nested compositions (' + nested + ')'}
                </button>
              )}
            </div>
            <Pager controls={local.controls} label="local compositions" />
            {openAd && (
              <label className="upload-field">
                Send to
                <select aria-label="Send to" value={target} onChange={(e) => setSelection(e.target.value)}>
                  {choices.map((a) => (
                    <option key={idOf(a)} value={idOf(a)}>
                      {a.name} · {a.variation}
                    </option>
                  ))}
                  <option value="new">New composition</option>
                </select>
              </label>
            )}
            <label className="upload-field">
              {picked ? 'Version Name' : 'Composition Name'}
              <input
                type="text"
                autoFocus
                value={name}
                onFocus={(e) => e.target.select()}
                onChange={(e) => setName(e.target.value)}
                maxLength={200}
                data-version-name
              />
            </label>
            <div className="dialog-foot">
              <button onClick={onClose}>Cancel</button>
              <button className="primary" disabled={!valid} onClick={send} data-upload-send>
                {picked ? 'Add Version' : 'Create Composition'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
