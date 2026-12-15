import { NoThumbnail } from './NoThumbnail';
import type { Version } from '../../core/blitframe/types';
import { useEffect, useRef, useState } from 'react';
import { Icon } from '../components/Icon';
import type { BlitframeService } from '../services';
import type { Renders } from './useRenders';

interface Preview {
  version?: Version;
  poster?: string;
  expires: number;
}

// A variation page contains head IDs only. Share visible lookups between the list and
// chat. Keep signed poster URLs in memory only and never start a render to fill a tile.
export class Previews {
  private cache = new Map<string, Preview>();
  private waiting = new Map<
    string,
    { listeners: Set<(data: Preview) => void>; controller?: AbortController; variation?: string; needPoster: boolean }
  >();
  private active = 0;
  constructor(
    private api: BlitframeService,
    private project: string,
  ) {}
  get(id: string) {
    const data = this.cache.get(id);
    return data && data.expires > Date.now() ? data : undefined;
  }
  private save(id: string, data: Preview) {
    if (this.cache.size >= 128 && !this.cache.has(id)) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(id, data);
  }
  remember(version: Version) {
    this.save(version.id, { expires: Date.now() + 5 * 60_000, ...this.get(version.id), version });
  }
  watch(id: string, variation: string | undefined, needPoster: boolean, listener: (data: Preview) => void) {
    const known = this.get(id);
    if (known && (!variation || known.version) && (!needPoster || known.poster)) {
      listener(known);
      return;
    }
    let entry = this.waiting.get(id);
    if (!entry) {
      entry = { listeners: new Set(), variation, needPoster };
      this.waiting.set(id, entry);
    }
    entry.listeners.add(listener);
    entry.variation ||= variation;
    entry.needPoster ||= needPoster;
    this.drain();
    return () => {
      entry.listeners.delete(listener);
      if (!entry.listeners.size && this.waiting.get(id) === entry) {
        this.waiting.delete(id);
        entry.controller?.abort();
      }
    };
  }
  private drain() {
    for (const [id, entry] of this.waiting) {
      if (this.active >= 3) break;
      if (entry.controller) continue;
      this.active++;
      const controller = (entry.controller = new AbortController());
      const { signal } = controller;
      void (async () => {
        const data: Preview = { expires: Date.now() + 5 * 60_000, ...this.get(id) };
        if (entry.needPoster && !data.poster) {
          const page = await this.api.listRenders(this.project, signal, id).catch(() => null);
          const output = page?.items.find((r) => r.versionId === id && r.status === 'succeeded' && r.output?.posterUrl)?.output;
          if (output?.posterUrl) {
            data.poster = output.posterUrl;
            data.expires = Math.min(data.expires, Date.parse(output.expiresAt) - 60_000);
          }
        }
        if (entry.variation && !data.version && !signal.aborted) {
          // Fetch metadata only. A full version also includes its files.
          const page = await this.api.listVersions(this.project, entry.variation, signal, { limit: 1 }).catch(() => null);
          if (page?.items[0]?.id === id) data.version = page.items[0];
        }
        if (signal.aborted) return;
        data.version ??= this.get(id)?.version;
        this.save(id, data);
        entry.listeners.forEach((fn) => fn(data));
      })().finally(() => {
        if (this.waiting.get(id) === entry) this.waiting.delete(id);
        this.active--;
        this.drain();
      });
    }
  }
}

export function ResultPreview({
  id,
  renders,
  previews,
  variation,
  number,
  children,
}: {
  id: string | null;
  renders: Renders;
  previews: Previews;
  variation?: string;
  number?: number;
  children: (image: React.ReactNode, n?: number) => React.ReactNode;
}) {
  const root = useRef<HTMLSpanElement>(null);
  const [preview, setPreview] = useState<(Preview & { id: string }) | null>(null);
  const poster = id ? renders.posterById(id) : null;
  const needsPoster = id && !poster && renders.hasOlder;
  useEffect(() => {
    const element = root.current;
    if (!element || !id || ((!variation || number) && !needsPoster)) return;
    let stop: (() => void) | undefined;
    const observer = new IntersectionObserver(([entry]) => {
      stop?.();
      stop = entry.isIntersecting ? previews.watch(id, number ? undefined : variation, !!needsPoster, (p) => setPreview({ ...p, id })) : undefined;
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      stop?.();
    };
  }, [id, previews, variation, number, needsPoster]);
  const own = preview?.id === id ? preview : id ? previews.get(id) : undefined;
  const url = poster || own?.poster;
  const [failed, setFailed] = useState<string>();
  const status = id && renders.videoOf(id)?.status;
  const rendering = id && (renders.starting(id) || status === 'queued' || status === 'rendering');
  const loading = rendering || (needsPoster && !own);
  const label = rendering ? 'Rendering preview' : 'Loading preview';
  return (
    <>
      {children(
        url && url !== failed ? (
          <span className="v-thumb" ref={root}>
            <img alt="" src={url} loading="lazy" decoding="async" onError={() => setFailed(url)} />
          </span>
        ) : (
          <span ref={root} className={loading ? 'preview-loading' : 'preview-empty'}>
            {loading ? (
              <span role="status" aria-label={label} title={label}>
                <Icon name="spinner" className="spin" />
              </span>
            ) : (
              <NoThumbnail />
            )}
          </span>
        ),
        number ?? own?.version?.number,
      )}
    </>
  );
}
