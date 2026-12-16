// @include './lib/json2.js'

import { extensionId } from '../shared/ids';
import type { ImportPayload, ImportResult } from '../shared/bridge';
import { importLottie } from './importer/build';
import {
  exporterAssetProcessed,
  exporterCanWriteFiles,
  exporterCancel,
  exporterExpressionProcessed,
  exporterRender,
  exporterSetFonts,
  exporterTemporaryFolder,
  loadExporter,
  openScriptingSettings,
} from './exporter';
import {
  compositions,
  exportCheck,
  hostVersion,
  installedFonts,
  openComposition,
  previewFrame,
  projectFiles,
  removeImport,
  replaceComposition,
  saveProject,
  selectLayer,
} from './project';
import { selectedProperties } from './selection';

function importProject(payload: ImportPayload): ImportResult {
  try {
    return importLottie(payload);
  } catch (e) {
    return {
      ok: false,
      cancelled: false,
      compId: null,
      compName: null,
      folderId: null,
      layers: 0,
      outcome: 'Import failed.',
      errors: 1,
      warnings: 0,
      notes: [{ severity: 'error', comp: '', layer: '', message: e.toString() }],
    };
  }
}

// Listed one by one, not spread: Babel compiles a spread to helpers that call ES5 methods ExtendScript lacks.
const functions = {
  compositions: compositions,
  projectFiles: projectFiles,
  openComposition: openComposition,
  previewFrame: previewFrame,
  selectLayer: selectLayer,
  installedFonts: installedFonts,
  exportCheck: exportCheck,
  saveProject: saveProject,
  removeImport: removeImport,
  replaceComposition: replaceComposition,
  hostVersion: hostVersion,
  importProject: importProject,
  selectedProperties: selectedProperties,
  loadExporter: loadExporter,
  exporterRender: exporterRender,
  exporterCancel: exporterCancel,
  exporterSetFonts: exporterSetFonts,
  exporterAssetProcessed: exporterAssetProcessed,
  exporterExpressionProcessed: exporterExpressionProcessed,
  exporterTemporaryFolder: exporterTemporaryFolder,
  exporterCanWriteFiles: exporterCanWriteFiles,
  openScriptingSettings: openScriptingSettings,
};

export type HostFunctions = typeof functions;

($ as unknown as Record<string, HostFunctions>)[extensionId] = functions;
