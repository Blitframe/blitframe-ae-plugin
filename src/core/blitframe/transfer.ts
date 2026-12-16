import type { NodeApis } from '../node';
import { header, HttpCancelled, NetworkError, type HttpClient } from '../net/http';
import type { BlitframeApi } from './api';
import type { Upload } from './types';

// Sends a file to storage with the signed links Blitframe hands out: one PUT up to 100 MB, parts above that. Each part is tried three
// times, and a part whose link expired gets a fresh one.

export interface TransferProgress {
  sent: number;
  total: number;
}

const PART_ATTEMPTS = 3;

type UploadApi = Pick<BlitframeApi, 'createUpload' | 'uploadPartUrls' | 'completeUpload' | 'deleteUpload'>;

export async function uploadFile(
  deps: { node: Pick<NodeApis, 'fs'>; http: HttpClient; api: UploadApi },
  filePath: string,
  fileName: string,
  options: { signal?: AbortSignal; onProgress?: (p: TransferProgress) => void; sha256?: string } = {},
): Promise<Upload> {
  const { node, http, api } = deps;
  const total = node.fs.statSync(filePath).size;
  const upload = await api.createUpload(fileName, total, options.signal, options.sha256);
  if (options.sha256 && upload.status === 'ready' && !upload.url && !upload.multipart) {
    options.onProgress?.({ sent: total, total });
    return upload;
  }
  try {
    if (upload.multipart) {
      const parts = await uploadParts(deps, upload, filePath, total, options);
      return await api.completeUpload(upload.id, parts, options.signal);
    }
    if (!upload.url) throw new NetworkError('Blitframe gave no upload address.');
    await putRange(http, upload.url, node, filePath, 0, total, options.signal);
    options.onProgress?.({ sent: total, total });
    return await api.completeUpload(upload.id, null, options.signal);
  } catch (err) {
    // An upload left open counts against the workspace's open uploads, so it goes when the transfer fails or is cancelled.
    api.deleteUpload(upload.id).catch(() => undefined);
    throw err;
  }
}

async function uploadParts(
  deps: { node: Pick<NodeApis, 'fs'>; http: HttpClient; api: UploadApi },
  upload: Upload,
  filePath: string,
  total: number,
  options: { signal?: AbortSignal; onProgress?: (p: TransferProgress) => void },
): Promise<{ partNumber: number; etag: string }[]> {
  const { node, http, api } = deps;
  const multipart = upload.multipart!;
  const urls = new Map(multipart.parts.map((p) => [p.partNumber, p.url]));
  const done: { partNumber: number; etag: string }[] = [];
  let sent = 0;
  for (let partNumber = 1; partNumber <= multipart.partCount; partNumber++) {
    const start = (partNumber - 1) * multipart.partSize;
    const end = Math.min(start + multipart.partSize, total);
    let etag: string | null = null;
    for (let attempt = 1; !etag; attempt++) {
      try {
        let url = urls.get(partNumber);
        if (!url) {
          const fresh = await api.uploadPartUrls(upload.id, [partNumber], options.signal);
          url = fresh.parts.find((p) => p.partNumber === partNumber)?.url;
          if (!url) throw new NetworkError('Blitframe gave no address for part ' + partNumber + '.');
          urls.set(partNumber, url);
        }
        etag = await putRange(http, url, node, filePath, start, end, options.signal);
      } catch (err) {
        if (err instanceof HttpCancelled || attempt >= PART_ATTEMPTS) throw err;
        // A 403 is an expired link: the next attempt asks for a fresh one.
        urls.delete(partNumber);
      }
    }
    done.push({ partNumber, etag });
    sent += end - start;
    options.onProgress?.({ sent, total });
  }
  return done;
}

async function putRange(
  http: HttpClient,
  url: string,
  node: Pick<NodeApis, 'fs'>,
  filePath: string,
  start: number,
  end: number,
  signal?: AbortSignal,
): Promise<string> {
  const res = await http({
    method: 'PUT',
    url,
    stream: () => node.fs.createReadStream(filePath, { start, end: Math.max(start, end - 1) }),
    length: end - start,
    signal,
    timeoutMs: 600_000,
  });
  if (res.status !== 200) throw new NetworkError('Storage refused the upload (' + res.status + ').');
  return header(res, 'etag') ?? '';
}
