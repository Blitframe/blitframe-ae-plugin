// Blitframe's REST API, as much of it as the panel uses (the /v1 routes a signed-in app may call).

export interface LibraryFace {
  slug: string;
  family: string;
  style: string;
}

export interface Page<T> {
  items: T[];
  next: string | null;
}

export interface Folder {
  id: string;
  name: string;
}

export interface Project {
  id: string;
  name: string;
  createdAt: string;
  headVersionId: string | null;
  renderable: boolean | null;
  copiedFromVersionId: string | null;
  folderId?: string | null;
  thumbnailUrl?: string | null;
  width?: number | null;
  height?: number | null;
}

export interface Variation {
  name: string;
  headVersionId: string | null;
  createdAt: string;
}

export interface VariationBatch {
  id: string;
  projectId: string;
  sourceVersionId: string;
  status: string;
  total: number;
  failed: number;
  variations: { name: string; status: string; headVersionId: string | null }[];
}

export interface Version {
  files?: { path: string; sha256: string }[] | null;
  id: string;
  projectId: string;
  parentVersionId: string | null;
  textFittingBaselineVersionId?: string | null;
  number: number;
  message: string;
  createdAt: string;
  composition: { width: number; height: number; frameRate: number; durationSeconds: number; frameCount: number } | null;
  renderable: boolean;
  problems: string[];
  warnings: string[];
  name: string | null;
}

// What Blitframe finds in a data.json before it is sent (POST /v1/compositions/check).
export interface CompositionCheck {
  renderable: boolean;
  problems: string[];
  warnings: string[];
  missingFonts: { name: string; family: string; style: string; path: string; suggestedSlug?: string | null; suggestedLabel?: string | null }[];
}

// The workspace's plan and its limits (GET /v1/usage); a null limit is no limit.
export interface Usage {
  plan: string;
  unlimited: boolean;
  limits: { maxProjectBytes: number | null };
}

export type UploadStatus = 'open' | 'processing' | 'ready' | 'failed';

export interface ApiErrorBody {
  code: string;
  message: string;
}

export interface Upload {
  id: string;
  status: UploadStatus;
  url: string | null;
  method: string | null;
  expiresAt: string;
  multipart?: Multipart | null;
  error?: ApiErrorBody | null;
}

export interface Multipart {
  partSize: number;
  partCount: number;
  urlsExpireAt: string;
  parts: { partNumber: number; url: string }[];
}

export type ZipImportStatus = 'queued' | 'importing' | 'succeeded' | 'failed';

export interface ZipImport {
  id: string;
  projectId: string;
  status: ZipImportStatus;
  versionId: string | null;
  error: ApiErrorBody | null;
  createdAt: string;
  finishedAt: string | null;
}

export type RenderStatus = 'queued' | 'rendering' | 'succeeded' | 'failed' | 'cancelled';

export interface Render {
  id: string;
  projectId?: string;
  versionId: string | null;
  format: 'mp4' | 'hls' | 'frames';
  status: RenderStatus;
  error: ApiErrorBody | null;
  createdAt: string;
  output: { mp4Url: string | null; posterUrl: string | null; expiresAt: string } | null;
}

export type VersionExportStatus = 'queued' | 'building' | 'ready' | 'failed';

export interface VersionExport {
  id: string;
  versionId: string;
  status: VersionExportStatus;
  fileName: string;
  url: string | null;
  sizeBytes: number | null;
  error: ApiErrorBody | null;
  createdAt: string;
  finishedAt: string | null;
  expiresAt: string;
}
