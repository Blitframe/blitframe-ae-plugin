import { useEffect, useRef, useState } from 'react';
import { useServices } from '../services';
import { Icon } from '../components/Icon';
import { Pager, useCursorPage, useLocalPage } from '../components/Paging';
import type { ResendChoice } from './ExportRun';

export type MissingFace = { name: string; label: string; suggestedSlug?: string | null; suggestedLabel?: string | null; local: boolean };
type Choice = { slug: string; label: string };

function suggestion(font: MissingFace): Choice {
  return { slug: font.suggestedSlug ?? '', label: font.suggestedLabel || 'Automatic' };
}

function LibraryPicker({
  font,
  selected,
  onChoose,
  onBack,
}: {
  font: MissingFace;
  selected: Choice;
  onChoose: (choice: Choice) => void;
  onBack: () => void;
}) {
  const { blitframe } = useServices();
  const [query, setQuery] = useState('');
  const q = query.trim();
  const { page, controls, error, retry } = useCursorPage(q, (after, signal) => blitframe.listFonts(q, after, signal));
  const [choice, setChoice] = useState(selected);
  const options = new Map<string, Choice>();
  if (!q && !controls.index) {
    for (const option of [selected, suggestion(font)]) options.set(option.slug, option);
  }
  for (const f of page?.items ?? []) options.set(f.slug, { slug: f.slug, label: f.family + ' ' + f.style });
  // Keep a search result available when clearing the search without reordering the list on a click.
  if (!q && !controls.index && !options.has(choice.slug)) options.set(choice.slug, choice);

  return (
    <>
      <input
        type="search"
        aria-label={'Search fonts for ' + font.label}
        placeholder="Search Blitframe fonts"
        autoFocus
        value={query}
        maxLength={200}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="face-results" key={q + '/' + controls.index}>
        {Array.from(options.values(), (option) => (
          <button key={option.slug} aria-pressed={option.slug === choice.slug} onClick={() => setChoice(option)}>
            {option.label}
            {option.slug === choice.slug && <Icon name="ok" />}
          </button>
        ))}
        {error ? (
          <p role="alert">
            Could not load fonts.{' '}
            <button className="link" onClick={retry}>
              Retry
            </button>
          </p>
        ) : !page ? (
          <p role="status">Loading…</p>
        ) : (
          !options.size && <p role="status">No matching fonts</p>
        )}
        <Pager controls={controls} label="fonts" />
      </div>
      <div className="font-actions">
        <button onClick={onBack}>Back</button>
        <button className="primary" disabled={!options.has(choice.slug)} onClick={() => onChoose(choice)}>
          Use font
        </button>
      </div>
    </>
  );
}

export function FontPrompt({ fonts, onClose, onSend }: { fonts: MissingFace[]; onClose?: () => void; onSend: (choice: ResendChoice) => void }) {
  const [selected, setSelected] = useState(() => fonts.map(suggestion));
  const originals = fonts.filter((f) => f.local);
  const unavailable = fonts.filter((f) => !f.local);
  const mixed = originals.length > 0 && unavailable.length > 0;
  const [step, setStep] = useState<'permission' | 'replace' | 'mixed'>(originals.length ? 'permission' : 'replace');
  const [licensed, setLicensed] = useState(false);
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const review = fonts.map((f, i) => ({ f, i })).filter(({ f }) => (step === 'permission' ? f.local : step !== 'mixed' || !f.local));
  const rows = useLocalPage(
    review.filter(({ f }) => !q || f.label.toLowerCase().includes(q) || f.name.toLowerCase().includes(q)),
    step + '/' + q,
    20,
  );
  const search = review.length > 10 && (
    <input type="search" aria-label="Search missing fonts" placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} />
  );
  const noResults = !rows.items.length && <p role="status">No matching fonts</p>;
  const pager = <Pager controls={rows.controls} label="missing fonts" />;
  const [editing, setEditing] = useState<number | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const pickers = useRef<(HTMLButtonElement | null)[]>([]);
  const standalone = !!onClose;
  const previous = useRef<number | null>(null);
  useEffect(() => {
    if (editing === null) {
      if (previous.current !== null) pickers.current[previous.current]?.focus();
      else if (standalone) heading.current?.focus();
    }
    previous.current = editing;
  }, [editing, step, standalone]);

  const back = () => {
    if (editing !== null) setEditing(null);
    else if (step !== 'permission' && originals.length) {
      setLicensed(false);
      setQuery('');
      setStep('permission');
    } else onClose?.();
  };
  const send = (include: boolean) => {
    if (include && !licensed) return;
    const replacements = new Map<string, string>();
    fonts.forEach((f, i) => {
      if (!(include && f.local) && selected[i].slug) replacements.set(f.name, selected[i].slug);
    });
    onSend({ include, replacements });
  };
  const single = originals.length === 1;
  const oneReplacement = (step === 'mixed' ? unavailable.length : fonts.length) === 1;
  const replaceLabel = oneReplacement ? 'Replace font' : 'Replace fonts';
  const title = editing !== null ? 'Blitframe font library' : step === 'permission' ? (single ? 'Missing font' : 'Missing fonts') : replaceLabel;
  return (
    <div
      className="font-panel"
      data-font-prompt={step}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          back();
        }
      }}
    >
      <div className="dialog-head">
        <h2 tabIndex={-1} ref={heading}>
          {title}
        </h2>
        {onClose && (
          <button className="icon" aria-label="Cancel upload" title="Cancel upload" onClick={onClose} data-run-done>
            <Icon name="close" />
          </button>
        )}
      </div>
      {editing !== null ? (
        <LibraryPicker
          font={fonts[editing]}
          selected={selected[editing]}
          onBack={back}
          onChoose={(choice) => {
            setSelected(selected.map((v, j) => (editing === j ? choice : v)));
            setEditing(null);
          }}
        />
      ) : step === 'permission' ? (
        <>
          {search}
          <div className="font-content" key={step + '/' + q + '/' + rows.controls.index}>
            {!search && (
              <p className={single ? undefined : 'font-intro-many'}>
                {single ? 'Blitframe needs this font to match your composition.' : 'Blitframe needs the following fonts to match your composition.'}
              </p>
            )}
            <ul className="font-names">
              {rows.items.map(({ f }) => (
                <li key={f.name}>{f.label}</li>
              ))}
            </ul>
            {noResults}
            {pager}
            {mixed && (
              <p className="muted">
                Choose {unavailable.length === 1 ? 'a replacement' : 'replacements'} for{' '}
                {unavailable.length > 3 ? unavailable.length + ' other fonts' : unavailable.map((f) => f.label).join(', ')} next.
              </p>
            )}
          </div>
          <label className="font-check">
            <input type="checkbox" checked={licensed} onChange={(e) => setLicensed(e.target.checked)} />
            {single
              ? 'I confirm that I have the right to upload and use this font in Blitframe.'
              : search
                ? 'I have the right to upload and use all ' + originals.length + ' fonts in Blitframe.'
                : 'I confirm that I have the right to upload and use these fonts in Blitframe.'}
          </label>

          <div className="font-actions">
            <button
              onClick={() => {
                setLicensed(false);
                setQuery('');
                setStep('replace');
              }}
            >
              {mixed ? 'Replace all' : replaceLabel}
            </button>
            <button
              className="primary"
              disabled={!licensed}
              onClick={() => {
                if (!mixed) return send(true);
                setQuery('');
                setStep('mixed');
              }}
            >
              {mixed ? 'Continue' : single ? 'Upload font' : 'Upload fonts'}
            </button>
          </div>
        </>
      ) : (
        <>
          {search}
          <div className="font-content" key={step + '/' + q + '/' + rows.controls.index}>
            <p>Choose {oneReplacement ? 'a replacement' : 'replacements'} from the Blitframe font library.</p>
            {rows.items.map(({ f, i }) => (
              <div className="font-choice" key={f.name}>
                <strong>{f.label}</strong>
                <button
                  ref={(el) => {
                    pickers.current[i] = el;
                  }}
                  aria-label={'Replacement for ' + f.label + ': ' + selected[i].label}
                  onClick={() => setEditing(i)}
                >
                  <span>{selected[i].label}</span>
                  {selected[i].slug && selected[i].slug === f.suggestedSlug && <span className="muted">Suggested</span>}
                  <Icon name="chevronRight" />
                </button>
              </div>
            ))}
            {noResults}
            {pager}
            {step === 'mixed' && (
              <p>Also uploading {originals.length > 3 ? originals.length + ' original fonts' : originals.map((f) => f.label).join(', ')}.</p>
            )}
          </div>
          <div className="font-actions">
            {originals.length > 0 && <button onClick={back}>Back</button>}
            <button className="primary" onClick={() => send(step === 'mixed')}>
              {step === 'mixed' ? 'Upload' : oneReplacement ? 'Use replacement' : 'Use replacements'}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
