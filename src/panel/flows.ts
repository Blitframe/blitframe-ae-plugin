import type { CompositionInfo, CompositionList, ExporterSettings, ImportResult } from '../shared/bridge';
import { exportPath, PROJECT_DEFAULTS, type ProjectSettings } from '../core/exporter/destination';
import { exportSettings } from '../core/exporter/settings';
import type { ExportProgress, ExportResult, FontsQuestion } from '../core/exporter/session';
import type { ProjectCheck } from '../core/project/reader';
import type { Services } from './services';

// The panel's work, apart from its screens: the screens call these, and so does the development build's test runner.

export function projectSettings(services: Services): ProjectSettings {
  return { ...PROJECT_DEFAULTS, ...services.store.get<Partial<ProjectSettings>>('projectSettings', {}) };
}

// Where a composition exports: the file chosen for it in the Save dialog, remembered per project, with "Include comp name as folder"
// applied; null until one is chosen.
export function destinationFor(services: Services, project: CompositionList | null, comp: CompositionInfo): string | null {
  const chosen = services.history.destination(project, comp.id);
  return chosen ? exportPath(projectSettings(services), chosen, comp.name) : null;
}

// A composition's own settings, else the ones remembered with "Remember settings", else Bodymovin's defaults.
export function compSettings(services: Services, project: CompositionList | null, comp: CompositionInfo): ExporterSettings {
  return exportSettings(comp, services.history.settings(project, comp.id) ?? services.store.get<ExporterSettings | null>('rememberedSettings', null));
}

export function exportComposition(
  services: Services,
  comp: CompositionInfo,
  jsonPath: string,
  onProgress: (p: ExportProgress) => void,
  saved?: ExporterSettings | null,
  onFonts?: FontsQuestion,
): Promise<ExportResult> {
  return services.exporter.start(comp, jsonPath, exportSettings(comp, saved), onProgress, onFonts);
}

export interface PreparedImport {
  check: ProjectCheck;
  source: string;
  missingFonts: string[];
  fontsKnown: boolean;
}

// A folder, a data.json, or a ZIP (unpacked into a folder of its own that outlives the session) checked before anything is built.
export async function prepareImport(services: Services, source: string, projectFolder: string | null): Promise<PreparedImport> {
  const { files } = services;
  if (!files.exists(source)) throw new Error('This folder or file is no longer there: ' + source);
  let folder = source;
  if (/\.zip$/i.test(source)) {
    const name = source.replace(/^.*[\\/]/, '').replace(/\.zip$/i, '');
    folder = await files.unzip(source, files.importFolder(projectFolder, name));
  } else if (!files.isDirectory(source)) {
    folder = files.dirname(source);
  }
  return checkFolder(services, folder, source);
}

export async function checkFolder(services: Services, folder: string, source: string): Promise<PreparedImport> {
  const check = services.files.readProject(folder);
  if (!check.ok) throw new Error(check.error);
  let missingFonts: string[] = [];
  let fontsKnown = false;
  if (check.fonts.length) {
    try {
      const installed = await services.host.installedFonts([...new Set(check.fonts.map((f) => f.name))]);
      fontsKnown = installed.known;
      const names = new Set(installed.names);
      missingFonts = installed.known ? check.fonts.filter((f) => !names.has(f.name)).map((f) => f.name) : [];
    } catch {
      fontsKnown = false;
    }
  }
  return { check, source, missingFonts, fontsKnown };
}

export async function importChecked(
  services: Services,
  prepared: PreparedImport,
  cancel: { path: string },
  verbose = false,
): Promise<ImportResult & { name: string }> {
  const { check } = prepared;
  const data = JSON.parse(JSON.stringify(check.data));
  services.files.restoreExpressions(data);
  services.files.writeEmbedded(data);
  let result: ImportResult;
  try {
    result = await services.host.importProject({
      data,
      assetsPath: services.files.join(check.folder, 'images').replace(/\\/g, '/'),
      seedPath: services.files.seedPath,
      cancelPath: cancel.path,
      verbose,
    });
  } catch (err) {
    result = {
      ok: false,
      cancelled: false,
      compId: null,
      compName: null,
      folderId: null,
      layers: 0,
      outcome: 'Import failed.',
      errors: 1,
      warnings: 0,
      notes: [{ severity: 'error', comp: '', layer: '', message: (err as Error).message }],
    };
  }
  return { ...result, name: check.name };
}
