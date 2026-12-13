import { useState, type ReactNode } from 'react';
import type { CompositionInfo, ExporterSettings } from '../../shared/bridge';
import { exportMode, withExportMode, type ExportMode } from '../../core/exporter/settings';
import { useSearchPage } from '../components/Paging';
import { Icon } from '../components/Icon';

const BITRATES = [16, 18, 20, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];

const MODES: { id: ExportMode; label: string; text: string }[] = [
  { id: 'standard', label: 'Standard', text: 'Standard exports the animation as one data.json file.' },
  { id: 'split', label: 'Split', text: 'Split cuts the animation into several JSON files, one every few seconds.' },
  { id: 'report', label: 'Report', text: 'Report exports data.json and a report of what each layer uses, opened from the Report column.' },
];

type Path = string;

function read(settings: ExporterSettings, path: Path): unknown {
  return path.split(':').reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined), settings);
}

function write(settings: ExporterSettings, path: Path, value: unknown): ExporterSettings {
  const [head, tail] = path.split(':');
  return tail ? { ...settings, [head]: { ...settings[head], [tail]: value } } : { ...settings, [head]: value };
}

function Option({
  title,
  desc,
  checked,
  locked,
  onChange,
  side,
}: {
  title: string;
  desc: string;
  checked: boolean;
  locked?: boolean;
  onChange?: (on: boolean) => void;
  side?: ReactNode;
}) {
  return (
    <label className={'opt' + (locked ? ' locked' : '')}>
      <input type="checkbox" checked={checked} disabled={locked} onChange={(e) => onChange?.(e.target.checked)} />
      <span>
        <span className="title">{title}</span>
        <span className="desc">{desc}</span>
      </span>
      {side ? <span className="side">{side}</span> : <span />}
    </label>
  );
}

function Field({ title, desc, children }: { title: string; desc?: string; children: ReactNode }) {
  return (
    <label className="opt field">
      <span />
      <span>
        <span className="title">{title}</span>
        {desc && <span className="desc">{desc}</span>}
      </span>
      <span className="side">{children}</span>
    </label>
  );
}

function Fold({ title, desc, open, children }: { title: string; desc: string; open?: boolean; children: ReactNode }) {
  return (
    <details className="fold box" open={open}>
      <summary>
        <Icon name="chevronRight" />
        <strong>{title}</strong>
        <span className="muted" title={desc}>
          {desc}
        </span>
      </summary>
      <div className="opt-list">{children}</div>
    </details>
  );
}

// One composition's export settings, as Bodymovin's Settings screen had them, without what Blitframe never uses (player, banner,
// demo and Rive modes, image compression).
export function SettingsView({
  comp,
  comps,
  initial,
  pickedCount,
  onSave,
  onRemember,
  onApplyToSelected,
  onCancel,
}: {
  comp: CompositionInfo;
  comps: CompositionInfo[];
  initial: ExporterSettings;
  pickedCount: number;
  onSave: (settings: ExporterSettings) => void;
  onRemember: (settings: ExporterSettings) => void;
  onApplyToSelected: (settings: ExporterSettings) => void;
  onCancel: () => void;
}) {
  const [s, setS] = useState<ExporterSettings>(initial);
  const [remembered, setRemembered] = useState(false);
  const on = (path: Path) => !!read(s, path);
  const set = (path: Path) => (value: boolean) => setS((prev) => write(prev, path, value));
  const opt = (path: Path, title: string, desc: string) => <Option title={title} desc={desc} checked={on(path)} onChange={set(path)} />;
  const mode = exportMode(s);
  const extraList: number[] = s.extraComps?.list ?? [];
  const extra = useSearchPage(
    on('extraComps:active') ? comps.filter((c) => c.id !== comp.id) : [],
    'extra compositions',
    (c) => c.name + ' ' + c.folder,
  );
  const props: { id?: number; title: string; value: string }[] = s.metadata?.customProps ?? [];
  const setProps = (next: { title: string; value: string }[]) => setS((prev) => write(prev, 'metadata:customProps', next));

  return (
    <section className="view" data-settings={comp.id}>
      <div className="screen-head">
        <h2>Settings</h2>
        <span className="muted ellipsis" title={comp.name}>
          {comp.name}
        </span>
        <span className="links">
          <button
            className="link"
            title="Use these settings for compositions that have none of their own"
            onClick={() => {
              onRemember(s);
              setRemembered(true);
            }}
          >
            {remembered ? 'Remembered' : 'Remember settings'}
          </button>
          <button
            className="link"
            disabled={pickedCount === 0}
            title="Save these settings for every selected composition"
            onClick={() => onApplyToSelected(s)}
          >
            Apply settings to selected
          </button>
        </span>
      </div>

      <div className="scroll">
        <div className="opt-list box">
          {opt('includeExtraChars', 'Replace characters with comps', 'Replaces characters with custom compositions from a folder')}
          {opt('bundleFonts', 'Bundle fonts', 'For exports to a folder. Uploads to Blitframe send the fonts Blitframe needs.')}
          {opt('hiddens', 'Hidden', 'Select if you need hidden layers to be exported')}
          {opt('guideds', 'Guides', 'Select if you need guide layers to be exported')}
          {opt('extraComps:active', 'Extra comps', 'Select if expressions point to other comps')}
          {on('extraComps:active') && (
            <>
              {extra.search}
              <div className="extra-comps" key={extra.key}>
                {extra.rows.map(({ item: c }) => (
                  <label key={c.id}>
                    <input
                      type="checkbox"
                      checked={extraList.includes(c.id)}
                      onChange={(e) =>
                        setS((prev) =>
                          write(prev, 'extraComps:list', e.target.checked ? [...extraList, c.id] : extraList.filter((id) => id !== c.id)),
                        )
                      }
                    />
                    {c.name}
                  </label>
                ))}
              </div>
              {extra.pager}
            </>
          )}
        </div>

        <Fold title="Assets" desc="Rasterized assets (jpg, png). Images are never compressed." open>
          {opt('original_names', 'Original asset names', 'Export assets with their original project names')}
          {opt('use_source_names', 'Use source names as asset ids', 'Uses project source names as asset ids')}
          <Option title="Copy original assets" desc="Always on" checked locked />
          {opt('should_encode_images', 'Include in json', 'Puts the images inside data.json instead of next to it')}
          {opt('should_skip_images', 'Skip images export', 'Leaves images out of the export')}
          {opt('should_reuse_images', 'Use image data from previous export', 'Faster, and keeps the assets already exported')}
          {opt('should_include_av_assets', 'Include video and audio assets', 'Copies footage and sound next to the images')}
        </Fold>

        <div className="mode box">
          <span className="colhead">Export mode</span>
          <div className="segmented" role="group" aria-label="Export mode">
            {MODES.map((m) => (
              <button key={m.id} aria-pressed={mode === m.id} onClick={() => setS((prev) => withExportMode(prev, m.id))} data-mode={m.id}>
                {m.label}
              </button>
            ))}
          </div>
          <p className="muted">{MODES.find((m) => m.id === mode)!.text}</p>
          {mode === 'split' && (
            <Field title="Seconds per file">
              <input
                type="number"
                min={1}
                value={s.segmentedTime}
                onChange={(e) => setS((prev) => ({ ...prev, segmentedTime: Math.max(1, Number(e.target.value) || 1) }))}
              />
            </Field>
          )}
        </div>

        <Fold title="Expression options" desc="Converts expressions to keyframes">
          {opt('expressions:shouldBake', 'Convert expressions to keyframes', 'Exports expressions as keyframes; the file can get much larger')}
          {on('expressions:shouldBake') && (
            <>
              {opt(
                'expressions:shouldBakeBeyondWorkArea',
                'Extend conversion beyond work area',
                'For keyframes outside the work area, as with time remapping',
              )}
              <Field title="Sample size" desc="Converts every this many frames">
                <input
                  type="number"
                  min={1}
                  value={s.expressions?.sampleSize ?? 1}
                  onChange={(e) => setS((prev) => write(prev, 'expressions:sampleSize', Math.max(1, parseInt(e.target.value, 10) || 1)))}
                />
              </Field>
            </>
          )}
          {opt('ignore_expression_properties', 'Remove expression properties', 'Removes properties only expressions use; smaller file')}
        </Fold>

        <Fold title="Advanced export settings" desc="Trim, skip defaults, readable JSON">
          {opt('export_old_format', 'Export old json format', 'For backwards compatibility with older players')}
          {opt('shouldTrimData', 'Trim unused keyframes and layers', 'Removes layers and keyframes beyond the work area')}
          {opt('skip_default_properties', 'Skip default properties', 'Leaves out properties at their default value; smaller file')}
          {opt('not_supported_properties', 'Include non supported properties', 'Only if you need specific properties for uses other than rendering')}
          {opt('pretty_print', 'Pretty print JSON', 'Easier to read; the file gets much larger')}
          {opt('useCompNamesAsIds', 'Use composition names as ids', 'Composition names are used as reference ids')}
        </Fold>

        <Fold title="Essential properties" desc="Export essential properties">
          {opt('essentialProperties:active', 'Export essential properties', 'Exports essential properties from the root composition')}
          {opt('essentialProperties:useSlots', 'Export essential properties as slots', 'Maps them to slots in data.json, so they are easy to change')}
          {opt('essentialProperties:skipExternalComp', 'Skip outermost external composition', 'Skips that composition but keeps its slots')}
        </Fold>

        <Fold title="Metadata" desc="Export metadata">
          {opt('metadata:includeFileName', 'Include project filename', 'Adds the .aep file name to data.json')}
          <div className="props">
            <span className="colhead">Custom properties</span>
            {props.map((p, i) => (
              <div className="prop" key={i}>
                <input
                  type="text"
                  placeholder="Name"
                  aria-label="Property name"
                  value={p.title}
                  onChange={(e) => setProps(props.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))}
                />
                <input
                  type="text"
                  placeholder="Value"
                  aria-label="Property value"
                  value={p.value}
                  onChange={(e) => setProps(props.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))}
                />
                <button className="icon" aria-label="Remove this property" onClick={() => setProps(props.filter((_, j) => j !== i))}>
                  <Icon name="close" />
                </button>
              </div>
            ))}
            <span>
              <button onClick={() => setProps([...props, { title: '', value: '' }])}>Add custom property</button>
            </span>
          </div>
        </Fold>

        <Fold title="Audio" desc="Audio settings">
          {opt('audio:isEnabled', 'Enabled', 'Exports audio layers as mp3 files')}
          {opt('audio:shouldRaterizeWaveform', 'Rasterize waveforms', 'Exports the waveform instead of its keyframes')}
          <Field title="Audio quality" desc="Bitrate of the exported sound">
            <select
              value={s.audio?.bitrate}
              onChange={(e) => setS((prev) => write(prev, 'audio:bitrate', e.target.value))}
              aria-label="Audio quality"
            >
              {BITRATES.map((b) => (
                <option key={b} value={'__bodymovin_sound_template_' + b}>
                  {b + ' kbps'}
                </option>
              ))}
            </select>
          </Field>
        </Fold>
      </div>

      <div className="footer">
        <span className="spacer" />
        <button onClick={onCancel}>Cancel</button>
        <button className="primary" onClick={() => onSave(s)} data-settings-save>
          Save
        </button>
      </div>
    </section>
  );
}
