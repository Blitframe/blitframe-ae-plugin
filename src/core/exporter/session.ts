/* eslint-disable @typescript-eslint/no-explicit-any */
import type { CompositionInfo, ExporterComposition, ExporterFont, ExporterSettings } from '../../shared/bridge';
import type { Finding } from '../findings';
import { packageFiles, type PackageFile } from '../files/package';
import type { NodeApis } from '../node';
import { rewriteExpression } from '../expressions/rewrite';
import type { ImageAnswer, ImageRequest } from './images';

// One export at a time through the vendored exporter: the panel starts it, then answers the three questions it asks on the way (fonts,
// each image, each expression) as Bodymovin's screen did, so data.json matches 1.0.15's. The fonts go to the person when the panel
// asks for them, as 1.0.15's fonts screen did.

export type FontsQuestion = (fonts: ExporterFont[]) => Promise<ExporterFont[] | null>;

export interface ExporterHost {
  exporterRender(comp: ExporterComposition): Promise<void>;
  exporterCancel(): Promise<void>;
  exporterSetFonts(list: ExporterFont[]): Promise<void>;
  exporterAssetProcessed(isAudio: boolean, jpg: boolean, encoded: string | null): Promise<void>;
  exporterExpressionProcessed(processed: Record<string, unknown>, id: string): Promise<void>;
  exporterTemporaryFolder(): Promise<string>;
  exporterCanWriteFiles(): Promise<boolean>;
}

export interface ExportProgress {
  fraction: number | null;
  message: string | null;
}

// A font the composition uses, with its file on this computer as After Effects knows it.
export interface LocalFont {
  name: string;
  family: string;
  style: string;
  path: string;
}

export interface ExportResult {
  comp: CompositionInfo;
  jsonPath: string;
  cancelled: boolean;
  ok: boolean;
  seconds: number;
  findings: Finding[];
  files: PackageFile[];
  fonts: LocalFont[];
  sources: Record<string, string>;
  reportPath: string | null;
  scriptsBlocked: boolean;
}

interface Run {
  comp: CompositionInfo;
  jsonPath: string;
  started: number;
  notes: Finding[];
  validation: any;
  reportPath: string | null;
  fonts: LocalFont[];
  sources: Record<string, string>;
  onProgress: (p: ExportProgress) => void;
  onFonts?: FontsQuestion;
  failed?: boolean;
  scriptsBlocked?: boolean;
  resolve: (r: ExportResult) => void;
}

export interface ExporterDeps {
  host: ExporterHost;
  // Subscribes to one of the exporter's CSXS events; the data arrives as sent (text, or JSON text).
  on: (type: string, handler: (data: unknown) => void) => void;
  images: (request: ImageRequest) => Promise<ImageAnswer>;
  node: Pick<NodeApis, 'fs' | 'path' | 'os'>;
  now?: () => number;
}

export class ExporterSession {
  private run: Run | null = null;
  private readonly now: () => number;

  constructor(private readonly deps: ExporterDeps) {
    this.now = deps.now ?? (() => Date.now());
    const handlers: Record<string, (data: any) => void | Promise<void>> = {
      'bm:render:update': async (data) => {
        const run = this.run;
        if (!run) return;
        // The exporter reports a failure as progress and sends nothing after it; cancelling resets it and ends the run.
        if (String(data.message).trim() === 'Render Failed') {
          if (run.failed) return;
          run.failed = true;
          // The exporter writes its files from scheduled tasks, which After Effects blocks unless this setting is on.
          run.scriptsBlocked = !(await this.deps.host.exporterCanWriteFiles().catch(() => true));
          run.notes.unshift({
            severity: 'error',
            message: run.scriptsBlocked
              ? 'After Effects is not letting scripts write files. Turn on Allow Scripts to Write Files and Access Network in its Scripting & Expressions settings, then export again.'
              : 'After Effects could not finish the export.',
          });
          await this.deps.host.exporterCancel().catch(() => this.finish(false, true));
          return;
        }
        const progress = Number(data.progress);
        run.onProgress({ fraction: isFinite(progress) && progress > 0 ? progress : null, message: data.message ? String(data.message) : null });
      },
      'bm:render:fonts': async (data) => {
        const fonts = typeof data.fonts === 'string' ? JSON.parse(data.fonts) : (data.fonts ?? []);
        if (this.run)
          this.run.fonts = fonts
            .filter((item: any) => item.originalLocation)
            .map((item: any) => ({ name: item.name, family: item.family, style: item.style, path: String(item.originalLocation) }));
        const list: ExporterFont[] = fonts.map((item: any) => ({
          origin: 0,
          fPath: data.bundleFonts ? (item.location ?? '') : '',
          fClass: '',
          fFamily: item.family,
          fWeight: '',
          fStyle: item.style,
          fName: item.name,
        }));
        const answer = this.run?.onFonts ? await this.run.onFonts(list) : list;
        if (answer && this.run) await this.deps.host.exporterSetFonts(answer);
      },
      'bm:asset:source': (data) => {
        if (this.run && typeof data.p === 'string' && data.p && typeof data.source === 'string' && data.source)
          this.run.sources['images/' + data.p] = data.source;
      },
      'bm:image:process': async (data) => {
        let answer: ImageAnswer = { jpg: false, encoded: null };
        try {
          answer = await this.deps.images(data);
        } catch (err) {
          this.run?.notes.push({ severity: 'warning', message: 'An image could not be embedded in data.json: ' + (err as Error).message });
        }
        await this.deps.host.exporterAssetProcessed(data.assetType === 'audio', answer.jpg, answer.encoded);
      },
      'bm:expression:process': (data) =>
        this.deps.host.exporterExpressionProcessed(rewriteExpression(String(data.text)) as Record<string, unknown>, String(data.id)),
      'bm:alert': (data) => {
        if (!this.run) return;
        const parts = String(data.message ?? '')
          .split('<br />')
          .map((s) => s.replace(/<[^>]+>/g, '').trim())
          .filter(Boolean);
        for (const p of parts) this.run.notes.push({ severity: 'error', message: p });
      },
      'bm:report:saved': (data) => {
        if (this.run && data.reportPath) this.run.reportPath = String(data.reportPath);
      },
      'bm:validation:summary': (data) => {
        if (this.run && data.summary) this.run.validation = data.summary;
      },
      'bm:render:complete': () => this.finish(false, false),
      'bm:render:cancel': () => this.finish(!this.run?.failed, !!this.run?.failed),
    };
    for (const [type, handler] of Object.entries(handlers)) {
      deps.on(type, (raw) => {
        Promise.resolve(handler(parseEventData(raw))).catch((err) => console.error(type, err));
      });
    }
  }

  get busy(): boolean {
    return this.run !== null;
  }

  // uid names the exporter's per-composition asset store in its temp folder; one per composition, so repeated exports reuse it.
  start(
    comp: CompositionInfo,
    jsonPath: string,
    settings: ExporterSettings,
    onProgress: (p: ExportProgress) => void,
    onFonts?: FontsQuestion,
  ): Promise<ExportResult> {
    if (this.run) return Promise.reject(new Error('An export is already running.'));
    const { fs, path } = this.deps.node;
    try {
      fs.mkdirSync(path.dirname(jsonPath), { recursive: true });
    } catch (err) {
      return Promise.resolve(this.failure(comp, jsonPath, 'The folder could not be created: ' + (err as Error).message));
    }
    const compData: ExporterComposition = {
      id: comp.id,
      uid: 'bf-' + comp.id,
      name: comp.name,
      destination: jsonPath.replace(/\//g, '\\'),
      absoluteURI: jsonPath.replace(/\\/g, '/'),
      selected: true,
      renderStatus: 0,
      settings,
    };
    const done = new Promise<ExportResult>((resolve) => {
      this.run = {
        comp,
        jsonPath,
        started: this.now(),
        notes: [],
        validation: null,
        reportPath: null,
        fonts: [],
        sources: {},
        onProgress,
        onFonts,
        resolve,
      };
    });
    onProgress({ fraction: null, message: 'Reading the composition' });
    this.deps.host.exporterRender(compData).catch((err: Error) => {
      this.run?.notes.push({ severity: 'error', message: err.message });
      return this.finish(false, true);
    });
    return done;
  }

  async cancel(): Promise<void> {
    if (!this.run) return;
    this.run.onProgress({ fraction: null, message: 'Cancelling' });
    try {
      await this.deps.host.exporterCancel();
    } catch {
      await this.finish(true, false);
    }
  }

  private failure(comp: CompositionInfo, jsonPath: string, message: string): ExportResult {
    return {
      comp,
      jsonPath,
      cancelled: false,
      ok: false,
      seconds: 0,
      findings: [{ severity: 'error', message }],
      files: [],
      fonts: [],
      sources: {},
      reportPath: null,
      scriptsBlocked: false,
    };
  }

  private async finish(cancelled: boolean, failed: boolean): Promise<void> {
    const run = this.run;
    if (!run) return;
    this.run = null;
    const { fs } = this.deps.node;
    const written = !cancelled && !failed && fs.existsSync(run.jsonPath);
    const findings = run.notes.slice();
    for (const f of run.validation?.findings ?? []) {
      findings.push({
        severity: f.severity === 'error' || f.severity === 'warning' ? f.severity : 'info',
        comp: f.compName,
        layer: f.layerName,
        layerIndex: f.layerIndex,
        property: f.propertyPath || undefined,
        message: f.message,
      });
    }
    // The temp folder goes before the export counts as finished: the next export makes a folder of its own, and asking afterwards would
    // name that one.
    await this.removeExporterTemp();
    run.resolve({
      comp: run.comp,
      jsonPath: run.jsonPath,
      cancelled,
      ok: written,
      seconds: (this.now() - run.started) / 1000,
      findings,
      files: written ? packageFiles(this.deps.node, run.jsonPath) : [],
      fonts: written ? run.fonts : [],
      sources: written ? run.sources : {},
      reportPath: written ? run.reportPath : null,
      scriptsBlocked: !!run.scriptsBlocked,
    });
  }

  // The exporter stages every export, images and video included, in a temp folder and clears only folders a day old.
  private async removeExporterTemp(): Promise<void> {
    const { fs, path, os } = this.deps.node;
    try {
      const folder = await this.deps.host.exporterTemporaryFolder();
      if (!folder || !fs.existsSync(folder)) return;
      // ExtendScript's temp folder can be a subfolder of the system one, named through a link: /var is /private/var on macOS.
      const parent = fs.realpathSync(path.dirname(folder));
      const below = path.relative(fs.realpathSync(os.tmpdir()), parent);
      if (path.basename(parent) === 'Bodymovin' && below && !below.startsWith('..') && !path.isAbsolute(below)) {
        fs.rmSync(folder, { recursive: true, force: true });
      }
    } catch (err) {
      console.warn('exporter temp folder not removed', err);
    }
  }
}

function parseEventData(raw: unknown): any {
  if (typeof raw === 'string' && raw && (raw[0] === '{' || raw[0] === '[')) {
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  }
  return raw ?? {};
}
