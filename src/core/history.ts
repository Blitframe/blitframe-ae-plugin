import type { ExporterSettings } from '../shared/bridge';
import type { KeyValueStore } from './store';

// What the panel remembers between sessions, per After Effects project: where each composition exports to, its export settings, when it
// was last exported, which Blitframe project it goes to; and the recent imports.

export interface ProjectRef {
  documentId?: string;
  project: string | null;
  projectFolder: string | null;
}

export function projectKey(p: ProjectRef | null): string {
  return p && p.projectFolder ? p.projectFolder + '/' + p.project : 'unsaved:' + (p?.documentId ?? '');
}

export interface ExportRecord {
  path: string;
  at: number;
  reportPath?: string;
}

export interface BlitframeLink {
  projectId: string;
  projectName: string;
  variation: string;
  versionId: string | null;
  workspaceId: string;
  // The Project panel folder an import made, which Replace removes with the composition; absent for one made in After Effects.
  folderId?: number | null;
}

export interface RecentImport {
  name: string;
  path: string;
  at?: number;
}

const MAX_EXPORTS = 300;
const MAX_LINKS = 500;
const MAX_RECENT = 8;

function trimNewest<T extends { at?: number }>(record: Record<string, T>, max: number): Record<string, T> {
  return Object.fromEntries(
    Object.entries(record)
      .sort((a, b) => (b[1].at ?? 0) - (a[1].at ?? 0))
      .slice(0, max),
  );
}

export class History {
  // An unsaved project's composition ids repeat in the next unsaved project, so its records are kept only while the panel is open.
  private sessionExports = new Map<string, ExportRecord>();
  private sessionLinks = new Map<string, Map<number, BlitframeLink>>();
  private observed?: { documentId: string; key: string };

  constructor(private readonly store: KeyValueStore) {}

  private key(project: ProjectRef | null, compId: number): string | null {
    return project && project.projectFolder ? projectKey(project) + '#' + compId : null;
  }

  destination(project: ProjectRef | null, compId: number): string | null {
    return this.store.get<Record<string, string>>('dest', {})[projectKey(project) + '#' + compId] ?? null;
  }

  setDestination(project: ProjectRef | null, compId: number, jsonPath: string | null): void {
    const all = this.store.get<Record<string, string>>('dest', {});
    const k = projectKey(project) + '#' + compId;
    if (jsonPath === null) delete all[k];
    else all[k] = jsonPath;
    this.store.set('dest', all);
  }

  settings(project: ProjectRef | null, compId: number): ExporterSettings | null {
    return this.store.get<Record<string, ExporterSettings>>('settings', {})[projectKey(project) + '#' + compId] ?? null;
  }

  setSettings(project: ProjectRef | null, compIds: number[], settings: ExporterSettings): void {
    const all = this.store.get<Record<string, ExporterSettings>>('settings', {});
    for (const id of compIds) all[projectKey(project) + '#' + id] = settings;
    this.store.set('settings', all);
  }

  lastExport(project: ProjectRef | null, compId: number, exists: (path: string) => boolean): ExportRecord | null {
    const k = this.key(project, compId);
    const rec = (k && this.store.get<Record<string, ExportRecord>>('exports', {})[k]) || this.sessionExports.get(projectKey(project) + '#' + compId);
    return rec && exists(rec.path) ? rec : null;
  }

  recordExport(project: ProjectRef | null, compId: number, jsonPath: string, at = Date.now(), reportPath: string | null = null): void {
    const rec: ExportRecord = reportPath ? { path: jsonPath, at, reportPath } : { path: jsonPath, at };
    this.sessionExports.set(projectKey(project) + '#' + compId, rec);
    const k = this.key(project, compId);
    if (!k) return;
    const all = this.store.get<Record<string, ExportRecord>>('exports', {});
    all[k] = rec;
    this.store.set('exports', trimNewest(all, MAX_EXPORTS));
  }

  link(project: ProjectRef | null, compId: number, workspaceId: string): BlitframeLink | null {
    return this.linksFor(project, workspaceId)(compId);
  }

  // Read and parse saved links once when matching a whole AE project against the gallery.
  linksFor(project: ProjectRef | null, workspaceId: string) {
    const links = this.store.get<Record<string, BlitframeLink>>('links', {});
    return (compId: number): BlitframeLink | null => {
      const k = this.key(project, compId);
      const link = (k && links[k]) || this.sessionLinks.get(projectKey(project))?.get(compId);
      return link && link.workspaceId === workspaceId ? link : null;
    };
  }

  // Composition ids survive Save As but repeat in unrelated projects. Only follow
  // a path change while AE still reports the same live document.
  observeProject<T extends ProjectRef>(project: T): T {
    const prior = this.observed;
    const key = projectKey(project);
    this.observed = project.documentId ? { documentId: project.documentId, key } : undefined;
    if (!project.documentId || !project.projectFolder) return project;
    const unsaved = projectKey({ ...project, projectFolder: null });
    const source = prior?.documentId === project.documentId ? prior.key : unsaved;
    if (source === key || (source === unsaved && !this.sessionLinks.has(unsaved))) return project;

    const changes = new Map<number, BlitframeLink | null>();
    const saved = this.store.get<Record<string, BlitframeLink>>('links', {});
    // Save As may have overwritten a project that previously had its own links.
    for (const id of this.sessionLinks.get(key)?.keys() ?? []) changes.set(id, null);
    for (const k of Object.keys(saved)) {
      if (k.slice(0, k.lastIndexOf('#')) === key) changes.set(Number(k.slice(k.lastIndexOf('#') + 1)), null);
    }
    for (const [k, link] of Object.entries(saved)) {
      if (k.slice(0, k.lastIndexOf('#')) === source) changes.set(Number(k.slice(k.lastIndexOf('#') + 1)), link);
    }
    for (const [id, link] of this.sessionLinks.get(source) ?? []) changes.set(id, link);
    if (source === unsaved) this.sessionLinks.delete(unsaved);
    if (changes.size) this.saveLinks(project, changes);
    return project;
  }

  setLink(project: ProjectRef | null, compId: number, link: BlitframeLink | null): void {
    this.saveLinks(project, [[compId, link]]);
  }

  private saveLinks(project: ProjectRef | null, changes: Iterable<[number, BlitframeLink | null]>): void {
    const key = projectKey(project);
    const session = this.sessionLinks.get(key) ?? new Map<number, BlitframeLink>();
    const all = project?.projectFolder ? this.store.get<Record<string, BlitframeLink & { at: number }>>('links', {}) : null;
    for (const [id, link] of changes) {
      if (link) {
        session.set(id, link);
        if (all) all[key + '#' + id] = { ...link, at: Date.now() };
      } else {
        session.delete(id);
        if (all) delete all[key + '#' + id];
      }
    }
    if (session.size) this.sessionLinks.set(key, session);
    else this.sessionLinks.delete(key);
    if (all) this.store.set('links', trimNewest(all, MAX_LINKS));
  }

  recent(): RecentImport[] {
    return this.store.get<RecentImport[]>('recent', []);
  }

  remember(name: string, path: string, at = Date.now()): void {
    const recent = this.recent().filter((r) => r.path !== path);
    recent.unshift({ name, path, at });
    this.store.set('recent', recent.slice(0, MAX_RECENT));
  }

  forget(path: string): void {
    this.store.set(
      'recent',
      this.recent().filter((r) => r.path !== path),
    );
  }

  clearRecent(): void {
    this.store.set('recent', []);
  }
}
