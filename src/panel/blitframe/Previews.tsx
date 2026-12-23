import { NoThumbnail } from './NoThumbnail';
import { useEffect, useRef, useState } from 'react';
import { Icon } from '../components/Icon';
import type { BlitframeService } from '../services';
import type { Renders } from './useRenders';

interface Preview {
  poster?: string;
  // Not known yet: its video is on its way, or could not be asked for.
  waiting?: boolean;
  expires: number;
}

// Keep signed poster URLs in memory only and never start a render to fill a tile.
export class Previews {
  private cache = new Map<string, Preview>();
  private waiting = new Map<string, { listeners: Set<(data: Preview) => void>; controller?: AbortController }>();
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
  watch(id: string, listener: (data: Preview) => void) {
    const known = this.get(id);
    if (known?.poster) {
      listener(known);
      return;
    }
    let entry = this.waiting.get(id);
    if (!entry) {
      entry = { listeners: new Set() };
      this.waiting.set(id, entry);
    }
    entry.listeners.add(listener);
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
        if (!data.poster) {
          const page = await this.api.listRenders(this.project, signal, id).catch(() => null);
          const output = page?.items.find((r) => r.versionId === id && r.status === 'succeeded' && r.output?.posterUrl)?.output;
          data.waiting = !output && (!page || page.items.some((r) => r.format !== 'frames' && (r.status === 'queued' || r.status === 'rendering')));
          if (output?.posterUrl) {
            data.poster = output.posterUrl;
            data.expires = Math.min(data.expires, Date.parse(output.expiresAt) - 60_000);
          }
        }
        if (signal.aborted) return;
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
  children,
}: {
  id: string | null;
  renders: Renders;
  previews: Previews;
  children: (image: React.ReactNode) => React.ReactNode;
}) {
  const root = useRef<HTMLSpanElement>(null);
  const [preview, setPreview] = useState<(Preview & { id: string }) | null>(null);
  const poster = id ? renders.posterById(id) : null;
  const status = id && renders.videoOf(id)?.status;
  const known = id && (renders.starting(id) || status === 'queued' || status === 'rendering');
  const needsPoster = id && !poster && !known && renders.hasOlder;
  const [look, setLook] = useState(0);
  useEffect(() => {
    const element = root.current;
    if (!element || !id || !needsPoster) return;
    let stop: (() => void) | undefined;
    const observer = new IntersectionObserver(([entry]) => {
      stop?.();
      stop = entry.isIntersecting ? previews.watch(id, (p) => setPreview({ ...p, id })) : undefined;
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      stop?.();
    };
  }, [id, previews, needsPoster, look]);
  const own = preview?.id === id ? preview : id ? previews.get(id) : undefined;
  const url = poster || own?.poster;
  const [failed, setFailed] = useState<string>();
  const again = needsPoster && own?.waiting ? own : null;
  useEffect(() => {
    if (!again) return;
    const timer = setTimeout(() => setLook((n) => n + 1), 5000);
    return () => clearTimeout(timer);
  }, [again]);
  const rendering = known || !!again;
  const loading = id && (rendering || !renders.read || (needsPoster && !own));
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
      )}
    </>
  );
}
