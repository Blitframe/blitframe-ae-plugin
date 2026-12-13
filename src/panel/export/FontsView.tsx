import { useSearchPage } from '../components/Paging';
import { useState } from 'react';
import type { ExporterFont } from '../../shared/bridge';

const ORIGINS = ['None', 'Google Font', 'Typekit', 'URL'];

const FIELDS: { key: 'fFamily' | 'fStyle' | 'fWeight' | 'fClass'; label: string }[] = [
  { key: 'fFamily', label: 'Font Family' },
  { key: 'fStyle', label: 'Font Style' },
  { key: 'fWeight', label: 'Font Weight' },
  { key: 'fClass', label: 'CSS Class' },
];

// 1.0.15's fonts screen: the export waits here so the fonts written to data.json can be checked or renamed.
export function FontsView({
  comp,
  fonts,
  onContinue,
  onCancel,
}: {
  comp: string;
  fonts: ExporterFont[];
  onContinue: (fonts: ExporterFont[]) => void;
  onCancel: () => void;
}) {
  const [list, setList] = useState(fonts);
  const page = useSearchPage(fonts, 'fonts', (f) => f.fName + ' ' + f.fFamily + ' ' + f.fStyle, 20, 1);
  const set = (index: number, patch: Partial<ExporterFont>) => setList((prev) => prev.map((f, i) => (i === index ? { ...f, ...patch } : f)));

  return (
    <section className="view" data-fonts>
      <div className="screen-head">
        <h2>Fonts</h2>
        <span className="muted ellipsis" title={comp}>
          {comp}
        </span>
      </div>
      {page.search}
      <div className="scroll" key={page.key}>
        <p className="muted fonts-intro">These fonts are written to data.json. Change a name before the export continues.</p>
        {page.rows.map(({ index }) => {
          const font = list[index];
          return (
            <div className="box font-card" key={font.fName} data-font={font.fName}>
              <div className="font-name">
                <strong title={font.fName}>{font.fName}</strong>
                <span className="muted" title={fonts[index].fFamily + ' ' + fonts[index].fStyle}>
                  {fonts[index].fFamily + ' · ' + fonts[index].fStyle}
                </span>
                <select aria-label="Font origin" value={font.origin} onChange={(e) => set(index, { origin: Number(e.target.value) })}>
                  {ORIGINS.map((label, value) => (
                    <option key={label} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="font-body">
                <div className="font-fields">
                  {FIELDS.map((field) => (
                    <label key={field.key}>
                      <span className="colhead">{field.label}</span>
                      <input
                        type="text"
                        value={font[field.key]}
                        onChange={(e) => set(index, { [field.key]: e.target.value })}
                        data-font-field={field.key}
                      />
                    </label>
                  ))}
                </div>
                <label className="font-path">
                  <span className="colhead">Font Path</span>
                  <input type="text" value={font.fPath} onChange={(e) => set(index, { fPath: e.target.value })} data-font-field="fPath" />
                </label>
              </div>
            </div>
          );
        })}
        {page.pager}
      </div>
      <div className="footer">
        <span className="spacer" />
        <button onClick={onCancel}>Cancel</button>
        <button className="primary" onClick={() => onContinue(list)} data-fonts-continue>
          Continue
        </button>
      </div>
    </section>
  );
}
