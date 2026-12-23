import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useServices } from '../services';
import { Icon } from '../components/Icon';
import { errorMessage } from '../hooks';
import type { Chats } from './chats';
import type { Renders } from './useRenders';
import { ResultPreview, type Previews } from './Previews';
import { ResultSearch } from './ResultSearch';
import { finished, variationTitle, type Final, type FindVersion, type Results, type VersionRow } from './turnResults';

export interface ChatSelection {
  version?: string;
  hidden: ReadonlySet<string>;
  find: (id: string) => VersionRow | undefined;
  listed: FindVersion;
  number: (v: { id: string; number?: number }) => number | undefined;
  previews: Previews;
  renders: Renders;
  pick: (versionId: string) => void;
  refresh: () => void;
  renderNew: (ids: string[]) => void;
}

// Keep just the batch id until it finishes. Reopening a project resumes the wait.
function Pending({
  id,
  project,
  chatKey,
  chats,
  refresh,
  render,
}: {
  id: string;
  project: string;
  chatKey: string;
  chats: Chats;
  refresh: () => void;
  render: (versionIds: string[]) => void;
}) {
  const { blitframe } = useServices();
  const [progress, setProgress] = useState('');
  const [failure, setFailure] = useState('');
  const renderNow = useRef(render);
  useEffect(() => {
    renderNow.current = render;
  });
  useEffect(() => {
    if (failure) return;
    const controller = new AbortController();
    const { signal } = controller;
    const asked = new Set<string>();
    void (async () => {
      while (!signal.aborted) {
        const batch = await blitframe.waitVariationBatch(project, id, signal);
        if (signal.aborted) return;
        if (finished(batch)) {
          renderNow.current(chats.batchFinished(chatKey, id, batch));
          refresh();
          return;
        }
        if (batch.total) {
          const ready = batch.variations.filter((v) => v.status === 'succeeded');
          setProgress(ready.length + ' of ' + batch.total + ' ready');
          const fresh = ready.flatMap(({ headVersionId: id }) => (id && id !== batch.sourceVersionId && !asked.has(id) ? [id] : []));
          fresh.forEach((id) => asked.add(id));
          renderNow.current(fresh);
        }
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    })().catch((error) => {
      if (!signal.aborted) setFailure(errorMessage(error));
    });
    return () => controller.abort();
  }, [id, project, chatKey, blitframe, chats, refresh, failure]);
  return failure ? (
    <div role="alert">
      {failure}{' '}
      <button className="link" onClick={() => setFailure('')}>
        Retry
      </button>
    </div>
  ) : (
    <div role="status" className="chat-step running">
      <Icon name="spinner" className="spin" />
      <span>Creating versions…</span>
      {progress && <span className="muted">{progress}</span>}
    </div>
  );
}

export function ChatResults({
  results,
  finals,
  space,
  selection,
  chats,
  chatKey,
  project,
}: {
  results: Results;
  finals: Final[];
  space: { width: number; height: number };
  selection: ChatSelection;
  chats: Chats;
  chatKey: string;
  project: string;
}) {
  const items = finals.map((v) => {
    const name = selection.find(v.id)?.title ?? variationTitle(v.variation);
    const number = selection.number(v);
    return { id: v.id, title: [number ? 'V' + number : '', name].filter(Boolean).join(' · ') || 'New version', text: v.message ?? '' };
  });
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const terms = query.split(/\s+/);
  const matches = query ? items.filter(({ title, text }) => terms.every((term) => (title + ' ' + text).toLowerCase().includes(term))) : items;

  // A completed turn already has all the names and IDs. Give the scrollbar its
  // full extent, but only mount the visible rows and a small buffer on each side.
  const list = useRef<HTMLDivElement>(null);
  const searchable = items.length > 10;
  const compact = space.height < 84;
  const longNames = items.some((item) => item.title.length > 16);
  const columns = Math.min(Math.max(1, matches.length), space.width >= 552 ? 3 : space.width >= (longNames ? 376 : 316) ? 2 : 1);
  const rowHeight = compact ? Math.max(36, Math.min(42, Math.floor(space.height) - 26)) : 48;
  const headHeight = compact ? 26 : 34;
  const rows = Math.max(1, Math.min(4, Math.floor((space.height - headHeight) / rowHeight)));
  const totalRows = Math.ceil(matches.length / columns);
  const [offset, setOffset] = useState(0);
  const [filteredOffset, setFilteredOffset] = useState(0);
  const firstRow = Math.min(Math.floor((query ? filteredOffset : offset) / columns), Math.max(0, totalRows - rows));
  const start = searchable ? Math.max(0, firstRow - 3) * columns : 0;
  const end = searchable ? (firstRow + rows + 3) * columns : items.length;
  const from = firstRow * columns + 1;
  const to = Math.min(matches.length, (firstRow + rows) * columns);
  useLayoutEffect(() => {
    const el = list.current;
    // Restore the same item on resize and when clearing a search. Leave
    // partial-row offsets untouched while the user is scrolling.
    if (el && Math.floor(el.scrollTop / rowHeight) !== firstRow) el.scrollTop = firstRow * rowHeight;
  }, [firstRow, rowHeight, query]);
  const count = (n: number, term: string) => n + ' ' + term + (n === 1 ? '' : 's');
  const title = count(items.length, 'version');
  return (
    <div className="chat-results" data-chat-results>
      {results.pending.map((id) => (
        <Pending key={id} id={id} project={project} chats={chats} chatKey={chatKey} refresh={selection.refresh} render={selection.renderNew} />
      ))}
      {results.failed > 0 && <span className="muted">{count(results.failed, 'version')} could not be created.</span>}
      {items.length > 0 && (
        <>
          <div className="result-head" data-compact={compact || undefined}>
            <strong className="ellipsis" title={title}>
              {searchable && space.width >= 316 && totalRows > rows && <span className="muted">{from === to ? from : from + '–' + to} of </span>}
              {query && matches.length ? <span role="status">{matches.length === 1 ? '1 match' : matches.length + ' matches'}</span> : title}
            </strong>
            {searchable && (
              <ResultSearch
                label="Search this batch"
                placeholder={space.width < 224 ? 'Search' : space.width < 280 ? 'Search batch' : 'Search this batch'}
                clearLabel="Clear batch search"
                value={search}
                onChange={(value) => {
                  setSearch(value);
                  setFilteredOffset(0);
                }}
                focusFirst={() => list.current?.querySelector<HTMLButtonElement>('[aria-posinset="' + from + '"] button')?.focus()}
              />
            )}
          </div>
          <div className="result-grid">
            <div
              ref={list}
              className="page-scroll"
              role="region"
              aria-label="chat results"
              tabIndex={0}
              style={{ height: Math.min(rows, Math.ceil(items.length / columns)) * rowHeight }}
              onScroll={(event) => {
                const index = Math.floor(event.currentTarget.scrollTop / rowHeight) * columns;
                if (query) setFilteredOffset(index);
                else setOffset(index);
              }}
            >
              {!matches.length ? (
                <div role="status" className="muted">
                  No matching results
                </div>
              ) : (
                <ul
                  style={{
                    gridTemplateColumns: 'repeat(' + columns + ', minmax(0, 1fr))',
                    gridAutoRows: rowHeight,
                    height: totalRows * rowHeight,
                    paddingTop: (start / columns) * rowHeight,
                  }}
                >
                  {matches.slice(start, end).map(({ id, title, text }, i) => {
                    const selected = id === selection.version;
                    return (
                      <li key={id} aria-setsize={matches.length} aria-posinset={start + i + 1}>
                        <button
                          type="button"
                          aria-pressed={selected}
                          title={[title, text].filter(Boolean).join(' · ')}
                          aria-label={'Select ' + title + ' in Versions'}
                          onClick={() => selection.pick(id)}
                        >
                          <ResultPreview id={id} renders={selection.renders} previews={selection.previews}>
                            {(image) => image}
                          </ResultPreview>
                          <span className="ellipsis">{title}</span>
                          {selected && <Icon className="result-check" name="ok" />}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
