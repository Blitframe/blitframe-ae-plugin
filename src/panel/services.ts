import type { UpdateInfo } from '../core/update';
import type { AgentInfo } from '../core/agent/detect';
import type { ModelDiscovery } from '../core/agent/models';
import type { AgentEvent, RunHandle, RunRequest } from '../core/agent/run';
import { createContext, useContext } from 'react';
import type {
  CompositionInfo,
  CompositionList,
  ExportCheck,
  ExporterSettings,
  ImportPayload,
  ImportResult,
  InstalledFonts,
  ProjectFile,
  SelectedProperty,
} from '../shared/bridge';
import type { ConnectionState } from '../core/auth/session';
import type { ExportProgress, ExportResult, FontsQuestion, LocalFont } from '../core/exporter/session';
import type { PackageFile } from '../core/files/package';
import type { History } from '../core/history';
import type { ProjectCheck, ProjectCheckFailure } from '../core/project/reader';
import type { FetchProgress } from '../core/blitframe/fetch';
import type { CompositionCheck } from '../core/blitframe/types';
import type { FontFile, PublishProgress, PublishTarget, Published } from '../core/blitframe/publish';
import type { Folder, LibraryFace, Page, Project, Render, Usage, Variation, VariationBatch, Version } from '../core/blitframe/types';
import type { KeyValueStore } from '../core/store';

// Everything the screens use, behind one object: in After Effects it is built from CEP and the panel's Node (platform/cep.ts), in a
// plain browser from fakes (platform/mock.ts), so every screen can be seen and tested without After Effects.

export interface HostApi {
  projectInfo(): Promise<Omit<CompositionList, 'items'>>;
  compositions(): Promise<CompositionList>;
  projectFiles(): Promise<ProjectFile[]>;
  openComposition(id: number): Promise<boolean>;
  selectLayer(compName: string, layer: number | string): Promise<boolean>;
  installedFonts(names: string[]): Promise<InstalledFonts>;
  exportCheck(id: number): Promise<ExportCheck>;
  saveProject(): Promise<boolean>;
  removeImport(folderId: number): Promise<boolean>;
  replaceComposition(oldId: number, newId: number, oldFolderId: number | null): Promise<boolean>;
  importProject(payload: ImportPayload): Promise<ImportResult>;
  selectedProperties(): Promise<SelectedProperty[]>;
  // A PNG data URL of the composition's current frame, or null when After Effects could not draw it.
  previewFrame(id: number, time?: number): Promise<string | null>;
  // Opens After Effects' Scripting & Expressions settings; answers, once they close, whether scripts may write files.
  openScriptingSettings(): Promise<boolean>;
}

export interface ExporterApi {
  readonly busy: boolean;
  start(
    comp: CompositionInfo,
    jsonPath: string,
    settings: ExporterSettings,
    onProgress: (p: ExportProgress) => void,
    onFonts?: FontsQuestion,
  ): Promise<ExportResult>;
  cancel(): Promise<void>;
}

export interface ConnectionApi {
  readonly current: ConnectionState;
  subscribe(fn: (state: ConnectionState) => void): () => void;
  connect(options?: { chooseWorkspace?: boolean }): Promise<void>;
  cancelConnect(): void;
  disconnect(): Promise<{ revoked: boolean }>;
}

export interface BlitframeService {
  attachmentExtensions(signal?: AbortSignal): Promise<string[]>;
  listFonts(q: string, after: string | null, signal?: AbortSignal): Promise<Page<LibraryFace>>;
  listFolders(signal?: AbortSignal): Promise<Folder[]>;
  createFolder(name: string): Promise<Folder>;
  renameFolder(folderId: string, name: string): Promise<Folder>;
  deleteFolder(folderId: string): Promise<void>;
  moveProject(projectId: string, folderId: string | null): Promise<Project>;
  listProjects(
    query: { q?: string; exact?: boolean; limit?: number; before?: string | null; folderId?: string | null },
    signal?: AbortSignal,
  ): Promise<Page<Project>>;
  createProject(name: string, folderId: string | null): Promise<Project>;
  getProject(projectId: string, signal?: AbortSignal): Promise<Project>;
  renameProject(projectId: string, name: string): Promise<Project>;
  // A new ad that starts from the version's files, without its history.
  copyProject(name: string, fromVersionId: string): Promise<Project>;
  // Refused with 409 renders_active while one of its videos renders.
  deleteProject(projectId: string): Promise<void>;
  // A new newest version with the old one's files; nothing is lost.
  restoreVersion(projectId: string, variation: string, versionId: string, message: string): Promise<Version>;
  listVariations(projectId: string, signal?: AbortSignal, query?: { q?: string; after?: string | null; limit?: number }): Promise<Page<Variation>>;
  waitVariationBatch(projectId: string, batchId: string, signal?: AbortSignal): Promise<VariationBatch>;
  getVersion(id: string, signal?: AbortSignal): Promise<Version>;
  listVersions(
    projectId: string,
    variation: string,
    signal?: AbortSignal,
    query?: { q?: string; before?: string | null; limit?: number },
  ): Promise<Page<Version>>;
  usage(signal?: AbortSignal): Promise<Usage>;
  check(jsonPath: string, fonts: LocalFont[], signal?: AbortSignal): Promise<{ check: CompositionCheck; fonts: FontFile[] }>;
  publish(
    jsonPath: string,
    target: PublishTarget,
    options: {
      versionName?: string;
      replacements?: ReadonlyMap<string, string>;
      fontLicenseAccepted: boolean;
      fonts?: FontFile[];
      sources?: Record<string, string>;
      signal?: AbortSignal;
      onProgress?: (p: PublishProgress) => void;
    },
  ): Promise<Published>;
  fetch(versionId: string, target: string, options: { signal?: AbortSignal; onProgress?: (p: FetchProgress) => void }): Promise<string>;
  // The project's renders, newest first.
  // Without a project, the newest of the workspace.
  listRenders(projectId: string | undefined, signal?: AbortSignal, versionId?: string, before?: string | null): Promise<Page<Render>>;
  render(versionId: string): Promise<Render>;
  // Answers when the render finishes or after about 20 seconds, whichever is first.
  waitRender(renderId: string, signal?: AbortSignal): Promise<Render>;
  projectUrl(projectId: string): string;
  consoleUrl: string;
  // A file the agent can put in an ad: Blitframe keeps it for an hour, for one edit.
  uploadFile(path: string): Promise<string>;
}

export interface FileService {
  mediaUrl(path: string): Promise<string | null>;
  exists(path: string): boolean;
  join(...parts: string[]): string;
  dirname(path: string): string;
  desktop: string;
  tmp: string;
  readProject(folder: string): ProjectCheck | ProjectCheckFailure;
  packageFiles(jsonPath: string): PackageFile[];
  createZip(jsonPath: string, zipPath: string): Promise<{ path: string; size: number }>;
  unzip(zipPath: string, target: string): Promise<string>;
  removeFolder(path: string): void;
  importFolder(projectFolder: string | null, name: string): string;
  isDirectory(path: string): boolean;
  readText(path: string): string;
  writeEmbedded(data: unknown): void;
  restoreExpressions(data: unknown): void;
  cancelFile(): { path: string; trigger(): void; remove(): void };
  seedPath: string;
}

export interface Services {
  kind: 'cep' | 'mock';
  version: string;
  development: boolean;
  host: HostApi;
  onImportProgress(fn: (p: { done: number; total: number; layer: string }) => void): void;
  exporter: ExporterApi;
  connection: ConnectionApi;
  blitframe: BlitframeService;
  files: FileService;
  history: History;
  store: KeyValueStore;
  // The versions' numbers and drafts, which Blitframe does not keep and the panel must not lose.
  records: KeyValueStore;
  chooseFolder(title: string, start?: string): string | null;
  chooseFile(title: string, start?: string, types?: string[]): string | null;
  chooseFiles(title: string): string[];
  chooseSaveFile(title: string, folder: string, name: string): string | null;
  openFolder(path: string): void;
  openUrl(url: string): void;
  copyText(text: string): void;
  supportEnvironment: string;
  saveTranscript(text: string): boolean;
  theme(): { background: string; light: boolean };
  onThemeChange(fn: () => void): void;
  helpUrl: string;
  checkUpdate(): Promise<UpdateInfo | null>;
  agents(fresh?: boolean): Promise<AgentInfo[]>;
  agentSignIn(agent: AgentInfo): void;
  agentModels(agent: AgentInfo): Promise<ModelDiscovery>;
  // Runs one chat turn with the agent, serving it the tools for as long as the turn lasts.
  runAgent(request: Omit<RunRequest, 'mcpUrl' | 'localMcpUrl'>, onEvent: (e: AgentEvent) => void): RunHandle;
  // Development builds only: raw ExtendScript for the corpus runner (devJobs.ts).
  devEval?: (script: string) => Promise<string>;
}

export const ServicesContext = createContext<Services | null>(null);

export function useServices(): Services {
  const services = useContext(ServicesContext);
  if (!services) throw new Error('Services are not provided.');
  return services;
}
