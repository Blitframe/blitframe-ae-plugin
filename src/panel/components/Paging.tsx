import { useEffect, useEffectEvent, useState } from 'react';
import type { Page } from '../../core/blitframe/types';
import { errorMessage } from '../hooks';
import { Icon } from './Icon';

type Controls = { index: number; more: boolean; move: (direction: -1 | 1) => void };

// Keep the path back, not every row and thumbnail the user has seen.
export function useCursorPage<T>(
  key: string | null,
  load: (cursor: string | null, signal: AbortSignal) => Promise<Page<T>>,
  delay = 180,
  first?: Page<T>,
) {
  const [request, setRequest] = useState({ key, cursors: [] as string[] });
  const [response, setResponse] = useState<{ request: typeof request; page?: Page<T>; error?: string } | null>(null);
  if (key !== request.key) setRequest({ key, cursors: [] });
  const index = request.cursors.length;
  const cached = index === 0 ? first : undefined;
  const read = useEffectEvent(load);
  useEffect(() => {
    if (request.key === null || cached) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(
      () => {
        void read(request.cursors[index - 1] ?? null, signal)
          .then((page) => {
            if (!signal.aborted) setResponse({ request, page });
          })
          .catch((err) => {
            if (!signal.aborted) setResponse({ request, error: errorMessage(err) });
          });
      },
      index ? 0 : delay,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [request, index, delay, cached]);
  const result = response?.request === request ? response : null;
  const page = cached ?? result?.page;
  const next = page?.next;
  const controls: Controls = {
    index,
    more: !!next,
    move: (direction) => {
      if (direction === 1 && next) setRequest({ key, cursors: [...request.cursors, next] });
      if (direction === -1 && index) setRequest({ key, cursors: request.cursors.slice(0, -1) });
    },
  };
  return { page, controls, error: result?.error, retry: () => setRequest({ ...request }) };
}

// AE already supplies the project index. Search that index, but only mount the current page.
export function useLocalPage<T>(items: T[], key: string, size = 50, start = 0) {
  const [position, setPosition] = useState({ key, index: Math.max(0, Math.floor(start / size)) });
  if (position.key !== key) setPosition({ key, index: 0 });
  const index = Math.min(position.index, Math.max(0, Math.ceil(items.length / size) - 1));
  const controls: Controls = {
    index,
    more: (index + 1) * size < items.length,
    move: (direction) => setPosition({ key, index: index + direction }),
  };
  return { items: items.slice(index * size, (index + 1) * size), controls };
}

// Retain original indices for actions such as retrying an export after filtering the list.
export function useSearchPage<T>(items: T[], label: string, text: (item: T) => string, size = 20, threshold = 10) {
  const [query, setQuery] = useState('');
  const searchable = items.length > threshold;
  const q = searchable ? query.trim().toLowerCase() : '';
  const indices: number[] = [];
  const matches = !q
    ? items
    : items.filter((item, index) => {
        if (!text(item).toLowerCase().includes(q)) return false;
        indices.push(index);
        return true;
      });
  const page = useLocalPage(matches, q, size);
  const offset = page.controls.index * size;
  return {
    rows: page.items.map((item, i) => ({ item, index: q ? indices[offset + i] : offset + i })),
    key: q + '/' + page.controls.index,
    search: searchable && (
      <div className="local-search">
        <input type="search" aria-label={'Search ' + label} placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} />
        {!matches.length && <p role="status">No matches</p>}
      </div>
    ),
    pager: <Pager controls={page.controls} label={label} />,
  };
}

export function Pager({ controls, label }: { controls: Controls; label: string }) {
  const { index, more, move } = controls;
  if (!index && !more) return null;
  return (
    <div className="pager" role="group" aria-label={label + ' pages'}>
      <button type="button" disabled={!index} aria-label={'Previous ' + label} title="Previous page" onClick={() => move(-1)}>
        <Icon name="back" />
      </button>
      <span aria-live="polite">Page {index + 1}</span>
      <button
        type="button"
        disabled={!more}
        aria-label={'Next ' + label}
        title="Next page"
        onClick={() => move(1)}
        data-home-more={label === 'compositions' && more ? '' : undefined}
      >
        <Icon name="chevronRight" />
      </button>
    </div>
  );
}
