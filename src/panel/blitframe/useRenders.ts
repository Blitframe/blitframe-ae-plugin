import { useEffect, useRef, useState } from 'react';
import type { Page, Render, Version } from '../../core/blitframe/types';
import { ApiError } from '../../core/blitframe/api';
import { errorMessage } from '../hooks';
import { useServices } from '../services';

export type Renders = ReturnType<typeof useRenders>;

export const pendingVideo = (r: Render) => r.format !== 'frames' && (r.status === 'queued' || r.status === 'rendering');
const hasMp4 = (r: Render) => r.format !== 'frames' && r.status === 'succeeded' && !!r.output?.mp4Url;

// Every read signs the links again, and a new link would start the video on screen from the beginning.
const keepLinks = (list: Render[], old: Render[] = []) =>
  list.map((r) => {
    const had = r.output && old.find((x) => x.id === r.id)?.output;
    return had?.mp4Url && Date.parse(had.expiresAt) > Date.now() + 5 * 60_000 ? { ...r, output: had } : r;
  });

// An ad's renders from Blitframe, read again until none is queued or rendering.
export function useRenders(projectId: string | null, tick: number, versions: Version[] | null, selectedId?: string) {
  const { blitframe } = useServices();
  const [state, setState] = useState<{ projectId: string; list: Render[]; more: boolean } | null>(null);
  const [older, setOlder] = useState<{ versionId: string; list: Render[]; error?: string } | null>(null);
  const [retryId, setRetryId] = useState(0);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [poke, setPoke] = useState(0);
  const [copied, setCopied] = useState<{ projectId: string; url: string | null } | null>(null);
  const notCopy = useRef<string | null>(null);
  // Versions whose render was asked for and is not in the list yet: each ask is a render of its own, paid for.
  const starting = useRef(new Map<string, string | null>());
  const [, setStarted] = useState(0);

  useEffect(() => {
    if (!projectId || notCopy.current === projectId) return;
    const controller = new AbortController();
    blitframe
      .getProject(projectId, controller.signal)
      .then((p) => {
        if (!p.copiedFromVersionId) notCopy.current = projectId;
        setCopied({ projectId, url: p.copiedFromVersionId ? (p.thumbnailUrl ?? null) : null });
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [projectId, tick, poke, blitframe]);

  useEffect(() => {
    if (!projectId) return;
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      while (!signal.aborted) {
        try {
          // A list read after a render began has it, unless newer ones pushed it off the page.
          const begun = [...starting.current].filter(([, renderId]) => renderId);
          const { items: list, next } = await blitframe.listRenders(projectId, signal);
          if (signal.aborted) return;
          for (const [versionId, renderId] of begun) if (starting.current.get(versionId) === renderId) starting.current.delete(versionId);
          setState((old) => ({ projectId, list: keepLinks(list, old?.list), more: !!next }));
          // The oldest one waiting is the next to finish.
          const pending = list.filter((r) => r.status === 'queued' || r.status === 'rendering').pop();
          if (!pending) return;
          await blitframe.waitRender(pending.id, signal);
        } catch (err) {
          if (signal.aborted) return;
          console.warn('renders: ' + errorMessage(err));
          // A render that is gone is no reason to stop reading.
          if (err instanceof ApiError && err.status < 500 && err.status !== 429 && err.status !== 404) {
            setState((old) => (old?.projectId === projectId ? old : { projectId, list: [], more: false }));
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, 5000));
        }
      }
    })();
    return () => controller.abort();
  }, [projectId, tick, poke, blitframe]);

  const recent = projectId && state?.projectId === projectId ? state.list : null;
  // Clicking an older version can reach beyond the project's latest renders. Fetch just its own video.
  const needsLookup = (id: string) => !recent || (!!state?.more && !recent.some((r) => r.versionId === id && (pendingVideo(r) || hasMp4(r))));
  const lookup = recent && selectedId && needsLookup(selectedId) ? selectedId : null;
  useEffect(() => {
    if (!lookup || !projectId) {
      setOlder(null);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      for (;;) {
        // A batch of frame-only renders may fill several pages. Keep only the newest
        // failed video while looking for a pending render or a downloadable MP4.
        let before: string | null = null;
        let fallback: Render | undefined;
        let pending: Render | undefined;
        do {
          const page: Page<Render> = await blitframe.listRenders(projectId, signal, lookup, before);
          if (signal.aborted) return;
          if (page.items.some((r) => starting.current.get(lookup) === r.id)) starting.current.delete(lookup);
          pending = page.items.find(pendingVideo);
          const video = pending ?? page.items.find(hasMp4);
          if (video) {
            setOlder((old) => ({ versionId: lookup, list: keepLinks([video], old?.list) }));
            break;
          }
          fallback ??= page.items.find((r) => r.format !== 'frames');
          before = page.next;
          if (!before) setOlder({ versionId: lookup, list: fallback ? [fallback] : [] });
        } while (before);
        if (!pending) return;
        await blitframe.waitRender(pending.id, signal);
        if (signal.aborted) return;
      }
    })().catch((err) => {
      if (!signal.aborted) setOlder({ versionId: lookup, list: [], error: errorMessage(err) });
    });
    return () => controller.abort();
  }, [lookup, projectId, blitframe, poke, tick, retryId]);
  const extra = older?.versionId === lookup ? older : null;
  const list = recent && extra ? [...extra.list, ...recent] : recent;

  return {
    read: !!recent,
    hasOlder: !!recent && !!state?.more,
    posterById: (id: string) =>
      list?.find((r) => r.versionId === id && r.status === 'succeeded' && r.format !== 'frames' && r.output?.posterUrl)?.output?.posterUrl ?? null,
    loaded: (id: string) => !needsLookup(id) || (extra?.versionId === id && !extra.error),
    previewError: extra?.error,
    retryPreview: () => {
      setOlder(null);
      setRetryId((id) => id + 1);
    },
    loadingPreview: !recent || (!!lookup && !extra),
    // A version's video: a render still running, else its newest finished MP4, else its newest render.
    videoOf: (versionId: string): Render | null => {
      const mine = list?.filter((r) => r.versionId === versionId && r.format !== 'frames') ?? [];
      return mine.find(pendingVideo) ?? mine.find(hasMp4) ?? mine[0] ?? null;
    },
    // Until a copy has a video of its own, the version it was copied from lends its poster. That is the copy's first version, or,
    // for a text-fitting source, the second: the copy starts with the source's baseline.
    posterOf: (v: Version): string | null => {
      const own = (r: Render) => (r.status === 'succeeded' && r.format !== 'frames' ? (r.output?.posterUrl ?? null) : null);
      const mine = list
        ?.filter((r) => r.versionId === v.id)
        .map(own)
        .find(Boolean);
      if (mine) return mine;
      const first = versions?.find((x) => x.number === 1);
      const fitted = versions?.find((x) => x.number === 2 && !!first && x.textFittingBaselineVersionId === first.id);
      const borrowed = v.id === (fitted ?? first)?.id && copied?.projectId === projectId && list && !list.some(own);
      return borrowed ? copied.url : null;
    },
    errorOf: (versionId: string): string | null => errors[versionId] || null,
    starting: (versionId: string) => starting.current.has(versionId),
    // Asked for, and its render is not in this list yet.
    awaited: (versionId: string, seen: Render[]) => {
      const renderId = starting.current.get(versionId);
      return renderId !== undefined && !seen.some((r) => r.id === renderId);
    },
    // For a render asked for elsewhere: null while it is asked for, then its id, or undefined when there is none to wait for.
    expect: (versionId: string, renderId: string | null | undefined, error = '') => {
      if (renderId === undefined) starting.current.delete(versionId);
      else starting.current.set(versionId, renderId);
      setErrors((e) => ((e[versionId] ?? '') === error ? e : { ...e, [versionId]: error }));
      setStarted((n) => n + 1);
    },
    render: async (versionId: string) => {
      if (starting.current.has(versionId)) return;
      starting.current.set(versionId, null);
      setStarted((n) => n + 1);
      setErrors((e) => ({ ...e, [versionId]: '' }));
      try {
        const created = await blitframe.render(versionId);
        starting.current.set(versionId, created.id);
      } catch (err) {
        starting.current.delete(versionId);
        setErrors((e) => ({ ...e, [versionId]: errorMessage(err) }));
      }
      setPoke((p) => p + 1);
    },
    // The video links last an hour; a link that stopped working is read again.
    reload: () => setPoke((p) => p + 1),
  };
}
