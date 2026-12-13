/* eslint-disable @typescript-eslint/no-explicit-any */
// What the panel and the After Effects side exchange. Both sides compile against these types; values travel as JSON.

export interface CompositionInfo {
  id: number;
  name: string;
  width: number;
  height: number;
  frameRate: number;
  duration: number;
  layers: number;
  folder: string;
  // A layer in another composition, so a part of an ad rather than an ad.
  nested?: boolean;
}

export interface ProjectFile {
  name: string;
  path: string;
  folder: string;
  width: number;
  height: number;
  duration: number;
}

export interface ProjectItems<T> {
  documentId?: string;
  itemCount: number;
  project: string | null;
  projectFolder: string | null;
  activeId: number | null;
  items: T[];
}

export type CompositionList = ProjectItems<CompositionInfo>;

export interface ExportCheck {
  saved: boolean;
  dirty: boolean;
  gradients: number;
}

export interface InstalledFonts {
  known: boolean;
  names: string[];
}

export interface ImportPayload {
  // data.json as parsed; its shape is the composition format's, checked field by field on the After Effects side.
  data: any;
  assetsPath: string;
  seedPath: string;
  cancelPath?: string;
  verbose?: boolean;
}

export interface ImportNote {
  severity: 'error' | 'warning';
  comp: string;
  layer: string;
  message: string;
}

export interface ImportResult {
  ok: boolean;
  cancelled: boolean;
  compId: number | null;
  compName: string | null;
  folderId: number | null;
  layers: number;
  seconds?: number;
  errors?: number;
  warnings?: number;
  notes?: ImportNote[];
  outcome?: string;
  logPath?: string;
}

export interface SelectedProperty {
  matchName: string;
  name: string;
  layer: string;
}

export interface HostEvents {
  importProgress: { done: number; total: number; comp: string; layer: string };
}

// The settings the exporter takes for one composition (Bodymovin's per-composition settings object).
export type ExporterSettings = Record<string, any>;

export interface ExporterComposition {
  id: number;
  uid: string;
  name: string;
  destination: string;
  absoluteURI: string;
  selected: boolean;
  renderStatus: number;
  settings: ExporterSettings;
}

export interface ExporterFont {
  origin: number;
  fPath: string;
  fClass: string;
  fFamily: string;
  fWeight: string;
  fStyle: string;
  fName: string;
}
