import type { NodeApis, ZipModules } from '../node';
import { createZip, hasFontFiles, packageFiles } from '../files/package';
import { HttpCancelled, NetworkError, type HttpClient } from '../net/http';
import { ApiError, type BlitframeApi } from './api';
import { uploadFile } from './transfer';
import type { LocalFont } from '../exporter/session';
import type { CompositionCheck, Project, Version, ZipImport } from './types';

// An exported composition into Blitframe: its package zipped, uploaded, then imported as a new project or as a new version of one.

export type PublishTarget =
  | { kind: 'new'; name: string; folderId?: string | null }
  | { kind: 'existing'; projectId: string; variation: string; expectedHeadVersionId: string | null };

export type PublishStep = 'zipping' | 'uploading' | 'importing';

export interface PublishProgress {
  step: PublishStep;
  fraction: number | null;
  projectId?: string;
}

export interface Published {
  projectId: string;
  version: Version;
}

// The server may already have accepted the ZIP. Reuse the same upload and key until it gives a definite answer.
export class ImportInterrupted extends Error {
  constructor(readonly resume: (signal?: AbortSignal) => Promise<Published>) {
    super('Blitframe may still be importing this composition. Check its status when you’re connected again.');
  }
}

export class FontLicenseRequired extends Error {
  constructor() {
    super('This package has font files. Confirm you may upload them before sending it to Blitframe.');
    this.name = 'FontLicenseRequired';
  }
}

export interface FontFile {
  suggestedSlug?: string | null;
  suggestedLabel?: string | null;
  name: string;
  label: string;
  full: string;
  rel: string;
  size: number;
}

// Sends export with Bundle fonts off, so a fonts/ folder beside data.json is left from an earlier export to that folder; the fonts that go
// up are the ones the check picks.
export const SEND_FOLDERS = ['images'];

// Fonts Blitframe lacks that this computer has go with the upload. The check runs again with them, so a file Blitframe would not take
// as that font, such as one of a type it doesn't read, stays missing instead of going up.
export async function checkComposition(
  deps: { node: Pick<NodeApis, 'fs' | 'path'>; api: BlitframeApi },
  jsonPath: string,
  local: LocalFont[],
  signal?: AbortSignal,
): Promise<{ check: CompositionCheck; fonts: FontFile[] }> {
  const content = await deps.node.fs.promises.readFile(jsonPath, 'utf8');
  const paths = packageFiles(deps.node, jsonPath, SEND_FOLDERS)
    .slice(1)
    .map((f) => f.rel);
  const first = await deps.api.checkComposition(content, paths, signal);
  const candidates = (first.missingFonts ?? []).flatMap((m): FontFile[] => {
    const found = local.find((l) => l.name === m.name && l.family === m.family && l.style === m.style);
    if (!found) return [];
    let size: number;
    try {
      size = deps.node.fs.statSync(found.path).size;
    } catch {
      return [];
    }
    const rel = m.path.replace(/\.[^./]*$/, '') + deps.node.path.extname(found.path).toLowerCase();
    return [
      {
        suggestedSlug: m.suggestedSlug,
        suggestedLabel: m.suggestedLabel,
        name: m.name,
        label: m.family + ' ' + m.style,
        full: found.path,
        rel,
        size,
      },
    ];
  });
  if (!candidates.length) return { check: first, fonts: [] };
  try {
    const second = await deps.api.checkComposition(content, [...paths, ...candidates.map((f) => f.rel)], signal);
    return { check: second, fonts: candidates.filter((f) => !(second.missingFonts ?? []).some((m) => m.name === f.name)) };
  } catch (err) {
    if (signal?.aborted) throw err;
    return { check: first, fonts: [] };
  }
}

export async function publish(
  deps: {
    remember?: (file: string) => Promise<void>;
    node: Pick<NodeApis, 'fs' | 'path' | 'os' | 'crypto'>;
    zip: Pick<ZipModules, 'yazl'>;
    http: HttpClient;
    api: BlitframeApi;
  },
  jsonPath: string,
  target: PublishTarget,
  options: {
    versionName?: string;
    replacements?: ReadonlyMap<string, string>;
    fontLicenseAccepted: boolean;
    fonts?: FontFile[];
    signal?: AbortSignal;
    onProgress?: (p: PublishProgress) => void;
  },
): Promise<Published> {
  const { node, api } = deps;
  const files = [...packageFiles(node, jsonPath, SEND_FOLDERS), ...(options.fonts ?? []).map((f) => ({ full: f.full, rel: f.rel, size: f.size }))];
  if (hasFontFiles(files) && !options.fontLicenseAccepted) throw new FontLicenseRequired();

  options.onProgress?.({ step: 'zipping', fraction: null });
  const folder = node.fs.mkdtempSync(node.path.join(node.os.tmpdir(), 'blitframe-upload-'));
  const zipPath = node.path.join(folder, 'project.zip');
  try {
    // Annotate only the packaged copy. AE still reads the original font name, family and style on the way back.
    if (options.replacements?.size) {
      const data = JSON.parse(await node.fs.promises.readFile(jsonPath, 'utf8'));
      for (const font of data.fonts?.list ?? []) {
        const slug = options.replacements.get(font?.fName);
        if (slug) font.blitframeReplacement = slug;
      }
      const packaged = node.path.join(folder, 'data.json');
      await node.fs.promises.writeFile(packaged, JSON.stringify(data));
      const source = files.find((f) => f.rel === 'data.json');
      if (!source) throw new Error('The composition has no data.json.');
      source.full = packaged;
    }
    await createZip(node, deps.zip, files, zipPath, [
      { rel: 'version.blitframe', text: JSON.stringify({ name: options.versionName, message: 'Uploaded from After Effects' }) },
    ]);
    if (options.signal?.aborted) throw new HttpCancelled();

    const zipSize = node.fs.statSync(zipPath).size;
    options.onProgress?.({ step: 'uploading', fraction: 0 });
    const upload = await uploadFile({ node, http: deps.http, api }, zipPath, 'project.zip', {
      signal: options.signal,
      onProgress: (p) => options.onProgress?.({ step: 'uploading', fraction: p.sent / Math.max(1, zipSize) }),
    });
    if (upload.status === 'failed') throw new ApiError(422, upload.error?.code ?? 'upload_failed', upload.error?.message ?? 'The upload failed.');

    const packaged = files.find((f) => f.rel === 'data.json');
    if (packaged && deps.remember) await deps.remember(packaged.full);
    const key = node.crypto.randomBytes(16).toString('hex');
    let started: ZipImport | undefined;
    const submit = async (signal?: AbortSignal): Promise<Published> => {
      options.onProgress?.({ step: 'importing', fraction: null, projectId: started?.projectId });
      try {
        if (!started) {
          if (target.kind === 'new') {
            const created = await api.createProject(target.name, upload.id, options.fontLicenseAccepted, key, signal, target.folderId);
            if (created.project) {
              if (!created.project.headVersionId) throw new ApiError(500, 'no_version', 'Blitframe made the project without a version.');
              return { projectId: created.project.id, version: await api.getVersion(created.project.headVersionId, signal) };
            }
            started = created.import!;
          } else {
            const imported = await api.importPackage(
              target.projectId,
              {
                zipUploadId: upload.id,
                expectedHeadVersionId: target.expectedHeadVersionId,
                fontLicenseAccepted: options.fontLicenseAccepted,
                variation: target.variation,
              },
              key,
              signal,
            );
            if (imported.version) return { projectId: target.projectId, version: imported.version };
            started = imported.import!;
          }
          options.onProgress?.({ step: 'importing', fraction: null, projectId: started.projectId });
        }
        return await waitForImport(api, started, signal);
      } catch (err) {
        if (err instanceof NetworkError || (err instanceof ApiError && err.status >= 500)) throw new ImportInterrupted(submit);
        throw err;
      }
    };
    return submit(options.signal);
  } finally {
    // A temp folder left behind is harmless; failing to remove it must not hide how the publish went.
    try {
      node.fs.rmSync(folder, { recursive: true, force: true });
    } catch {
      /* left for the system's temp cleanup */
    }
  }
}

async function waitForImport(api: BlitframeApi, started: ZipImport, signal?: AbortSignal): Promise<Published> {
  let current = started;
  while (current.status === 'queued' || current.status === 'importing') {
    current = await api.getImport(current.projectId, current.id, 50, signal);
  }
  if (current.status === 'failed' || !current.versionId) {
    throw new ApiError(422, current.error?.code ?? 'import_failed', current.error?.message ?? 'Blitframe could not import the package.');
  }
  return { projectId: current.projectId, version: await api.getVersion(current.versionId, signal) };
}

export type { Project };
