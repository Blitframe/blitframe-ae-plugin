import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Page } from '../../core/blitframe/types';
import { errorMessage } from '../hooks';

// Keep cursors for scrolling back, and only the rows around the viewport.
export interface PagePosition {
  query: string;
  cursors: string[];
  index: number;
  offset: number;
}
type Part<T> = { index: number; page: Page<T> };
type RequestPage = { index: number; how: 'initial' | 'append' | 'prepend' };

export function ScrollPages<T>({
  label,
  query,
  load,
  first,
  position,
  height,
  children,
}: {
  label: string;
  query: string;
  load: (cursor: string | null, signal: AbortSignal) => Promise<Page<T>>;
  first?: Page<T>;
  position?: Map<string, PagePosition>;
  height: number | null;
  children: (items: T[]) => ReactNode;
}) {
  const view = useRef<HTMLDivElement>(null);
  // The caller remounts the list for each query. Preserve the last unfiltered
  // position separately so closing search brings back the same items.
  const [start] = useState(() => position?.get(query ? 'search' : 'all'));
  const saved = start?.query === query ? start : undefined;
  const initialIndex = saved?.index ?? 0;
  const initialOffset = saved?.offset ?? 0;
  const cached = initialIndex === 0 ? first : undefined;
  const lastTop = useRef(0);
  const cursors = useRef<string[]>(saved?.cursors.slice() ?? []);
  const [loaded, setParts] = useState<Part<T>[]>(() => (cached ? [{ index: 0, page: cached }] : []));
  const parts = useMemo(
    () => (first && loaded[0]?.index === 0 && loaded[0].page !== first ? [{ index: 0, page: first }, ...loaded.slice(1)] : loaded),
    [first, loaded],
  );
  const [request, setRequest] = useState<RequestPage | null>(() => (cached ? null : { index: initialIndex, how: 'initial' }));
  const [failure, setFailure] = useState<string | null>(null);
  const ready = parts.length > 0;
  const restore = useRef<{ index: number; offset: number } | null>({ index: initialIndex, offset: initialOffset });
  const revealPick = useRef(!saved && !query);
  const read = useEffectEvent(load);

  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    const timer = setTimeout(
      () => {
        const cursor = cursors.current[request.index - 1] ?? null;
        void read(cursor, controller.signal)
          .then((page) => {
            if (controller.signal.aborted) return;
            if (request.how === 'initial') {
              setParts([{ index: request.index, page }]);
            } else {
              // Preserve the first visible row when inserting or evicting rows above it.
              const el = view.current;
              if (!el) return;
              if (!restore.current) restore.current = anchor(el);
              // Only drop a group if it is entirely outside the viewport. The user
              // can reverse direction or resize while a request is in flight.
              const append = request.how === 'append';
              const edge = (append ? el.firstElementChild : el.lastElementChild) as HTMLElement;
              const outside = append ? edge.offsetTop + edge.offsetHeight <= el.scrollTop : edge.offsetTop >= el.scrollTop + el.clientHeight;
              setParts((old) => {
                const next = { index: request.index, page };
                const keep = outside && old.length >= 3 ? (append ? old.slice(1) : old.slice(0, -1)) : old;
                return append ? [...keep, next] : [next, ...keep];
              });
            }
            setRequest(null);
          })
          .catch((e) => {
            if (!controller.signal.aborted) setFailure(errorMessage(e));
          });
      },
      !ready && query ? 180 : 0,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [request, ready, query]);

  useLayoutEffect(() => {
    const el = view.current;
    const pending = restore.current;
    if (!el || !pending) return;
    const part = el.querySelector<HTMLElement>('[data-page-index="' + pending.index + '"]');
    if (!part) return;
    // The saved viewport can straddle a boundary. Wait for the following rows
    // before the browser clamps the scroll position to the end of this group.
    const tail = parts[parts.length - 1];
    if (tail.page.next && part.offsetTop + pending.offset + el.clientHeight > el.scrollHeight + 1) return;
    restore.current = null;
    el.scrollTop = part.offsetTop + pending.offset;
    if (revealPick.current) {
      revealPick.current = false;
      const pick = part.querySelector<HTMLElement>('[aria-pressed="true"]');
      if (pick && pick.getBoundingClientRect().bottom > el.getBoundingClientRect().bottom) {
        el.scrollTop += pick.getBoundingClientRect().top - el.getBoundingClientRect().top;
      }
    }
    position?.set(query ? 'search' : 'all', { query, cursors: cursors.current, index: pending.index, offset: el.scrollTop - part.offsetTop });
    lastTop.current = el.scrollTop;
  }, [parts, position, query]);

  // Changing the filter can unmount a scroller before the browser delivers
  // its last scroll event. Save that final offset while the rows still exist.
  useLayoutEffect(() => {
    const el = view.current;
    if (!el || !position) return;
    const key = query ? 'search' : 'all';
    const path = cursors.current;
    return () => {
      if (restore.current || !el.clientHeight || el.scrollTop === lastTop.current || position.get(key)?.cursors !== path) return;
      position.set(key, { query, cursors: path, ...anchor(el) });
    };
  }, [position, query]);

  const scroll = () => {
    const el = view.current;
    if (!el || !parts.length || restore.current) return;
    const at = anchor(el);
    const down = el.scrollTop > lastTop.current;
    const up = el.scrollTop < lastTop.current;
    lastTop.current = el.scrollTop;
    position?.set(query ? 'search' : 'all', { query, cursors: cursors.current, ...at });
    extend(down && el.scrollHeight - el.scrollTop - el.clientHeight < Math.max(100, el.clientHeight / 2), up && el.scrollTop < 100);
  };
  const extend = (down: boolean, up: boolean) => {
    if (request || !parts.length) return;
    const tail = parts[parts.length - 1];
    if (down && tail.page.next) {
      cursors.current[tail.index] = tail.page.next;
      setRequest({ index: tail.index + 1, how: 'append' });
    } else if (up && parts[0].index > 0) {
      setRequest({ index: parts[0].index - 1, how: 'prepend' });
    }
  };
  // A tall panel or a short last group can leave no scrollbar to trigger loading.
  const fill = useEffectEvent(() => {
    const el = view.current;
    if (!el?.clientHeight) return;
    if (restore.current || el.scrollHeight <= el.clientHeight) extend(true, true);
    else if (el.scrollTop === 0 && parts[0]?.index > 0) extend(false, true);
    else if (el.scrollTop + el.clientHeight >= el.scrollHeight - 1) extend(true, false);
  });
  useEffect(() => {
    const el = view.current;
    if (!el || request || !ready) return;
    const observer = new ResizeObserver(() => fill());
    observer.observe(el);
    return () => observer.disconnect();
  }, [request, ready]);
  return (
    <>
      <div
        ref={view}
        className="page-scroll"
        role="region"
        aria-label={label}
        tabIndex={0}
        aria-busy={!!request && !failure}
        onScroll={scroll}
        style={height ? { maxHeight: height } : undefined}
      >
        {parts.map((p) => (
          <ul className="timeline page-rows" data-page-index={p.index} key={p.index} data-timeline>
            {p.page.items.length ? (
              children(p.page.items)
            ) : p.index === 0 && !p.page.next ? (
              <li role="status" className="muted">
                No matching {label}
              </li>
            ) : null}
          </ul>
        ))}
        {!ready && !failure && (
          <div role="status" className="muted">
            {query ? 'Searching ' + label + '…' : 'Loading…'}
          </div>
        )}
      </div>
      {failure && (
        <div role="alert" className="page-error">
          {failure}{' '}
          <button
            className="link"
            onClick={() => {
              setFailure(null);
              if (request) setRequest({ ...request });
            }}
          >
            Retry
          </button>
        </div>
      )}
    </>
  );
}

function anchor(el: HTMLDivElement) {
  const pages = Array.from(el.querySelectorAll<HTMLElement>('[data-page-index]'));
  const part = pages.reverse().find((p) => p.offsetTop <= el.scrollTop + 0.5) ?? pages[pages.length - 1];
  return { index: Number(part?.dataset.pageIndex ?? 0), offset: el.scrollTop - (part?.offsetTop ?? 0) };
}
