import { useRef } from 'react';
import type { Page, Variation, Version } from '../../core/blitframe/types';
import { ScrollPages, type PagePosition } from '../components/ScrollPages';
import { useServices } from '../services';
import { Icon } from '../components/Icon';
import { ResultPreview, type Previews } from './Previews';
import type { Renders } from './useRenders';

export const variationLabel = (name: string) => (name === 'main' ? 'Original' : name);

export function ResultSearch({
  label,
  placeholder = label,
  clearLabel,
  value,
  onChange,
  focusFirst,
}: {
  label: string;
  placeholder?: string;
  clearLabel: string;
  value: string;
  onChange: (value: string) => void;
  focusFirst: (input: HTMLInputElement) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const clear = () => {
    onChange('');
    input.current?.focus();
  };
  return (
    <div className="variation-find">
      <Icon name="search" />
      <input
        ref={input}
        type="search"
        aria-label={label}
        placeholder={placeholder}
        maxLength={100}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            clear();
          } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            focusFirst(e.currentTarget);
          }
        }}
      />
      {value && (
        <button type="button" className="icon" title="Clear search" aria-label={clearLabel} onClick={clear}>
          <Icon name="close" />
        </button>
      )}
    </div>
  );
}

// A dock resize can take a two-column grid down to a single visible row.
// Follow the selected item only if the user hasn't scrolled away from it.
function followSelection(button: HTMLButtonElement | null) {
  const list = button?.closest<HTMLElement>('.page-scroll');
  if (!list || !button) return;
  const visible = () => {
    const row = button.getBoundingClientRect();
    const viewport = list.getBoundingClientRect();
    return row.bottom > viewport.top && row.top < viewport.bottom;
  };
  let follow = visible();
  const scrolled = () => {
    follow = visible();
  };
  const observer = new ResizeObserver(() => {
    if (!list.clientHeight) return;
    if (follow) {
      const row = button.getBoundingClientRect();
      const viewport = list.getBoundingClientRect();
      if (row.top < viewport.top) list.scrollTop += row.top - viewport.top;
      else if (row.bottom > viewport.bottom) list.scrollTop += row.bottom - viewport.bottom;
    }
    scrolled();
  });
  observer.observe(list);
  observer.observe(button);
  list.addEventListener('scroll', scrolled);
  return () => {
    observer.disconnect();
    list.removeEventListener('scroll', scrolled);
  };
}

export interface VariationBrowser {
  open: boolean;
  query: string;
  reveal: (Pick<Variation, 'name' | 'headVersionId'> & { key: number }) | null;
  first?: Page<Variation>;
  position: Map<string, PagePosition>;
  setQuery: (query: string) => void;
  switchTab: (browse: boolean) => void;
  choose: (name: string, headId: string | null) => void;
  previews: Previews;
}

export function VariationList({
  browser,
  projectId,
  variation,
  head,
  renders,
}: {
  browser: VariationBrowser;
  projectId: string;
  variation: string;
  head?: Version;
  renders: Renders;
}) {
  const { blitframe } = useServices();
  const query = browser.query.trim().toLowerCase();
  // Small batches can filter immediately. For longer lists the server must
  // search the entire composition, including rows we haven't scrolled to.
  const all = browser.first?.items.length ? browser.first : undefined;
  const first = !query
    ? all
    : all && !all.next
      ? {
          items: all.items.filter((item) => variationLabel(item.name).toLowerCase().includes(query)),
          next: null,
        }
      : undefined;
  const link = browser.reveal;
  const extra = !query && first && link && !first.items.some((item) => item.name === link.name) ? link : null;
  return (
    <>
      <ResultSearch
        label="Search variations"
        clearLabel="Clear variation search"
        value={browser.query}
        onChange={browser.setQuery}
        focusFirst={(input) => input.closest('.history-body')?.querySelector<HTMLButtonElement>('[data-variation] button')?.focus()}
      />
      <ScrollPages<Pick<Variation, 'name' | 'headVersionId'>>
        key={JSON.stringify([query, link?.key])}
        query={query}
        label="variations"
        height={null}
        position={browser.position}
        first={first && extra ? { ...first, items: [extra, ...first.items] } : first}
        load={async (after, signal) => {
          const page = await blitframe.listVariations(projectId, signal, { after, q: query, limit: 20 });
          // The API calls the original "main". Search by its visible name
          // consistently, even when the rest of the results are paginated.
          const original = all?.items.find((item) => item.name === 'main');
          if (query && original) {
            const items = page.items.filter((v) => v.name !== 'main');
            if (!after && variationLabel('main').toLowerCase().includes(query)) items.unshift(original);
            return { ...page, items };
          }
          return extra ? { ...page, items: page.items.filter((v) => v.name !== extra.name) } : page;
        }}
      >
        {(items) =>
          items.map((item) => {
            const active = item.name === variation;
            const name = variationLabel(item.name);
            const match = name.toLowerCase().indexOf(query);
            return (
              <li key={item.name} className={'v' + (active ? ' picked' : '') + (item.name === 'main' ? ' original' : '')} data-variation={item.name}>
                <button
                  ref={active ? followSelection : undefined}
                  className="v-main"
                  aria-pressed={active}
                  aria-label={'Select ' + name}
                  title={name}
                  onClick={() => browser.choose(item.name, item.headVersionId)}
                >
                  <ResultPreview
                    id={active && head ? head.id : item.headVersionId}
                    variation={item.name}
                    renders={renders}
                    previews={browser.previews}
                    number={active ? head?.number : undefined}
                  >
                    {(image, number) => (
                      <>
                        {image}
                        <span className="v-text">
                          <strong className="ellipsis">
                            {query && match >= 0 ? (
                              <>
                                {name.slice(0, match)}
                                <mark>{name.slice(match, match + query.length)}</mark>
                                {name.slice(match + query.length)}
                              </>
                            ) : (
                              name
                            )}
                          </strong>
                          <span className="muted">
                            {number && (
                              <>
                                <span className="latest-prefix">Latest </span>v{number}
                              </>
                            )}
                          </span>
                        </span>
                      </>
                    )}
                  </ResultPreview>
                  <span className="variation-selected">{active && <Icon name="ok" />}</span>
                </button>
              </li>
            );
          })
        }
      </ScrollPages>
    </>
  );
}
