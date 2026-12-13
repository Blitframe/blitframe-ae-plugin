import { Pager, useLocalPage } from '../components/Paging';
import { useRef, useState, type MouseEvent, type ReactNode } from 'react';
import type { CompositionInfo } from '../../shared/bridge';
import { ago, compMeta } from '../../core/format';
import type { ExportRecord } from '../../core/history';
import { Highlight } from '../components/Highlight';
import { Icon } from '../components/Icon';
import { useWide } from '../hooks';

export interface CompositionTableProps {
  comps: CompositionInfo[];
  picked: Set<number>;
  disabled: boolean;
  folderOf: (c: CompositionInfo) => string | null;
  lastOf: (c: CompositionInfo) => ExportRecord | null;
  onPick: (id: number, on: boolean) => void;
  onPickAll: (ids: number[]) => void;
  onSettings: (c: CompositionInfo) => void;
  onChooseFolder: (c: CompositionInfo) => void;
  onOpenReport: (path: string) => void;
  onOpen: (c: CompositionInfo) => void;
  tools?: ReactNode;
}

const meta = (c: CompositionInfo) => compMeta(c) + (c.folder ? ' · ' + c.folder : '');

// Bodymovin's composition list: a tick, the settings, the last report, the name, and the folder each composition exports to.
export function CompositionTable(props: CompositionTableProps) {
  const { comps, picked, disabled, folderOf, lastOf } = props;
  const wide = useWide();
  const [query, setQuery] = useState('');
  const [onlyPicked, setOnlyPicked] = useState(false);
  const anchor = useRef<number | null>(null);
  const q = query.trim().toLowerCase();
  const shown = comps.filter((c) => (!onlyPicked || picked.has(c.id)) && (!q || c.name.toLowerCase().includes(q)));
  const page = useLocalPage(shown, q + '/' + onlyPicked);
  const allPicked = shown.length > 0 && shown.every((c) => picked.has(c.id));

  const search = (
    <div className="searchfield">
      <Icon name="search" />
      <input
        type="search"
        placeholder="Name"
        aria-label="Search compositions"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setQuery('');
        }}
      />
    </div>
  );

  const folderButton = (c: CompositionInfo) => (
    <button
      className="icon lime"
      title={'Choose where to save ' + c.name}
      aria-label={'Choose where to save ' + c.name}
      disabled={disabled}
      onClick={() => props.onChooseFolder(c)}
      data-choose-folder={c.id}
    >
      <Icon name="folder" />
    </button>
  );

  const reportButton = (c: CompositionInfo, last: ExportRecord | null) =>
    last?.reportPath ? (
      <button
        className="icon"
        title={'Open the report of ' + c.name}
        aria-label={'Open the report of ' + c.name}
        onClick={() => props.onOpenReport(last.reportPath!)}
        data-open-report={c.id}
      >
        <Icon name="file" />
      </button>
    ) : null;

  const settingsButton = (c: CompositionInfo) => (
    <button
      className="icon"
      title={'Settings for ' + c.name}
      aria-label={'Settings for ' + c.name}
      disabled={disabled}
      onClick={() => props.onSettings(c)}
      data-comp-settings={c.id}
    >
      <Icon name="gear" />
    </button>
  );

  // Shift-click ticks or unticks every shown composition between the last one clicked and this one.
  const onTick = (c: CompositionInfo, e: MouseEvent<HTMLInputElement>) => {
    const on = e.currentTarget.checked;
    const from = shown.findIndex((x) => x.id === anchor.current);
    const to = shown.findIndex((x) => x.id === c.id);
    anchor.current = c.id;
    if (!e.shiftKey || from < 0) return props.onPick(c.id, on);
    const next = new Set(picked);
    for (const x of shown.slice(Math.min(from, to), Math.max(from, to) + 1)) {
      if (on) next.add(x.id);
      else next.delete(x.id);
    }
    props.onPickAll([...next]);
  };

  const tick = (c: CompositionInfo) => (
    <input
      type="checkbox"
      aria-label={'Export ' + c.name}
      checked={picked.has(c.id)}
      disabled={disabled}
      onClick={(e) => onTick(c, e)}
      onChange={() => undefined}
    />
  );

  const destination = (c: CompositionInfo, last: ExportRecord | null) => {
    const folder = folderOf(c);
    return folder ? (
      <>
        <span className="tail" title={folder}>
          <bdi dir="ltr">{folder}</bdi>
        </span>
        {last && <span className="when">{' · exported ' + ago(last.at)}</span>}
      </>
    ) : (
      <span className="none">Choose a folder</span>
    );
  };

  return (
    <div className="comp-table" data-comp-table>
      {wide ? (
        <div className="comp-head colhead">
          <span title="Shift-click to tick a range">Selected</span>
          <span>Settings</span>
          <span>Report</span>
          {search}
          <span>Destination folder</span>
          <span />
        </div>
      ) : (
        <div className="narrow-search">
          {search}
          {props.tools}
        </div>
      )}
      <div className="comp-list" key={q + '/' + page.controls.index} data-comp-list>
        {page.items.map((c) => {
          const last = lastOf(c);
          const name = (
            <>
              <strong>
                <Highlight text={c.name} query={query} />
              </strong>
            </>
          );
          return wide ? (
            <div className={'comp-row' + (picked.has(c.id) ? ' picked' : '')} key={c.id} data-comp={c.id}>
              <span className="cell-center">{tick(c)}</span>
              <span className="cell-center">{settingsButton(c)}</span>
              <span className="cell-center">{reportButton(c, last)}</span>
              <span
                className="comp-name"
                title={[c.name, compMeta(c), c.folder ? 'In the folder ' + c.folder : '', 'Double-click to open it'].filter(Boolean).join('\n')}
                onDoubleClick={() => props.onOpen(c)}
              >
                {name}
                <span className="meta">{meta(c)}</span>
              </span>
              <span className="comp-dest">{destination(c, last)}</span>
              {folderButton(c)}
            </div>
          ) : (
            <div className={'comp-row' + (picked.has(c.id) ? ' picked' : '')} key={c.id} data-comp={c.id}>
              {tick(c)}
              <span className="stack" title={[c.name, meta(c), folderOf(c) ?? 'No destination yet'].join('\n')} onDoubleClick={() => props.onOpen(c)}>
                <span>{name}</span>
                <span className="meta">{meta(c)}</span>
                <span className="path comp-dest">{destination(c, null)}</span>
              </span>
              <span className="icons">
                {reportButton(c, last)}
                {settingsButton(c)}
                {folderButton(c)}
              </span>
            </div>
          );
        })}
        <Pager controls={page.controls} label="export compositions" />
        {!shown.length && (
          <div className="empty">
            <strong>{q ? 'No composition matches "' + query.trim() + '"' : 'No composition is selected'}</strong>
            <button
              className="link"
              onClick={() => {
                setQuery('');
                setOnlyPicked(false);
              }}
            >
              Show all compositions
            </button>
          </div>
        )}
      </div>
      <div className="comp-foot">
        <button className="link" onClick={() => setOnlyPicked(!onlyPicked)} data-show-selected>
          {onlyPicked ? (wide ? 'Show all compositions' : 'Show all') : wide ? 'Show selected compositions' : 'Show selected'}
        </button>
        <button
          className="link"
          disabled={disabled || !shown.length}
          onClick={() =>
            props.onPickAll(
              allPicked ? [...picked].filter((id) => !shown.some((c) => c.id === id)) : [...new Set([...picked, ...shown.map((c) => c.id)])],
            )
          }
          data-select-all
        >
          {allPicked ? (wide ? 'Deselect all comps' : 'Deselect all') : wide ? 'Select all comps' : 'Select all'}
        </button>
        <span className="muted">
          {picked.size + ' of ' + comps.length + (wide ? ' selected' : '') + (shown.length !== comps.length ? ' · ' + shown.length + ' shown' : '')}
        </span>
      </div>
    </div>
  );
}
